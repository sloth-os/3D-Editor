import * as THREE from 'three';
import { SceneEvaluator, posesAround, poseKeyFrames, rigMembers, type SceneDoc } from '@3d-editor/core';
import { geometryFromMesh } from '../viewport/scene-objects';
import type { GhostSettings } from './pose-state';

/*
 * The neighbouring poses of a character, drawn through: what comes before in blue, what comes after in
 * orange, paler the further away. An evaluator of its own evaluates the character alone, so the viewport's
 * caches stay as they are.
 */

const PAST = new THREE.Color('#4f9dff');
const FUTURE = new THREE.Color('#ff9440');

/** The frames whose poses are shown beside `frame`. */
export function ghostFrames(
  doc: SceneDoc,
  object: string,
  frame: number,
  g: GhostSettings,
): { frame: number; away: number }[] {
  if (g.by === 'FRAMES') {
    const { frame_start: from, frame_end: to } = doc.getScene();
    const out: { frame: number; away: number }[] = [];
    for (let i = -g.before; i <= g.after; i++)
      if (i && frame + i * g.step >= from && frame + i * g.step <= to)
        out.push({ frame: frame + i * g.step, away: i });
    return out;
  }
  const { before, after } = posesAround(doc, object, frame);
  const keys = poseKeyFrames(doc, object);
  const b = before === null ? -1 : keys.indexOf(before);
  const a = after === null ? keys.length : keys.indexOf(after);
  return [
    ...keys.slice(Math.max(0, b - g.before + 1), b + 1).map((f, i, l) => ({ frame: f, away: i - l.length })),
    ...keys.slice(a, a + g.after).map((f, i) => ({ frame: f, away: i + 1 })),
  ];
}

function material(color: THREE.Color, strength: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: color }, strength: { value: strength } },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        vN = normalMatrix * normal; vV = -p.xyz;
        gl_Position = projectionMatrix * p;
        // a little further away than it is: where a ghost and the body lie in one place the body shows
        vec4 b = projectionMatrix * vec4(p.xy, p.z - 0.25, 1.0);
        gl_Position.z = b.z / b.w * gl_Position.w;
      }`,
    // clear in the middle and strong at the edge: the silhouette reads, the body behind it stays visible
    fragmentShader: `uniform vec3 color; uniform float strength; varying vec3 vN; varying vec3 vV;
      void main() {
        float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        gl_FragColor = vec4(color, strength * (0.12 + 0.85 * rim * rim));
      }`,
    transparent: true,
    depthWrite: true,
  });
}

export class Ghosts {
  readonly group = new THREE.Group();
  private evaluator: SceneEvaluator | null = null;
  private shown = '';

  constructor(private readonly doc: SceneDoc) {
    this.group.name = 'ghosts';
  }

  /** Shows the poses at `frames`; nothing is done when `token` says that they are shown already. */
  show(object: string, frames: readonly { frame: number; away: number }[], token: string): boolean {
    const key = `${object}|${frames.map((f) => `${f.frame}:${f.away}`).join()}|${token}`;
    if (key === this.shown) return false;
    this.clear();
    this.shown = key;
    if (!frames.length) return true;
    const only = new Set(rigMembers(this.doc, object));
    this.evaluator ??= new SceneEvaluator(this.doc);
    for (const { frame, away } of frames) {
      const m = material(away < 0 ? PAST : FUTURE, 0.75 / Math.sqrt(Math.abs(away)));
      for (const o of this.evaluator.evaluate(frame, { only, noPhysics: true }).objects) {
        if (!o.mesh || !o.visible || !o.mesh.faces.length) continue;
        const mesh = new THREE.Mesh(geometryFromMesh(o.mesh).geometry, m);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(o.worldMatrix);
        mesh.renderOrder = -10 - Math.abs(away);
        this.group.add(mesh);
      }
    }
    return true;
  }

  /** Whether something is drawn. */
  get any(): boolean {
    return this.group.children.length > 0;
  }

  clear(): void {
    this.shown = '';
    const materials = new Set<THREE.Material>();
    for (const c of [...this.group.children] as THREE.Mesh[]) {
      this.group.remove(c);
      c.geometry.dispose();
      materials.add(c.material as THREE.Material);
    }
    for (const m of materials) m.dispose();
  }

  dispose(): void {
    this.clear();
    this.evaluator = null;
  }
}
