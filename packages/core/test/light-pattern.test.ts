import { describe, expect, it } from 'vitest';
import { createExportRenderDocument } from '../src/export/document';
import { createFCurve, insertKeyframe } from '../src/anim/fcurve';
import { extractUnit } from '../src/desk/units';
import { unusedData } from '../src/desk/units/remove';
import type { SceneDoc } from '../src/doc/scene-doc';
import { LIGHT_PATTERN_KINDS, type LightPattern, type LightPatternKind } from '../src/doc/types';
import { SceneEvaluator } from '../src/eval/evaluate';
import { shotPictureKey } from '../src/film/picture-key';
import { mediaUses } from '../src/film/media';
import { renderShotPicture } from '../src/look/picture';
import { getShots } from '../src/desk/shots';
import { renderSceneSoftware } from '../src/render';
import { LIGHT_PATTERNS, PATTERN_AT, lampPattern, letThrough, patternAt } from '../src/render/light-pattern';
import { encodePNG } from '../src/render/png';
import { LIGHT_RIGS, layRig } from '../src/sets/light/rigs';
import { setup } from './light-helpers';

/* What a light shines through: LightData.pattern, light.pattern_set (docs/film-sets.md, "Light through a pattern"). */

const DOWN = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const TILED = LIGHT_PATTERN_KINDS.filter((k) => !LIGHT_PATTERNS[k].single);

const pattern = (kind: LightPatternKind, more: Partial<LightPattern> = {}): LightPattern => ({
  kind,
  strength: 1,
  turn: 0,
  seed: 1,
  ...LIGHT_PATTERNS[kind].usual,
  ...more,
});

/** Reads the pattern of a light that shines down from the origin (a sun: on the plane z = 0). */
function reader(type: 'SUN' | 'SPOT' | 'POINT' | 'AREA', p: LightPattern) {
  const made = lampPattern({ type, pattern: p }, DOWN, () => null)!;
  const out = new Float64Array(3);
  return (x: number, y: number, z = 0, grain = 0) => {
    patternAt(made, x, y, z, grain, out);
    return [...out];
  };
}

/** Values of the first colour on a square of `reach` metres. */
function spread(read: ReturnType<typeof reader>, reach: number, n = 60, grain = 0) {
  const values: number[] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      values.push(read(((i + 0.37) / n - 0.5) * reach, ((j + 0.61) / n - 0.5) * reach, 0, grain)[0]);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const apart = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  return { mean, apart, least: Math.min(...values), most: Math.max(...values) };
}

/** An image of the project: left half red, right half see-through. */
function picture(doc: SceneDoc, name = 'Slide'): string {
  const [width, height] = [8, 4];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([255, 0, 0, x < 4 ? 255 : 0], (y * width + x) * 4);
  return doc.addImage({
    name,
    mime: 'image/png',
    width,
    height,
    data: encodePNG({ width, height, data }),
  });
}

