import { signal, type Signal } from '@preact/signals';
import { fixesOf, type PoseFix, type SceneDoc } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import {
  armaturesOf,
  chosenPin,
  isSame,
  packed,
  pinBars,
  removePin,
  retimePin,
  runPins,
  type Bar,
  type PinBar,
} from './pins';

/*
 * Corrections on top of motion (anim.fix) where time is shown (docs/film-interface.md, "Corrections"): the bars of
 * the chosen figures, beside those of their pins, and what a hand does with one.
 */

export interface FixBar extends Bar {
  kind: 'FIX';
  fix: PoseFix;
}
/** A pin or a correction. */
export type HeldBar = PinBar | FixBar;

/** A correction of a figure, by the name that is its own there. */
export interface FixRef {
  arm: string;
  name: string;
}

const chosen = new WeakMap<object, Signal<FixRef | null>>();

/** The correction somebody has chosen in this project: what they change on top goes into it. */
export function chosenFix(s: Pick<ProjectSession, 'view'>): Signal<FixRef | null> {
  let of = chosen.get(s.view);
  if (!of) chosen.set(s.view, (of = signal(null)));
  return of;
}

/** The corrections of the chosen figures. */
export const fixBars = (doc: SceneDoc, ids: readonly string[]): FixBar[] =>
  packed(
    armaturesOf(doc, ids).flatMap((arm) => {
      const o = doc.getObject(arm)!;
      return fixesOf(o).map((fix): FixBar => ({
        kind: 'FIX',
        arm,
        id: fix.id,
        fix,
        from: fix.from,
        until: fix.until,
        who: o.name,
        words: fix.name,
        lane: 0,
      }));
    }),
  );

/** The pins of the chosen figures and, in rows of their own under them, the corrections. */
export function heldBars(doc: SceneDoc, ids: readonly string[]): HeldBar[] {
  const pins = pinBars(doc, ids);
  const under = Math.max(-1, ...pins.map((b) => b.lane)) + 1;
  return [...pins, ...fixBars(doc, ids).map((b) => ({ ...b, lane: b.lane + under }))];
}

export const isChosen = (s: ProjectSession, b: HeldBar): boolean => {
  if (b.kind === 'PIN') return isSame(chosenPin(s).value, b);
  const ref = chosenFix(s).value;
  return ref?.arm === b.arm && ref.name === b.fix.name;
};

export function chooseBar(s: ProjectSession, b: HeldBar): void {
  if (b.kind === 'PIN') chosenPin(s).value = { arm: b.arm, id: b.id };
  else chosenFix(s).value = { arm: b.arm, name: b.fix.name };
}

/** Changes corrections as a whole: anim.fix_update for one of them. */
export const updateFix = (b: Pick<FixBar, 'arm' | 'fix'>, now: Record<string, unknown>): boolean =>
  !!runPins('anim.fix_update', { object: b.arm, fixes: [b.fix.name], ...now })?.ok;

/** Changes when a pin or a correction holds; false when nothing changes. */
export function retimeBar(b: HeldBar, now: { from: number; until: number }): boolean {
  if (b.kind === 'PIN') return retimePin(b, b, now);
  const [by, longer] = [now.from - b.from, now.until - b.until];
  if (!by && !longer) return false;
  return updateFix(b, by === longer ? { shift: by } : now);
}

/** Takes a pin or a correction out. */
export function removeBar(s: ProjectSession, b: HeldBar): void {
  if (b.kind === 'PIN') return removePin(s, b);
  runPins('anim.fix_remove', { object: b.arm, fixes: [b.fix.name] });
}
