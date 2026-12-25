import {
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createOperatorRegistry,
  effectBody,
  faceEvents,
  EFFECT_PRESETS,
  mergeCharacterSpec,
  readSet,
  renderSceneSoftware,
  resolveCharacter,
  type CharacterSpec,
  type OperatorContext,
  type SoftwareRenderOptions,
  type Vec3,
} from '@3d-editor/core';
import type { Answer } from '../../playback/doc-thread';
import type { EffectWish, PersonWish, SetWish, StudioPicture, StudioRequest } from './protocol';

/*
 * The work of the studio worker: each wish gets a scene of its own, made with the same operators the
 * project would use, and is drawn with the renderer of the film. What was made last is kept, so that the
 * expressions of one face, or a turn of one person, do not make the person again.
 */

const registry = createOperatorRegistry();

interface Stage {
  key: string;
  doc: SceneDoc;
  evaluator: SceneEvaluator;
  /** What was made in it. */
  id: string;
  run<T = Record<string, unknown>>(id: string, params: Record<string, unknown>): T;
}

function openStage(key: string): Stage {
  const doc = SceneDoc.create({ empty: true });
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'ui',
    report: () => undefined,
  };
  return {
    key,
    doc,
    evaluator: new SceneEvaluator(doc),
    id: '',
    run<T>(id: string, params: Record<string, unknown>): T {
      const r = registry.run<T>(ctx, id, params);
      if (!r.ok) throw new Error(r.error);
      return r.result as T;
    },
  };
}

const KEPT = 2;
let kept: Stage[] = [];

/** The stage of this name, made by `make` unless it is one of the last used. */
function stageOf(key: string, make: (s: Stage) => void): Stage {
  let s = kept.find((k) => k.key === key);
  if (!s) {
    s = openStage(key);
    make(s);
  }
  kept = [s, ...kept.filter((k) => k !== s)].slice(0, KEPT);
  return s;
}

function shoot(s: Stage, width: number, height: number, more: Partial<SoftwareRenderOptions>): StudioPicture {
  const { data } = renderSceneSoftware(s.doc, {
    width,
    height,
    engine: 'RASTER',
    samples: 2,
    msaa: true,
    shadows: 'scene',
    ao: false,
    resolve: 'tonemap',
    dither: true,
    materialMaps: true,
    filmLight: 'draft',
    evaluator: s.evaluator,
    ...more,
  });
  return { width, height, data: data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data) };
}

/** A wide ground in one colour (scene-linear). */
function ground(s: Stage, color: Vec3): void {
  s.run('mesh.primitive_plane_add', { size: 200 });
  const plane = s.doc.listObjects().find((o) => o.type === 'MESH' && !o.parent)!;
  const m = s.doc.addMaterial({ name: 'Ground', base_color: [...color, 1], roughness: 0.95, metallic: 0 });
  s.doc.updateObject(plane.id, { material_slots: [m] });
}

function sun(s: Stage, energy: number, color: Vec3): void {
  s.run('object.light_add', { type: 'SUN', location: [0, 0, 30] });
  const o = s.doc.listObjects().find((x) => x.type === 'LIGHT')!;
  s.doc.updateLight(o.data!, { energy, color, angle: 0.15 });
  s.doc.updateObject(o.id, { rotation_euler: [0.85, 0, -0.75] });
}

/** Frame a face begins to change at, and the one it is drawn at. */
const FACE_FRAME = 40;
const FOV = 0.42;