describe('a pattern by itself', () => {
  it.each([
    ['LEAVES', 0.28, 0.48],
    ['BRANCHES', 0.7, 0.92],
    ['BLINDS', 0.53, 0.59],
    ['BARS', 0.75, 0.81],
    ['GRID', 0.66, 0.75],
    ['WATER', 0.9, 1.1],
    ['CLOUDS', 0.5, 0.85],
    ['STARS', 0.05, 0.16],
    ['SPOTS', 0.08, 0.2],
    ['WINDOW', 0.75, 0.9],
    ['GLASS', 0.2, 0.36],
  ] as const)('%s lets a share of the light through', (kind, least, most) => {
    const through = letThrough({ type: 'SPOT', pattern: pattern(kind) }, () => null)!;
    expect(through).toBeGreaterThan(least);
    expect(through).toBeLessThan(most);
    const p = spread(
      reader('SUN', pattern(kind)),
      LIGHT_PATTERNS[kind].usual.size * (LIGHT_PATTERNS[kind].single ? 1.1 : 8),
    );
    // it is light in some places and shade in others, never less than none
    expect(p.least).toBeGreaterThanOrEqual(0);
    expect(p.most).toBeGreaterThan(0.7);
    expect(p.apart).toBeGreaterThan(0.1);
    // water gathers the light in lines: more than falls on the waves
    if (kind === 'WATER') expect(p.most).toBeGreaterThan(2.5);
    else expect(p.most).toBeLessThanOrEqual(1 + 1e-6);
  });

  it('goes on without a seam, around a lamp too', () => {
    for (const kind of TILED) {
      const soft = pattern(kind, { softness: 0.4 });
      const read = reader('SUN', soft);
      // no two places side by side differ much more than others do
      const step = soft.size / 400;
      let most = 0;
      for (let k = 0; k < 12000; k++) {
        const x = (k / 400 - 15) * soft.size;
        most = Math.max(most, Math.abs(read(x + step, 0.13 * x)[0] - read(x, 0.13 * x)[0]));
      }
      expect(most, kind).toBeLessThan(0.1);
      // behind a lamp that shines to all sides the pattern meets itself, in any size
      for (const size of [soft.size, 0.6, 1.7]) {
        const all = reader('POINT', { ...soft, size });
        for (let y = -2; y < 2; y += 0.05)
          expect(Math.abs(all(-1e-7, y, 2)[0] - all(1e-7, y, 2)[0]), `${kind} ${size}`).toBeLessThan(1e-4);
      }
    }
  });

  it('is an even shade from far away, and its own size wherever it falls', () => {
    for (const kind of TILED) {
      const p = pattern(kind);
      const read = reader('SUN', p);
      const near = spread(read, p.size * 24);
      const far = spread(read, p.size * 24, 20, p.size * 40);
      expect(far.apart, kind).toBeLessThan(0.1 * near.apart + 0.02);
      expect(Math.abs(far.mean - near.mean), kind).toBeLessThan(0.08);
    }
    // a lamp: a slat of 14 cm three metres away is one of 28 cm six metres away
    const slats = pattern('BLINDS', { softness: 0 });
    const [spot, sun] = [reader('SPOT', slats), reader('SUN', slats)];
    for (const y of [0, 0.03, 0.05, 0.09, 0.14, 0.2]) {
      expect(spot(0, y, -PATTERN_AT)).toEqual(sun(0, y));
      expect(spot(0, 2 * y, -2 * PATTERN_AT)).toEqual(sun(0, y));
    }
    // and what the lamp is turned to lies between two slats
    expect(spot(0, 0, -1)[0]).toBe(1);
    expect(spot(0, 0.07, -PATTERN_AT)[0]).toBe(0);
    // nothing behind it
    expect(spot(0, 0, 1)[0]).toBe(0);
  });

  it('turns, weakens and softens', () => {
    const upright = reader('SUN', pattern('BLINDS', { softness: 0, turn: Math.PI / 2 }));
    expect([upright(0, 0.07)[0], upright(0.07, 0)[0]]).toEqual([1, 0]);
    expect(reader('SUN', pattern('BLINDS', { softness: 0, strength: 0.6 }))(0, 0.07)[0]).toBeCloseTo(0.4, 9);
    for (const kind of TILED) {
      const size = LIGHT_PATTERNS[kind].usual.size * 12;
      const [hard, soft] = [0, 1].map((softness) => spread(reader('SUN', pattern(kind, { softness })), size));
      expect(soft.apart, kind).toBeLessThan(0.75 * hard.apart);
      expect(Math.abs(soft.mean - hard.mean), kind).toBeLessThan(0.1);
    }
  });

  it('moves with the time alone, whatever was asked before', () => {
    const at = (kind: LightPatternKind, time: number, speed = 1) =>
      spread(reader('SUN', pattern(kind, { time, speed })), LIGHT_PATTERNS[kind].usual.size * 3, 12);
    for (const kind of ['LEAVES', 'BRANCHES', 'WATER', 'CLOUDS', 'STARS', 'SPOTS'] as const) {
      const read = (time: number, speed = 1) => {
        const r = reader('SUN', pattern(kind, { time, speed }));
        return Array.from({ length: 200 }, (_, i) => r(i * 0.021, i * 0.013)[0]);
      };
      const late = read(7.25);
      const early = read(1);
      expect(early, kind).not.toEqual(late);
      for (let k = 0; k < 30; k++) read(20 + k / 24);
      expect(read(7.25), kind).toEqual(late);
      expect(read(7.25, 0), kind).toEqual(read(0));
      // (what falls on the ground stays as much)
      if (kind === 'WATER') expect(Math.abs(at(kind, 3).mean - at(kind, 9).mean)).toBeLessThan(0.25);
    }
  });
});

