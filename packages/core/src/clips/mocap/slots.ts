import type { Vec3 } from '../../math/types';

/*
 * What a bone of a skeleton from anywhere is: 'LeftUpLeg', 'mixamorig:LeftUpLeg', 'Bip01 L Thigh', 'LeftHip' and
 * 'thigh.L' are the same bone of a body. Hands, feet and head are known by their names; what lies between
 * them and the trunk by its place in the chain, because the same word means different bones in different
 * files ('LeftShoulder' is a collar bone in one and an upper arm in another).
 */

export interface RigBone {
  name: string;
  parent: string | null;
  head: Vec3;
  tail: Vec3;
}

const LIMBS = ['shoulder', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'toe'] as const;
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;

/** A bone of a human body, named as the film's own figures name it: 'hips', 'thigh.L', 'index.2.R'. */
export type Slot = string;

/** All bones of a body that motion is carried over to, parents first. */
export const SLOTS: readonly Slot[] = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  ...['L', 'R'].flatMap((S) => LIMBS.map((l) => `${l}.${S}`)),
  ...['L', 'R'].flatMap((S) => FINGERS.flatMap((f) => [1, 2, 3].map((i) => `${f}.${i}.${S}`))),
];

/** What a skeleton must have for a motion to be carried over. */
export const NEEDED: readonly Slot[] = ['hips', 'thigh.L', 'thigh.R', 'shin.L', 'shin.R', 'foot.L', 'foot.R'];

const IGNORED = /^(bip\d*|j|c|def|org|mch|valvebiped|mixamorig\d*|cc|base|jnt|joint|bone|b|bn|sk)$/;

interface Words {
  side: 'L' | 'R' | null;
  /** The words without side, prefixes and numbers, joined. */
  key: string;
  number: number | null;
  /** The digits its name ends with, as they are written. */
  digits: string;
  helper: boolean;
}

/**
 * What the names of a skeleton begin with before they name a bone: 'Skeleton 001_' of
 * 'Skeleton 001_LeftArm'. Ends and added bones may go without it.
 */
function actorPrefix(names: readonly string[]): string {
  const one = names[names.length >> 1] ?? '';
  for (let at = one.length - 1; at > 0; at--) {
    if (!/[^a-z\d]/i.test(one[at])) continue;
    const prefix = one.slice(0, at + 1);
    if (names.length > 3 && names.filter((n) => n.startsWith(prefix)).length > 0.7 * names.length)
      return prefix;
  }
  return '';
}

function wordsOf(full: string, prefix: string): Words {
  const name = prefix && full.startsWith(prefix) ? full.slice(prefix.length) : full;
  const words = name
    .slice(name.lastIndexOf(':') + 1)
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean);
  let side: Words['side'] = null;
  let number: number | null = null;
  const rest: string[] = [];
  for (const w of words) {
    const glued = /^(left|right)([a-z]+)$/.exec(w);
    if (w === 'l' || w === 'left') side = 'L';
    else if (w === 'r' || w === 'right') side = 'R';
    else if (glued) {
      side = glued[1] === 'left' ? 'L' : 'R';
      rest.push(glued[2]);
    } else if (/^\d+$/.test(w)) number = Number(w);
    else rest.push(w);
  }
  const plain = rest.filter((w) => !IGNORED.test(w));
  const key = (plain.length ? plain : rest).join('');
  return {
    side,
    key,
    number,
    digits: /\d*$/.exec(name)![0],
    // ('NeckTwist01' is the neck itself where a neck has two bones)
    helper: /twist|roll|helper|nub|end$|ik|pole|target|effector|tip$/.test(key) && !/^necktwist/.test(key),
  };
}

const HIPS = /^(hips?|pelvis|root|hipsroot)$/;
const HEAD = /^(head|skull)$/;
const NECK = /^neck/;
const HAND = /^(hand|wrist|palm)$/;
const FOOT = /^(foot|ankle)$/;
const TOE = /^(toe|toes|toebase|ball|football)$/;
/** Legs whose feet hang elsewhere: on the root, so that the feet can be put down by hand. */
const THIGH = /^(thigh|upperleg|upleg)$/;
const SHIN = /^(shin|calf|lowerleg|lowleg|leg|knee)$/;
const FINGER =
  /^(?:hand|finger)?(thumb|index|middle|mid|ring|pinky|little)(?:finger)?(?:proximal|intermediate|distal|metacarpal)?$/;
/** Fingers that have a number for a name: 'Bip01 L Finger0' is a thumb, 'Finger11' the second bone of an index. */
const NUMBERED = /^finger$/;
const JOINT_WORDS = ['proximal', 'intermediate', 'distal'];

/**
 * Which bone of a skeleton is which bone of a body. `given` names bones by hand (slot → bone) and wins over what is
 * found.
 */
