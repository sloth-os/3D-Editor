import type { CameraData, LightData } from '../../doc/types';
import type { Vec3 } from '../../math/types';
import { srgbToLinear } from '../../render/color';
import { numberProp, propOf, vectorProp, type FbxObject, type FbxScene } from './scene';

/* Cameras and lights. */

const RAD = Math.PI / 180;
const INCH = 25.4;

export interface FbxCamera {
  data: Partial<CameraData>;
  /** The curves that move its lens: what they are and what the lens is for a value of them. */
  lens: { prop: string; of: (value: number) => number };
}

export function cameraOf(s: FbxScene, a: FbxObject | null, name: string): FbxCamera {
  const get = (p: string, fallback: number) => numberProp(a ?? undefined, p, fallback);
  const wide = Math.max(1, get('FilmWidth', 0.816) * INCH * (get('FilmSqueezeRatio', 1) || 1));
  const high = Math.max(1, get('FilmHeight', 0.612) * INCH);
  const mode = get('ApertureMode', 2);
  // the angle a file gives is across, or up and down
  const upright = mode === 1;
  const side = upright ? high : wide;
  const fromAngle = (deg: number) => side / 2 / Math.tan((Math.min(170, Math.max(0.5, deg)) * RAD) / 2);
  const byLength = !!a && (mode === 3 || (!propOf(a, 'FieldOfView') && !propOf(a, 'FieldOfViewX')));
  const lens = (v: number) => Math.min(5000, Math.max(1, v));
  const angle = mode === 0 ? 'FieldOfViewX' : 'FieldOfView';
  const length = get('FocalLength', 35);
  const near = get('NearPlane', 10) * s.unit;
  const far = get('FarPlane', 4000) * s.unit;
  return {
    data: {
      name,
      type: get('CameraProjectionType', get('ProjectionType', 0)) === 1 ? 'ORTHO' : 'PERSP',
      lens: lens(byLength ? length : fromAngle(get(angle, get('FieldOfView', 40)))),
      sensor_width: upright ? high : wide,
      sensor_fit: upright ? 'VERTICAL' : 'AUTO',
      ortho_scale: Math.max(1e-3, get('OrthoZoom', 1) * (/blender/i.test(s.creator) ? 1 : 30 * s.unit)),
      clip_start: Math.max(1e-3, Math.min(near, 1e4)),
      clip_end: Math.max(near * 2, 1, Math.min(far, 1e6)),
    },
    lens: byLength ? { prop: 'FocalLength', of: lens } : { prop: angle, of: (v) => lens(fromAngle(v)) },
  };
}

export interface FbxLight {
  data: Partial<LightData>;
  /** Watts for one of the file's units of brightness. */
  watts: number;
}

export function lightOf(s: FbxScene, a: FbxObject | null, name: string): FbxLight {
  const get = (p: string, fallback: number) => numberProp(a ?? undefined, p, fallback);
  const blender = /blender/i.test(s.creator);
  const kind = get('LightType', 0);
  const type = kind === 1 ? 'SUN' : kind === 2 ? 'SPOT' : kind === 3 ? 'AREA' : 'POINT';
  // files give a brightness of about 100 for a plain light: watts are guessed from how it falls off
  const decay = get('DecayType', 0);
  const perUnit = blender
    ? type === 'SUN'
      ? 1
      : 1 / 100
    : type === 'SUN'
      ? 0.03
      : decay === 2
        ? 4 * Math.PI * Math.PI * 1e-4
        : 10;
  const outer = Math.min(179, Math.max(1, get('OuterAngle', get('Cone angle', 45))));
  const inner = Math.min(outer, Math.max(0, get('InnerAngle', outer * 0.85)));
  const color = vectorProp(a ?? undefined, 'Color', [1, 1, 1]).map((v) => Math.max(0, v)) as Vec3;
  return {
    data: {
      name,
      type,
      color: blender ? color : (color.map((v) => srgbToLinear(Math.min(1, v))) as Vec3),
      energy: Math.max(0, get('Intensity', 100) * perUnit * (get('CastLightOnObject', 1) ? 1 : 0)),
      use_shadow: blender || !propOf(a ?? undefined, 'CastShadows') || get('CastShadows', 1) !== 0,
      ...(type === 'SPOT' ? { spot_size: outer * RAD, spot_blend: 1 - inner / outer } : {}),
      ...(type === 'AREA' ? { size: 1, size_y: 1 } : {}),
    },
    watts: perUnit,
  };
}
