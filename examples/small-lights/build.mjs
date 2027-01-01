#!/usr/bin/env node
/**
 * Small Lights: an animated short film of two minutes and 25 seconds, made from nothing through the 3D editor's
 * MCP server (the same tools any external AI agent gets): script, people, places, cameras, acting, effects, light,
 * voices, sound, music, titles and the finished file.
 *
 *   MCP_URL=http://127.0.0.1:8080/mcp node examples/small-lights/build.mjs [mode] [flags]
 *
 * Modes (default: build + checks + contact sheet + the film as MP4)
 *   --build-only   build the film and run the checks: no pictures
 *   --sheet-only   build + checks + contact_sheet.jpg, one picture of every shot
 * Flags
 *   --from <stage> go on with the project as the stages before have left it (their names are in this file)
 *   --to <stage>   stop after this stage, without checks and pictures
 *   --size <size>  720p (default) or 1080p
 *   --quality <q>  draft, standard (default) or high
 *   --out <dir>    write the outputs to <dir> instead of this folder
 *   --name <name>  name of the project (default: Small Lights)
 *   --keep         fail instead of deleting an existing project of that name
 *   --quiet        one line for each stage
 *
 * Re-runnable: an existing project of that name is deleted and made again. Any tool error stops the build with the
 * failing call, and so does a check that finds something.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../../scripts/mcp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODES = ['--build-only', '--sheet-only'];
const SWITCHES = [...MODES, '--keep', '--quiet'];
const VALUES = ['--from', '--to', '--size', '--quality', '--out', '--name'];
const given = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (SWITCHES.includes(a)) given[a] = true;
  else if (VALUES.includes(a) && process.argv[i + 1]) given[a] = process.argv[++i];
  else throw new Error(`unknown flag ${a}, or a flag without its value`);
}
const NAME = given['--name'] ?? 'Small Lights';
const OUT_DIR = given['--out'] ? path.resolve(given['--out']) : HERE;

const mcp = await connect(process.env.MCP_URL ?? 'http://127.0.0.1:8080/mcp', undefined, {
  agentId: 'small-lights',
});
const tell = (...x) => given['--quiet'] || console.log(...x);

/** Runs an operator of the editor; its warnings are printed, an error stops the build. */
async function op(operator, params = {}) {
  const t = performance.now();
  const r = await mcp.call('run_operator', { project: NAME, operator, params });
  if (!r.ok) throw new Error(`${operator} ${JSON.stringify(params).slice(0, 300)}: ${r.error}`);
  tell(`  ${operator.padEnd(26)} ${(performance.now() - t).toFixed(0).padStart(6)} ms`);
  for (const m of r.reports ?? [])
    if (m.level !== 'INFO') console.log(`     ${m.level} ${m.message}`.slice(0, 400));
  return r.result;
}
/** The shots by name, with their first and last frame on the scene's timeline. */
async function shots() {
  const film = await op('film.describe', { detail: false });
  return Object.fromEntries(
    film.shots.map((s) => [s.name, { from: s.scene_frames[0], to: s.scene_frames[1] }]),
  );
}
/** What an object of a set is called: the second boat is 'Fishing Boat.001'. */
async function named(name, set) {
  const scene = await mcp.call('get_scene', { project: NAME, frame: 1, max_objects: 5000 });
  const own = scene.objects.filter(
    (o) => o.name.replace(/\.\d+$/, '') === name && (o.collection ?? '').startsWith(set),
  );
  if (own.length !== 1) throw new Error(`${own.length} things called ${name} in ${set}`);
  return own[0].name;
}
/** The frame a share of the way through a shot. */
const at = (shot, share) => Math.round(shot.from + share * (shot.to - shot.from));
/** What a camera placed by hand shows, in a line. */
const shows = (r) =>
  ['start', 'end']
    .map((k) =>
      (r[k] ?? [])
        .map(
          (p) =>
            `${p.name} size ${p.size} eyes ${p.eyes} face ${p.face_deg}${p.hidden_by ? ` HIDDEN by ${p.hidden_by}` : ''}`,
        )
        .join(', '),
    )
    .join(' -> ');

const stages = [];
const stage = (name, run) => stages.push([name, run]);

// ------------------------------------------------------------------------------------------ story

stage('story', async () => {
  const known = await mcp.call('list_projects', {});
  for (const p of known.projects ?? known) {
    if (p.name !== NAME) continue;
    if (given['--keep']) throw new Error(`there is a project called ${NAME} already`);
    await mcp.call('delete_project', { project: p.id, confirm: true });
  }
  await mcp.call('create_project', { name: NAME, empty: true });
  await op('film.settings', {
    title: 'Small Lights',
    author: 'The 3D Editor',
    logline:
      'On a storm night the great lamp of a lighthouse dies while a boat is still out. The young keeper finds that light can be asked for.',
  });
  await mcp.call('media_import', {
    project: NAME,
    text: await readFile(path.join(HERE, 'script.fountain'), 'utf8'),
    name: 'script.fountain',
  });
  await op('film.script_breakdown', { apply: true });
});

// ------------------------------------------------------------------------------------------- cast

stage('cast', async () => {
  await op('character.create', { name: 'Mira', preset: 'mira' });
  await op('character.create', { name: 'Grandpa', preset: 'grandpa' });
});

// ----------------------------------------------------------------------------------------- places

const ISLAND = { kind: 'COAST', variant: 'LIGHTHOUSE_ISLAND', seed: 4 };
stage('places', async () => {
  await op('set.create', {
    ...ISLAND,
    name: 'Island in the Storm',
    scene: '1',
    light: 'STORM',
    params: { waves: 0.85, beam: true },
    mist: 0.3,
  });
  await op('set.create', {
    kind: 'INTERIOR',
    variant: 'LAMP_ROOM',
    name: 'Lamp Room',
    scene: '2',
    light: 'NIGHT',
    seed: 1,
  });
  await op('set.create', {
    ...ISLAND,
    name: 'Island at Night',
    scene: '3',
    light: 'NIGHT',
    params: { waves: 0.4, beam: false },
  });
  await op('film.scene', { number: '4', set: 'Island at Night' });
  await op('film.scene', { number: '5', set: 'Island at Night' });
  await op('film.scene', { number: '6', set: 'Lamp Room' });
  await op('set.create', {
    kind: 'COAST',
    variant: 'OPEN_SEA',
    name: 'Open Sea',
    scene: '7',
    light: 'NIGHT',
    seed: 4,
    params: { beam: false },
  });
  // what Mira sees from the window in scene 2
  await op('set.create', {
    kind: 'COAST',
    variant: 'OPEN_SEA',
    name: 'Sea in the Storm',
    light: 'STORM',
    seed: 7,
    params: { beam: false },
  });
  await op('set.create', {
    ...ISLAND,
    name: 'Island at Dawn',
    scene: '8',
    light: 'DAWN',
    params: { waves: 0.1, beam: false },
    mist: 0.35,
  });
});