export function slotsOf(
  bones: readonly RigBone[],
  given: Readonly<Record<string, string>> = {},
): Map<Slot, string> {
  const by = new Map(bones.map((b) => [b.name, b]));
  const prefix = actorPrefix(bones.map((b) => b.name));
  const words = new Map(bones.map((b) => [b.name, wordsOf(b.name, prefix)]));
  const w = (n: string) => words.get(n)!;
  const out = new Map<Slot, string>();
  const taken = new Set<string>();
  const put = (slot: Slot, bone: string | undefined | null) => {
    if (!bone || out.has(slot) || taken.has(bone)) return;
    out.set(slot, bone);
    taken.add(bone);
  };
  for (const [slot, bone] of Object.entries(given)) if (by.has(bone)) put(slot, bone);

  const up = (name: string): string[] => {
    const chain: string[] = [];
    for (let b = by.get(name); b && chain.length < 500; b = b.parent ? by.get(b.parent) : undefined)
      chain.push(b.name);
    return chain;
  };
  const first = (test: (x: Words, name: string) => boolean) =>
    bones.find((b) => !w(b.name).helper && test(w(b.name), b.name))?.name;
  const plainHips = (re: RegExp) => first((x) => !x.side && re.test(x.key));
  put('hips', plainHips(/^(hips?|pelvis)$/) ?? plainHips(HIPS) ?? plainHips(/(hips|pelvis)$/));
  // the head: the word itself, else what the neck carries
  put(
    'head',
    first((x) => !x.side && HEAD.test(x.key)),
  );
  const hips = out.get('hips');

  // from the head down to the hips: neck, chest, spine
  const head = out.get('head');
  const trunk = new Set<string>(hips ? up(hips) : []);
  if (head && hips) {
    const chain = up(head).slice(1);
    const at = chain.indexOf(hips);
    const between = (at < 0 ? [] : chain.slice(0, at)).reverse().filter((n) => !w(n).helper);
    between.forEach((n) => trunk.add(n));
    const necks = between.filter((n) => NECK.test(w(n).key));
    put('neck', necks[0]);
    const back = between.filter((n) => !necks.includes(n));
    if (back.length === 1) put('chest', back[0]);
    else if (back.length > 1) {
      put('chest', back[back.length - 1]);
      put('spine', back[0]);
    }
  }
  /** The bones from the trunk to one bone, the nearest first, without helpers. */
  const limb = (name: string) =>
    up(name)
      .slice(1)
      .filter((n, i, all) => !w(n).helper && !all.slice(0, i + 1).some((x) => trunk.has(x)));

  for (const S of ['L', 'R'] as const) {
    const of = (re: RegExp) => first((x) => x.side === S && re.test(x.key));
    put(`hand.${S}`, of(HAND));
    put(`foot.${S}`, of(FOOT));
    const hand = out.get(`hand.${S}`);
    if (hand) {
      const [fore, upper, collar] = limb(hand);
      put(`forearm.${S}`, fore);
      put(`upper_arm.${S}`, upper);
      put(`shoulder.${S}`, collar);
    }
    const foot = out.get(`foot.${S}`);
    if (foot) {
      const leg = limb(foot);
      const [shin, thigh] = leg.length > 1 ? leg : [of(SHIN), of(THIGH)];
      put(`shin.${S}`, shin);
      put(`thigh.${S}`, thigh);
      put(
        `toe.${S}`,
        of(TOE) ??
          bones.find((b) => b.parent === foot && !w(b.name).helper && /toe|ball/.test(w(b.name).key))?.name,
      );
    }
    // (numbers are names only where they begin at 0, with the thumb)
    const counted = bones.some(
      (b) => w(b.name).side === S && NUMBERED.test(w(b.name).key) && w(b.name).digits === '0',
    );
    for (const f of FINGERS) {
      const list = bones
        .filter((b) => {
          const x = w(b.name);
          const m = x.side === S ? FINGER.exec(x.key) : null;
          if (x.side === S && NUMBERED.test(x.key) && counted) return FINGERS[Number(x.digits[0])] === f;
          const said = m && (m[1] === 'mid' ? 'middle' : m[1] === 'little' ? 'pinky' : m[1]);
          return said === f && !x.key.endsWith('metacarpal');
        })
        .sort((a, b) => up(a.name).length - up(b.name).length);
      const zero =
        list.length > 3 && !NUMBERED.test(w(list[0].name).key) && w(list[0].name).number === 0 ? 1 : 0;
      list.slice(zero, zero + 3).forEach((b, i) => {
        const word = JOINT_WORDS.findIndex((j) => w(b.name).key.endsWith(j));
        put(`${f}.${(word < 0 ? i : word) + 1}.${S}`, b.name);
      });
    }
  }
  return out;
}

/** Bones that a skeleton lacks for motion to be carried over. */
export const missingSlots = (m: ReadonlyMap<Slot, string>): Slot[] => NEEDED.filter((s) => !m.has(s));
