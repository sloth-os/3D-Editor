import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  base64Encode,
  createCube,
  createPlane,
  encodeOpenEXR,
  encodePNG,
  encodeRadiance,
  environmentIrradiance,
  environmentLighting,
  estimateTextureBytes,
  renderSceneSoftware,
  sampleEnvironmentBackground,
  type SoftwareRenderOptions,
  type WorldSettings,
} from '../src';
import type { Vec3 } from '../src/math/types';
import { decodeRadiance } from '../src/io/radiance';
import { panoramaSun } from '../src/render/panorama';
import { srgbToLinear } from '../src/render/color';
import { TextureCache, worldPictures } from '../src/render/textures';
import { filmEditor, harbourFilm } from './film-script-fixture';
import { setup } from './light-helpers';

const RAD = Math.PI / 180;
const lum = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

interface Place {
  width?: number;
  sky?: Vec3;
  ground?: Vec3;
  /** A round light: where it stands (degrees, as the picture has it: 0 = its middle), how large and bright. */
  sun?: { azimuth: number; elevation: number; radius: number; radiance: Vec3 };
}

/** A picture of a place: an even sky above even ground, with a disc of light in the sky (and what that gives). */
function placeOf({ width = 512, sky = [0.4, 0.5, 0.7], ground = [0.2, 0.18, 0.15], sun }: Place) {
  const height = width / 2;
  const data = new Float32Array(width * height * 3);
  const to = sun && towards(sun.azimuth, sun.elevation);
  const light: Vec3 = [0, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const el = Math.PI * (0.5 - (y + 0.5) / height);
      const phi = 2 * Math.PI * (0.5 - (x + 0.5) / width);
      const d = [Math.cos(el) * Math.cos(phi), Math.cos(el) * Math.sin(phi), Math.sin(el)];
      const lit = to && d[0] * to[0] + d[1] * to[1] + d[2] * to[2] > Math.cos(sun!.radius * RAD);
      data.set(lit ? sun!.radiance : el > 0 ? sky : ground, (y * width + x) * 3);
      const omega = 2 * (Math.PI / width) * (Math.PI / height) * Math.cos(el);
      if (lit) light.forEach((_, c) => (light[c] += sun!.radiance[c] * omega));
    }
  return { width, height, data, light };
}
const towards = (azimuth: number, elevation: number): Vec3 => [
  Math.cos(elevation * RAD) * Math.cos(azimuth * RAD),
  Math.cos(elevation * RAD) * Math.sin(azimuth * RAD),
  Math.sin(elevation * RAD),
];
const hdr = (p: Place = {}) => encodeRadiance(placeOf(p));
const SUN = { azimuth: 40, elevation: 35, radius: 1.5, radiance: [900, 800, 600] as Vec3 };
/** The angle of a pixel of a picture this wide (degrees). */
const pixel = (width: number) => 360 / width;

describe('the sun in a picture', () => {
  it('is found where it stands, with its light and its size', () => {
    for (const s of [
      SUN,
      { ...SUN, azimuth: -179.8, elevation: 12 },
      { ...SUN, azimuth: 100, elevation: 80, radius: 3 },
    ]) {
      const sun = panoramaSun(decodeRadiance(hdr({ sun: s })))!;
      const to = towards(s.azimuth, s.elevation);
      const off = Math.acos(
        Math.min(1, sun.direction[0] * to[0] + sun.direction[1] * to[1] + sun.direction[2] * to[2]),
      );
      expect(off / RAD).toBeLessThan(pixel(512) / 2);
      placeOf({ sun: s }).light.forEach((v, c) => expect(sun.irradiance[c] / v).toBeCloseTo(1, 1));
      expect(Math.abs(sun.angularRadius / RAD - s.radius)).toBeLessThan(pixel(512) / 2);
    }
  });

  it('is none where light comes from large places, is faint, or the picture cannot show it', () => {
    const none = (p: Place) => expect(panoramaSun(decodeRadiance(hdr(p)))).toBeNull();
    none({});
    // a soft box, however bright
    none({ sun: { ...SUN, radius: 12 } });
    // a lamp that gives a hundredth of what the sky does
    none({ sun: { ...SUN, radiance: [9, 8, 6] } });
    none({ sky: [0, 0, 0], ground: [0, 0, 0] });
    // an ordinary picture: white is as bright as it gets
    const data = new Uint8ClampedArray(64 * 32 * 4).fill(60);
    data.fill(255, 64 * 4 * 8 + 80, 64 * 4 * 8 + 88);
    expect(panoramaSun({ width: 64, height: 32, data })).toBeNull();
  });

  it('is a lamp beside the soft light, and nothing of the light is lost', () => {
    const img = decodeRadiance(hdr({ sun: SUN }));
    const world = {
      ...SceneDoc.create({ empty: true }).getWorld(),
      environment: 'IMAGE',
      environment_image: 'a',
      environment_rotation: 0.7,
      environment_strength: 2,
    } as WorldSettings;
    const lamp = environmentLighting(world, img)!;
    const soft = environmentLighting({ ...world, environment_sun: false }, img)!;
    expect(soft.sun).toBeUndefined();
    // it stands where the background shows it, turned with the picture
    const to = lamp.sun!.direction;
    const px = new Float64Array(3);
    sampleEnvironmentBackground(lamp, ...to, px);
    expect(px[0]).toBeCloseTo(1800, -2);
    expect(Math.atan2(to[1], to[0])).toBeCloseTo(40 * RAD + 0.7, 2);
    // on surfaces that face up, the sun and away from it
    for (const n of [[0, 0, 1], to, [-to[0], -to[1], 0].map((v) => v / Math.hypot(to[0], to[1]))]) {
      const E = (env: typeof lamp) => {
        const out = new Float64Array(3);
        environmentIrradiance(env, n[0], n[1], n[2], out);
        return lum(out) * Math.PI;
      };
      const facing = Math.max(0, n[0] * to[0] + n[1] * to[1] + n[2] * to[2]);
      const whole = E(lamp) + lum(lamp.sun!.irradiance) * facing;
      // (the soft map has the sun spread over neighbouring directions)
      expect(whole / E(soft)).toBeGreaterThan(0.93);
      expect(whole / E(soft)).toBeLessThan(1.07);
    }
  });
});