// ------------------------------------------------------------------------------------------ shots

// The storm is cut quickly; the hollow and the lights take their time.
const PACE = { 4: 0.75, 5: 0.6, 6: 0.7, 7: 0.85 };
stage('shots', async () => {
  for (let scene = 1; scene <= 8; scene++) {
    const r = await op('film.shots_from_script', { scene: String(scene), pace: PACE[scene] ?? 1 });
    for (const s of r.scenes) {
      tell(`  scene ${s.number} ${s.done} ${s.seconds} s`);
      for (const x of s.shots)
        tell(
          `    ${x.name} ${x.purpose} ${x.framing} ${x.move} [${(x.who ?? []).join('+')}] ${x.what ?? ''} ${JSON.stringify(x.frames ?? x.film_frames ?? '')}`,
        );
    }
  }
  await op('sound.speak_script', {});
  // the last picture stays until the light has gone up into the sky
  await cut('8-080', { end_by: 78 });
});

// ----------------------------------------------------------------------------------- what moves

/** Keys of one thing: rows of [frame, value], a value a number or a triple. */
async function keys(object, property, rows, interpolation = 'BEZIER', slot = undefined) {
  for (const [frame, value] of rows) {
    const each = Array.isArray(value) ? value : [value];
    for (const [i, v] of each.entries())
      if (v !== null)
        await mcp.call('insert_keyframe', {
          project: NAME,
          object,
          property,
          frame,
          value: v,
          index: i,
          interpolation,
          ...(slot === undefined ? {} : { material_slot: slot }),
        });
  }
}
const rad = (deg) => (deg * Math.PI) / 180;

// The boat of scene 7 has lost its way: it heads past the island, sees the light, and turns into it.
stage('boat', async () => {
  const s = await shots();
  const boat = await named('Fishing Boat', 'Open Sea');
  await op('fx.ocean_add', { kind: 'BREEZE', set: 'Open Sea', name: 'Night Sea', floats: [boat] });
  const wild = await named('Fishing Boat', 'Sea in the Storm');
  await op('fx.ocean_add', { kind: 'ROUGH', set: 'Sea in the Storm', name: 'Wild Sea', floats: [wild] });
  // somebody is out there: a double at the wheel, who belongs to this sea alone
  await op('character.create', { name: 'Helmsman', preset: 'grandpa' });
  await mcp.call('set_parent', { project: NAME, object: 'Helmsman', parent: wild, keep_transform: false });
  await mcp.call('transform_object', {
    project: NAME,
    object: 'Helmsman',
    location: [0, 0.196, 0.52],
    rotation: [0, 0, 0],
  });
  await mcp.call('batch', {
    project: NAME,
    operations: [
      { operator: 'object.select', params: { objects: ['Helmsman'] } },
      { operator: 'object.move_to_collection', params: { collection: 'Sea in the Storm' } },
    ],
  });
  await op('action.apply', {
    actor: 'Helmsman',
    clip: 'turn_wheel',
    frame: s['2-060'].from - 12,
    until: s['2-060'].to + 12,
  });
  // water that mirrors the island: by moonlight and in the first sun; from the hollow nobody sees it
  await op('fx.ocean_add', { kind: 'CALM', set: 'Island at Night', name: 'Moonlit Sea' });
  await op('film.scene', { number: '4', hide: ['Moonlit Sea'] });
  await op('fx.ocean_add', {
    kind: 'CALM',
    set: 'Island at Dawn',
    name: 'Morning Sea',
    floats: [await named('Fishing Boat', 'Island at Dawn')],
  });
  const [first, last] = [s['7-010'].from, s['7-040'].to];
  const sees = s['7-030'].from;
  // its bow is to [-0.4, -0.91] as it is built; the island lies at [38, 150]
  await keys(boat, 'rotation_euler', [
    [first, [null, null, rad(-118)]],
    [sees, [null, null, rad(-122)]],
    [last, [null, null, rad(-178)]],
  ]);
});

// What people look after and follow has to be there before they act.
stage('fireflies', async () => {
  const s = await shots();
  const one = { count: 1, size: 0.045 };
  const lost = s['2-100'];
  await op('fx.swarm', {
    ...one,
    name: 'Firefly in the Lamp Room',
    set: 'Lamp Room',
    scene: '2',
    path: [
      { frame: at(lost, 0.05), at: [-2.6, -0.15, 1.3], form: 'CLOUD', radius: 0.05, wake: lost.from },
      { frame: at(lost, 0.3), at: [-2.4, -0.02, 1.27] },
      { frame: at(lost, 0.5), at: [-2, -0.35, 1.33] },
      { frame: at(lost, 0.72), at: [-1.35, -0.55, 1.42] },
      { frame: lost.to, at: [-0.5, -0.8, 1.3] },
    ],
  });
  const led = s['3-010'];
  await op('fx.swarm', {
    ...one,
    name: 'Firefly on the Rock',
    set: 'Island at Night',
    scene: '3',
    path: [
      { frame: led.from, at: [0.6, -2.1, 7.9], form: 'CLOUD', radius: 0.1 },
      { frame: at(led, 0.3), at: [-2, -1, 7.8], radius: 0.15 },
      { frame: led.to, at: [-5.5, 2.5, 6.6], radius: 0.2 },
    ],
  });
});

/** The camera of a shot, where the director says. */
const camera = async (shot, params) => {
  const r = await op('film.camera', { shot, ...params });
  tell(
    `     ${shot} ${r.lens_mm} mm ${r.framing ?? ''} ${r.move ?? ''} at ${r.at?.map((v) => v.toFixed(2))} ${r.aboard ? `aboard ${r.aboard}` : ''} ${shows(r)}`,
  );
};
const cut = (shot, params) => op('film.trim', { shot, ...params });

