import type { DeskScene } from '../desk/layout';
import { cutHeads, turnToWholeHeads } from '../desk/whole-heads';
import type { ShotData } from '../doc/types';

/*
 * Heads the sides of a shot's picture cut through (desk/whole-heads.ts), told to whoever set its camera, with the turn
 * that has them whole.
 */

/** Whose heads the sides of a shot's picture cut through: "the right side … cuts through Mila's head". Null: nobody's. */
export function cutHeadsTold(scene: DeskScene, shot: ShotData): string | null {
  const cut = shot.camera ? cutHeads(scene, shot, (f) => scene.camera(shot.camera!, f)) : [];
  if (!cut.length) return null;
  const one = cut.every((c) => c.side === cut[0].side);
  const names = cut.map((c) => scene.name(c.id));
  return (
    (one ? `the ${cut[0].side} side of the picture cuts through ` : 'the sides of the picture cut through ') +
    (names.length === 1 ? `${names[0]}'s head` : `the heads of ${names.join(' and ')}`)
  );
}

const round = (v: number): number => Math.round(v * 100) / 100 || 0;

/** What film.camera takes to turn a shot's camera until nobody's head is cut any more; null: a turn is not enough. */
export function turnForHeads(
  scene: DeskScene,
  shot: ShotData,
): { x?: number; y?: number; lens_mm?: number } | null {
  const turn = turnToWholeHeads(scene, shot);
  const lens = scene.camera(shot.camera ?? '', shot.frame_start)?.lens;
  if (!turn || !lens) return null;
  return {
    ...(turn.right ? { x: -round(turn.right) } : {}),
    ...(turn.up ? { y: -round(turn.up) } : {}),
    ...(turn.tighter > 1 ? { lens_mm: Math.round(lens * turn.tighter) } : {}),
  };
}
