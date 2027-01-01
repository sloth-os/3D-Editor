import type { ExpressionName } from '../character/face-controls';
import type { StyleMix } from '../desk/characters/gait-styles';
import type { Act, ActTarget } from './perform-stage';

/*
 * Eyes, faces and bodies as somebody was told (film.perform {direct}), put over what the script alone would have them
 * do: for the time of the direction nothing else of the kind counts, and afterwards it goes on where it would be.
 */

/** What somebody does from a frame on until another, whatever else is planned. */
export interface Command {
  who: string;
  from: number;
  to: number;
  text: string;
  look?: ActTarget;
  face?: { expression: ExpressionName; amount: number };
  posture?: StyleMix;
  /** Hands and arms do nothing of their own. */
  still?: boolean;
  /** How much of a movement of the arms is seen. */
  energy?: number;
}

const HEAD_SHARE = 0.85;

/** The acts with what was commanded in the place of what was planned. */
export function obey(acts: readonly Act[], commands: readonly Command[]): Act[] {
  let out = [...acts];
  for (const c of commands) {
    const { who, text } = c;
    const [from, to] = [Math.round(c.from), Math.round(c.to)];
    if (to <= from) continue;
    /** Takes what there is of a kind out of the time of the command; what would go on after it does so. */
    const instead = (type: 'LOOK' | 'FACE', act: Act): void => {
      let goesOn: Act | null = null;
      const kept: Act[] = [];
      for (const a of out) {
        if (a.type !== type || a.who !== who || a.to <= from || a.from >= to) kept.push(a);
        else {
          if (a.from < from) kept.push({ ...a, to: from });
          if (a.to > to && (!goesOn || a.from > goesOn.from)) goesOn = a;
        }
      }
      kept.push(act);
      if (goesOn) kept.push({ ...goesOn, from: to });
      out = kept;
    };
    const at = { who, from, to, text };
    if (c.look) instead('LOOK', { type: 'LOOK', ...at, target: c.look, head: HEAD_SHARE });
    if (c.face) instead('FACE', { type: 'FACE', ...at, ...c.face });
    if (c.posture) {
      const before = out
        .filter((a) => a.type === 'CARRY' && a.who === who && a.from <= from)
        .sort((a, b) => a.from - b.from)
        .at(-1);
      out = out.filter((a) => a.type !== 'CARRY' || a.who !== who || a.from <= from || a.from >= to);
      const styles = before?.type === 'CARRY' ? before.styles : {};
      const last = to - from > 1 ? { from: to, to: to + 1 } : null;
      out.push({ type: 'CARRY', ...at, to: from + 1, styles: { ...styles, ...c.posture }, feels: text });
      if (last) out.push({ type: 'CARRY', who, text, ...last, styles, feels: 'as before' });
    }
    const arms = (a: Act): boolean =>
      a.type === 'CLIP' && a.upper && a.who === who && a.from >= from && a.from < to;
    if (c.still) out = out.filter((a) => !arms(a));
    if (c.energy !== undefined)
      out = out.map((a) =>
        a.type === 'CLIP' && arms(a)
          ? { ...a, strength: Math.min(1.3, a.strength * (0.5 + 0.5 * c.energy!)) }
          : a,
      );
  }
  return out.sort((a, b) => a.from - b.from);
}