/** The key of a picture of a shot that sees the project as it is. */
function keyOf(doc: SceneDoc, frame: number): string {
  return shotPictureKey(createExportRenderDocument(doc), { id: 'shot', camera: null }, frame, {
    width: 64,
    height: 36,
    quality: 'draft',
  }).key;
}

/** A floor under one light and a camera above it. */
function floor(type: 'SUN' | 'SPOT' | 'POINT' | 'AREA' = 'SUN') {
  const t = setup();
  t.run('mesh.primitive_plane_add', { size: 6 });
  t.run('object.light_add', { type, location: [0, 0, 3] });
  const light = t.ctx.state.activeId!;
  t.doc.updateObject(light, { name: 'Lamp', rotation_euler: [0, 0, 0] });
  t.doc.updateLight(t.doc.getObject(light)!.data!, {
    energy: type === 'SUN' ? 3 : 400,
    spot_size: 1.6,
    shadow_soft_size: 0.01,
    size: 0.02,
  });
  t.doc.updateWorld({ environment: 'NONE', color: [0, 0, 0] });
  const view = {
    position: [0, 0, 5] as const,
    target: [0, 0, 0] as const,
    fovY: 0.5,
    up: [0, 1, 0] as const,
  };
  const draw = (o: object = {}, width = 48) => {
    const p = renderSceneSoftware(t.doc, {
      width,
      height: 32,
      frame: 1,
      view: view as never,
      engine: 'RASTER',
      shadows: 'scene',
      samples: 1,
      background: [0, 0, 0],
      ...o,
    } as never);
    return Float64Array.from({ length: p.data.length / 4 }, (_, i) => p.data[i * 4] / 255);
  };
  return { ...t, light, draw };
}

describe('in the pictures', () => {
  it.each(['SUN', 'SPOT', 'POINT', 'AREA'] as const)(
    '%s: stripes where slats stand, in every renderer',
    (type) => {
      const t = floor(type);
      const free = t.draw({ filmLight: 'standard' });
      t.run('light.pattern_set', { object: 'Lamp', kind: 'BLINDS', size: 0.6, softness: 0 });
      const film = t.draw({ filmLight: 'standard' });
      const plain = t.draw();
      const traced = t.draw({ engine: 'PATHTRACER', samples: 48 });
      // (down the middle column: dark rows and lit rows by turns)
      const column = (p: Float64Array) => Array.from({ length: 32 }, (_, y) => p[y * 48 + 24]);
      const open = column(free);
      for (const [name, p] of Object.entries({ film, plain, traced })) {
        const c = column(p);
        const dark = c.map((v) => v < 0.2);
        const changes = dark.filter((d, i) => i > 0 && d !== dark[i - 1]).length;
        expect(changes, `${type} ${name}`).toBeGreaterThanOrEqual(5);
        expect(Math.max(...c), `${type} ${name}`).toBeGreaterThan(0.6 * Math.max(...open));
      }
      const a = column(film);
      const b = column(traced);
      const near = a.filter((v, i) => v < 0.2 === b[i] < 0.2).length;
      expect(near, `${type}: the same rows lie in the shade`).toBeGreaterThanOrEqual(28);
    },
  );

  it('throws a picture of the project, and nothing where it is see-through', () => {
    const t = floor('SPOT');
    const slide = picture(t.doc);
    t.run('light.pattern_set', { object: 'Lamp', kind: 'IMAGE', image: 'Slide', size: 1.4 });
    expect(t.doc.getLight(t.doc.getObject(t.light)!.data!)!.pattern).toMatchObject({
      kind: 'IMAGE',
      image: slide,
    });
    for (const engine of ['RASTER', 'PATHTRACER']) {
      const p = t.draw({
        engine,
        samples: engine === 'RASTER' ? 1 : 32,
        ...(engine === 'RASTER' && { filmLight: 'standard' }),
      });
      const at = (x: number) => p[16 * 48 + x];
      expect(at(14), engine).toBeGreaterThan(0.4);
      expect(at(34), engine).toBeLessThan(0.1);
      // around it is dark
      expect(at(1), engine).toBeLessThan(0.1);
    }
  });

  it('a pattern of no strength changes nothing at all', () => {
    const t = floor('SUN');
    const free = t.draw({ filmLight: 'standard' });
    t.run('light.pattern_set', { object: 'Lamp', kind: 'LEAVES', strength: 0 });
    expect(t.draw({ filmLight: 'standard' })).toEqual(free);
  });

  it('shows in the air a beam goes through', () => {
    const t = setup();
    t.run('mesh.primitive_plane_add', { size: 20 });
    t.run('object.light_add', { type: 'SPOT', location: [-2, 0, 2] });
    const lamp = t.doc.getObject(t.ctx.state.activeId!)!;
    // (it shines along +X, the camera looks across the beam at nothing)
    t.doc.updateObject(lamp.id, { name: 'Lamp', rotation_euler: [Math.PI / 2, 0, -Math.PI / 2] });
    t.doc.updateLight(lamp.data!, { energy: 4000, beam: 1, spot_size: 0.7, shadow_soft_size: 0.02 });
    t.doc.updateWorld({ environment: 'NONE', color: [0, 0, 0] });
    t.run('desk.shot_add', {
      name: 'One',
      frame_start: 1,
      frame_end: 20,
      solve: false,
      from_view: { position: [1, -6, 2], target: [1, 0, 2], lens_mm: 50 },
    });
    const draw = () => {
      const p = renderShotPicture(createExportRenderDocument(t.doc), getShots(t.doc)[0], 5, {
        width: 96,
        height: 54,
        quality: 'standard',
      });
      // across the beam, two thirds of the way along it
      return Array.from({ length: 54 }, (_, y) => p.data[(y * 96 + 64) * 4]);
    };
    /** How often it gets brighter on the way down, by a fifth of the brightest. */
    const rises = (c: number[]) => {
      const step = 0.2 * Math.max(...c);
      let [low, high, count] = [c[0], -Infinity, 0];
      for (const v of c)
        if (high === -Infinity) {
          low = Math.min(low, v);
          if (v > low + step) [high, count] = [v, count + 1];
        } else {
          high = Math.max(high, v);
          if (v < high - step) [low, high] = [v, -Infinity];
        }
      return count;
    };
    const whole = draw();
    t.run('light.pattern_set', { object: 'Lamp', kind: 'BLINDS', size: 0.45, softness: 0 });
    const split = draw();
    expect(Math.max(...whole)).toBeGreaterThan(20);
    // (the beam fills the column; the slats cut it into sheets)
    expect(rises(whole)).toBe(0);
    expect(rises(split)).toBeGreaterThanOrEqual(4);
  });
});