/** Even ground with a box on it, seen from above, under a picture; mean light of a place on the ground. */
function yard(place: Place, world: Partial<WorldSettings> = {}) {
  const doc = SceneDoc.create({ empty: true });
  const matte = doc.addMaterial({ name: 'Matte', base_color: [0.5, 0.5, 0.5, 1], roughness: 1 });
  const add = (name: string, mesh: string, location: Vec3) =>
    doc.addObject({ type: 'MESH', name, data: mesh, location, material_slots: [matte] });
  add('Ground', doc.addMesh('Ground', createPlane({ size: 40 })), [0, 0, 0]);
  add('Box', doc.addMesh('Box', createCube({ size: 1 })), [0, 0, 0.5]);
  const bytes = hdr(place);
  const img = decodeRadiance(bytes);
  const image = doc.addImage({
    name: 'Place',
    mime: 'image/vnd.radiance',
    width: img.width,
    height: img.height,
    data: bytes,
  });
  doc.updateWorld({ environment: 'IMAGE', environment_image: image, environment_rotation: 0, ...world });
  doc.updateRender({ view_transform: 'STANDARD' });
  const shot = (o: Partial<SoftwareRenderOptions> = {}) => {
    const p = renderSceneSoftware(doc, {
      width: 96,
      height: 96,
      view: { position: [0, 0, 9], target: [0, 0, 0], fovY: 60 * RAD, up: [0, 1, 0] },
      engine: 'RASTER',
      ...o,
    } as SoftwareRenderOptions);
    /** Light at a place of the ground (metres), linear, mean of 5 × 5 pixels. */
    return (x: number, y: number) => {
      const k = 48 / (9 * Math.tan(30 * RAD));
      const [i, j] = [Math.round(48 + x * k), Math.round(48 - y * k)];
      let s = 0;
      for (let b = -2; b <= 2; b++)
        for (let a = -2; a <= 2; a++) {
          const at = ((j + b) * 96 + i + a) * 4;
          s += lum([0, 1, 2].map((c) => srgbToLinear(p.data[at + c] / 255)));
        }
      return s / 25;
    };
  };
  return { doc, image, shot };
}

const FILM = { filmLight: 'standard', shadows: 'scene', msaa: true, samples: 1 } as const;
/** A dim place, so that the ground stays below white: its sun gives a little more than half of the light. */
const LOW = {
  sky: [0.1, 0.12, 0.16] as Vec3,
  ground: [0.05, 0.05, 0.04] as Vec3,
  sun: { ...SUN, elevation: 40, radiance: [360, 320, 240] as Vec3 },
};

