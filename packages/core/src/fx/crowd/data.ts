import type { Vec3 } from '../../math/types';
import type { ObjectData } from '../../doc/types';
import type { MeshData } from '../../mesh/types';
import { base64Decode, base64Encode } from '../../util/json';

/*
 * A crowd: many people or animals for the price of a few. Two kinds of objects carry it, both in the field
 * `crowd`: hidden bodies (one light mesh each, with its bones' matrices over a few short loops) and the empty
 * that says who is where and does what. Everything seen at a frame follows from these and the frame alone.
 */

/** What a body does over and over: the matrices of its bones at evenly spaced moments of the loop. */
export interface CrowdLoop {
  name: string;
  /** How long one round takes. */
  seconds: number;
  /** Moments stored; the last one is followed by the first. */
  steps: number;
  /** Way made in a round (m), for loops that walk. */
  stride?: number;
  /** steps × bones × 12 numbers (three rows of a matrix), as base64 of Int16. */
  data: string;
}

/** A body the members of a crowd are copies of; its mesh is the mesh of the object. */
export interface CrowdBody {
  kind: 'BODY';
  bones: number;
  /** Four bones and their weights (0…255) for each vertex, as base64. */
  skin: string;
  /** What each vertex belongs to (CROWD_PARTS), as base64: clothes change their colour from copy to copy. */
  parts: string;
  loops: CrowdLoop[];
  /** Height of the body (m). */
  height: number;
}

export const CROWD_PARTS = ['SKIN', 'HAIR', 'TOP', 'BOTTOM', 'SHOES', 'OTHER'] as const;
export type CrowdPart = (typeof CROWD_PARTS)[number];

/** From `frame` on each member does one of `loops`, beginning up to `spread` frames later. */
export interface CrowdAct {
  frame: number;
  loops: string[];
  spread: number;
  /** A wave: it runs through them from this point (of the crowd's own space) at so many metres a second. */
  from?: Vec3;
  speed?: number;
}

export interface CrowdStanding {
  form: 'STANDING';
  /** x, y, z and heading (radians, 0 looks along −Y) of each member, in the space of the crowd. */
  places: number[];
  acts: CrowdAct[];
}

export interface CrowdWalking {
  form: 'WALKING';
  /** x, y, z of points a constant step apart. */
  way: number[];
  /** A round: the last point is followed by the first. */
  closed: boolean;
  width: number;
  /** m/s */
  speed: number;
  loop: string;
  /** Share of them that come the other way, on the other side. */
  against: number;
}

export interface CrowdFlock {
  form: 'FLOCK';
  /** x, y, z of points a constant step apart, and whether the last leads to the first. */
  way: number[];
  closed: boolean;
  speed: number;
  /** Frame the first of them is at the beginning of the way. */
  start: number;
  /** BALL: a cloud of them; V: two lines behind the leader; LOOSE: each on a way of its own, near the common one. */
  shape: 'BALL' | 'V' | 'LOOSE';
  /** Half sizes of the flock across, along and up (m). */
  spread: Vec3;
  /** How much each strays (m), and how often a second. */
  wander: number;
  rate: number;
  /** Share of the time they glide on still wings. */
  glide: number;
  /** How far they lean into a turn (0…1.5). */
  bank: number;
  /** They keep level like fish and do not climb steeper than this (radians). */
  steep: number;
}

export interface CrowdData {
  kind: 'CROWD';
  /** Ids of the objects with the bodies. */
  bodies: string[];
  count: number;
  seed: number;
  /** Size of the members, from and to (1: as the body is). */
  size: [number, number];
  /** Colours of their tops, scene-linear; none: as each body wears, and shades of it. */
  colors: Vec3[];
  /** All wear what their bodies wear: soldiers, copies of one character. */
  same_clothes?: boolean;
  move: CrowdStanding | CrowdWalking | CrowdFlock;
  /** What the operator was asked for, so that a change of one thing leaves the others. */
  asked?: Record<string, unknown>;
}

/** A copy that belongs to a crowd: its source is a body as it is bent at the frame (`body@loop:moment:dress`). */
export const isCrowdCopy = (i: { sourceId: string }): boolean => i.sourceId.includes('@');

const crowdField = (o: Pick<ObjectData, 'crowd'> | null | undefined) =>
  o?.crowd as { kind?: string } | null | undefined;

export const crowdOf = (o: Pick<ObjectData, 'crowd'> | null | undefined): CrowdData | null =>
  crowdField(o)?.kind === 'CROWD' ? (crowdField(o) as CrowdData) : null;

export const crowdBodyOf = (o: Pick<ObjectData, 'crowd'> | null | undefined): CrowdBody | null =>
  crowdField(o)?.kind === 'BODY' ? (crowdField(o) as CrowdBody) : null;

/** The nine numbers of the turn are kept in steps of 1/8192, the three of the place in steps of 1/4096 m. */
const TURN = 8192;
const PLACE = 4096;

/** Packs matrices given as three rows of four. */
export function packMatrices(m: ArrayLike<number>): string {
  const out = new Int16Array(m.length);
  for (let i = 0; i < m.length; i++)
    out[i] = Math.max(-32767, Math.min(32767, Math.round(m[i] * (i % 4 === 3 ? PLACE : TURN))));
  const bytes = new Uint8Array(m.length * 2);
  const view = new DataView(bytes.buffer);
  out.forEach((v, i) => view.setInt16(i * 2, v, true));
  return base64Encode(bytes);
}

export function unpackMatrices(data: string): Float32Array {
  const bytes = base64Decode(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(bytes.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / (i % 4 === 3 ? PLACE : TURN);
  return out;
}

/** Turns the vertices of `mesh` by the matrices of their bones: `m` holds three rows of four for each bone. */
export function skinned(
  mesh: MeshData,
  skin: Uint8Array,
  m: ArrayLike<number>,
  colors: number[] | null,
): MeshData {
  const p = mesh.positions;
  const out = new Array<number>(p.length);
  for (let v = 0; v * 3 < p.length; v++) {
    const x = p[v * 3];
    const y = p[v * 3 + 1];
    const z = p[v * 3 + 2];
    let X = 0;
    let Y = 0;
    let Z = 0;
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const w = skin[v * 8 + 4 + k];
      if (!w) continue;
      const b = skin[v * 8 + k] * 12;
      sum += w;
      X += w * (m[b] * x + m[b + 1] * y + m[b + 2] * z + m[b + 3]);
      Y += w * (m[b + 4] * x + m[b + 5] * y + m[b + 6] * z + m[b + 7]);
      Z += w * (m[b + 8] * x + m[b + 9] * y + m[b + 10] * z + m[b + 11]);
    }
    out[v * 3] = sum ? X / sum : x;
    out[v * 3 + 1] = sum ? Y / sum : y;
    out[v * 3 + 2] = sum ? Z / sum : z;
  }
  return { ...mesh, positions: out, colors: colors ?? mesh.colors };
}