describe('in time', () => {
  it('the evaluation says how far it has moved; nothing of it is stored, and a still one has one picture', () => {
    const t = floor('SUN');
    const light = () => t.doc.getLight(t.doc.getObject(t.light)!.data!)!;
    const at = (frame: number) =>
      new SceneEvaluator(t.doc).evaluate(frame, { forRender: true }).byId.get(t.light)!;
    t.run('light.pattern_set', { object: 'Lamp', kind: 'LEAVES' });
    expect(light().pattern).not.toHaveProperty('time');
    expect(at(1).light!.pattern!.time).toBe(0);
    expect(at(49).light!.pattern!.time).toBe(48 / t.doc.getScene().fps);
    const key = (frame: number) => keyOf(t.doc, frame);
    expect(key(2)).not.toBe(key(9));
    t.run('light.pattern_set', { object: 'Lamp', speed: 0 });
    expect(at(49).light!.pattern).not.toHaveProperty('time');
    expect(key(2)).toBe(key(9));
    t.run('light.pattern_set', { object: 'Lamp', kind: 'WINDOW' });
    expect(key(2)).toBe(key(9));
  });

  it('a thrown picture counts by what it shows, not by its id', () => {
    const key = (red: number) => {
      const t = floor('SUN');
      const data = new Uint8ClampedArray(4 * 4 * 4).fill(200);
      data[0] = red;
      const file = encodePNG({ width: 4, height: 4, data });
      const image = t.doc.addImage({ name: 'Slide', mime: 'image/png', width: 4, height: 4, data: file });
      t.run('light.pattern_set', { object: 'Lamp', kind: 'IMAGE', image });
      return keyOf(t.doc, 2);
    };
    expect(key(10)).toBe(key(10));
    expect(key(10)).not.toBe(key(90));
  });

  it('its strength and size can be keyed', () => {
    const t = floor('SUN');
    t.run('light.pattern_set', { object: 'Lamp', kind: 'WATER' });
    const data = t.doc.getObject(t.light)!.data!;
    let curve = createFCurve({ target_type: 'light', target_id: data, path: 'pattern.strength', index: 0 });
    curve = insertKeyframe(insertKeyframe(curve, 1, 0, 'LINEAR'), 11, 1, 'LINEAR');
    t.doc.setFCurve(curve);
    const at = (frame: number) =>
      new SceneEvaluator(t.doc).evaluate(frame, { forRender: true }).byId.get(t.light)!.light!.pattern!;
    expect(at(1).strength).toBe(0);
    expect(at(6).strength).toBeCloseTo(0.5, 9);
    expect(at(6).kind).toBe('WATER');
    expect(at(6).time).toBeGreaterThan(0);
  });

  it('takes its keys from the operators, for a lamp and for the sun of the sky', () => {
    const t = floor('SUN');
    t.run('light.pattern_set', { object: 'Lamp', kind: 'LEAVES' });
    const keys = { frames: [1, 21], values: [0, 1], interpolation: 'LINEAR' };
    t.run('anim.keyframes_insert_many', {
      target_type: 'light',
      target: 'Lamp',
      path: 'pattern.strength',
      ...keys,
    });
    t.run('world.sky_set', { preset: 'CLEAR_DAY' });
    t.run('light.pattern_set', { sky_sun: true, kind: 'CLOUDS' });
    t.run('anim.keyframes_insert_many', { target_type: 'world', path: 'sun_pattern.strength', ...keys });
    const at = (frame: number) => {
      const ev = new SceneEvaluator(t.doc).evaluate(frame, { forRender: true });
      return [ev.byId.get(t.light)!.light!.pattern!.strength, ev.world.sun_pattern!.strength];
    };
    expect(at(1)).toEqual([0, 0]);
    expect(at(11).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0.5, 0.5]);
    // what is set at a frame is keyed there: it is what that frame shows, the other keys stay
    t.ctx.state.frame = 11;
    t.run('light.pattern_set', { object: 'Lamp', strength: 0.2, softness: 0.4 });
    t.run('light.pattern_set', { sky_sun: true, strength: 0.3 });
    expect(at(11).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0.2, 0.3]);
    expect([at(1), at(21)]).toEqual([
      [0, 0],
      [1, 1],
    ]);
    // so does a pattern written whole, for what differs in it
    const old = t.doc.getLight(t.doc.getObject(t.light)!.data!)!.pattern!;
    t.run('data.set_property', {
      kind: 'lights',
      target: 'Lamp',
      values: { pattern: { ...old, strength: 0.6 } },
    });
    expect(at(11)[0]).toBeCloseTo(0.6, 6);
    // a speed that changes would make it jump
    t.fail('anim.keyframes_insert_many', {
      target_type: 'light',
      target: 'Lamp',
      path: 'pattern.speed',
      ...keys,
    });
  });

  it('is checked when it is written as a property', () => {
    const t = floor('SUN');
    const whole = pattern('BARS');
    const set = (value: unknown, kind = 'lights', field = 'pattern') =>
      [kind, kind === 'world' ? undefined : 'Lamp', { [field]: value }] as const;
    const put = ([kind, target, values]: ReturnType<typeof set>) => ({ kind, target, values });
    t.run('data.set_property', put(set(whole)));
    expect(t.doc.getLight(t.doc.getObject(t.light)!.data!)!.pattern).toEqual(whole);
    t.run('data.set_property', put(set(whole, 'world', 'sun_pattern')));
    expect(t.doc.getWorld().sun_pattern).toEqual(whole);
    for (const bad of [
      { kind: 'BARS' },
      { ...whole, size: -1 },
      { ...whole, kind: 'SIEVE' },
      'BARS',
      { ...whole, time: 3 },
    ]) {
      t.fail('data.set_property', put(set(bad)));
      t.fail('data.set_property', put(set(bad, 'world', 'sun_pattern')));
    }
    t.run('data.set_property', put(set(null)));
    expect(t.doc.getLight(t.doc.getObject(t.light)!.data!)!.pattern).toBe(null);
  });
});