describe('the world shows and is lit by a picture', () => {
  it('its sun throws a shadow in plain and in film pictures, alike to the path tracer', () => {
    const { doc, shot } = yard(LOW);
    // behind the box, away from the sun, and beside it
    const behind = towards(LOW.sun.azimuth + 180, 0).map((v) => v * 1.25);
    const open = towards(LOW.sun.azimuth + 90, 0).map((v) => v * 3);
    const [plain, film, path] = [
      shot({ shadows: 'scene' }),
      shot(FILM as Partial<SoftwareRenderOptions>),
      shot({ engine: 'PATHTRACER', samples: 48, denoise: true } as Partial<SoftwareRenderOptions>),
    ].map((at) => ({ open: at(open[0], open[1]), shade: at(behind[0], behind[1]) }));
    for (const p of [plain, film, path]) expect(p.shade / p.open).toBeLessThan(0.75);
    expect(plain.open / path.open).toBeCloseTo(1, 1);
    expect(film.open / path.open).toBeCloseTo(1, 1);
    expect(film.shade / path.shade).toBeCloseTo(1, 0.5);

    // left in the soft light it lights as much, without a shadow
    doc.updateWorld({ environment_sun: false });
    const soft = shot({ shadows: 'scene' });
    expect(soft(open[0], open[1]) / plain.open).toBeCloseTo(1, 1);
    expect(soft(behind[0], behind[1]) / soft(open[0], open[1])).toBeGreaterThan(0.9);
  });

  it('turns and grows brighter with the settings of the world', () => {
    const { doc, shot } = yard(LOW);
    const at = (deg: number) => towards(deg, 0).map((v) => v * 1.25) as Vec3;
    const shade = (picture: (x: number, y: number) => number, deg: number) => {
      const [x, y] = at(deg);
      return picture(x, y);
    };
    const first = shot({ shadows: 'scene' });
    const { azimuth } = LOW.sun;
    expect(shade(first, azimuth + 180)).toBeLessThan(shade(first, azimuth) * 0.75);
    doc.updateWorld({ environment_rotation: 180 * RAD });
    const second = shot({ shadows: 'scene' });
    expect(shade(second, azimuth)).toBeLessThan(shade(second, azimuth + 180) * 0.75);
    doc.updateWorld({ environment_strength: 0.5 });
    expect(shot()(3, -3) / second(3, -3)).toBeCloseTo(0.5, 1);
  });

  it('ordinary pictures light as they did, JPEG and PNG, with white as the brightest', () => {
    const doc = SceneDoc.create({ empty: true });
    const data = new Uint8ClampedArray(8 * 4 * 4).fill(255);
    for (let i = 0; i < 8 * 2; i++) data.set([188, 188, 188, 255], i * 4);
    const image = doc.addImage({
      name: 'Flat',
      mime: 'image/png',
      width: 8,
      height: 4,
      data: encodePNG({ width: 8, height: 4, data }),
    });
    const img = new TextureCache(doc).panorama(image)!;
    expect(img.encoding).toBeUndefined();
    const env = environmentLighting(
      { ...doc.getWorld(), environment: 'IMAGE', environment_image: image, environment_strength: 3 },
      img,
    )!;
    expect(env.sun).toBeUndefined();
    const px = new Float64Array(3);
    sampleEnvironmentBackground(env, 0, 0, 1, px);
    expect(px[0]).toBeCloseTo(3 * srgbToLinear(188 / 255), 6);
    sampleEnvironmentBackground(env, 0, 0, -1, px);
    expect(px[0]).toBeCloseTo(3, 6);
  });

  it('no material gets such a picture, and only a world that shows it reserves memory for it', () => {
    const { doc, image } = yard(LOW);
    const cache = new TextureCache(doc);
    expect(cache.get(image)).toBeNull();
    expect(cache.panorama(image)).toMatchObject({ encoding: 'rgbe', width: 512 });
    const lit = estimateTextureBytes(doc);
    expect(lit).toBeGreaterThanOrEqual(512 * 256 * 4);
    doc.updateWorld({ environment: 'STUDIO' });
    expect(estimateTextureBytes(doc)).toBe(lit - 512 * 256 * 4);
    // a scene of the film may show it all the same
    doc.updateFilm({
      scenes: { '1': { world: { environment: 'IMAGE', environment_image: image } } },
    } as never);
    expect(estimateTextureBytes(doc)).toBe(lit);
  });
});