stage('acting', async () => {
  // before the great lens, when it wakes
  await op('film.stage', { scene: '6', places: [{ who: 'Mira', at: [-1.25, -0.85, 0], facing: 124 }] });
  const r = await op('film.perform', {});
  for (const s of r.scenes) {
    tell(`  scene ${s.scene} ${s.frame_start}-${s.frame_end}`);
    for (const a of s.acts)
      tell(`    ${a.frames[0]}-${a.frames[1]} ${a.who} ${a.does}  «${(a.by ?? '').slice(0, 60)}»`);
    for (const n of s.not_acted) tell(`    NOT ${JSON.stringify(n)}`);
  }
  // what the film comes to is seen from near: the cut waits until her hands are open, and they stay so for a breath
  await cut('8-070', { end_by: 18, mode: 'ROLL' });
  await op('film.shot_time', { shot: '8-070', by: 1.9, at: 3.7 });
});

// -------------------------------------------------------------------------------------- directing

// Mira looks to the left of the picture, to the window and the sea: in the lamp room the cameras stay on the side of
// the hatch. The storm is cut quickly, the hollow takes its time.
stage('direct lamp room', async () => {
  // the great lamp stands before us, dark; she sits small beside it
  await camera('2-010', {
    at: [-1.55, -1.95, 1.45],
    look: 'Mira',
    lens_mm: 21,
    x: 0.42,
    y: -0.12,
    when: 0.3,
    move: 'push_in',
    amount: 0.3,
  });
  // from the window side: her face, and behind her the great lamp that has gone out
  await camera('2-020', {
    at: [2.3, -1.45, 1.3],
    look: 'Mira',
    lens_mm: 26,
    x: 0.15,
    y: 0.2,
    when: 0.5,
    move: null,
  });
  // over the lever, back at her: she stands at it and shakes it before us
  await camera('2-040', {
    at: [-1.5, 0.72, 1],
    look: 'Mira',
    lens_mm: 28,
    x: 0,
    y: 0.25,
    when: 0.7,
    move: null,
  });
  // the boat far below, through a long lens from as high as the lamp room
  const boat = await named('Fishing Boat', 'Sea in the Storm');
  // close, from below: her bowed head comes up when the horn is heard
  await camera('2-050', {
    who: 'Mira',
    distance: 1.35,
    side_deg: 38,
    height: 0.85,
    look: 'Mira',
    x: -0.18,
    y: 0.18,
    lens_mm: 50,
    when: 0.75,
    focus: 'Mira',
    f_stop: 2.2,
    move: 'push_in',
    amount: 0.35,
  });
  await op('film.shot', { shot: '2-060', sets: ['Sea in the Storm'] });
  await camera('2-060', {
    at: [-20, -80, 17],
    look: boat,
    lens_mm: 190,
    x: 0.1,
    y: -0.05,
    when: 0,
    aboard: null,
    move: 'handheld',
    amount: 0.5,
  });
  // over the shelf: she reaches up for the lamp and brings it down before her
  await camera('2-070', {
    at: [-1.15, 2.05, 1.3],
    look: 'Mira',
    lens_mm: 32,
    x: 0.2,
    y: 0.2,
    when: 0.5,
    move: null,
  });
  // from outside, through the glass
  await camera('2-080', { spot: 'window_close', move: 'push_in', amount: 0.4 });
  // small in the dark room, when the flame dies
  await camera('2-090', { spot: 'wide', move: null });
  // over her shoulder first: she turns after the light, through the lens
  await camera('2-100', {
    at: [-1.6, -1.5, 1.05],
    look: 'Mira',
    lens_mm: 50,
    x: -0.1,
    y: 0.2,
    when: 0.8,
    focus: 'Mira',
    f_stop: 1.8,
    move: null,
  });
  await cut('2-030', { start_by: 24 });
  await cut('2-040', { start_by: 44, end_by: -2 });
  // from the moment she is at the shelf until the lamp is in her hand: that she goes to the window is seen after the cut
  await cut('2-070', { start_by: 36, end_by: -90 });
});

stage('direct hollow', async () => {
  // low in the grass before the door: she comes out and follows the light to the left, away from the sea
  await camera('3-010', {
    at: [-3.6, -2.6, 6.95],
    look: 'Mira',
    lens_mm: 28,
    x: 0.1,
    y: 0.1,
    when: 0.7,
    move: null,
  });
  await camera('4-020', {
    who: 'Mira',
    distance: 5.5,
    side_deg: 20,
    height: 2.4,
    x: 0.25,
    y: 0.05,
    lens_mm: 32,
    when: 0.8,
    move: null,
  });
  await camera('4-030', {
    who: 'Mira',
    framing: 'medium_close',
    side_deg: 25,
    lens_mm: 85,
    focus: 'Mira',
    f_stop: 1.8,
    move: null,
  });
  await camera('5-010', { spot: 'wide', lens_mm: 27, y: 0, move: null });
  // she kneels into the picture, and stays down there, small in the wide hollow, until the lights rise
  await camera('4-040', {
    who: 'Mira',
    distance: 2.3,
    side_deg: -14,
    height: 1.05,
    look: 'Mira',
    x: 0.12,
    y: 0.28,
    lens_mm: 45,
    when: 0.85,
    focus: 'Mira',
    f_stop: 2.8,
    move: null,
  });
  await camera('4-050', {
    who: 'Mira',
    distance: 4.6,
    side_deg: 10,
    height: 1.35,
    y: -0.08,
    lens_mm: 35,
    when: 0.6,
    move: null,
  });
});

stage('direct sea', async () => {
  // she sees the lens fill: the light comes from where she looks
  await camera('6-010', { spot: 'wide', move: 'push_in', amount: 0.4 });
  await camera('6-020', {
    at: [0.45, -1.75, 1.12],
    look: 'Mira',
    lens_mm: 60,
    x: -0.2,
    y: 0.2,
    when: 0.6,
    focus: 'Mira',
    f_stop: 2,
    move: 'push_in',
    amount: 0.4,
  });
  await camera('7-020', {
    who: 'Grandpa',
    distance: 1.6,
    side_deg: 35,
    lens_mm: 60,
    y: -0.1,
    focus: 'Grandpa',
    f_stop: 2.8,
    when: 0.7,
    move: null,
  });
  await camera('7-040', { spot: 'high', move: null });
});