describe('light.pattern_set', () => {
  const lit = () => {
    const t = setup();
    t.run('object.light_add', { type: 'SPOT' });
    t.doc.updateObject(t.ctx.state.activeId!, { name: 'Lamp' });
    t.run('object.light_add', { type: 'AREA' });
    t.doc.updateObject(t.ctx.state.activeId!, { name: 'Panel' });
    const of = (name: string) => t.doc.listLights().find((l) => l.id === idOf(t.doc, name))!;
    return { ...t, of };
  };
  const idOf = (doc: SceneDoc, name: string) => doc.listObjects().find((o) => o.name === name)!.data!;

  it('puts a pattern before lights, changes what is said, and takes it away', () => {
    const t = lit();
    const made = t.run('light.pattern_set', { objects: ['Lamp', 'Panel'], kind: 'LEAVES' });
    expect(made.lights.map((l: { object: string }) => l.object)).toEqual(['Lamp', 'Panel']);
    expect(made.lights[0].lets_through).toBeGreaterThan(0.25);
    expect(made.lights[0].lets_through).toBeLessThan(0.5);
    expect(t.of('Panel').pattern).toEqual(pattern('LEAVES'));
    t.run('light.pattern_set', { object: 'Lamp', size: 0.5, seed: 9, strength: 0.7 });
    expect(t.of('Lamp').pattern).toEqual(pattern('LEAVES', { size: 0.5, seed: 9, strength: 0.7 }));
    // another kind has its own measures, and keeps strength and seed
    t.run('light.pattern_set', { object: 'Lamp', kind: 'BLINDS', turn: 1.5 });
    expect(t.of('Lamp').pattern).toEqual(pattern('BLINDS', { seed: 9, strength: 0.7, turn: 1.5 }));
    const gone = t.run('light.pattern_set', { object: 'Lamp', remove: true });
    expect(gone.lights[0]).toMatchObject({ object: 'Lamp', pattern: null, lets_through: 1 });
    expect(t.of('Lamp').pattern).toBeNull();
    expect(t.of('Panel').pattern).not.toBeNull();
    // the selected lights when none is named
    t.run('light.pattern_set', { kind: 'STARS' });
    expect(t.of('Panel').pattern!.kind).toBe('STARS');
  });

  it('says what is missing', () => {
    const t = lit();
    expect(t.fail('light.pattern_set', { object: 'Lamp', size: 2 })).toMatchObject({
      code: 'INVALID_PARAMS',
      error: expect.stringMatching(/Lamp has no pattern yet: pass kind, one of LEAVES/),
    });
    expect(t.fail('light.pattern_set', { object: 'Lamp', kind: 'IMAGE' }).error).toMatch(/pass image/);
    expect(t.fail('light.pattern_set', { object: 'Lamp', image: 'Nothing' }).error).toMatch(/Nothing/);
    expect(t.fail('light.pattern_set', { object: 'Lamp', sky_sun: true, kind: 'LEAVES' }).error).toMatch(
      /either object\(s\) or sky_sun/,
    );
    expect(t.fail('light.pattern_set', { object: 'Lamp', scene: '1', kind: 'LEAVES' }).error).toMatch(
      /sky_sun/,
    );
    expect(t.fail('light.pattern_set', { sky_sun: true, kind: 'LEAVES' }).error).toMatch(/no sun of its own/);
    // a file nobody can draw
    t.doc.addImage({
      name: 'Broken',
      mime: 'image/png',
      width: 4,
      height: 4,
      data: new Uint8Array([1, 2, 3]),
    });
    expect(t.fail('light.pattern_set', { object: 'Lamp', image: 'Broken' }).error).toMatch(/PNG and JPEG/);
    expect(t.of('Lamp').pattern ?? null).toBeNull();
  });

  it('the picture a light throws is in use, and goes with the light', () => {
    const t = lit();
    const image = picture(t.doc);
    const other = picture(t.doc, 'Other');
    t.run('light.pattern_set', { object: 'Lamp', image });
    expect(t.of('Lamp').pattern).toMatchObject({ kind: 'IMAGE', image });
    expect(mediaUses(t.doc).get(image)).toEqual([`light ${t.of('Lamp').name}`]);
    expect([...unusedData(t.doc, [`images:${image}`, `images:${other}`])]).toEqual([`images:${other}`]);
    const uses = t.run('texture.describe', {}).images;
    expect(uses.find((i: { id: string }) => i.id === image).used_by).toEqual([
      `${t.of('Lamp').name}: thrown by the light`,
    ]);
    t.run('light.pattern_set', { object: 'Lamp', kind: 'LEAVES' });
    expect(t.of('Lamp').pattern).not.toHaveProperty('image');
    expect(unusedData(t.doc, [`images:${image}`]).size).toBe(1);
  });
});

