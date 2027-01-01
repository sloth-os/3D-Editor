import { SIDES, type Side } from '../desk/characters/rig';
import type { DriverData } from '../doc/types';
import type { Vec3 } from '../math/types';
import type { FaceMeasures } from './face-measures';
import { LID_KEYS, LID_WIDE_KEYS } from './face-skin';
import { bothSides, faceChannels, FACE_CONTROL_NAMES, type FaceControlName } from './face-controls';
import { under, type ModelRig } from './model-rig';

/*
 * The face of a figure from another program. Its blend shapes have the names of the program they were made
 * for, one shape for both sides here, vowels instead of lips there. What the controls of a face act on
 * (face-keys.ts) is put together from them, on every mesh that has some, so that a smile moves the beard
 * with the lips. The curves of a face lie on one mesh; the others follow it, and so do the shapes that do
 * what bones do in the film's own faces: the jaw, and eyes that have no bones.
 */

/** A shape's name without what programs write round it. */
export interface ShapeName {
  key: string;
  side: Side | null;
}

/** With these a side is a direction: 'mouthLeft' is no left half of anything. */
const WAYS = /^(mouth|jaw|midmouth|tongue|look|eyelook|eyeslook)$/;

export function shapeName(name: string): ShapeName {
  let s = name.trim();
  let side: Side | null = null;
  // (Character Creator: 'Eye_L_Look_R' is the left eye that looks to the right)
  const eye = /Eye_([LR])_Look_(L|R|Up|Down)$/.exec(s);
  if (eye) {
    const way = eye[2].length > 1 ? eye[2].toLowerCase() : eye[2] === eye[1] ? 'out' : 'in';
    return { key: `eyelook${way}`, side: eye[1] as Side };
  }
  const end = /(?:[._\s-](l|r|left|right)|(Left|Right)|([左右]))$/i.exec(s);
  const last = end && (end[1] ?? (/(?:Left|Right)$/.test(s) ? end[2] : undefined) ?? end[3]);
  if (end && last) {
    side = /^(l|左)/i.test(last) ? 'L' : 'R';
    s = s.slice(0, end.index);
  }
  s = s.slice(Math.max(s.lastIndexOf('.'), s.lastIndexOf(':')) + 1);
  s = s.replace(/^[A-Z]\d+_/, '').replace(/^(blendshapes?\d*|bs|shp|morph|arkit)_/i, '');
  const first = /^(?:(l|r|left|right)[._\s-]|(left|right)(?=[A-Z]))/i.exec(s);
  if (!side && first) {
    side = /^l/i.test(first[0]) ? 'L' : 'R';
    s = s.slice(first[0].length);
  }
  const key = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (side && WAYS.test(key)) return { key: key + (side === 'L' ? 'left' : 'right'), side: null };
  return { key, side };
}

/** A part of a brow; 'rest': all of it but what its inner end does by itself already. */
type Zone = 'inner' | 'outer' | 'rest';
/** One shape of the model in a shape of the film: how much of it, and which part of a brow. */
type Source = readonly [name: string, share?: number, zone?: Zone];
/** Shapes that make one together: without the first there is none. */
type Recipe = string | readonly Source[];

/** Whole expressions, where a face has nothing finer. */
const GLAD = ['happy', 'joy', 'fun'] as const;