stage('direct dawn', async () => {
  // the island in the first light: air over the tower, and slowly nearer
  await camera('8-010', {
    at: [-72.3, -62.1, 1.6],
    look: [5, 5, 1.6],
    lens_mm: 35,
    x: -0.45,
    y: -0.15,
    move: 'push_in',
    amount: 0.4,
  });
  // before him along the pier, his boat behind him
  await camera('8-020', {
    who: 'Grandpa',
    distance: 3.6,
    side_deg: -20,
    height: 1.35,
    look: 'Grandpa',
    lens_mm: 32,
    x: -0.2,
    y: 0.42,
    when: 0.5,
    move: 'tracking_follow',
  });
  // past him, along the pier she comes running on
  await camera('8-030', {
    at: [10.9, -17.9, 2.25],
    look: 'Mira',
    lens_mm: 26,
    x: -0.1,
    y: 0.1,
    when: 0.9,
    move: null,
  });
  // from now on he is on the left and she on the right
  await camera('8-040', {
    at: [11.6, -16.2, 2.35],
    look: [8.72, -17.28, 2.25],
    lens_mm: 35,
    when: 0.5,
    move: null,
  });
  await camera('8-060', { who: 'Grandpa', framing: 'medium_close', side_deg: -44, x: -0.22, move: null });
  // a moment before he finds the word
  await cut('8-060', { start_by: -14 });
  // her smile over the one light in her hands, his sleeve before us
  await camera('8-070', {
    who: 'Mira',
    distance: 2.05,
    side_deg: 30,
    height: 1.15,
    lens_mm: 46,
    x: -0.1,
    y: 0.42,
    when: 0.9,
    focus: 'Mira',
    f_stop: 2.8,
    move: 'push_in',
    amount: 0.25,
  });
  // from below, the two against the sky, and room for what rises between them
  await camera('8-080', {
    at: [10.6, -15.7, 1.75],
    look: [8.72, -17.28, 2.7],
    lens_mm: 28,
    when: 0.4,
    move: 'tilt_up',
    amount: 0.6,
  });
});

// ---------------------------------------------------------------------------------------- effects

/** A flame or a lamp that stutters and goes out: rows of [frames later, share of its strength]. */
const DIES = [
  [0, 1],
  [3, 0.25],
  [6, 0.9],
  [9, 0.1],
  [13, 0.55],
  [16, 0.05],
  [22, 0.3],
  [25, 0],
];
const dying = (frame, full, stretch = 1) =>
  DIES.map(([f, share]) => [Math.round(frame + f * stretch), share * full]);
/** How a lamp that shines along its own -Z is turned to shine from one point at another. */
const aim = ([x, y, z], [a, b, c]) => [
  Math.atan2(Math.hypot(a - x, b - y), z - c),
  0,
  Math.atan2(x - a, b - y),
];

stage('storm', async () => {
  const s = await shots();
  const island = 'Island in the Storm';
  await op('fx.wind', { wind: 'STORM', heading: 60, sets: [island] });
  await op('fx.ocean_add', { kind: 'STORM', set: island, name: 'Storm Sea', heading: 60 });
  await op('fx.add', { preset: 'downpour', name: 'Storm Rain', set: island, scene: '1', wind: [5, 8, 0] });
  // the lamp from below, with room above it for what comes
  await camera('1-020', {
    at: [17, -14, 21.85],
    look: [5, 5, 23.17],
    lens_mm: 35,
    x: 0,
    y: -0.5,
    move: 'handheld',
    amount: 0.35,
  });
  // a flash far out shows the rock and the sea; the next one strikes the tower
  const struck = at(s['1-020'], 0.3);
  const top = [5, 5, 27.07];
  await op('fx.bolt', {
    name: 'Far Lightning',
    set: island,
    scene: '1',
    from: [-95, 90, 100],
    to: [-70, 80, 0],
    brightness: 120,
    frame: at(s['1-010'], 0.4),
    seed: 3,
  });
  await op('fx.bolt', {
    name: 'The Strike',
    set: island,
    scene: '1',
    from: [28, 60, 150],
    to: top,
    frame: struck,
    seed: 5,
  });
  await op('fx.bolt', {
    name: 'Second Arm of the Strike',
    set: island,
    scene: '1',
    from: [-20, -11, 78],
    to: top,
    width: 0.07,
    light: 0,
    frame: struck,
    seed: 5,
  });
  // the beam sweeps, stutters and dies
  const dead = struck + 5;
  await op('film.scene', { number: '1', hide: ['Light Beam'] });
  for (const [name, half] of [
    ['Beam to Sea', 0],
    ['Beam to Land', Math.PI],
  ]) {
    await op('object.light_add', {
      type: 'SPOT',
      name,
      location: [5, 5, 23.17],
      rotation: [rad(88), 0, half],
      energy: 3000,
      color: [1, 0.84, 0.55],
      spot_size: rad(8),
      spot_blend: 0.6,
      shadow_soft_size: 0.4,
      beam: 1,
    });
    await keys(
      name,
      'rotation_euler',
      [
        [s['1-010'].from, [null, null, half - 2.2]],
        [s['1-020'].to, [null, null, half + 1.3]],
      ],
      'LINEAR',
    );
    await keys(name, 'data.energy', dying(dead, 3000, 1.4), 'LINEAR');
  }
  await op('film.scene', { number: '1', only: ['Beam to Sea', 'Beam to Land'] });
  await keys(await named('Tower Light', island), 'data.energy', dying(dead, 90, 1.4), 'LINEAR');
  // the lamp itself, whose light its cottage shares: they are not seen any more
  await keys(
    await named('Lighthouse', island),
    'material.emission_strength',
    dying(dead, 4, 1.4),
    'LINEAR',
    13,
  );
  // the storm looks into the dark lamp room, and shows who is out there in the boat
  await op('fx.bolt', {
    name: 'Lightning before the Window',
    set: 'Lamp Room',
    scene: '2',
    from: [60, 90, 120],
    to: [45, 70, 0],
    frame: at(s['2-010'], 0.1),
    seed: 11,
  });
  await op('fx.bolt', {
    name: 'Lightning at Sea',
    set: 'Sea in the Storm',
    scene: '2',
    from: [-40, 60, 90],
    to: [-25, 55, 0],
    frame: at(s['2-060'], 0.45),
    seed: 8,
  });
  // the sea of scene 2, seen from the window
  await op('fx.add', { preset: 'downpour', name: 'Rain at Sea', set: 'Sea in the Storm', wind: [6, 6, 0] });
  // and the night after it is quiet
  await op('fx.wind', {
    wind: 'BREEZE',
    heading: 60,
    sets: ['Island at Night', 'Open Sea', 'Island at Dawn'],
    frame: s['3-010'].from,
    over: 0,
  });
});