describe('the sun of a sky', () => {
  const SCRIPT = 'EXT. MEADOW - DAY\n\nAnna looks up.\n\nEXT. SEA FLOOR - DAY\n\nA fish.\n';
  const sunOf = (doc: SceneDoc, scene: string) => doc.getFilm().scenes[scene].world?.sun_pattern ?? null;

  it('shines through the waves over a sea floor; another place has its own sky', () => {
    const t = setup();
    t.run('film.script_set', { text: SCRIPT });
    t.run('film.script_breakdown', { apply: true });
    t.run('set.create', { kind: 'UNDERWATER', scene: '2', size: 36, cameras: false });
    expect(sunOf(t.doc, '2')).toMatchObject({ kind: 'WATER', speed: 1 });
    t.run('set.create', { kind: 'UNDERWATER', size: 36, cameras: false });
    expect(t.doc.getWorld().sun_pattern).toMatchObject({ kind: 'WATER' });
    // the floor of the deep lies in the dark
    t.run('set.create', { kind: 'UNDERWATER', variant: 'DEEP', size: 36, cameras: false });
    expect(t.doc.getWorld().sun_pattern).toBeNull();
    t.run('set.create', { kind: 'UNDERWATER', size: 36, cameras: false });
    const meadow = t.run('set.create', { kind: 'MEADOW', scene: '1', size: 36, cameras: false });
    // (the project still lies under water: the scene says that its own sun shines freely)
    expect(t.doc.getWorld().sun_pattern).not.toBeNull();
    expect(t.doc.getFilm().scenes['1'].world).toHaveProperty('sun_pattern', null);
    const scene = (n: string) => {
      const o = new SceneEvaluator(t.doc).evaluate(25, { forRender: true }).world;
      return { ...o, ...t.doc.getFilm().scenes[n].world }.sun_pattern;
    };
    expect(scene('1')).toBeNull();
    // what somebody puts there stays through other hours and other numbers of the set
    t.run('light.pattern_set', { sky_sun: true, scene: '1', kind: 'LEAVES', size: 0.5 });
    const mine = sunOf(t.doc, '1');
    expect(mine).toMatchObject({ kind: 'LEAVES', size: 0.5 });
    t.run('set.time_of_day', { target: 'scene', id: '1', time: 'STORM' });
    expect(sunOf(t.doc, '1')).toEqual(mine);
    t.run('set.time_of_day', { target: 'scene', id: '1', remove: true });
    expect(sunOf(t.doc, '1')).toEqual(mine);
    t.run('set.update', { set: meadow.collection, density: 0.3 });
    expect(sunOf(t.doc, '1')).toEqual(mine);
    t.run('light.pattern_set', { sky_sun: true, scene: '1', remove: true });
    expect(sunOf(t.doc, '1')).toBeNull();
  });

  it('lights the ground in spots, and the film renderer and the path tracer agree', () => {
    const t = setup();
    t.run('mesh.primitive_plane_add', { size: 8 });
    t.run('world.sky_set', { sun_elevation: Math.PI / 2, sun_intensity: 6 });
    t.doc.updateWorld({ environment_strength: 0.05 });
    const draw = (engine: string, samples: number) => {
      const p = renderSceneSoftware(t.doc, {
        width: 48,
        height: 48,
        frame: 1,
        view: { position: [0, 0, 5], target: [0, 0, 0], fovY: 0.5, up: [0, 1, 0] } as never,
        engine: engine as never,
        samples,
        shadows: 'scene',
        ...(engine === 'RASTER' && { filmLight: 'standard' as const }),
      });
      return Float64Array.from({ length: 48 * 48 }, (_, i) => p.data[i * 4 + 1] / 255);
    };
    const free = draw('RASTER', 1);
    t.run('light.pattern_set', { sky_sun: true, kind: 'LEAVES', size: 0.5, softness: 0 });
    const [film, traced] = [draw('RASTER', 2), draw('PATHTRACER', 48)];
    const mean = (p: Float64Array) => p.reduce((a, b) => a + b, 0) / p.length;
    expect(mean(film)).toBeLessThan(0.8 * mean(free));
    const [a, b] = [mean(film), mean(traced)];
    let [both, one, two] = [0, 0, 0];
    film.forEach((v, i) => {
      both += (v - a) * (traced[i] - b);
      one += (v - a) ** 2;
      two += (traced[i] - b) ** 2;
    });
    expect(both / Math.sqrt(one * two)).toBeGreaterThan(0.9);
  });
});

