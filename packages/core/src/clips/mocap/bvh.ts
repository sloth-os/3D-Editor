import type { Mat4, Vec3 } from '../../math/types';

/*
 * Reading BVH files, the plain text most motion capture comes in: a skeleton as offsets between joints and,
 * for every frame, the numbers of all channels in the order the joints are listed. The format has no
 * unit and no name for what is up; nothing is guessed here (clips/mocap/take.ts does).
 */

export interface BvhJoint {
  name: string;
  /** Index of the parent; −1 for a root. */
  parent: number;
  offset: Vec3;
  /** Channels in the order of the file: 0–2 position x, y, z; 3–5 rotation about x, y, z. */
  channels: number[];
  /** Where its first channel is in a frame's numbers. */
  first: number;
  /** Offset of its End Site, when the chain ends here. */
  end?: Vec3;
}

export interface Bvh {
  joints: BvhJoint[];
  /** Numbers of one frame. */
  width: number;
  frames: number;
  /** Seconds between two frames. */
  frameTime: number;
  /** frames × width, degrees and the file's lengths. */
  values: Float64Array;
}

/** What is wrong with a file, in words for the person who brought it. */
export class BvhError extends Error {}

export const MAX_BVH_JOINTS = 400;
export const MAX_BVH_VALUES = 40_000_000;

const CHANNELS = ['xposition', 'yposition', 'zposition', 'xrotation', 'yrotation', 'zrotation'];

/** Whether a text begins as a BVH file does. */
export const looksLikeBvh = (text: string): boolean => /^\uFEFF?\s*HIERARCHY\b/i.test(text.slice(0, 200));

export function parseBvh(text: string): Bvh {
  if (!looksLikeBvh(text))
    throw new BvhError(
      'This is no BVH file: one begins with the word HIERARCHY and a skeleton, then MOTION and the frames',
    );
  text = withDecimalPoints(text);
  const split = /^[ \t]*MOTION[ \t\r]*$/im.exec(text);
  if (!split) throw new BvhError('The file has a skeleton but no MOTION part: it is cut off');
  const joints = readHierarchy(text.slice(0, split.index));
  const width = joints.reduce((n, j) => n + j.channels.length, 0);
  if (!width) throw new BvhError('No joint of the file has channels: nothing moves in it');
  const head = /^\s*Frames\s*:\s*(\d+)\s*Frame\s*Time\s*:\s*([-+\d.eE]+)/i.exec(
    text.slice(split.index + split[0].length, split.index + split[0].length + 2000),
  );
  if (!head) throw new BvhError("After MOTION the file must say 'Frames:' and 'Frame Time:'");
  const said = Number(head[1]);
  const frameTime = Number(head[2]);
  if (!(frameTime > 0) || frameTime > 10)
    throw new BvhError(`The file says its frames are ${head[2]} seconds apart, which cannot be`);
  if (said * width > MAX_BVH_VALUES)
    throw new BvhError(`${said} frames of ${width} channels are too many: cut the take into parts`);
  // a number takes two characters at least: what the head says alone reserves no memory
  const values = new Float64Array(Math.min(said * width, Math.ceil(text.length / 2)));
  const count = readNumbers(text, split.index + split[0].length + head[0].length, values);
  const frames = Math.floor(count / width);
  if (!frames) throw new BvhError('The file has no complete frame');
  return { joints, width, frames, frameTime, values: values.subarray(0, frames * width) };
}

/** Files written where numbers have a decimal comma (`Frame Time: 0,0083`), with points instead. */
function withDecimalPoints(text: string): string {
  const seconds = /^[ \t]*Frame[ \t]*Time[ \t]*:[ \t]*\d*,\d/im.test(text);
  const commas =
    seconds ||
    (text.match(/^[ \t]*OFFSET[ \t].*$/gim) ?? []).some((line) => {
      const numbers = line.trim().split(/\s+/).slice(1);
      return numbers.length === 3 && numbers.some((n) => /^[-+]?\d*,\d/.test(n));
    });
  return commas ? text.replace(/(\d),(?=\d)/g, '$1.') : text;
}