stage('lamp room lights', async () => {
  const s = await shots();
  for (const number of ['2', '6']) await op('film.scene', { number, hide: ['Ceiling Lamp'] });
  await op('set.time_of_day', { time: 'STORM', target: 'scene', id: '2' });
  await op('fx.add', {
    preset: 'rain',
    name: 'Rain at the Panes',
    set: 'Lamp Room',
    scene: '2',
    intensity: 1.5,
    wind: [6, 4, 0],
    length: at(s['2-090'], 1) - s['2-010'].from,
    frame: null,
  });
  // near the shelf the flame would burn her face out of the picture
  await op('light_rig.shot_light', { shot: '2-070', light: 'Hand Lamp Light', gain: 0.4 });
  // the wind blows the flame out before her face, and the glass around it goes dark with it; the room is
  // dark after the cut
  const out = at(s['2-080'], 0.72);
  await keys('Hand Lamp Light', 'data.energy', dying(out, 34), 'LINEAR');
  await keys('Hand Lamp', 'material.emission_strength', dying(out, 4), 'LINEAR', 11);
  await keys('Hand Lamp', 'material.emission_strength', dying(out, 0.9), 'LINEAR', 14);
  // seen from outside, drops as long as a hand would cross her face
  await op('film.shot', { shot: '2-080', hide: ['Rain at the Panes'] });
  // the lens fills with small lights
  const [fills, glows] = [s['6-010'], s['6-020']];
  await op('fx.swarm', {
    name: 'Lights in the Lens',
    set: 'Lamp Room',
    scene: '6',
    count: 260,
    size: 0.022,
    lamps: 2,
    path: [
      { frame: fills.from - 20, at: [-3.6, 0.1, 1.5], form: 'CLOUD', radius: 0.5 },
      { frame: at(fills, 0.35), at: [-1.7, 0.6, 1.9], form: 'STREAM' },
      { frame: at(fills, 0.95), at: [0, 0, 1.63], form: 'FILL', radius: 0.42 },
    ],
  });
  await op('light.properties_set', { object: 'Great Light', color: [1, 0.6, 0.18] });
  await keys('Great Light', 'data.energy', [
    [at(fills, 0.35), 0],
    [fills.to, 30],
    [at(glows, 0.15), 40],
    [at(glows, 0.7), 190],
  ]);
});

stage('great swarm', async () => {
  const s = await shots();
  const set = 'Island at Night';
  const wake = s['4-020'];
  await op('fx.swarm', {
    name: 'Small Lights',
    set,
    scene: '4',
    count: 460,
    size: 0.036,
    brightness: 9,
    lamps: 3,
    path: [
      {
        frame: s['4-010'].from,
        object: 'Mira',
        form: 'REST',
        radius: 5,
        wake: wake.from,
        wake_over: wake.to - wake.from,
      },
      { frame: at(s['4-050'], 0.25), object: 'Mira', form: 'REST', radius: 5 },
      {
        frame: at(s['4-050'], 0.6),
        object: 'Mira',
        form: 'RING',
        radius: 1.6,
        height: 1.4,
        until: s['4-050'].to + 20,
      },
    ],
  });
  const wind = s['5-010'];
  await op('fx.swarm', {
    name: 'The Ribbon',
    set,
    scene: '5',
    count: 700,
    size: 0.13,
    width: 0.5,
    lamps: 3,
    watts: 400,
    shadows: true,
    path: [
      // out of sight behind the hill, where its light does not reach the water yet
      { frame: wind.from - 50, at: [0, 17, 4], form: 'CLOUD', radius: 2 },
      {
        frame: at(wind, 0.8),
        at: [5, 5, 23.2],
        form: 'FILL',
        radius: 0.7,
        turns: 3,
        round: 'Lighthouse',
        turn_radius: 5,
        until: wind.to + 20,
      },
    ],
  });
});

stage('golden beam', async () => {
  const s = await shots();
  const GOLD = [1, 0.5, 0.08];
  const [out, face] = [s['7-010'], s['7-020']];
  // the lens of the far tower: the spot looks along its own -Z, down to the boat
  const lamp = [38, 150, 24.1];
  const boat = [0, 0, 1];
  const [tilt, , yaw] = aim(lamp, boat);
  await op('object.light_add', {
    type: 'SPOT',
    name: 'Golden Beam',
    location: lamp,
    rotation: [tilt, 0, yaw],
    energy: 60000,
    color: GOLD,
    spot_size: rad(6),
    spot_blend: 0.6,
    shadow_soft_size: 0.7,
    beam: 1,
  });
  await keys('Golden Beam', 'data.energy', [
    [at(out, 0.1), 0],
    [at(out, 0.4), 60000],
  ]);
  await keys('Golden Beam', 'rotation_euler', [
    [at(out, 0.1), [null, null, yaw + 1.2]],
    [at(face, 0.45), [null, null, yaw]],
  ]);
  // what of it comes over the water: on the waves, the boat and his face
  // (a little higher than the lamp stands, or the tower would throw its shadow just there)
  await op('object.light_add', {
    type: 'SUN',
    name: 'Lane of Light',
    location: [10, 40, 12],
    rotation: aim([38, 150, 42], boat),
    energy: 0,
    color: GOLD,
    angle: rad(1.2),
  });
  await keys('Lane of Light', 'data.energy', [
    [at(face, 0.3), 0],
    [at(face, 0.5), 6],
  ]);
  await op('film.scene', { number: '7', only: ['Golden Beam', 'Lane of Light'] });
  // from within, the beam is not seen as a beam: only what it falls on
  for (const shot of ['7-020', '7-030', '7-040']) await op('film.shot', { shot, hide: ['Golden Beam'] });
});