/** Shapes of one side: the film's name, and what it is made of, the best first. */
const SIDED: Readonly<Record<string, readonly Recipe[]>> = {
  mouthSmile: ['mouthsmile', 'smile', 'mouthcornerup', 'fclmthfun', 'にやり', '口角上げ', ...GLAD],
  mouthFrown: ['mouthfrown', 'frown', 'mouthcornerdown', 'fclmthangry', '口角下げ', 'への字'],
  mouthStretch: ['mouthstretch', [['visemei', 0.8]], 'vwide', 'fclmthi', 'mouthi', 'ih', 'i', 'い'],
  mouthUpperUp: ['mouthupperup', 'mouthupupper', 'upperlipup'],
  mouthLowerDown: ['mouthlowerdown', 'mouthdownlower', 'lowerlipdown'],
  cheekSquint: [
    [['cheeksquint'], ['eyesquint', 0.5]],
    [['cheekraise'], ['eyesquint', 0.5]],
    [['eyesquint', 0.7]],
    [['squint', 0.7]],
  ],
  noseSneer: ['nosesneer', 'nosescrunch', 'nosewrinkle', 'nosecrease'],
  browDown: ['browdown', 'browsdown', 'browdrop', 'browlower', 'fclbrwangry', '怒り', 'angry', 'anger'],
  browInnerUp: [
    'browinnerup',
    'browraiseinner',
    'fclbrwsorrow',
    '困る',
    [['browsup', 1, 'inner']],
    [['browraise', 1, 'inner']],
    [['browup', 1, 'inner']],
    ...(['sad', 'sorrow'] as const),
    [['surprised', 1, 'inner']],
  ],
  browOuterUp: [
    'browouterup',
    'browraiseouter',
    [['browsup', 1, 'outer']],
    [['browraise', 1, 'outer']],
    [['browup', 1, 'outer']],
    [['fclbrwsurprised', 1, 'outer']],
    [['上', 1, 'outer']],
    [['surprised', 1, 'rest']],
  ],
  lidShut: [
    ...(['lidshut', 'eyeblink', 'eyesblink', 'blink', 'eyeclose', 'eyeclosed', 'eyesclosed'] as const),
    ...(['eyesclose', 'fcleyeclose', 'wink', 'まばたき'] as const),
  ],
  lidWide: ['lidwide', 'eyewide', 'eyeswide', 'fcleyesurprised', 'びっくり'],
};

const SINGLE: Readonly<Record<string, readonly Recipe[]>> = {
  mouthPucker: [
    ...(['mouthpucker', 'visemeu', 'kiss'] as const),
    [['mouthnarrow'], ['upperlipout', 0.5], ['lowerlipout', 0.5]],
    ...(['vtighto', 'fclmthu', 'mouthu', 'ou', 'u', 'う'] as const),
  ],
  mouthFunnel: [
    ...(['mouthfunnel', 'visemeo'] as const),
    [
      ['upperlipout', 0.7],
      ['lowerlipout', 0.7],
      ['mouthnarrow', 0.5],
    ],
    ...(['fclmtho', 'moutho', 'oh', 'o', 'お'] as const),
  ],
  mouthPress: [
    ...(['mouthpress', 'visemepp', 'vexplosive'] as const),
    [
      ['upperlipin', 0.6],
      ['lowerlipin', 0.6],
    ],
  ],
  mouthRollUpper: ['mouthrollupper', 'mouthrollinupper', 'upperlipin'],
  mouthRollLower: ['mouthrolllower', 'mouthrollinlower', 'lowerlipin', 'visemeff', 'vdentallip'],
  mouthShrugLower: ['mouthshruglower', 'mouthchinup', [['lowerlipout', 0.7]]],
  mouthLeft: ['mouthleft', 'midmouthleft'],
  mouthRight: ['mouthright', 'midmouthright'],
  cheekPuff: ['cheekpuff', 'puff'],
  tongueOut: ['tongueout'],
  tongueUp: ['tongueup', 'tonguetipup', 'vtongueraise'],
};

/** What bones do in the film's own faces. */
const DRIVEN: Readonly<Record<string, readonly Recipe[]>> = {
  jawOpen: [
    ...(['jawopen', 'mouthopen', 'jawdown', 'visemeaa', 'vopen'] as const),
    ...(['fclmtha', 'moutha', 'aa', 'a', 'あ'] as const),
  ],
  jawLeft: ['jawleft'],
  jawRight: ['jawright'],
  jawForward: ['jawforward', 'jawforeward'],
};
const LOOKS: Readonly<Record<string, Readonly<Record<Side, readonly Recipe[]>>>> = {
  eyeLookUp: both(['eyelookup', 'eyeslookup', 'lookup']),
  eyeLookDown: both(['eyelookdown', 'eyeslookdown', 'lookdown']),
  eyeLookOut: {
    L: ['eyelookout', 'eyeslookleft', 'lookleft'],
    R: ['eyelookout', 'eyeslookright', 'lookright'],
  },
  eyeLookIn: {
    L: ['eyelookin', 'eyeslookright', 'lookright'],
    R: ['eyelookin', 'eyeslookleft', 'lookleft'],
  },
};

function both<T>(x: T): Record<Side, T> {
  return { L: x, R: x };
}

/** Shapes of a whole sound: the jaw goes down in them, which the jaw does by itself in the film. */
const SPOKEN = /^(viseme.+|v[a-z]{4,}|fclmth[aiueo]|mouth[aiueo]|[aiueo]|aa|ih|ou|ee|oh|[あいうえお])$/;