describe('world.environment_set', () => {
  const b64 = (p: Place = { sun: SUN }) => base64Encode(hdr({ width: 256, ...p }));

  it('lights the world with a file and says what light it gives', () => {
    const { doc, run, reports } = setup();
    const r = run('world.environment_set', { data_base64: b64(), name: 'Quarry' });
    expect(r).toMatchObject({
      name: 'Quarry',
      width: 256,
      height: 128,
      mime: 'image/vnd.radiance',
      already_there: false,
      high_dynamic_range: true,
      environment_strength: 1,
      show_environment_background: true,
    });
    expect(doc.getWorld()).toMatchObject({ environment: 'IMAGE', environment_image: r.image });
    expect('environment_sun' in doc.getWorld()).toBe(false);
    expect(r.sun.sun_elevation).toBeCloseTo(35 * RAD, 1);
    // +Y is 0 and it counts counter-clockwise, as for the sky: 40° from +X towards +Y is −50°
    expect(r.sun.sun_rotation).toBeCloseTo(
      (310 * RAD + (doc.getWorld().environment_rotation ?? 0)) % (2 * Math.PI),
      1,
    );
    expect(r.sun.lamp).toBe(true);
    const { light } = placeOf({ width: 256, sun: SUN });
    light.forEach((v, c) => expect(r.sun.irradiance[c] / v).toBeCloseTo(1, 1));
    expect(r.light_on_ground.sun / (lum(light) * Math.sin(35 * RAD))).toBeCloseTo(1, 1);
    expect(r.light_on_ground.sky).toBeGreaterThan(1);
    expect(reports).toEqual([]);

    // the same file again is the same image, and what was set stays
    const again = run('world.environment_set', { data_base64: b64(), strength: 0.4 });
    expect(again).toMatchObject({ image: r.image, already_there: true, environment_strength: 0.4 });
    expect(run('world.environment_set', { show_background: false })).toMatchObject({
      image: r.image,
      environment_strength: 0.4,
      show_environment_background: false,
    });
  });

  it('turns the picture until its sun stands where it is wanted', () => {
    const { doc, run, fail } = setup();
    for (const to of [0, 1.2, 3.9, 6]) {
      const r = run('world.environment_set', { data_base64: b64(), sun_rotation: to });
      expect(r.sun.sun_rotation).toBeCloseTo(to, 3);
      expect(r.environment_rotation).toBeCloseTo(doc.getWorld().environment_rotation, 3);
    }
    expect(fail('world.environment_set', { data_base64: b64({}), sun_rotation: 1 }).error).toMatch(
      /no sun that stands out: turn it with rotation/,
    );
  });

  it('leaves the sun in the soft light when told so', () => {
    const { doc, run } = setup();
    const lamp = run('world.environment_set', { data_base64: b64() }).light_on_ground;
    const soft = run('world.environment_set', { sun: false });
    expect(doc.getWorld().environment_sun).toBe(false);
    expect(soft.sun.lamp).toBe(false);
    expect(soft.light_on_ground.sun).toBe(0);
    expect(soft.light_on_ground.sky / (lamp.sky + lamp.sun)).toBeCloseTo(1, 1);
    expect(run('world.environment_set', { sun: true }).light_on_ground).toEqual(lamp);
  });

  it('makes a wide picture smaller without losing light', () => {
    const { doc, run } = setup();
    const whole = run('world.environment_set', { data_base64: b64({ width: 512, sun: SUN }) });
    const less = run('world.environment_set', {
      data_base64: b64({ width: 512, sun: SUN }),
      max_width: 128,
    });
    expect(less).toMatchObject({ width: 128, height: 64, reduced_from: [512, 256] });
    expect(doc.getImage(less.image)).toMatchObject({ width: 128, height: 64 });
    expect(less.light_on_ground.sky / whole.light_on_ground.sky).toBeCloseTo(1, 1);
    expect(less.light_on_ground.sun / whole.light_on_ground.sun).toBeCloseTo(1, 1);
  });

  it('reads OpenEXR pictures too and keeps them as .hdr, with the same light', () => {
    const { doc, run, fail, reports } = setup();
    const exr = (width: number) => {
      const { height, data } = placeOf({ width, sun: SUN });
      const channels = ['R', 'G', 'B'].map((name, offset) => ({
        name,
        type: 'HALF' as const,
        data,
        stride: 3,
        offset,
      }));
      return base64Encode(encodeOpenEXR({ width, height, channels }));
    };
    const as = run('world.environment_set', { data_base64: b64(), name: 'Quarry' });
    const r = run('world.environment_set', { data_base64: exr(256), name: 'Quarry in EXR' });
    expect(r).toMatchObject({
      width: 256,
      height: 128,
      mime: 'image/vnd.radiance',
      high_dynamic_range: true,
      sun: { lamp: true },
    });
    expect(r.light_on_ground.sky / as.light_on_ground.sky).toBeCloseTo(1, 2);
    expect(r.light_on_ground.sun / as.light_on_ground.sun).toBeCloseTo(1, 2);
    expect(doc.getImage(r.image)?.mime).toBe('image/vnd.radiance');
    expect(run('world.environment_set', { data_base64: exr(256), max_width: 64 })).toMatchObject({
      width: 64,
      height: 32,
      reduced_from: [256, 128],
    });
    // brought in as an image it lights nothing yet, and no surface can show it
    const kept = run('texture.image_import', { data_base64: exr(64), name: 'Sky' });
    expect(kept).toMatchObject({ mime: 'image/vnd.radiance', high_dynamic_range: true, width: 64 });
    expect(reports.at(-1)).toMatch(/An \.exr picture is for the light of the world/);
    const cut = base64Encode(
      encodeOpenEXR({ width: 2, height: 1, channels: [{ name: 'Z', type: 'FLOAT', data: [1, 2] }] }),
    );
    expect(fail('world.environment_set', { data_base64: cut }).error).toMatch(
      /no colours \(R, G, B\), only Z/,
    );
  });

  it('takes ordinary panoramas and images of the project, and says what they cannot do', () => {
    const { run, fail, reports } = setup();
    const png = (width: number, height: number) =>
      base64Encode(encodePNG({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(180) }));
    const r = run('world.environment_set', { data_base64: png(64, 32), name: 'Room' });
    expect(r).toMatchObject({ high_dynamic_range: false, sun: null, mime: 'image/png' });
    expect(reports.join()).toMatch(/without a sun.*\.hdr/);
    reports.length = 0;
    run('world.environment_set', { data_base64: png(64, 64), name: 'Square' });
    expect(reports.join()).toMatch(/64 × 64 pixels.*twice as wide as high/);
    expect(run('world.environment_set', { image: 'Room' }).image).toBe(r.image);
    expect(fail('world.environment_set', { image: 'Room', sun_rotation: 1 }).error).toMatch(/only \.hdr/);
  });

  it('refuses in words what it cannot use', () => {
    const { doc, fail } = setup();
    const why = (p: unknown) => fail('world.environment_set', p);
    expect(why({}).error).toMatch(/has no picture yet/);
    expect(why({ image: 'Nowhere' })).toMatchObject({ code: 'NOT_FOUND' });
    expect(why({ data_base64: b64(), image: 'x' }).error).toMatch(/either data_base64 or image/);
    expect(why({ data_base64: b64(), rotation: 1, sun_rotation: 1 }).error).toMatch(/either rotation or/);
    expect(why({ data_base64: '***' }).error).toMatch(/base64/);
    const channels = [{ name: 'Y', type: 'HALF' as const, data: [1, 2] }];
    const exr = encodeOpenEXR({ width: 2, height: 1, channels });
    expect(why({ data_base64: base64Encode(exr.slice(0, 99)) }).error).toMatch(/OpenEXR file is damaged/);
    expect(why({ data_base64: base64Encode(hdr({ width: 64 }).slice(0, 90)) }).error).toMatch(/cut off/);
    // nothing of it is left behind
    expect(doc.listImages()).toEqual([]);
    expect(doc.getWorld().environment).toBe('STUDIO');
  });

  it('a scene of a film has a picture of its own, by name', () => {
    const ed = harbourFilm();
    const { doc } = ed;
    const image = ed.ok('texture.image_import', { data_base64: b64(), name: 'Harbour at noon' });
    expect(image).toMatchObject({ high_dynamic_range: true, width: 256 });
    const scene = Object.keys(doc.getFilm().scenes)[0] ?? '1';
    ed.ok('film.scene', {
      number: scene,
      world: { environment: 'IMAGE', environment_image: 'Harbour at noon', environment_sun: false },
    });
    expect(doc.getFilm().scenes[scene].world).toMatchObject({
      environment: 'IMAGE',
      environment_image: image.image,
      environment_sun: false,
    });
    expect([...worldPictures(doc)]).toEqual([image.image]);
    // the project's own picture says who does not show it
    const r = ed.ok('world.environment_set', { data_base64: b64({}), name: 'Elsewhere' });
    expect([...worldPictures(doc)].sort()).toEqual([image.image, r.image].sort());
  });

  it('surfaces, decals and boards take ordinary pictures only', () => {
    const ed = filmEditor();
    const { doc } = ed;
    const image = ed.ok('texture.image_import', { data_base64: b64(), name: 'Sky' }).image;
    ed.ok('mesh.primitive_cube_add', {});
    const cube = doc.listObjects()[0].name;
    const says = (id: string, p: unknown) => expect(ed.no(id, p)).toMatch(/world\.environment_set/);
    says('texture.assign', { image, object: cube });
    says('texture.decal', { on: cube, mark: 'IMAGE', image });
  });
});