stage('last firefly', async () => {
  const s = await shots();
  const [opens, rises] = [s['8-070'], s['8-080']];
  // her hands come together 2.2 s into the shot, begin to open at 2.8 and are open at 3.5
  const sec = (t) => opens.from + Math.round(t * 24);
  const palms = { object: 'Mira', bone: 'palms', form: 'FILL', radius: 0 };
  await op('fx.swarm', {
    name: 'The Last Firefly',
    set: 'Island at Dawn',
    scene: '8',
    count: 1,
    size: 0.055,
    brightness: 9,
    watts: 5,
    wander: 0,
    path: [
      ...[2.2, 2.75, 2.9, 3.05, 3.2, 3.35, 3.5, 3.7, 4.5].map((t, i) => ({
        frame: sec(t),
        ...palms,
        ...(i ? {} : { wake: sec(2.2) }),
      })),
      { frame: rises.from + 6, ...palms },
      { frame: at(rises, 0.24), at: [8.58, -17.1, 2.3], form: 'FILL', radius: 0 },
      { frame: at(rises, 0.5), at: [8.72, -17.28, 2.85], form: 'FILL', radius: 0 },
      { frame: rises.to, at: [8.9, -17.45, 4.2], form: 'FILL', radius: 0 },
    ],
  });
  // she looks down at what she holds, then up at him; both follow it when it rises
  const looks = (character, target, from) => op('character.look_at', { character, target, from });
  const feels = (expression, amount, from) =>
    op('character.expression', { character: 'Mira', expression, amount, frame: from, in: 12 });
  await looks('Mira', 'The Last Firefly', sec(2));
  await feels('content', 0.9, sec(2));
  await looks('Mira', 'Grandpa', sec(4.6));
  await feels('joy', 0.75, sec(4.5));
  await looks('Mira', 'The Last Firefly', rises.from + 14);
  await looks('Grandpa', 'The Last Firefly', sec(3.3));
});

// --------------------------------------------------------------------------------------------- swing

// Cuts, looks and feelings that came after the acting have changed what the bodies do: what hangs on them follows anew.
stage('swing', async () => {
  const { renewed } = await op('anim.follow_through', { outdated: true });
  for (const x of renewed)
    tell(`  ${x.object}: bones turn up to ${x.widest_swing} degrees, tips ${x.tip_cm} cm`);
});

// ------------------------------------------------------------------------------------------ surfaces

// Boards with their grain, rock, oilskin and wool where plain colours were; what salt air does to a tower; and whose
// boat it is.
stage('surfaces', async () => {
  const places = ['Island in the Storm', 'Lamp Room', 'Island at Night', 'Open Sea', 'Sea in the Storm'];
  for (const on of [...places, 'Island at Dawn', 'Mira', 'Grandpa']) {
    const r = await op('texture.dress', { on });
    tell(`  ${on}: ${r.dressed.map((d) => `${d.material} ${d.kind}`).join(', ')}`);
  }
  // in the storm everything glistens
  const wet = { Rock: 0.45, Stone: 0.5, 'Pale Stone': 0.5, Roof: 0.4, Timber: 0.45, Planks: 0.45, Moss: 0.6 };
  await mcp.call('batch', {
    project: NAME,
    operations: Object.entries(wet).map(([what, roughness]) => ({
      operator: 'data.set_property',
      params: { kind: 'materials', target: `Island in the Storm ${what}`, values: { roughness } },
    })),
  });
  // the gallery of the tower is 21.1 m above the sea
  for (const set of ['Island in the Storm', 'Island at Dawn'])
    await op('texture.decal', {
      on: await named('Lighthouse', set),
      mark: 'RUST_RUNS',
      level: 21.1,
      size: 3.2,
      amount: 0.6,
    });
  await op('texture.decal', { on: await named('Lighthouse', 'Island at Night'), mark: 'MOSS', size: 0.9 });
  for (const set of ['Open Sea', 'Island at Dawn']) {
    const boat = await named('Fishing Boat', set);
    for (const [side, x] of Object.entries({ LEFT: 0.45, RIGHT: -0.45 }))
      await op('texture.decal', {
        ...{ on: boat, mark: 'TEXT', text: 'Mira', color: '#f4efe4', wear: 0.25 },
        ...{ side, place: [x, -0.35], size: 0.44 },
      });
  }
});

// ------------------------------------------------------------------------------------------ light

stage('light', async () => {
  const r = await op('light_rig.auto', {});
  for (const scene of r.scenes ?? []) {
    tell(`  scene ${scene.scene ?? scene.number}: ${scene.from ?? ''} ${scene.why ?? ''}`);
    for (const x of scene.people ?? scene.shots ?? []) tell(`    ${JSON.stringify(x).slice(0, 220)}`);
  }
  // long quiet banks over the sea after the storm, in place of the heaps the set has by itself
  await op('world.clouds_set', { scene: '8', kind: 'BANKS', amount: 0.5, seed: 2, speed: 3 });
});

// Night is teal and blue-grey, people are yellow and red, and gold belongs to the small lights until the dawn takes it up.
stage('looks', async () => {
  await op('look.apply_preset', { preset: 'storybook', amount: 0.5 });
  await op('look.set', { bloom: 0.45, vignette: 0.25 });
  const night = (id, amount, more = {}) =>
    op('look.apply_preset', { preset: 'moonlit_night', target: 'scene', id, amount }).then(() =>
      op('look.set', { target: 'scene', id, ...more }),
    );
  await night('1', 0.6, { bloom: 0.6 });
  await night('2', 0.45, { bloom: 0.5 });
  await night('3', 0.4, { bloom: 0.6 });
  await night('4', 0.35, { bloom: 0.7 });
  await night('5', 0.35, { bloom: 0.7 });
  await night('6', 0.2, { bloom: 0.6 });
  await night('7', 0.35, { bloom: 0.6 });
  await op('look.apply_preset', { preset: 'golden_hour', target: 'scene', id: '8', amount: 0.45 });
});