function person(w: PersonWish, width: number, height: number): StudioPicture {
  const s = stageOf(`person ${JSON.stringify(w.spec)} ${w.rig ?? ''}`, (t) => {
    t.doc.updateWorld({
      environment: 'NONE',
      color: w.rig ? [0.012, 0.014, 0.02] : [0.3, 0.34, 0.4],
      strength: 1,
    });
    const spec: CharacterSpec = mergeCharacterSpec(w.spec, { detail: w.view === 'body' ? 0 : 1 });
    t.id = t.run<{ character: string }>('character.create', {
      ...spec,
      name: 'P',
      location: [0, 0, 0],
    }).character;
    ground(t, w.rig ? [0.1, 0.1, 0.11] : [0.32, 0.37, 0.44]);
    if (!w.rig) sun(t, 3, [1, 0.95, 0.88]);
  });
  const d = resolveCharacter(w.spec);
  const head = d.height / d.build.heads;
  if (w.expression || w.controls) {
    if (faceEvents(s.doc.getObject(s.id)).length) s.run('character.face_clear', { character: s.id });
    if (w.controls)
      s.run('character.face_key', { character: s.id, controls: w.controls, frame: FACE_FRAME, in: 0 });
    else if (w.expression !== 'neutral')
      s.run('character.expression', { character: s.id, expression: w.expression, frame: FACE_FRAME, in: 0 });
  }
  const target: Vec3 =
    w.view === 'body'
      ? [0, 0, d.height * 0.49]
      : w.view === 'bust'
        ? [0, 0, d.height - head * 0.86]
        : [0, 0, d.height - head * 0.47];
  // hair and hats need room above; a wide picture is cut to the height
  const room = w.view === 'body' ? d.height * 1.2 : head * (w.view === 'bust' ? 2.15 : 1.36);
  const across = w.view === 'body' ? 0.5 * d.height : room * 0.95;
  const tall = Math.max(room, (across * height) / width);
  const away = tall / 2 / Math.tan(FOV / 2);
  const turn = ((w.turn ?? 18) * Math.PI) / 180;
  const position: Vec3 = [
    Math.sin(turn) * away,
    -Math.cos(turn) * away,
    target[2] + away * (w.view === 'body' ? 0.08 : 0.03),
  ];
  if (w.rig && !s.doc.listObjects().some((o) => o.name === 'Studio Rig')) {
    s.run('object.camera_add', { location: position });
    const cam = s.doc.listObjects().find((o) => o.type === 'CAMERA')!;
    s.run('light_rig.add', { rig: w.rig, subject: s.id, camera: cam.id, frame: 1, name: 'Studio Rig' });
  }
  return shoot(s, width, height, {
    frame: FACE_FRAME + 2,
    view: { position, target, fovY: FOV },
    ...(w.rig ? {} : { background: [0.55, 0.61, 0.68, 1] }),
  });
}

function set(w: SetWish, width: number, height: number): StudioPicture {
  const s = stageOf(`set ${JSON.stringify(w.params)}`, (t) => {
    const { scene: _, ...own } = w.params;
    t.id = t.run<{ collection: string }>('set.create', { ...own, name: 'Set', cameras: true }).collection;
  });
  const record = readSet(s.doc, s.id);
  const spots = record?.spots ?? [];
  const cameras = spots.filter((x) => x.kind === 'camera');
  const cam = cameras[(w.camera ?? 0) % Math.max(1, cameras.length)];
  if (!cam?.look) throw new Error('This set has no place for a camera');
  const lens = cam.lens ?? 35;
  return {
    ...shoot(s, width, height, {
      frame: 1,
      view: { position: cam.at, target: cam.look, fovY: 2 * Math.atan((18 / lens) * (height / width)) },
    }),
    facts: {
      cameras: cameras.length,
      marks: spots.length - cameras.length,
      warnings: [],
    },
  };
}

/** Seconds a moving picture of an effect that goes on lasts. */
const EFFECT_SECONDS = 2;

/** When an effect that happens once looks most like itself, as a share of its time. */
const BEST_MOMENT: Record<string, number> = {
  explosion: 0.05,
  splash: 0.16,
  impact_dust: 0.2,
  poof: 0.12,
  confetti: 0.25,
};
/** Effects that are seen from another place than their size suggests: eye and target in metres. */
const EYES: Record<string, { position: Vec3; target: Vec3 }> = {
  fireflies: { position: [0, -4, 1.1], target: [0, 0, 0.9] },
  star_field: { position: [0, 0, 1], target: [0, 4, 3.4] },
  dust_motes: { position: [0, -2, 1.2], target: [0, 0, 1.2] },
  water_rings: { position: [0, -2.6, 1.5], target: [0, 0, 0] },
};
/** What is seen best by day. */
const BY_DAY = new Set(
  (
    'leaves petals confetti sand footstep_dust impact_dust exhaust splash fountain water_rings bubbles ' +
    'waterfall_mist poof chimney_smoke'
  ).split(' '),
);
/** Small things drawn larger, so that a little picture shows them. */
const LARGER = new Set('snow leaves petals embers confetti star_field dust_motes bubbles'.split(' '));