const longSide = (S: Side): string => (S === 'L' ? 'Left' : 'Right');
/** The film's name of a shape of one side. */
const sidedKey = (key: string, S: Side): string =>
  key === 'lidShut' ? LID_KEYS[S] : key === 'lidWide' ? LID_WIDE_KEYS[S] : key + longSide(S);

/** A mesh of the model with its blend shapes (character space). */
export interface ShapedMesh {
  /** Where its vertices lie on the straight figure: x over and over. */
  across: Float64Array;
  /** Its shapes by their names: how far each vertex goes. */
  shapes: ReadonlyMap<string, () => Float32Array>;
}

/** What a mesh has for a face from now on. */
export interface FacedMesh {
  keys: { name: string; shift: Float32Array }[];
  /** Its own shapes that went into them. */
  used: Set<string>;
}

export interface FaceMade {
  meshes: FacedMesh[];
  /** Names of every shape some mesh has now, those that a bone moves apart. */
  acted: Set<string>;
  driven: Set<string>;
}

/** Controls by the shape of the film they are named for: what somebody means who names a shape for a control. */
const NAMED: Readonly<Partial<Record<FaceControlName, readonly string[]>>> = {
  smile: ['mouthSmile'],
  frown: ['mouthFrown'],
  stretch: ['mouthStretch'],
  upperLip: ['mouthUpperUp'],
  lowerLip: ['mouthLowerDown'],
  sneer: ['noseSneer'],
  cheekRaise: ['cheekSquint'],
  squint: ['cheekSquint'],
  wide: ['lidWide'],
  blink: ['lidShut'],
  browRaise: ['browInnerUp:inner', 'browOuterUp:outer'],
  browSad: ['browInnerUp'],
  browOuter: ['browOuterUp'],
  browAngry: ['browDown'],
  jawOpen: ['jawOpen'],
  jawSide: ['jawLeft'],
  jawOut: ['jawForward'],
  mouthO: ['mouthFunnel'],
  pucker: ['mouthPucker'],
  press: ['mouthPress'],
  lipsIn: ['mouthRollUpper', 'mouthRollLower'],
  biteLip: ['mouthRollLower'],
  pout: ['mouthShrugLower'],
  mouthSide: ['mouthLeft'],
  puff: ['cheekPuff'],
  tongueOut: ['tongueOut'],
  tongueUp: ['tongueUp'],
};

const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Names of the film's shapes that can be given by hand besides the controls. */
const KNOWN = new Set([
  ...Object.keys(SIDED),
  ...Object.keys(SINGLE),
  ...Object.keys(DRIVEN),
  ...Object.keys(LOOKS),
]);

/** What somebody names a shape for: the film's shapes (with the side, and the part of a brow), or null. */
export function namedShapes(control: string): { key: string; side: Side | null; zone?: Zone }[] | null {
  const m = /^(\w+?)(?:\.([LR])|(Left|Right))?$/.exec(control);
  if (!m) return null;
  const whole = KNOWN.has(control) || Object.hasOwn(NAMED, control);
  const name = whole ? control : m[1];
  const side = whole ? null : ((m[2] ?? m[3]?.[0] ?? null) as Side | null);
  const keys = Object.hasOwn(NAMED, name) ? NAMED[name as FaceControlName]! : KNOWN.has(name) ? [name] : null;
  return (
    keys &&
    keys.map((k) => {
      const [key, zone] = k.split(':');
      return { key, side, ...(zone ? { zone: zone as Zone } : {}) };
    })
  );
}

/** The shapes that open the mouth of a model, among all it has. */
export function mouthShapes(
  names: readonly string[],
  given: Readonly<Record<string, string>> = {},
): string[] {
  for (const [control, name] of Object.entries(given))
    if (namedShapes(control)?.some((n) => n.key === 'jawOpen')) return [name];
  for (const r of DRIVEN.jawOpen) {
    const found = names.filter((n) => shapeName(n).key === r);
    if (found.length) return found;
  }
  return [];
}

export interface FaceOptions {
  /** Height of the head and where the eyes are (m). */
  H: number;
  eyeX: number;
  /** Its eyes turn with bones, and its jaw with one. */
  eyes: boolean;
  /** Shapes named by hand: control or shape of the film → its own shape. */
  given?: Readonly<Record<string, string>>;
}