// Before the storm: the dark, and one light that finds its place as the dot of the i. When the letters have gone it
// stands alone for a moment, and the lamp of the lighthouse stands at the same place of the picture.
stage('title', async () => {
  const DOT = { x: 0.1397, y: 0.2032 };
  const FAR = 5;
  const from = 3400;
  const length = 160;
  const known = await shots();
  const again = !!known['0-010'];
  if (again) {
    await op('desk.shot_remove', { shots: ['0-010'], delete_cameras: true });
    for (const t of (await op('film.describe', { detail: true })).strips.filter((x) => x.type === 'TITLE'))
      await op('film.strip_remove', { strips: [t.id] });
  }
  await op('desk.shot_add', {
    name: '0-010',
    index: 0,
    frame_start: from,
    frame_end: from + length - 1,
    from_view: { position: [0, 0, 500], target: [0, FAR, 500], lens_mm: 24 },
    solve: false,
  });
  await op('film.shot', {
    shot: '0-010',
    sets: [],
    status: 'FINAL',
    world: {
      environment: 'SKY',
      environment_strength: 1,
      sky_zenith_color: [0.002, 0.004, 0.009],
      sky_horizon_color: [0.005, 0.012, 0.02],
      sky_ground_color: [0.002, 0.004, 0.007],
      sun_intensity: 0,
      mist_density: 0,
    },
  });
  // where the dot is, FAR metres before the lens
  const wide = 18 / 24;
  const dot = [DOT.x * wide * FAR, FAR, 500 + ((DOT.y * wide * 9) / 16) * FAR];
  const way = [
    [0, [-3.4, FAR, 499.3]],
    [26, [-1.9, FAR, 500.75]],
    [48, [-0.4, FAR - 0.6, 499.5]],
    [68, [1.35, FAR, 500.05]],
    [82, [1.05, FAR, 500.85]],
    [94, [dot[0] + 0.05, FAR, dot[2] + 0.12]],
  ];
  await op('fx.swarm', {
    ...(again ? { swarm: 'The First Firefly' } : { name: 'The First Firefly' }),
    count: 1,
    size: 0.05,
    brightness: 8,
    wander: 0,
    blink: 0.3,
    lamps: 0,
    path: [
      ...way.map(([f, at]) => ({ frame: from + f, at, form: 'FILL', radius: 0 })),
      { frame: from + 102, at: dot, form: 'FILL', radius: 0 },
      { frame: from + length + 24, at: dot, form: 'FILL', radius: 0 },
    ],
  });
  await op('film.title', {
    preset: 'OPENING',
    text: 'Small L\u0131ghts',
    shot: '0-010',
    frame: 38,
    length: 104,
    // gold is the light's; the letters are as pale as the moon
    style: { font: 'ROUNDED', color: '#cfdde4', animation: 'FADE', shadow: 0 },
  });
  // the lamp of the tower where the dot was
  await camera('1-010', {
    at: [16, -49.9, 3.9],
    look: [5, 5, 23.17],
    lens_mm: 24,
    x: DOT.x,
    y: DOT.y,
    when: 0,
    move: 'push_in',
    amount: 0.35,
  });
  // (the picture that is mixed in moves as well: it needs frames before its cut)
  if (!again) await cut('1-010', { start_by: 12 });
  await op('film.transition', { shot: '1-010', type: 'DISSOLVE', length: 20 });
  // the film closes on the last of the lights
  await op('film.transition', {
    shot: '8-080',
    end: true,
    type: 'IRIS',
    length: 60,
    center: 'The Last Firefly',
    softness: 0.12,
  });
});

// ------------------------------------------------------------------------------------- the last frames

stage('credits', async () => {
  await op('film.credits', {
    sections: [
      {
        heading: 'Small Lights',
        entries: [{ role: 'Story, pictures and sound', names: ['made in the 3D Editor'] }],
      },
      {
        heading: 'With',
        entries: [
          { role: 'Mira', names: ['the keeper of the lamp'] },
          { role: 'Grandpa', names: ['at the helm'] },
        ],
      },
    ],
    auto: false,
    length: 264,
  });
  await op('film.subtitles', { from: 'SCRIPT' });
});

// ------------------------------------------------------------------------------------------ sound

// The storm goes through the first two scenes without a cut and stops before the first small light: that silence is the
// turn of the story. The music box is the voice of the fireflies: at the title, in the dark lamp room and at the end.
stage('sound', async () => {
  const s = await shots();
  const into = (shot, share) => Math.round(share * (s[shot].to - s[shot].from));
  // (run again, the stage first takes away what it placed the last time)
  let before = (await op('film.describe', { detail: false })).strips.map((x) => x.name);
  const place = async (generator, shot, share, params, more) => {
    const old = before.filter((name) => name.replace(/\.\d+$/, '') === more.name);
    if (old.length) await op('film.strip_remove', { strip: old });
    before = before.filter((name) => !old.includes(name));
    await op('sound.place', { generator, params, shot, frame: into(shot, share), ...more });
  };
  await op('sound.design', { levels: { CLOTHES: -5 } });
  await place(
    'ambience.wind',
    '0-010',
    0,
    { kind: 'HOWL', strength: 0.35, gusts: 0.4 },
    {
      gain_db: -12,
      fade_in: 30,
      fade_out: 24,
      length: s['0-010'].to - s['0-010'].from + 24,
      name: 'Wind far away',
    },
  );
  // the great lamp dies
  for (const [k, share] of [0.38, 0.48, 0.55].entries())
    await place(
      'sfx.laser',
      '1-020',
      share,
      { kind: 'ZAP', size: 0.12, seconds: 0.25 },
      { gain_db: -14 - 2 * k, name: 'The lamp stutters' },
    );
  await place('sfx.switch', '1-020', 0.72, { kind: 'LEVER' }, { gain_db: -6, name: 'The lamp dies' });
  // the gust that takes the flame
  await place(
    'sfx.whoosh',
    '2-080',
    0.72,
    { size: 0.6, seconds: 1.4, peak: 0.5, tone: 0.35 },
    { gain_db: -5, align: 'ACCENT', name: 'Gust' },
  );
  // the lights rise, wind round the tower, fill the lens
  await place(
    'sfx.magic',
    '4-050',
    0.28,
    { kind: 'SPARKLE', seconds: 3.5, pitch: 0.7 },
    { gain_db: -10, name: 'The lights rise' },
  );
  await place(
    'sfx.whoosh',
    '5-010',
    0.75,
    { size: 0.8, seconds: 4.4, peak: 0.75, tone: 0.3 },
    { gain_db: -9, align: 'ACCENT', name: 'The ribbon' },
  );
  await place(
    'sfx.magic',
    '5-010',
    0.2,
    { kind: 'SPARKLE', seconds: 4, pitch: 0.6 },
    { gain_db: -12, name: 'The ribbon glitters' },
  );
  await place(
    'sfx.twinkle',
    '6-010',
    0.35,
    { notes: 16, way: 'MIXED', pace: 0.35, pitch: 0.7 },
    { gain_db: -12, name: 'Lights in the lens' },
  );
  await place(
    'sfx.whoosh',
    '7-010',
    0.25,
    { size: 1, seconds: 2.4, peak: 0.35, tone: 0.1 },
    { gain_db: -11, align: 'ACCENT', name: 'The golden beam' },
  );
  await place(
    'sfx.horn',
    '7-040',
    0.25,
    { kind: 'SHIP', times: 1, seconds: 1.8 },
    { gain_db: -12, name: 'The boat answers' },
  );
  await place(
    'sfx.twinkle',
    '8-070',
    0.8,
    { notes: 5, way: 'UP', pace: 0.45, pitch: 0.8 },
    { gain_db: -12, name: 'One firefly' },
  );
});