function effect(w: EffectWish, width: number, height: number): StudioPicture {
  const preset = EFFECT_PRESETS[w.params.preset as keyof typeof EFFECT_PRESETS];
  const s = stageOf(`effect ${JSON.stringify(w.params)}`, (t) => {
    const day = BY_DAY.has(w.params.preset);
    t.doc.updateWorld({
      environment: 'NONE',
      color: day ? [0.2, 0.33, 0.5] : [0.022, 0.03, 0.055],
      strength: 1,
    });
    ground(t, day ? [0.2, 0.27, 0.18] : [0.13, 0.14, 0.17]);
    sun(t, day ? 2.6 : 0.5, day ? [1, 0.95, 0.88] : [0.75, 0.85, 1]);
    const { location: _, object: __, ...own } = w.params;
    const o = t.run<{ effect: string }>('fx.add', {
      ...(LARGER.has(w.params.preset) ? { scale: 3.5, intensity: 2.5 } : {}),
      ...own,
      location: [0, 0, w.params.preset === 'thruster' ? 3 : 0],
      frame: preset.kind === 'ONCE' ? 1 : null,
    });
    t.id = o.effect;
  });
  const fps = s.doc.getScene().fps;
  const at = w.at ?? (preset.kind === 'ONCE' ? (BEST_MOMENT[w.params.preset] ?? 0.3) : 0.5);
  const seconds = preset.kind === 'ONCE' ? (preset.seconds ?? 1.5) : EFFECT_SECONDS;
  const frame = preset.kind === 'ONCE' ? 1 + at * seconds * fps : 100 + at * seconds * fps;
  // framed by what is seen over its time, so that a moving picture stands still
  let lo: Vec3 = [-0.4, -0.4, 0];
  let hi: Vec3 = [0.4, 0.4, 0.8];
  const marks = preset.kind === 'ONCE' ? [0.12, 0.3, 0.55] : [0.5];
  const boxes = marks.flatMap((m) => {
    const f = preset.kind === 'ONCE' ? 1 + m * seconds * fps : 100 + m * seconds * fps;
    return effectBody([s.evaluator.evaluate(f)], s.id) ?? [];
  });
  if (boxes.length) {
    lo = [0, 1, 2].map((a) => Math.min(...boxes.map((b) => b.min[a]))) as Vec3;
    hi = [0, 1, 2].map((a) => Math.max(...boxes.map((b) => b.max[a]))) as Vec3;
  }
  const middle: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const wide = Math.max(hi[0] - lo[0], 0.2);
  const tall = Math.max(hi[2] - lo[2], (wide * height) / width, 0.2) * 1.25;
  const away = Math.min(60, tall / 2 / Math.tan(FOV / 2) + (hi[1] - lo[1]) / 4);
  const own = EYES[w.params.preset];
  const view = own
    ? own
    : boxes.length
      ? {
          position: [middle[0], middle[1] - away, Math.max(0.25, middle[2] + away * 0.12)] as Vec3,
          target: middle,
        }
      : { position: [0, -7, 1.7] as Vec3, target: [0, 0, 1.9] as Vec3 };
  return shoot(s, width, height, { frame, view: { ...view, fovY: boxes.length && !own ? FOV : 0.75 } });
}

export function drawWish({ wish, width, height }: Omit<StudioRequest, 'id'>): StudioPicture {
  if (wish.kind === 'person') return person(wish, width, height);
  if (wish.kind === 'set') return set(wish, width, height);
  return effect(wish, width, height);
}

/** Serves the requests that come to the studio worker, or to its stand-in on the page. */
export function serveStudio(post: (r: Answer, transfer: Transferable[]) => void): (r: StudioRequest) => void {
  return (r) => {
    try {
      const result = drawWish(r);
      post({ id: r.id, ok: true, result }, [result.data.buffer]);
    } catch (e) {
      kept = [];
      post({ id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
    }
  };
}
