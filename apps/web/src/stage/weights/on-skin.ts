import * as THREE from 'three';
import type { ViewportEngine } from '../../viewport/engine';

/** Colours by vertex over a mesh of the viewport, lit from where one looks, whatever its materials are. */
export class OnSkin {
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private of: THREE.BufferGeometry | null = null;
  private wanted: { id: string; colours: () => Float32Array | null } | null = null;
  private fresh = false;

  constructor(private readonly engine: ViewportEngine) {
    this.mesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        vertexShader: `
attribute vec4 shade; varying vec3 vC; varying vec3 vN; varying vec3 vP;
void main() {
  vC = shade.rgb; vN = normalMatrix * normal;
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  vP = p.xyz; gl_Position = projectionMatrix * p;
}`,
        fragmentShader: `
varying vec3 vC; varying vec3 vN; varying vec3 vP;
void main() {
  float light = 0.4 + 0.6 * abs(dot(normalize(vN), normalize(vP)));
  gl_FragColor = vec4(vC * light, 1.0);
  #include <colorspace_fragment>
}`,
      }),
    );
    this.mesh.name = 'weights-on-skin';
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    engine.overlay.add(this.mesh);
    engine.onAfterRender.add(this.after);
  }

  /** `colours`: RGBA for each vertex of the mesh as it is shown; asked again after `changed`. */
  show(id: string | null, colours: () => Float32Array | null): void {
    this.wanted = id ? { id, colours } : null;
    this.changed();
  }

  changed(): void {
    this.fresh = false;
    if (this.follow()) this.engine.requestRender();
  }

  private readonly after = (): void => {
    if (this.follow()) this.engine.requestRender();
  };

  /** Lies over what the viewport draws now; true when something had to change. */
  private follow(): boolean {
    const { mesh, wanted, engine } = this;
    const view = wanted ? engine.objects.views.get(wanted.id) : undefined;
    const from = view?.mesh?.geometry ?? null;
    const source = from?.userData.vertexSource as Uint32Array | undefined;
    if (!wanted || !view || !from || !source) {
      const was = mesh.visible;
      mesh.visible = false;
      this.of = null;
      return was;
    }
    let changed = !mesh.visible;
    if (!mesh.matrix.equals(view.root.matrix)) {
      mesh.matrix.copy(view.root.matrix);
      mesh.matrixWorldNeedsUpdate = true;
      changed = true;
    }
    if (this.of === from && this.fresh) return changed;
    const colours = wanted.colours();
    if (!colours) {
      const was = mesh.visible;
      mesh.visible = false;
      return was;
    }
    if (this.of !== from) {
      mesh.geometry.dispose();
      const g = new THREE.BufferGeometry();
      // (its own copies: the viewport throws its geometry away with the next change)
      for (const k of ['position', 'normal'] as const) g.setAttribute(k, from.getAttribute(k).clone());
      g.setIndex(from.getIndex()!.clone());
      g.setAttribute('shade', new THREE.BufferAttribute(new Float32Array(source.length * 4), 4));
      g.boundingSphere = from.boundingSphere;
      mesh.geometry = g;
      this.of = from;
    }
    const shade = mesh.geometry.getAttribute('shade') as THREE.BufferAttribute;
    const out = shade.array as Float32Array;
    source.forEach((v, i) => {
      out[i * 4] = colours[v * 4];
      out[i * 4 + 1] = colours[v * 4 + 1];
      out[i * 4 + 2] = colours[v * 4 + 2];
    });
    shade.needsUpdate = true;
    mesh.visible = true;
    this.fresh = true;
    return true;
  }

  dispose(): void {
    this.engine.onAfterRender.delete(this.after);
    this.engine.overlay.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.engine.requestRender();
  }
}