// ------------------------------------------------------------------------------------------ music

stage('music', async () => {
  const BOX = { mood: 'LULLABY', lead: 'MUSIC_BOX' };
  const r = await op('sound.score', {
    name: 'Small Lights',
    theme: 7,
    ending: 'RESOLVE',
    hits_on_cuts: ['4-020', '5-010', '7-010'],
    sections: [
      { shot: '0-010', ...BOX, energy: 0.15 },
      { shot: '1-010', mood: 'TENSE', lead: 'CELLO', energy: 0.5 },
      { shot: '1-020', offset: 2.6, mood: 'SILENCE' },
      { shot: '2-030', mood: 'TENSE', lead: 'CELLO', energy: 0.3 },
      { shot: '2-060', mood: 'TENSE', lead: 'STRINGS', energy: 0.65 },
      { shot: '2-080', offset: 3.4, mood: 'SILENCE' },
      { shot: '2-100', offset: 0.6, ...BOX, energy: 0.2 },
      { shot: '3-010', mood: 'DREAMY', lead: 'CELESTA', energy: 0.3 },
      { shot: '4-010', mood: 'WONDER', lead: 'HARP', energy: 0.35 },
      { shot: '4-020', mood: 'WONDER', lead: 'CHOIR', energy: 0.5 },
      { shot: '4-040', mood: 'TENDER', lead: 'PIANO', energy: 0.2 },
      { shot: '4-050', mood: 'SILENCE' },
      { shot: '4-050', offset: 1.4, mood: 'WONDER', lead: 'CHOIR', energy: 0.7 },
      { shot: '5-010', mood: 'TRIUMPHANT', lead: 'STRINGS', energy: 0.75 },
      { shot: '6-010', mood: 'WONDER', lead: 'CHOIR', energy: 0.6 },
      { shot: '7-010', mood: 'TRIUMPHANT', lead: 'HORN', energy: 0.75 },
      { shot: '8-010', mood: 'PASTORAL', lead: 'FLUTE', energy: 0.3 },
      { shot: '8-040', mood: 'TENDER', lead: 'PIANO', energy: 0.25 },
      { shot: '8-070', ...BOX, energy: 0.3 },
      { shot: '8-080', mood: 'ENDING', lead: 'STRINGS', energy: 0.6 },
    ],
  });
  tell(`  ${JSON.stringify(r).slice(0, 1500)}`);
  // a quiet film: every bus is raised, for the mix as a whole goes up by 8 dB at most; the encoder of the finished
  // file adds up to 1.2 dB to the peaks
  const raised = { dialogue: 2, music: 3.5, effects: 3.5, ambience: 3 };
  await op('sound.mix_settings', { loudness: -16, peak: -2, ...raised });
});

stage('finished', async () => {
  await op('film.shot', { shot: Object.keys(await shots()), status: 'FINAL' });
});

// ----------------------------------------------------------------------------------------- the build

const t0 = performance.now();
const since = () => ((performance.now() - t0) / 1000).toFixed(0);
let on = !given['--from'];
for (const [name, run] of stages) {
  on ||= name === given['--from'];
  if (!on) continue;
  console.log(`${name} (${since()} s)`);
  await run();
  if (name === given['--to']) {
    await mcp.close();
    process.exit(0);
  }
}
if (!on) throw new Error(`no stage is called ${given['--from']}: ${stages.map(([name]) => name).join(', ')}`);

// ---------------------------------------------------------------------------------------- the checks

const film = await op('film.describe', { detail: false });
const found = await mcp.call('film_check', { project: NAME, motion: true });
for (const f of found.findings) console.log(`${f.severity} ${f.code} ${f.shot ?? ''} ${f.message}`);
// (a call waits 40 s and the next one goes on from there; with its picture the answer is { text, images })
let heard;
do {
  const answer = await mcp.call('film_listen', { project: NAME });
  heard = answer.text ?? answer;
} while (!heard.loudness);
const { loudness } = heard;
console.log(
  `${film.shots.length} shots, ${film.seconds} s; ${found.errors} errors, ${found.warnings} warnings; ` +
    `${loudness.integrated.toFixed(1)} LUFS, true peak ${loudness.true_peak.toFixed(1)} dBTP (${since()} s)`,
);
const wrong = [
  found.errors > 0 && 'the film check finds errors',
  film.shots.length !== 34 && `34 shots were planned, there are ${film.shots.length}`,
  Math.abs(loudness.integrated + 16) > 0.5 && 'the film is not mixed at -16 LUFS',
  loudness.true_peak > -1 && 'the true peak is over -1 dBTP',
].filter(Boolean);
if (wrong.length) throw new Error(wrong.join('; '));

// --------------------------------------------------------------------------------- pictures and film

if (given['--sheet-only']) {
  const { images } = await mcp.call('film_frames', { project: NAME, per_shot: 1, columns: 5, limit: 48 });
  await writeFile(path.join(OUT_DIR, 'contact_sheet.jpg'), Buffer.from(images[0].data, 'base64'));
  console.log(`contact sheet (${since()} s)`);
} else if (!given['--build-only']) {
  const [size, quality] = [given['--size'] ?? '720p', given['--quality'] ?? 'standard'];
  const best = film.shots.find((x) => x.name === '4-050');
  const poster_frame = Math.round(best.film_start + 0.75 * (best.film_end - best.film_start));
  const job = await mcp.call('film_export', {
    project: NAME,
    size,
    quality,
    files: ['poster', 'contact_sheet'],
    poster_frame,
  });
  let r = job;
  while (!['done', 'failed', 'cancelled'].includes(r.status)) {
    r = await mcp.call('export_status', { export: job.export, wait_s: 45 });
    tell(`  ${r.progress?.frames_done ?? 0} of ${job.frames_total} frames (${since()} s)`);
  }
  if (r.status !== 'done') throw new Error(`the export is ${r.status}: ${r.error}`);
  for (const f of r.files) {
    const answer = await fetch(f.url);
    await writeFile(path.join(OUT_DIR, path.basename(f.name)), Buffer.from(await answer.arrayBuffer()));
    console.log(`${f.name}, ${(f.bytes / 1e6).toFixed(1)} MB`);
  }
  for (const line of r.film?.check?.findings ?? []) console.log(`  ${line}`);
}
console.log(`done in ${since()} s`);
await mcp.close();