/** Puts the shapes of the film's faces together from those a model has. */
export function makeFace(meshes: readonly ShapedMesh[], o: FaceOptions): FaceMade {
  const { H, eyeX } = o;
  // ---- what there is
  const own = new Map<string, ShapeName>();
  for (const m of meshes) for (const n of m.shapes.keys()) own.set(n, shapeName(n));
  const shiftOf = meshes.map((m) => {
    const made = new Map<string, Float32Array>();
    return (name: string) => {
      let s = made.get(name);
      const f = m.shapes.get(name);
      if (!s && f) made.set(name, (s = f()));
      return s;
    };
  });
  // some are named as somebody in front of the figure sees them
  let agree = 0;
  for (const [name, { side }] of own) {
    if (!side) continue;
    let sum = 0;
    let all = 0;
    meshes.forEach((m, i) => {
      const s = shiftOf[i](name);
      for (let v = 0; s && v < m.across.length; v++) {
        const d = Math.abs(s[3 * v]) + Math.abs(s[3 * v + 1]) + Math.abs(s[3 * v + 2]);
        sum += d * m.across[v];
        all += d;
      }
    });
    if (all > 0 && Math.abs(sum / all) > 0.02 * H) agree += sum > 0 === (side === 'L') ? 1 : -1;
  }
  const at = (key: string, side: Side | null): string | undefined => {
    const want = agree < 0 && side ? (side === 'L' ? 'R' : 'L') : side;
    for (const [name, n] of own) if (n.key === key && n.side === want) return name;
    return undefined;
  };

  const out: FacedMesh[] = meshes.map(() => ({ keys: [], used: new Set() }));
  const acted = new Set<string>();
  const driven = new Set<string>();
  /** The part of a shape for one side, for the inner or outer end of a brow. */
  const share = (x: number, half: Side | null, zone?: Zone): number => {
    let w = half ? ease(-0.1 * H, 0.1 * H, half === 'L' ? x : -x) : 1;
    if (zone && zone !== 'rest') {
      const inner = 1 - ease(0.7 * eyeX, 1.5 * eyeX, Math.abs(x));
      w *= zone === 'inner' ? inner : 1 - inner;
    }
    return w;
  };
  interface Used {
    name: string;
    k: number;
    half: Side | null;
    zone?: Zone;
  }
  let jaw: string[] = [];
  const write = (key: string, parts: readonly Used[], spoken: boolean): void => {
    // what the jaw does in a sound is the jaw's
    let off = 0;
    if (spoken && jaw.length) {
      let [dot, size] = [0, 0];
      meshes.forEach((m, i) => {
        const j = jaw.map((n) => shiftOf[i](n)).filter((x) => !!x);
        const p = parts.map((u) => ({ u, s: shiftOf[i](u.name) })).filter((x) => !!x.s);
        if (!j.length || !p.length) return;
        for (let c = 0; c < 3 * m.across.length; c++) {
          let a = 0;
          for (const s of j) a += s[c];
          if (!a) continue;
          let b = 0;
          for (const { u, s } of p) b += u.k * s![c];
          dot += a * b;
          size += a * a;
        }
      });
      off = size > 0 ? Math.min(1, Math.max(0, dot / size)) : 0;
    }
    let any = false;
    meshes.forEach((m, i) => {
      const shift = new Float32Array(3 * m.across.length);
      let far = 0;
      const add = (s: Float32Array | undefined, u: Omit<Used, 'name'>) => {
        if (!s) return;
        for (let v = 0; v < m.across.length; v++) {
          const w = u.k * share(m.across[v], u.half, u.zone);
          if (!w) continue;
          for (let c = 3 * v; c < 3 * v + 3; c++) shift[c] += w * s[c];
        }
      };
      for (const u of parts) {
        add(shiftOf[i](u.name), u);
        if (m.shapes.has(u.name)) out[i].used.add(u.name);
        if (u.zone !== 'rest') continue;
        const inner = out[i].keys.find((k) => k.name === key.replace('Outer', 'Inner'))?.shift;
        for (let c = 0; inner && c < shift.length; c++) shift[c] -= inner[c];
      }
      if (off) for (const n of jaw) add(shiftOf[i](n), { k: -off, half: parts[0].half });
      for (const x of shift) far = Math.max(far, Math.abs(x));
      if (far < 1e-4 * H) return;
      out[i].keys.push({ name: key, shift });
      any = true;
    });
    if (any) (key in DRIVEN || /^eyeLook/.test(key) ? driven : acted).add(key);
  };
  const make = (key: string, side: Side | null, recipes: readonly Recipe[]): boolean => {
    for (const r of recipes) {
      const parts: Used[] = [];
      const sources: readonly Source[] = typeof r === 'string' ? [[r]] : r;
      for (const [source, k = 1, zone] of sources) {
        const exact = at(source, side);
        if (exact) parts.push({ name: exact, k, half: null, zone });
        else if (side) {
          const whole = at(source, null);
          if (whole) parts.push({ name: whole, k, half: side, zone });
        } else
          for (const S of SIDES) {
            const half = at(source, S);
            if (half) parts.push({ name: half, k, half: null, zone });
          }
        if (!parts.length) break;
      }
      if (!parts.length) continue;
      if (key === 'jawOpen') jaw = parts.map((p) => p.name);
      write(side ? sidedKey(key, side) : key, parts, key !== 'jawOpen' && SPOKEN.test(sources[0][0]));
      return true;
    }
    return false;
  };

  // ---- named by hand, then by their names
  const done = new Set<string>();
  const id = (key: string, side: Side | null) => (side ? sidedKey(key, side) : key);
  const hand: { key: string; side: Side | null; zone?: Zone; name: string }[] = [];
  for (const [control, name] of Object.entries(o.given ?? {}))
    for (const n of namedShapes(control) ?? []) hand.push({ ...n, name });
  hand.sort((a, b) => Number(b.key === 'jawOpen') - Number(a.key === 'jawOpen'));
  for (const { key, side, zone, name } of hand) {
    if (/^eyeLook/.test(key) && o.eyes) continue;
    if (key === 'jawOpen') jaw = [name];
    const sided = key in SIDED || key in LOOKS;
    for (const S of sided ? (side ? [side] : SIDES) : [null]) {
      write(id(key, S), [{ name, k: 1, half: S && !side ? S : null, zone }], false);
      done.add(id(key, S));
    }
  }
  const todo = (key: string, S: Side | null, r: readonly Recipe[]) => done.has(id(key, S)) || make(key, S, r);
  for (const [key, r] of Object.entries(DRIVEN)) todo(key, null, r);
  for (const [key, r] of Object.entries(SIDED)) for (const S of SIDES) todo(key, S, r);
  for (const [key, r] of Object.entries(SINGLE)) todo(key, null, r);
  if (!o.eyes) for (const [key, r] of Object.entries(LOOKS)) for (const S of SIDES) todo(key, S, r[S]);
  return { meshes: out, acted, driven };
}

