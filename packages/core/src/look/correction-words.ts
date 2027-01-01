import { isActor } from '../desk/characters';
import type { CORRECTION_TIES, CorrectionAdjust, CorrectionPlace, LookCorrection } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { ADJUST_FIELDS } from './corrections';
import type { LookPlace } from './places';

/* Corrections with a place, said in words. */

/** The name of an object or a collection. */
export const nameOf = (doc: SceneDoc, id: string): string | null =>
  doc.getObject(id)?.name ?? doc.getCollection(id)?.name ?? null;

const round = (v: number, by = 1000) => Math.round(v * by) / by;

const metres = (v: number) => `${round(v, 100)} m`;

/** What a correction is tied to, in words. */
export function correctionPlaceWords(doc: SceneDoc, w: CorrectionPlace): string {
  const not = (t: (typeof CORRECTION_TIES)[number], words: string) =>
    w.not?.includes(t) ? `all but ${words}` : words;
  const out: string[] = [];
  if (w.who) out.push(not('who', w.who.map((id) => nameOf(doc, id) ?? 'somebody who is gone').join(', ')));
  if (w.depth) {
    const { from, to } = w.depth;
    out.push(
      not(
        'depth',
        from === undefined
          ? `what is nearer than ${metres(to!)}`
          : to === undefined
            ? `what is farther than ${metres(from)}`
            : `what is ${round(from, 100)} to ${metres(to)} away`,
      ),
    );
  }
  if (w.shape) {
    const kind = { ELLIPSE: 'an ellipse', RECTANGLE: 'a rectangle', OUTLINE: 'an outline' }[w.shape.kind];
    const { follow, keys } = w.shape;
    const around = follow && (nameOf(doc, follow) ?? 'something that is gone');
    const face = follow && isActor(doc, follow) ? 'the face of ' : '';
    out.push(
      not(
        'shape',
        kind +
          (around ? ` that goes with ${face}${around}` : '') +
          (keys.length > 1 ? ` in ${keys.length} keys` : ''),
      ),
    );
  }
  if (w.colour) {
    const { hue, hue_range, saturation, brightness } = w.colour;
    const percent = ([a, b]: readonly [number, number]) =>
      `${Math.round(a * 100)} to ${Math.round(b * 100)} %`;
    out.push(
      not(
        'colour',
        [
          hue !== undefined && `hues ${Math.round(hue)}° ± ${Math.round(hue_range ?? 30)}°`,
          saturation && `saturation ${percent(saturation)}`,
          brightness && `brightness ${percent(brightness)}`,
        ]
          .filter(Boolean)
          .join(' with '),
      ),
    );
  }
  return out.join(', only in ') || 'the whole picture';
}

/** What becomes of the light there, in words. */
export function adjustWords(a: CorrectionAdjust): string {
  return ADJUST_FIELDS.flatMap((f) => {
    const v = a[f.key];
    if (v === undefined) return [];
    if (Array.isArray(v)) return [`${f.label.toLowerCase()} × (${v.map((c) => round(c, 100)).join(', ')})`];
    const n = round(v as number, 100);
    switch (f.key) {
      case 'exposure':
        return [`${n > 0 ? '+' : '−'}${Math.abs(n)} stops`];
      case 'temperature':
        return [`${n > 0 ? 'warmer' : 'cooler'} by ${Math.abs(n)}`];
      case 'tint':
        return [`${n > 0 ? 'more magenta' : 'greener'} by ${Math.abs(n)}`];
      default:
        return [`${f.label.toLowerCase()} ${n}`];
    }
  }).join(', ');
}

/** The corrections a place ends up with, for `look.describe`. */
export function correctionList(doc: SceneDoc, place: LookPlace, all: readonly LookCorrection[]) {
  const mine = new Set((place.own?.corrections ?? []).map((c) => c.name));
  return all.map((c) => ({
    name: c.name,
    of: mine.has(c.name) ? place.target : 'above',
    where: correctionPlaceWords(doc, c.where),
    does: adjustWords(c.adjust) || 'nothing yet',
    amount: c.amount,
    ...(c.from !== undefined || c.to !== undefined ? { frames: [c.from ?? null, c.to ?? null] } : {}),
  }));
}