function readHierarchy(text: string): BvhJoint[] {
  const joints: BvhJoint[] = [];
  /** Open braces: the joint they belong to, or 'end' for an End Site. */
  const open: (number | 'end')[] = [];
  let next: number | 'end' | null = null;
  let first = 0;
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/[{}]/g, '\n$&\n')
    .split(/\r\n?|\n/);
  const owner = (what: string): number | 'end' => {
    const o = open[open.length - 1];
    if (o === undefined) throw new BvhError(`${what} stands outside of a joint: the skeleton is damaged`);
    return o;
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^HIERARCHY$/i.test(line)) continue;
    if (line === '{') {
      if (next === null) throw new BvhError('A brace opens without a joint: the skeleton is damaged');
      open.push(next);
      next = null;
      continue;
    }
    if (line === '}') {
      if (!open.length) throw new BvhError('A brace closes that was never opened: the skeleton is damaged');
      open.pop();
      continue;
    }
    const [word, ...rest] = line.split(/\s+/);
    switch (word.toUpperCase()) {
      case 'ROOT':
      case 'JOINT': {
        const parent = open.length ? owner(word) : -1;
        if (parent === 'end') throw new BvhError('A joint hangs on an End Site: the skeleton is damaged');
        if (joints.length >= MAX_BVH_JOINTS)
          throw new BvhError(`More than ${MAX_BVH_JOINTS} joints: this is no recording of a figure`);
        const name = rest.join(' ') || `Joint ${joints.length + 1}`;
        const taken = new Set(joints.map((j) => j.name));
        let free = name;
        for (let i = 2; taken.has(free); i++) free = `${name} ${i}`;
        joints.push({ name: free, parent, offset: [0, 0, 0], channels: [], first: 0 });
        next = joints.length - 1;
        break;
      }
      case 'END':
        next = 'end';
        break;
      case 'OFFSET': {
        const v = rest.slice(0, 3).map(Number);
        if (v.length < 3 || !v.every(Number.isFinite))
          throw new BvhError(`'${line}' is no offset: three numbers are needed`);
        const o = owner('OFFSET');
        if (o !== 'end') joints[o].offset = v as Vec3;
        else {
          const of = open[open.length - 2];
          if (typeof of === 'number') joints[of].end = v as Vec3;
        }
        break;
      }
      case 'CHANNELS': {
        const o = owner('CHANNELS');
        if (o === 'end') break;
        const names = rest.slice(1);
        const channels = names.map((n) => CHANNELS.indexOf(n.toLowerCase()));
        const bad = channels.indexOf(-1);
        if (bad >= 0 || channels.length !== Number(rest[0]))
          throw new BvhError(
            bad >= 0
              ? `'${names[bad]}' is no channel of a BVH file`
              : `${joints[o].name} says it has ${rest[0]} channels and names ${channels.length}`,
          );
        joints[o].channels = channels;
        joints[o].first = first;
        first += channels.length;
        break;
      }
      default:
        throw new BvhError(`'${line.slice(0, 60)}' does not belong into the skeleton of a BVH file`);
    }
  }
  if (!joints.length) throw new BvhError('The file has no joints');
  if (open.length) throw new BvhError('The skeleton ends in the middle: the file is cut off');
  return joints;
}

/** Fills `out` with the numbers of a text from a place on; gives how many there were. */
function readNumbers(text: string, at: number, out: Float64Array): number {
  const n = text.length;
  let count = 0;
  while (at < n && count < out.length) {
    while (at < n && text.charCodeAt(at) <= 44 && text.charCodeAt(at) !== 43) at++;
    const from = at;
    while (at < n && text.charCodeAt(at) > 32 && text.charCodeAt(at) !== 44) at++;
    if (at === from) break;
    const v = Number(text.slice(from, at));
    if (!Number.isFinite(v))
      throw new BvhError(`'${text.slice(from, from + 20)}' in the frames is no number`);
    out[count++] = v;
  }
  return count;
}

const RAD = Math.PI / 180;

/** The rotation a joint's channels say at a frame, turned in the order they are listed (3 × 3, by columns). */
export function bvhRotation(b: Bvh, joint: BvhJoint, frame: number): Mat4 {
  let [a0, a1, a2, b0, b1, b2, c0, c1, c2] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  joint.channels.forEach((ch, i) => {
    if (ch < 3) return;
    const v = b.values[frame * b.width + joint.first + i] * RAD;
    const [c, s] = [Math.cos(v), Math.sin(v)];
    if (ch === 3)
      [b0, b1, b2, c0, c1, c2] = [
        b0 * c + c0 * s,
        b1 * c + c1 * s,
        b2 * c + c2 * s,
        c0 * c - b0 * s,
        c1 * c - b1 * s,
        c2 * c - b2 * s,
      ];
    else if (ch === 4)
      [a0, a1, a2, c0, c1, c2] = [
        a0 * c - c0 * s,
        a1 * c - c1 * s,
        a2 * c - c2 * s,
        c0 * c + a0 * s,
        c1 * c + a1 * s,
        c2 * c + a2 * s,
      ];
    else
      [a0, a1, a2, b0, b1, b2] = [
        a0 * c + b0 * s,
        a1 * c + b1 * s,
        a2 * c + b2 * s,
        b0 * c - a0 * s,
        b1 * c - a1 * s,
        b2 * c - a2 * s,
      ];
  });
  return [a0, a1, a2, 0, b0, b1, b2, 0, c0, c1, c2, 0, 0, 0, 0, 1];
}

/** The position channels of a joint at a frame; null when it has none. */
export function bvhPosition(b: Bvh, joint: BvhJoint, frame: number): Vec3 | null {
  if (!joint.channels.some((c) => c < 3)) return null;
  const out: Vec3 = [0, 0, 0];
  joint.channels.forEach((ch, i) => {
    if (ch < 3) out[ch] = b.values[frame * b.width + joint.first + i];
  });
  return out;
}