describe('a scene under another hour', () => {
  it('has the clouds of that hour, not those its set came with', () => {
    const t = setup();
    t.run('film.script_set', { text: 'EXT. MEADOW - DAY\n\nAnna looks up.\n' });
    t.run('film.script_breakdown', { apply: true });
    t.run('set.create', { kind: 'MEADOW', scene: '1', size: 36, cameras: false });
    const clouds = () => t.doc.getFilm().scenes['1'].world?.clouds;
    const day = clouds();
    expect(day?.kind).not.toBe('STORM');
    t.run('set.time_of_day', { target: 'scene', id: '1', time: 'STORM' });
    expect(clouds()?.kind).toBe('STORM');
    t.run('set.time_of_day', { target: 'scene', id: '1', remove: true });
    expect(clouds()).toEqual(day);
    // clouds somebody has asked for stay, whatever the hour
    t.run('world.clouds_set', { scene: '1', kind: 'BANKS', amount: 0.3 });
    t.run('set.time_of_day', { target: 'scene', id: '1', time: 'NIGHT' });
    expect(clouds()).toMatchObject({ kind: 'BANKS', amount: 0.3 });
  });
});

describe('light rigs', () => {
  const subject = { face: [0, 0, 1.5], stature: 1.7, facing: 0, camera: 0 } as const;
  const options = { side: 1, intensity: 1, warmth: 0, distance: 1 } as const;

  it.each(['BLINDS', 'DAPPLED', 'NIGHT_WINDOW', 'STAINED_GLASS', 'DANCE_FLOOR', 'UNDERWATER'])(
    '%s shines through its pattern, in the measure of the figure',
    (id) => {
      const lay = (stature: number) =>
        layRig(LIGHT_RIGS[id].lamps, { ...subject, stature } as never, options as never);
      const through = lay(1.7).filter((l) => l.pattern);
      expect(through).toHaveLength(1);
      expect(through[0].figure_only).toBe(false);
      const half = lay(0.85).find((l) => l.pattern)!;
      expect(half.pattern!.size).toBeCloseTo(through[0].pattern!.size / 2, 3);
      expect(half.pattern!.kind).toBe(through[0].pattern!.kind);
    },
  );

  it('writes it to the lamp, and a face between the slats is lit', () => {
    const t = setup();
    t.run('character.create', { preset: 'mira', name: 'Mira', location: [0, 0, 0] });
    const r = t.run('light_rig.add', { rig: 'BLINDS', subject: 'Mira' });
    const key = r.lamps.find((l: { key: string }) => l.key === 'key').object;
    const o = t.doc.getObject(key) ?? t.doc.listObjects().find((x) => x.name === key)!;
    expect(t.doc.getLight(o.data!)!.pattern).toMatchObject({ kind: 'BLINDS', strength: 1, turn: 0 });
    const lamp = new SceneEvaluator(t.doc).evaluate(1, { forRender: true }).byId.get(o.id)!;
    const made = lampPattern(lamp.light!, lamp.worldMatrix, () => null)!;
    const root = t.doc.getObject(o.parent!)!;
    const out = new Float64Array(3);
    const [x, y, z] = root.location;
    patternAt(made, x, y, z, 0.005, out);
    expect(out[0]).toBeGreaterThan(0.9);
  });
});

describe('a light with a picture in another project', () => {
  it('brings the picture along', () => {
    const t = setup();
    t.run('object.empty_add', {});
    const root = t.ctx.state.activeId!;
    t.run('object.light_add', { type: 'SPOT', location: [0, 0, 2] });
    const lamp = t.ctx.state.activeId!;
    t.doc.updateObject(lamp, { parent: root });
    t.run('light.pattern_set', { object: lamp, image: picture(t.doc) });
    const image = t.doc.listImages()[0].id;
    const { probe } = extractUnit(t.doc, { kind: 'prop', root }, { deskVersion: 'test' });
    expect(probe.listImages().map((i) => i.name)).toEqual(['Slide']);
    expect(probe.listLights().map((l) => l.pattern?.image)).toEqual([probe.listImages()[0].id]);
    expect(probe.getImageBytes(probe.listImages()[0].id)).toEqual(t.doc.getImageBytes(image));
  });
});
