import { beforeAll, describe, expect, it } from 'vitest';
import {
  DESIGN_PARTS,
  FrameState,
  PictureReader,
  SOUND_ROOMS,
  SceneDoc,
  bedOf,
  createFilmMixer,
  defaultRigidBody,
  distanceDb,
  distanceLowpass,
  filmSample,
  filmTimeline,
  findSoundGenerator,
  footfalls,
  impactsOf,
  pictureCues,
  LoudnessMeter,
  renderRecipe,
  saidSounds,
  setShots,
  writeWav,
  type DesignPart,
  type FeetInput,
  type Place,
  type StripData,
  type Vec3,
} from '../src';
import { checkSoundParams } from '../src/audio/placing';
import { workSound } from '../src/audio/picture/touches';
import { undoManager } from './film-script-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/* Sound to picture: what is heard is what is seen, where and when it is seen. */

// ------------------------------------------------------------------------------------ feet

/** A body that walks along x: each foot stands half the time and swings in an arc the other half. */
function walker(o: { fps?: number; stride?: number; period?: number; frames?: number }): FeetInput {
  const { fps = 24, stride = 0.7, period = 1, frames = 73 } = o;
  const speed = (2 * stride) / period;
  const foot = (phase: number) =>
    Array.from({ length: frames }, (_, i) => {
      const t = i / fps / period + phase;
      const n = Math.floor(t);
      const u = t - n;
      // stands for the first half of its cycle
      const s = u < 0.5 ? 0 : (u - 0.5) * 2;
      const x = (n - phase) * 2 * stride + s * 2 * stride;
      const z = 0.12 * Math.sin(Math.PI * s);
      return [
        [x - 0.1, phase, z],
        [x + 0.12, phase, z],
      ] as [number, number, number][];
    });
  return {
    from: 1,
    fps,
    size: 1,
    feet: [foot(0), foot(0.5)],
    body: Array.from({ length: frames }, (_, i) => [(i / fps) * speed, 0, 0.9] as [number, number, number]),
  };
}

describe('footfalls', () => {
  it('are found on the frame at which a foot comes down, left and right in turn', () => {
    const steps = footfalls(walker({}));
    // the first foot lands at 1 s and 2 s …, the second at 0.5 s, 1.5 s, 2.5 s
    const due = [0.5, 1, 1.5, 2, 2.5, 3].map((s) => 1 + s * 24);
    const found = steps.map((s) => s.frame);
    expect(steps.length).toBeGreaterThanOrEqual(5);
    for (const f of found) expect(Math.min(...due.map((d) => Math.abs(d - f)))).toBeLessThan(1);
    steps.slice(1).forEach((s, i) => expect(s.foot).not.toBe(steps[i].foot));
    expect(new Set(steps.map((s) => s.gait))).toEqual(new Set(['WALK']));
  });

  it('are the same moments at every frame rate', () => {
    for (const fps of [12, 24, 25, 30, 60]) {
      const steps = footfalls(walker({ fps, frames: 3 * fps + 1 }));
      for (const s of steps) {
        const at = (s.frame - 1) / fps;
        expect(Math.abs(at * 2 - Math.round(at * 2)) / 2, `${fps} fps, ${at} s`).toBeLessThan(0.05);
      }
    }
  });

  it('are not heard of somebody who stands, trembles, or glides', () => {
    const still = walker({ stride: 0, period: 1 });
    const hold = { ...still, feet: still.feet.map((f) => f.map(() => f[0])) };
    expect(footfalls(hold)).toEqual([]);
    const tremble = {
      ...hold,
      feet: hold.feet.map((f) => f.map((s, i) => s.map(([x, y, z]) => [x, y, z + 0.004 * (i % 2)] as const))),
    };
    expect(footfalls(tremble)).toEqual([]);
    const glide = {
      ...hold,
      feet: hold.feet.map((f) => f.map((s, i) => s.map(([x, y, z]) => [x + i * 0.08, y, z] as const))),
    };
    expect(footfalls(glide)).toEqual([]);
  });
});