const DEG = Math.PI / 180;

/** What turns a shape that does a bone's work: the channel of the bone, and its value at which the shape is whole. */
function movedBy(key: string, m: FaceMeasures): { channel: string; whole: number } | null {
  const look = /^eyeLook(Up|Down|In|Out)(Left|Right)$/.exec(key);
  if (look) {
    const S = look[2][0] as Side;
    // (the turn about z that looks to the character's left is negative: face-controls.ts)
    const out = (S === 'L' ? -1 : 1) * 33 * DEG;
    if (look[1] === 'Up' || look[1] === 'Down')
      return { channel: `eye.${S}:x`, whole: (look[1] === 'Up' ? -24 : 24) * DEG };
    return { channel: `eye.${S}:z`, whole: look[1] === 'Out' ? out : -out };
  }
  switch (key) {
    case 'jawOpen':
      return { channel: 'jaw:x', whole: 25 * DEG };
    case 'jawLeft':
      return { channel: 'jaw:tx', whole: 0.05 * m.H };
    case 'jawRight':
      return { channel: 'jaw:tx', whole: -0.05 * m.H };
    case 'jawForward':
      return { channel: 'jaw:ty', whole: 0.045 * m.H };
  }
  return null;
}

/** The channels of a face that move something: its shapes, and the bones of jaw, eyes and breath. */
export function faceActs(made: FaceMade, m: FaceMeasures, bones: readonly string[]): string[] {
  const out = new Set(made.acted);
  for (const k of made.driven) {
    const by = movedBy(k, m);
    if (by) out.add(by.channel);
  }
  for (const b of bones) {
    if (b === 'jaw') for (const c of ['x', 'tx', 'ty']) out.add(`jaw:${c}`);
    else if (b === 'breath') for (const c of ['ty', 'tz']) out.add(`breath:${c}`);
    else for (const c of ['x', 'z']) out.add(`${b}:${c}`);
  }
  return [...out].sort();
}

