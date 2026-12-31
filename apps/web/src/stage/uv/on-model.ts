import { parseEdgeKey, type MeshData } from '@3d-editor/core';
import * as THREE from 'three';
import type { ViewportEngine } from '../../viewport/engine';

/*
 * What the UV Editor shows on the model: squares of the map over the surface, so that one sees where it
 * stretches and which way up it lies, and the marked seams as red lines.
 */

function checker(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: { cells: { value: 16 } },
    vertexShader: `
varying vec2 vAt; varying vec3 vN; varying vec3 vP;
void main() {
  vAt = uv; vN = normalMatrix * normal;
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  vP = p.xyz; gl_Position = projectionMatrix * p;
}`,
    // (every eighth of the map has a colour of its own, brighter towards the top: turned and mirrored
    // islands are seen as such)
    fragmentShader: `
uniform float cells; varying vec2 vAt; varying vec3 vN; varying vec3 vP;
void main() {
  vec2 c = floor(vAt * cells);
  float odd = mod(c.x + c.y, 2.0);
  vec2 g = floor(vAt * 4.0) / 4.0;
  vec3 tint = 0.5 + 0.35 * cos(6.2832 * (g.x + 0.37 * g.y + vec3(0.0, 0.33, 0.67)));
  vec3 col = mix(tint * 0.55, mix(tint, vec3(1.0), 0.75), odd);
  col *= 0.85 + 0.15 * fract(vAt.y);
  float light = 0.45 + 0.55 * abs(dot(normalize(vN), normalize(vP)));
  gl_FragColor = vec4(col * light, 1.0);
  #include <colorspace_fragment>
}`,
  });
}

export class OnModel {
  private readonly group = new THREE.Group();
  private readonly squares = new THREE.Mesh(new THREE.BufferGeometry(), checker());
  private readonly seams = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0xff3b30, depthTest: true }),
  );
  private seamsOf: MeshData | null = null;
  private wanted: { id: string; checker: boolean; mesh: MeshData | null } | null = null;

  constructor(private readonly engine: ViewportEngine) {
    this.group.name = 'uv-on-model';
    this.squares.matrixAutoUpdate = this.seams.matrixAutoUpdate = false;
    this.squares.renderOrder = 5;
    this.seams.renderOrder = 11;
    this.group.add(this.squares, this.seams);
    engine.overlay.add(this.group);
    engine.onAfterRender.add(this.after);
  }

  /** What is shown of an object; `mesh` as it is stored, for its seams (null: none are drawn). */
  show(id: string | null, o: { checker: boolean; mesh: MeshData | null }): void {
    this.wanted = id ? { id, ...o } : null;
    if (this.follow()) this.engine.requestRender();
  }

  private readonly after = (): void => {
    if (this.follow()) this.engine.requestRender();
  };

  /** Takes over the geometry the viewport draws, which changes with every edit; true when something did. */
  private readonly follow = (): boolean => {
    const { squares, seams, engine, wanted } = this;
    const view = wanted ? engine.objects.views.get(wanted.id) : undefined;
    const mesh = view?.mesh;
    const on = !!wanted?.checker && !!mesh?.geometry.getAttribute('uv');
    let changed = squares.visible !== on;
    squares.visible = on;
    if (mesh && on && squares.geometry !== mesh.geometry) {
      // (drawn once more after the viewport let go of it, the old one is on the card again)
      squares.geometry.dispose();
      squares.geometry = mesh.geometry;
      changed = true;
    }
    const world = view?.root.matrix;
    if (world && !squares.matrix.equals(world)) {
      squares.matrix.copy(world);
      seams.matrix.copy(world);
      squares.matrixWorldNeedsUpdate = seams.matrixWorldNeedsUpdate = true;
      changed = true;
    }
    const of = view ? (wanted?.mesh ?? null) : null;
    if (of !== this.seamsOf) {
      this.seamsOf = of;
      const at: number[] = [];
      if (of)
        for (const [k, a] of Object.entries(of.edgeAttrs)) {
          if (!a.seam) continue;
          for (const v of parseEdgeKey(k)) at.push(...of.positions.slice(v * 3, v * 3 + 3));
        }
      seams.geometry.dispose();
      seams.geometry = new THREE.BufferGeometry();
      seams.geometry.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
      seams.visible = at.length > 0;
      changed = true;
    }
    return changed;
  };

  dispose(): void {
    this.engine.onAfterRender.delete(this.after);
    this.engine.overlay.remove(this.group);
    // (the geometry of the squares is the viewport's)
    this.squares.material.dispose();
    this.seams.geometry.dispose();
    this.seams.material.dispose();
    this.engine.requestRender();
  }
}
