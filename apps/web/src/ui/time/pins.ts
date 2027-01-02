import { signal, type Signal } from '@preact/signals';
import {
  FrameState,
  PIN_PARTS,
  armatureOf,
  invert4,
  meshBounds,
  partWords,
  pinBone,
  pinsOf,
  transformPoint3,
  type PosePin,
  type SceneDoc,
  type Vec3,
} from '@3d-editor/core';
import { runResult } from '../../editor/editor';
import { lastOperator } from '../../editor/runner';
import type { ProjectSession } from '../../project/session';

/*
 * Contacts that last (anim.pin) where time is shown (docs/film-interface.md, "Pins"): the pins of the chosen
 * figures as bars, and what a hand does with one.
 */

/** A pin of a figure, by what stays when it is changed. */
export interface PinRef {
  arm: string;
  id: string;
}

/** What of a figure holds from a frame to a frame, as a bar over the time. */
export interface Bar extends PinRef {
  from: number;
  until: number;
  /** Whose it is, and what it is, in words. */
  who: string;
  words: string;
  /** Row of its bar: none lies on another. */
  lane: number;
}

export interface PinBar extends Bar {
  kind: 'PIN';
  pin: PosePin;
}

const chosen = new WeakMap<object, Signal<PinRef | null>>();

/** The pin somebody has chosen in this project: the same in every panel and in the viewport. */
export function chosenPin(s: Pick<ProjectSession, 'view'>): Signal<PinRef | null> {
  let of = chosen.get(s.view);
  if (!of) chosen.set(s.view, (of = signal(null)));
  return of;
}

export const isSame = (a: PinRef | null, b: PinRef | null): boolean =>
  !!a && !!b && a.arm === b.arm && a.id === b.id;

const upper = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** What a pin holds and what on, in words: 'Left hand on Table'. */
export function pinWords(doc: SceneDoc, pin: PosePin): string {
  const on = pin.object ? doc.getObject(pin.object)?.name : null;
  return upper(partWords(pin.part)) + (pin.object ? ` on ${on ?? 'something that is gone'}` : '');
}

/** The part a bone belongs to, for a pin: a finger pins its hand, a shin the knee. */
export function partOfBone(bone: string): string | null {
  const side = /[._]?([LR])$/.exec(bone)?.[1];
  const name = bone.replace(/[._]?[LR]$/, '');
  const part = /^(hand|thumb|index|middle|ring|pinky|palm)/.test(name)
    ? 'hand'
    : /^(foot|toe)/.test(name)
      ? 'foot'
      : /^(forearm|upper_arm)/.test(name)
        ? 'elbow'
        : /^(shin|thigh)/.test(name)
          ? 'knee'
          : name;
  const all: readonly string[] = PIN_PARTS;
  return [side ? `${part}.${side}` : part].find((p) => all.includes(p)) ?? null;
}

/** The armatures of some objects, whichever part of a figure is among them. */
export function armaturesOf(doc: SceneDoc, ids: readonly string[]): string[] {
  const arms = new Set<string>();
  for (const id of ids) {
    const o = doc.getObject(id);
    const arm = o && armatureOf(doc, o);
    if (arm) arms.add(arm.id);
  }
  return [...arms];
}

/** Bars in the order of time, packed into as few rows as they need. */
export function packed<T extends Bar>(bars: readonly T[]): T[] {
  const all = [...bars].sort((a, b) => a.from - b.from || a.until - b.until);
  const ends: number[] = [];
  return all.map((b) => {
    const free = ends.findIndex((end) => end < b.from);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = b.until;
    return { ...b, lane };
  });
}

/** The pins of the chosen figures. */
export const pinBars = (doc: SceneDoc, ids: readonly string[]): PinBar[] =>
  packed(
    armaturesOf(doc, ids).flatMap((arm) => {
      const o = doc.getObject(arm)!;
      return pinsOf(o).map((pin): PinBar => ({
        kind: 'PIN',
        arm,
        id: pin.id,
        pin,
        from: pin.from,
        until: pin.until,
        who: o.name,
        words: pinWords(doc, pin),
        lane: 0,
      }));
    }),
  );

export type PinEnd = 'from' | 'until' | 'both';

/** The frames of a bar that was dragged so far, whole or by an end. */
export function dragged(
  p: Pick<Bar, 'from' | 'until'>,
  end: PinEnd,
  by: number,
): { from: number; until: number } {
  const d = Math.round(by);
  if (end === 'from') return { from: Math.min(p.until, p.from + d), until: p.until };
  if (end === 'until') return { from: p.from, until: Math.max(p.from, p.until + d) };
  return { from: p.from + d, until: p.until + d };
}

/**
 * Runs an operator of pins or corrections from the editor's own controls. These stay beside what they changed, so
 * the panel of the last operator is not opened as well: on a phone it would lie over the figure.
 */
export function runPins(id: string, params: Record<string, unknown>) {
  const r = runResult(id, params, 'ui');
  if (r?.ok) lastOperator.value = null;
  return r;
}

/** Changes when a pin holds; false when nothing changes. */
export function retimePin(
  ref: PinRef,
  was: Pick<PosePin, 'from' | 'until'>,
  now: { from: number; until: number },
): boolean {
  if (now.from === was.from && now.until === was.until) return false;
  return !!runPins('anim.pin_update', { actor: ref.arm, pins: [ref.id], ...now })?.ok;
}

export const removePin = (s: ProjectSession, ref: PinRef): void => {
  const of = chosenPin(s);
  const r = runPins('anim.pin_remove', { actor: ref.arm, pins: [ref.id] });
  if (r?.ok && isSame(of.peek(), ref)) of.value = null;
};

/** As far as a hand may be from a thing for that to be offered as what it holds on to. */
const NEAR_M = 0.35;

/** What a part may hold on to at a frame: the things near by, the nearest first. */
export function thingsNear(
  doc: SceneDoc,
  arm: string,
  part: string,
  frame: number,
  within = NEAR_M,
): { id: string; name: string; far: number }[] {
  const fs = new FrameState(doc, frame);
  const m = fs.boneMatrix(arm, pinBone(part))?.matrix;
  if (!m) return [];
  const at: Vec3 = [m[12], m[13], m[14]];
  return doc
    .listObjects()
    .flatMap((o) => {
      const mesh = o.type === 'MESH' && o.data && !armatureOf(doc, o) ? doc.getMesh(o.data) : null;
      const box = mesh && meshBounds(mesh);
      const world = box && fs.world(o.id);
      if (!world) return [];
      const local = transformPoint3(invert4(world), at);
      const near = local.map((v, i) => Math.max(box.min[i], Math.min(box.max[i], v))) as Vec3;
      const p = transformPoint3(world, near);
      return [{ id: o.id, name: o.name, far: Math.hypot(...p.map((v, i) => v - at[i])) }];
    })
    .filter((t) => t.far < within)
    .sort((a, b) => a.far - b.far)
    .slice(0, 8);
}
