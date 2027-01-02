import * as THREE from 'three';
import type { ViewportEngine } from '../src/viewport/engine';

/** A viewport without a picture, seen from the front: 100 pixels a metre, the origin at (200, 300). */
export function frontView(host = document.createElement('div')): ViewportEngine {
  const camera = new THREE.OrthographicCamera(-2, 2, 3, -1);
  camera.position.set(0, -10, 0);
  camera.up.set(0, 0, 1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const canvas = document.createElement('canvas');
  host.append(canvas);
  const at = (x: number, y: number) => new THREE.Vector3((x - 200) / 100, 0, (300 - y) / 100);
  return {
    canvas,
    camera,
    width: 400,
    height: 400,
    onAfterRender: new Set(),
    objects: { pickables: () => [] },
    setPreview() {},
    requestRender() {},
    showBones() {},
    project: (p: THREE.Vector3 | number[]) => {
      const [x, , z] = p instanceof THREE.Vector3 ? p.toArray() : p;
      return { x: 200 + x * 100, y: 300 - z * 100, z: 0 };
    },
    viewPlanePoint: at,
    rayAt: (x: number, y: number) => new THREE.Raycaster(at(x, y).setY(-10), new THREE.Vector3(0, 1, 0)),
  } as unknown as ViewportEngine;
}