/**
 * The controls of a face that do something, and those that do nothing, by the channels it has. What a control
 * does by the way counts for nothing: an angry brow draws the lids together a little, and without a shape for
 * the brow that would be all there is of it.
 */
export function faceCan(m: FaceMeasures, channels: readonly string[]): { acts: string[]; lacks: string[] } {
  const has = new Set(channels);
  const does = FACE_CONTROL_NAMES.map((c) => faceChannels(m, bothSides({ [c]: 1 })));
  const most = new Map<string, number>();
  for (const d of does) for (const [k, v] of d) most.set(k, Math.max(most.get(k) ?? 0, Math.abs(v)));
  const acts: string[] = [];
  const lacks: string[] = [];
  FACE_CONTROL_NAMES.forEach((c, i) => {
    const shares = [...does[i]].map(([k, v]) => ({ k, share: Math.abs(v) / most.get(k)! }));
    const whole = Math.max(...shares.map((x) => x.share));
    (shares.some((x) => has.has(x.k) && x.share >= whole / 3) ? acts : lacks).push(c);
  });
  return { acts, lacks };
}

/** The drivers of a mesh of a face: its shapes follow those of the mesh the curves lie on, and the bones. */
export function faceDrivers(
  mesh: string,
  keys: readonly string[],
  head: string,
  actor: string,
  m: FaceMeasures,
): DriverData[] {
  const out: DriverData[] = [];
  const path = (k: string) => `shape_keys[${JSON.stringify(k)}].value`;
  for (const k of keys) {
    const by = movedBy(k, m);
    const base = { target_type: 'mesh' as const, target_id: mesh, path: path(k), index: 0, mute: false };
    if (by) {
      const [bone, axis] = by.channel.split(':');
      out.push({
        ...base,
        expression: `max(0, v / ${Number(by.whole.toPrecision(7))})`,
        variables: [
          {
            name: 'v',
            target_type: 'object',
            target_id: actor,
            path: `pose.bones[${JSON.stringify(bone)}].${axis.length > 1 ? 'location' : 'rotation_euler'}`,
            index: 'xyz'.indexOf(axis[axis.length - 1]),
          },
        ],
      });
    } else if (mesh !== head)
      out.push({
        ...base,
        expression: 'v',
        variables: [{ name: 'v', target_type: 'mesh', target_id: head, path: path(k), index: 0 }],
      });
  }
  return out;
}

/** The bones of eyes and jaw a model has, by the film's names. */
export function faceBones(rig: ModelRig): Record<string, string> {
  const head = rig.slots.get('head');
  const out: Record<string, string> = {};
  if (!head) return out;
  const NOT = /lid|brow|lash|target|aim|look|socket|corner|blink|nub|end$|ctrl|bag|cheek|master/i;
  for (const b of under(rig.bones, head)) {
    if (/jaw|mandible/i.test(b) && !/end$|nub|target|ctrl|twist|upper/i.test(b)) out.jaw ??= b;
    if (!/eye/i.test(b) || NOT.test(b)) continue;
    const side = /(?:^|[._\s-])(l|r)(?=[._\s-]|$)|(left|right)/i.exec(b);
    if (side) out[/^l/i.test(side[1] ?? side[2]) ? 'eye.L' : 'eye.R'] ??= b;
  }
  // one eye alone turns nothing anybody would believe
  if (!out['eye.L'] || !out['eye.R']) {
    delete out['eye.L'];
    delete out['eye.R'];
  }
  return out;
}

/**
 * Whether the shape that opens the mouth does all of it: some models turn a bone for the jaw and have a shape that
 * only helps it.
 */
export function shapeOpens(
  meshes: readonly {
    positions: Float64Array;
    weight: Float32Array | undefined;
    shift: Float32Array | undefined;
  }[],
  joint: Readonly<Vec3>,
): boolean {
  let [moved, turned] = [0, 0];
  for (const { positions: p, weight: w, shift: s } of meshes) {
    if (!w) continue;
    for (let v = 0; v < w.length; v++) {
      if (!(w[v] > 0)) continue;
      turned += w[v] * Math.hypot(p[3 * v + 1] - joint[1], p[3 * v + 2] - joint[2]) * Math.sin(25 * DEG);
      if (s) moved += w[v] * Math.hypot(s[3 * v], s[3 * v + 1], s[3 * v + 2]);
    }
  }
  return !(turned > 0) || moved > 0.25 * turned;
}