describe('impacts', () => {
  const fps = 24;
  /** A ball that falls from 3 m, bounces, and lies still. */
  const ball = (): Vec3[] => {
    const out: Vec3[] = [];
    let [z, v] = [3, 0];
    for (let i = 0; i < 96; i++) {
      out.push([0, 0, z]);
      for (let k = 0; k < 100; k++) {
        v -= 9.81 / (fps * 100);
        z += v / (fps * 100);
        if (z < 0) [z, v] = [0, Math.abs(v) < 0.5 ? 0 : -0.5 * v];
      }
    }
    return out;
  };

  it('are where a thing is thrown back, each weaker than the one before', () => {
    const hits = impactsOf(ball(), 1, fps);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    // √(2·3/9.81) s after it was let go
    expect(Math.abs((hits[0].frame - 1) / fps - Math.sqrt(6 / 9.81))).toBeLessThan(2 / fps);
    hits.slice(1).forEach((h, i) => expect(h.jolt).toBeLessThan(hits[i].jolt));
  });

  it('are not heard of what moves evenly, is set elsewhere, or slows down', () => {
    const path = (at: (i: number) => number) => Array.from({ length: 48 }, (_, i): Vec3 => [at(i), 0, 0]);
    expect(
      impactsOf(
        path((i) => i * 0.1),
        1,
        fps,
      ),
    ).toEqual([]);
    expect(
      impactsOf(
        path((i) => (i < 20 ? 0 : 50)),
        1,
        fps,
      ),
    ).toEqual([]);
    expect(
      impactsOf(
        path((i) => 4 * Math.sin((Math.min(i, 40) / 40) * (Math.PI / 2))),
        1,
        fps,
      ),
    ).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------ tables

describe('what things sound like', () => {
  const PLACES = (
    [
      ['COAST', 'LIGHTHOUSE_ISLAND HARBOUR BEACH'],
      ['CITY_STREET', 'DOWNTOWN NEON SIDE_STREET'],
      ['VILLAGE_STREET', ''],
      ['FOREST', 'BIRCH AUTUMN JUNGLE'],
      ['MEADOW', 'WINDMILL'],
      ['MOUNTAIN_VALLEY', ''],
      ['SNOWFIELD', ''],
      ['DESERT', 'OASIS'],
      ['CAVE', 'MINE'],
      ['CASTLE', 'RUIN GREAT_HALL'],
      ['STAGE', ''],
      ['UNDERWATER', ''],
      ['SPACE', 'RED_PLANET BRIDGE LABORATORY'],
      ['INTERIOR', 'LIVING_ROOM KITCHEN BEDROOM CLASSROOM SHOP ATTIC LAMP_ROOM WORKSHOP HALL'],
    ] as const
  ).flatMap(([kind, all]) => all.split(' ').map((variant) => [kind, variant] as const));

  it('every place has a bed of its own at every hour and in every weather, of sounds that can be made', () => {
    const calm = { rain: 0, wind: 0, snow: 0, thunder: false };
    const weathers = [calm, { ...calm, rain: 0.9, wind: 0.9, thunder: true }, { ...calm, snow: 0.8 }];
    for (const [kind, variant] of PLACES)
      for (const inside of [false, true])
        for (const night of [false, true])
          for (const weather of weathers) {
            const p: Place = {
              kind,
              variant,
              inside,
              night,
              dawn: false,
              words: '',
              waves: 0.4,
              beam: true,
              season: 'SUMMER',
              weather,
              outside: null,
            };
            const bed = bedOf(p);
            const label = `${kind} ${variant} ${inside ? 'in' : 'out'} ${night ? 'night' : 'day'}`;
            expect(bed.layers.length, label).toBeGreaterThan(0);
            for (const s of [...bed.layers.map((l) => l.source), ...bed.spots.flatMap((x) => x.sources)])
              expect(() => checkSoundParams(findSoundGenerator(s.generator)!, s.params), label).not.toThrow();
            if (bed.room) expect(SOUND_ROOMS).toContain(bed.room.type);
          }
  });

  it.each([
    ['A knock at the door.', 'knocking', { knocks: 3 }],
    ['Tom knocks twice.', 'knocking', { knocks: 2 }],
    ['The door slams behind him.', 'door', { action: 'SLAM' }],
    ['The old gate creaks open.', 'door', { action: 'OPEN', kind: 'GATE' }],
    ['Far off, a boat horn. Long and low.', 'horn', { kind: 'SHIP' }],
    ['The telephone rings.', 'telephone', { kind: 'OLD' }],
    ['An owl hoots.', 'owl', {}],
    ['THUNDER rolls.', 'thunder', {}],
    ['The dog barks three times.', 'dog', { times: 3 }],
    ['She throws a stone and breaks the window.', 'glass breaks', { kind: 'WINDOW' }],
    ['The crowd cheers.', 'crowd', { kind: 'CHEER' }],
    ['The witch turns him into a frog.', 'magic', { kind: 'TRANSFORM' }],
  ])('%s is heard as %s', (text, what, params) => {
    const hit = saidSounds(text).find((x) => x.what === what)!;
    expect(hit, text).toBeDefined();
    expect(hit.source.params).toMatchObject(params);
    expect(() =>
      checkSoundParams(findSoundGenerator(hit.source.generator)!, hit.source.params),
    ).not.toThrow();
  });

  it.each([
    'She knocks over the vase of flowers with her eyes.',
    'He turns into the street.',
    'The room is silent.',
    'She opens her hands.',
    'He goes out over the sea of grass.',
    'The boy looks at the lamp.',
  ])('%s makes no sound of its own', (text) => {
    expect(saidSounds(text)).toEqual([]);
  });

  it('far away is quieter and duller, near is as it was made', () => {
    expect(distanceDb(1)).toBeCloseTo(0, 5);
    for (const [a, b] of [
      [2, 6],
      [6, 20],
      [20, 80],
    ]) {
      expect(distanceDb(b)).toBeLessThan(distanceDb(a));
      // 0: nothing is taken away
      expect(distanceLowpass(b)).toBeLessThanOrEqual(distanceLowpass(a) || Infinity);
    }
    expect(saidSounds('Somewhere far off a dog barks.')[0].far).toBe(true);
  });
});

// ------------------------------------------------------------------------------------ sync

describe('sync', () => {
  it.each([23.976, 24, 25, 29.97, 30])(
    'a click on a frame is on that sample of the mix at %s fps',
    async (fps) => {
      const doc = SceneDoc.create();
      doc.updateScene({ fps });
      setShots(doc, [
        { id: 'shot000000000000', name: 'One', frame_start: 1, frame_end: 200 },
        { id: 'shot000000000001', name: 'Two', frame_start: 201, frame_end: 400 },
      ]);
      const x = new Float32Array(480);
      x[0] = 0.5;
      const sound = doc.addSound(
        { name: 'Click', source: 'FILE', mime: 'audio/wav', duration: 0.01, sample_rate: 48000, channels: 1 },
        writeWav({ rate: 48000, channels: [x] }, 'F32'),
      );
      const frames = [0, 1, 7, 100, 199, 200, 333, 399];
      for (const f of frames)
        doc.addStrip({ type: 'SOUND', sound, shot: null, frame_start: f, channel: f % 2, bus: 'MUSIC' });
      const m = createFilmMixer(doc);
      await m.prepare({ measure: false });
      const rate =
        Math.abs(fps - 23.976) < 1e-6 ? 24000 / 1001 : Math.abs(fps - 29.97) < 1e-6 ? 30000 / 1001 : fps;
      for (const f of frames) {
        const at = filmSample(f, m.film.fps);
        expect(Math.abs(at - (f * 48000) / rate)).toBeLessThanOrEqual(1);
        const block = m.stemBlock('MUSIC', at - 4, 9)[0];
        expect([...block].findIndex((v) => Math.abs(v) > 0.1)).toBe(4);
      }
    },
  );

  it('a step or a hit made for a frame has its main moment there', () => {
    for (const [generator, params] of [
      ['sfx.impact', { material: 'WOOD' }],
      ['sfx.knock', { knocks: 1 }],
    ] as const) {
      const s = renderRecipe({ generator, params, seed: 3 });
      let [top, at] = [0, 0];
      const step = 96;
      for (let i = 0; i + step < s.channels[0].length; i += step) {
        let e = 0;
        for (let k = i; k < i + step; k++) e += s.channels[0][k] ** 2;
        if (e > top) [top, at] = [e, i / s.rate];
      }
      expect(Math.abs(at - s.accent), generator).toBeLessThan(0.02);
    }
  });
});

// ------------------------------------------------------------------------------------ a film

const TEXT =
  'INT. KITCHEN - NIGHT\n\nANNA and BEN stand in the kitchen. Rain on the window. A BALL lies on the table.\n\n' +
  'Anna walks to Ben.\n\nSomeone knocks at the door.\n\nANNA\nWho is there?\n\n' +
  'EXT. YARD - DAY\n\nBen runs to the gate. A dog barks.\n';

interface Designed {
  strips: number;
  replaced: number;
  steps: number;
  kept: { name: string; strip: string | null; why: string }[];
  warnings: string[];
  scenes: { scene: string; room: unknown; bed: string[]; made: Record<string, number> }[];
}

describe('sound.design', () => {
  let y: Yard;
  let first: Designed;
  const design = (o: object = {}, op = 'sound.design') => y.ok(op, o) as unknown as Designed;
  const own = () => y.doc.getFilm().sound_design!.strips;
  const byKey = (re: RegExp) => own().filter((d) => re.test(d.key));
  const heard = (): unknown[] =>
    y.doc
      .listStrips()
      .map(({ id: _i, channel: _c, name: _n, sound, ...s }) => ({
        ...s,
        sound: y.doc.getSound(sound!)?.recipe,
      }))
      .map((s) => JSON.stringify(s))
      .sort();

  beforeAll(() => {
    y = yardFilm(TEXT, ['1', '2']);
    y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
    y.box('Ball', [1.5, -1, 0.12], [0.24, 0.24, 0.24]);
    y.mark('Gate', [6, 3.8, 0]);
    y.actor('Anna');
    y.actor('Ben');
    y.ok('film.shots_from_script', {});
    y.ok('film.perform', {});
    first = design();
  }, 120_000);

  it('gives every scene a bed, a room, and what happens in it', () => {
    expect(first.strips).toBe(y.doc.listStrips().length);
    expect(first.scenes.map((s) => s.scene)).toEqual(['1', '2']);
    for (const s of first.scenes) expect(s.made.PLACES, s.scene).toBeGreaterThan(0);
    expect(first.scenes[0].bed.join(' ')).toMatch(/rain/);
    expect(first.scenes[1].bed.join(' ')).not.toMatch(/rain/);
    expect(first.scenes[0].room).toMatchObject({ type: expect.stringMatching(/ROOM/) });
    expect(first.steps).toBeGreaterThan(4);
    expect(byKey(/^script:1:.*knocking/)).toHaveLength(1);
    expect(byKey(/^script:2:.*dog/)).toHaveLength(1);
    // nothing goes on after the film or begins before it
    const { length } = filmTimeline(y.doc);
    for (const s of y.doc.listStrips()) if (!s.shot) expect(s.frame_start).toBeLessThan(length);
  });

  it('has the steps where the feet come down in the picture', () => {
    const r = new PictureReader(y.doc);
    const { cues } = pictureCues(r, { parts: new Set(['STEPS']), replace: false, rooms: false });
    let looked = 0;
    for (const c of cues) {
      const shot = r.film.shots.find((s) => s.shot.id === c.shot)!;
      const actor = c.key.split(':')[2];
      const steps = c.source.params.steps as { at: number; foot: number }[];
      for (const s of steps) {
        const f = Math.round(shot.shot.frame_start + (c.at + s.at * r.fps) * shot.speed);
        const [a, b] = [f, f + 2].map((x) =>
          ['foot.L', 'foot.R'].map((bone) => new FrameState(y.doc, x).boneMatrix(actor, bone)!.matrix),
        );
        // that foot stands: it does not go anywhere in the frames after
        const moved = [0, 1].map((k) => Math.hypot(a[k][12] - b[k][12], a[k][13] - b[k][13]));
        expect(Math.min(...moved), `${c.name} at ${f}`).toBeLessThan(0.06);
        looked++;
      }
    }
    expect(looked).toBe(first.steps);
  });

  it('is the same when it is made again, and is undone in one step', () => {
    const before = heard();
    const again = design();
    expect(again).toMatchObject({ strips: first.strips, replaced: first.strips, kept: [] });
    expect(heard()).toEqual(before);
    const undo = undoManager(y.doc);
    y.ok('sound.ambience', { scene: '2', place: 'harbour' });
    expect(heard()).not.toEqual(before);
    undo.undo();
    expect(heard()).toEqual(before);
    expect(y.doc.getFilm().sound_design?.places).toBeUndefined();
  });

  it('leaves alone what was changed or removed by hand, until it is asked not to', () => {
    const [knock] = byKey(/knocking/);
    const [dog] = byKey(/dog/);
    y.ok('film.strip_update', { strip: knock.strip, gain_db: -3.5 });
    y.ok('film.strip_remove', { strip: dog.strip });
    y.ok('sound.place', { generator: 'sfx.bell', frame: 4 });
    const r = design();
    expect(r.kept.map((k) => k.why).sort()).toEqual(['changed by hand', 'removed by hand']);
    expect(r.warnings[0]).toMatch(/"again": true/);
    expect(y.doc.getStrip(knock.strip)?.gain_db).toBe(-3.5);
    expect(y.doc.listStrips().some((s) => /dog/.test(s.name))).toBe(false);
    const all = design({ again: true });
    expect(all.kept).toEqual([]);
    expect(y.doc.getStrip(knock.strip)).toBeNull();
    expect(y.doc.listStrips().filter((s) => /^dog/.test(s.name))).toHaveLength(1);
    // what it did not make is never touched
    const bell = y.doc.listStrips().find((s) => y.doc.getSound(s.sound!)?.recipe?.generator === 'sfx.bell');
    expect(bell).toBeDefined();
    y.ok('film.strip_remove', { strip: bell!.id });
  });

  it('makes only the parts and scenes asked for, and keeps levels', () => {
    const before = own().length;
    const steps = byKey(/^steps/).length;
    const r = design({ scene: 2, parts: ['STEPS'], levels: { STEPS: -4 } });
    expect(r.strips).toBeLessThanOrEqual(steps);
    expect(own()).toHaveLength(before);
    const two = byKey(/^steps/)
      .map((d) => y.doc.getStrip(d.strip)!)
      .filter((s) => filmTimeline(y.doc).shots.find((x) => x.shot.id === s.shot)?.film.scene === '2');
    expect(two.length).toBeGreaterThan(0);
    const was = two.map((s) => s.gain_db);
    design({ scene: 2, parts: ['STEPS'], levels: { STEPS: 0 } });
    const now = byKey(/^steps/)
      .map((d) => y.doc.getStrip(d.strip)!)
      .filter((s) => two.some((x) => x.shot === s.shot && x.name === s.name))
      .map((s) => s.gain_db);
    expect(Math.max(...now) - Math.max(...was)).toBeCloseTo(4, 5);
  });

  it('puts other ground and shoes under somebody, and remembers them', () => {
    const grounds = () =>
      byKey(/^steps/).map((d) => {
        const p = y.doc.getSound(y.doc.getStrip(d.strip)!.sound!)!.recipe!.params as Record<string, string>;
        return `${d.key.split(':')[2] === y.id('Ben') ? 'Ben' : 'Anna'} ${p.surface} ${p.shoe}`;
      });
    design({ who: 'Ben', surface: 'SNOW', shoes: 'BOOT' }, 'sound.foley');
    expect(grounds().filter((g) => g.startsWith('Ben'))).toSatisfy(
      (l: string[]) => l.length > 0 && l.every((g) => g === 'Ben SNOW BOOT'),
    );
    expect(grounds().some((g) => g.startsWith('Anna') && g.includes('SNOW'))).toBe(false);
    design();
    expect(grounds()).toContain('Ben SNOW BOOT');
    design({ surface: null, shoes: null }, 'sound.foley');
    expect(grounds().join()).not.toContain('SNOW');
    expect(y.doc.getFilm().sound_design!.people).toEqual([]);
  });

  it('lays another place under a scene, heard before its picture', () => {
    const r = design({ scene: '2', place: 'forest', night: true, lead: 1.5 }, 'sound.ambience');
    expect(r.scenes[0].bed.join(' ')).toMatch(/forest at night/);
    const film = filmTimeline(y.doc);
    const begins = film.shots.find((s) => s.film.scene === '2')!;
    const strip = y.doc.getStrip(byKey(/^place:2:/)[0].strip)!;
    expect(strip.shot).toBe(begins.shot.id);
    expect(strip.frame_start).toBeCloseTo(-1.5 * film.fps, 3);
    const all = design();
    expect(all.scenes[1].bed.join(' ')).toMatch(/forest at night/);
    const back = design({ scene: '2', reset: true }, 'sound.ambience');
    expect(back.scenes[0].bed.join(' ')).not.toMatch(/forest/);
  });

  it('refuses with a sentence that helps', () => {
    expect(y.no('sound.design', { scene: '9' })).toMatch(/there are 1, 2/);
    expect(y.no('sound.foley', { who: 'Zoe' })).toMatch(/Anna, Ben/);
    expect(y.no('sound.space', { strip: 'nothing' })).toMatch(/film.edit_list/);
    expect(y.no('sound.space', { room: 'CAVE' })).toMatch(/strips or scenes/);
    const empty = yardFilm(TEXT, ['1']);
    expect(empty.no('sound.design', {})).toMatch(/no shots/);
  });

  it('sets rooms and has a strip follow an object through the cuts', () => {
    const bell = (): string => {
      y.ok('sound.generate', { generator: 'sfx.bell' });
      return y.doc.listSounds().find((s) => s.recipe?.generator === 'sfx.bell')!.id;
    };
    const id = y.doc.addStrip({
      type: 'SOUND',
      name: 'Bees',
      sound: bell(),
      loop: true,
      frame_start: 0,
      frame_length: filmTimeline(y.doc).length,
      channel: 30,
    });
    y.ok('sound.space', { strip: 'Bees', follow: 'Ball', room: 'CAVE', amount: 0.8 });
    const s: StripData = y.doc.getStrip(id)!;
    expect(s.room).toEqual({ type: 'CAVE', amount: 0.8 });
    expect(s.envelope.length).toBeGreaterThan(1);
    y.ok('sound.space', { strip: 'Bees', follow: null, room: 'SCENE' });
    expect(y.doc.getStrip(id)).toMatchObject({ envelope: [], pan: 0 });
    expect(y.doc.getStrip(id)!.room).toBeUndefined();
    y.ok('sound.space', { scene: 1, room: 'HALL' });
    design();
    // a room chosen by hand stays
    expect(y.doc.getFilm().scenes['1'].room).toMatchObject({ type: 'HALL' });
    y.ok('film.strip_remove', { strip: id });
  });

  it('is mixed the same from any place on', { timeout: 60_000 }, async () => {
    const m = createFilmMixer(y.doc);
    await m.prepare({ measure: false });
    const whole = m.stemBlock('EFFECTS', 0, 96_000);
    const other = createFilmMixer(y.doc);
    await other.prepare({ measure: false });
    const late = other.stemBlock('EFFECTS', 61_111, 5000);
    for (const side of [0, 1]) expect([...late[side]]).toEqual([...whole[side].slice(61_111, 66_111)]);
  });
});

describe('sound.mix_settings', () => {
  it('changes what is given, and tells the rest', () => {
    const y = yardFilm(TEXT, ['1']);
    const before = y.doc.getFilm().mix;
    expect(y.ok('sound.mix_settings', {})).toEqual({ ...before });
    y.ok('sound.mix_settings', { loudness: -23, music: -4, mute: ['AMBIENCE'], ducking: 12 });
    expect(y.doc.getFilm().mix).toEqual({
      ...before,
      loudness: -23,
      duck_db: 12,
      mute: ['AMBIENCE'],
      gain_db: { ...before.gain_db, MUSIC: -4 },
    });
  });
});

it('knows its parts', () => {
  expect(DESIGN_PARTS).toHaveLength(7);
});

describe('strips with a way from side to side', () => {
  it('keep it when they are cut, and lose it when they get one place', () => {
    const y = yardFilm(TEXT, ['1']);
    y.ok('film.shots_from_script', { scene: '1', cameras: 'NONE' });
    y.ok('sound.place', { generator: 'ambience.wind', frame: 0, length: 100 });
    const [s] = y.doc.listStrips();
    y.doc.updateStrip(s.id, {
      pan_curve: [
        [0, -1],
        [100, 1],
      ],
    });
    y.ok('film.strip_split', { strip: s.name, frame: 50 });
    const [a, b] = y.doc.listStrips().sort((p, q) => p.frame_start - q.frame_start);
    expect(a.pan_curve![0]).toEqual([0, -1]);
    expect(b.pan_curve![0]).toEqual([0, 0]);
    expect(b.pan_curve!.at(-1)).toEqual([50, 1]);
    y.ok('film.strip_update', { strip: b.name, pan: 0.5 });
    expect(y.doc.getStrip(b.id)).toMatchObject({ pan: 0.5 });
    expect(y.doc.getStrip(b.id)!.pan_curve).toBeUndefined();
  });
});

describe('steps and moves in time', () => {
  it('sound at their times, harder when they are harder, and are the same every time', () => {
    const steps = [0, 0.5, 1.25].map((at, i) => ({
      at,
      gait: 'WALK',
      force: [0.2, 0.9, 0.2][i],
      foot: i % 2,
    }));
    const recipe = {
      generator: 'sfx.steps_in_time',
      params: { surface: 'STONE', shoe: 'BOOT', steps },
      seed: 5,
    };
    const s = renderRecipe(recipe);
    expect(renderRecipe(recipe).channels[0]).toEqual(s.channels[0]);
    const loud = (from: number, to: number) => {
      let e = 0;
      for (let i = Math.round(from * s.rate); i < to * s.rate; i++) e += (s.channels[0][i] ?? 0) ** 2;
      return e;
    };
    expect(loud(0.5, 0.75)).toBeGreaterThan(2 * loud(0, 0.25));
    expect(loud(1.25, 1.5)).toBeGreaterThan(20 * loud(1, 1.24));
    const moves = renderRecipe({
      generator: 'sfx.moves_in_time',
      params: {
        fabric: 'JACKET',
        moves: [
          { at: 0, seconds: 0.4, energy: 0.8 },
          { at: 2, seconds: 0.4, energy: 0.8 },
        ],
      },
      seed: 5,
    });
    expect(moves.channels[0].length / moves.rate).toBeGreaterThan(2.3);
  });
});

describe('things and effects in the picture', () => {
  it('are heard where the physics lets them fall, and as long as they burn', { timeout: 60_000 }, () => {
    const y = yardFilm('EXT. YARD - NIGHT\n\nA BALL falls. A fire burns.\n', ['1']);
    y.box('Metal Ball', [0, 0, 3], [0.3, 0.3, 0.3]);
    y.doc.updateObject(y.id('Metal Ball'), { rigid_body: defaultRigidBody('ACTIVE') });
    y.doc.updateObject(y.id('Ground'), { rigid_body: defaultRigidBody('PASSIVE') });
    y.ok('film.shots_from_script', {});
    y.ok('fx.add', { preset: 'campfire', location: [2, 2, 0] });
    const r = new PictureReader(y.doc);
    const { cues } = pictureCues(r, { parts: new Set(['IMPACTS', 'EFFECTS']), replace: false, rooms: false });
    const [hit] = cues.filter((c) => c.part === 'IMPACTS');
    expect(hit.source).toMatchObject({ generator: 'sfx.impact', params: { material: 'METAL' } });
    // 2.85 m take 0.76 s
    expect(Math.abs(hit.at / r.fps - Math.sqrt((2 * 2.85) / 9.81))).toBeLessThan(0.1);
    const fire = cues.filter((c) => c.source.generator === 'sfx.fire');
    expect(fire).toHaveLength(1);
    expect(fire[0].length).toBeCloseTo(r.film.shots.at(-1)!.start + r.film.shots.at(-1)!.length, 0);
  });

  const heard = (y: ReturnType<typeof yardFilm>, parts: DesignPart[] = ['EFFECTS', 'SCRIPT']) => {
    const r = new PictureReader(y.doc);
    return { r, cues: pictureCues(r, { parts: new Set(parts), replace: false, rooms: false }).cues };
  };

  it('thunder after a flash, the later and the duller the farther away it strikes, and once', () => {
    const y = yardFilm('EXT. YARD - NIGHT\n\nLightning strikes the old tree.\n', ['1']);
    y.ok('film.shots_from_script', {});
    const [shot] = filmTimeline(y.doc).shots;
    const frame = shot.shot.frame_start + 10;
    y.ok('film.camera', { shot: shot.shot.name, at: [0, -8, 1.6], look: [0, 0, 1.5] });
    y.ok('fx.bolt', { name: 'Near', from: [4, 6, 40], to: [3, 5, 0], frame });
    y.ok('fx.bolt', { name: 'Far', from: [0, 1100, 300], to: [0, 1000, 0], frame });
    // a second arm of the near strike does not make a second clap
    y.ok('fx.bolt', { name: 'Near Arm', from: [-9, 6, 40], to: [3, 5, 0], frame });
    const { r, cues } = heard(y);
    const thunder = cues.filter((c) => c.source.generator === 'sfx.thunder');
    // the word in the script is not heard a third time
    expect(thunder.map((c) => c.part)).toEqual(['EFFECTS', 'EFFECTS']);
    const [near, far] = thunder.sort((a, b) => a.at - b.at);
    expect(near.at / r.fps - 10 / r.fps).toBeLessThan(0.15);
    expect(far.at / r.fps - 10 / r.fps).toBeGreaterThan(2.7);
    expect(far.at / r.fps - 10 / r.fps).toBeLessThan(3.3);
    expect(near.source.params.distance).toBeLessThan(0.1);
    expect(far.source.params.distance).toBeGreaterThan(0.6);
    // what strikes right here is turned down, or the limiter presses the whole film down with it
    expect(near.gain).toBeLessThan(-4);
    expect(far.gain).toBeGreaterThan(-2.5);
    expect(cues.filter((c) => c.accent)).toHaveLength(2);
    // without a bolt the word is what is heard
    y.ok('fx.remove', { effects: ['Near', 'Near Arm', 'Far'] });
    expect(heard(y).cues.map((c) => [c.part, c.source.generator])).toEqual([['SCRIPT', 'sfx.thunder']]);
  });

  it('what crackles and shines for as long as it does', () => {
    const y = yardFilm('EXT. YARD - NIGHT\n\nNobody is here.\n', ['1']);
    y.ok('film.shots_from_script', {});
    const [shot] = filmTimeline(y.doc).shots;
    const frame = shot.shot.frame_start + 6;
    y.ok('fx.bolt', { kind: 'ARC', name: 'Arc', from: [0, 0, 1], to: [1, 0, 1], frame, length: 24 });
    y.ok('fx.bolt', { kind: 'BEAM', name: 'Ray', from: [0, 0, 1], to: [1, 0, 1], frame, length: null });
    const { r, cues } = heard(y);
    const of = (name: string) => cues.find((c) => c.name === name)!;
    expect(of('Arc').source).toMatchObject({ generator: 'sfx.laser', params: { kind: 'ZAP', seconds: 1 } });
    expect(of('Arc').loop).toBe(false);
    expect(of('Ray').source.params.kind).toBe('BEAM');
    expect(of('Ray').loop).toBe(true);
    expect(of('Ray').length).toBeCloseTo(r.film.length - of('Ray').at, 0);
  });

  it(
    'a pane that breaks, a wall that falls into its stones, and what burns away',
    { timeout: 60_000 },
    () => {
      const y = yardFilm('EXT. YARD - NIGHT\n\nNobody is here.\n', ['1']);
      y.box('Pane', [0, 0, 1.5], [1, 0.02, 1]);
      y.box('Wall', [3, 0, 1], [2, 0.3, 2]);
      y.box('Letter', [-2, 0, 1], [0.3, 0.02, 0.4]);
      y.ok('film.shots_from_script', {});
      const [shot] = filmTimeline(y.doc).shots;
      const frame = shot.shot.frame_start + 12;
      y.ok('fx.shatter', { object: 'Pane', kind: 'GLASS', frame, pieces: 12, dust: 0 });
      y.ok('fx.shatter', {
        object: 'Wall',
        kind: 'STONE',
        way: 'CRUMBLE',
        seconds: 2,
        frame,
        pieces: 8,
        dust: 0,
      });
      y.ok('fx.dissolve', { object: 'Letter', frame, length: 24, look: 'BURN', sparks: 0 });
      const { cues } = heard(y);
      expect(cues.map((c) => [c.name, c.source.generator]).sort()).toEqual([
        ['Letter burns away', 'sfx.fire'],
        ['Pane breaks', 'sfx.glass_break'],
        ['Wall falls to pieces', 'sfx.debris'],
      ]);
      for (const c of cues) expect(c.at).toBeCloseTo(12, 0);
      const stones = cues.find((c) => c.source.generator === 'sfx.debris')!.source.params;
      expect(stones).toMatchObject({ material: 'STONE' });
      expect(Number(stones.seconds)).toBeGreaterThan(2.3);
      // each can be made into a strip
      y.ok('sound.design', { parts: ['EFFECTS'] });
      expect(y.doc.listStrips().filter((s) => s.type === 'SOUND')).toHaveLength(3);
    },
  );

  it('a crowd that talks, cheers at its time and claps, and a flock on its way', { timeout: 60_000 }, () => {
    const y = yardFilm('EXT. YARD - DAY\n\nNobody is here.\n', ['1']);
    y.ok('film.shots_from_script', {});
    const [shot] = filmTimeline(y.doc).shots;
    const from = shot.shot.frame_start;
    y.ok('fx.crowd', {
      name: 'Guests',
      count: 12,
      variants: 2,
      at: [0, 0, 0],
      size: [6, 4],
      acts: [
        { frame: from, do: 'TALK' },
        { frame: from + 20, do: 'CHEER', spread: 0 },
      ],
    });
    y.ok('fx.crowd', {
      name: 'Gulls',
      kind: 'GULLS',
      count: 9,
      path: [
        [-20, 10, 9],
        [20, 10, 9],
      ],
      closed: false,
    });
    y.ok('fx.crowd', {
      name: 'Fish',
      kind: 'FISH',
      count: 9,
      path: [
        [-20, 10, 1],
        [20, 10, 1],
      ],
      closed: false,
    });
    const { cues } = heard(y);
    const of = (g: string) => cues.filter((c) => c.source.generator === g);
    const [talk] = of('ambience.crowd');
    expect(talk).toMatchObject({ bus: 'AMBIENCE', loop: true, at: 0 });
    expect(talk.length).toBeCloseTo(20, 0);
    const [cheer] = of('sfx.crowd_reaction');
    expect(cheer.source.params.kind).toBe('CHEER');
    expect(cheer.at).toBeCloseTo(20, 0);
    const [gulls] = of('ambience.birds');
    expect(gulls.source.params.place).toBe('HARBOUR');
    // they come from one side and leave on the other: it is heard
    expect(cues.map((c) => c.name)).not.toContain('Fish');
    expect(cues).toHaveLength(3);
  });

  it('a crowd that walks is heard by its feet', { timeout: 60_000 }, () => {
    const y = yardFilm('EXT. YARD - DAY\n\nNobody is here.\n', ['1']);
    y.ok('film.shots_from_script', {});
    const path = [
      [-10, 2, 0],
      [10, 2, 0],
    ];
    y.ok('fx.crowd', { name: 'Walkers', count: 14, variants: 2, path, closed: true });
    const { cues } = heard(y);
    const [steps, ...more] = cues.filter((c) => c.source.generator === 'sfx.crowd_steps');
    expect(more).toEqual([]);
    expect(steps).toMatchObject({ bus: 'EFFECTS', loop: true, at: 0 });
    expect(steps.source.params).toMatchObject({ gait: 'WALK', weight: 0.5 });
    expect(new Set(cues.map((c) => c.key)).size).toBe(cues.length);
  });
});

describe('steps of many', () => {
  it('marches in step and walks out of it', () => {
    /** How uneven the sound is from one tenth of a second to the next. */
    const beat = (gait: string): number => {
      const s = renderRecipe({ generator: 'sfx.crowd_steps', params: { gait, many: 0.7 }, seed: 3 });
      const m = new LoudnessMeter(48000, 2);
      m.add([s.channels[0], s.channels[1]], s.channels[0].length);
      const e = [...m.energies].sort((a, b) => a - b);
      return e[Math.floor(e.length * 0.9)] / e[Math.floor(e.length * 0.1)];
    };
    expect(beat('MARCH')).toBeGreaterThan(5 * beat('WALK'));
  });
});

describe('work at a table', () => {
  it.each([
    ['Ada types a letter on her computer.', 'keyboard'],
    ['Ada writes in her diary.', 'pencil'],
    ['She sits at the workbench and mends a paper lantern.', 'paper'],
    ['He sews a button on.', 'needlework'],
    ['Otto repairs a clock.', 'tool'],
  ])('%s', (text, what) => {
    expect(workSound(text, 3)?.what).toBe(what);
  });
  it('leaves an instrument to the music', () => expect(workSound('Ada plays the piano.', 3)).toBeNull());
});
