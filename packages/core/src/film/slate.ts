import type { TitleStyle } from '../doc/types';
import type { Layer } from './compose';
import { SANS_FACE } from './fonts/face';
import type { FilmShot } from './timeline';
import { layoutTitle } from './title-layout';
import { drawTitle } from './title-picture';
import type { FilmFrame } from './titles';

/*
 * What stands for a shot that has no camera and no storyboard yet: a grey card with its name, its
 * length and what is to happen in it, so that the film can be watched from its first day.
 */

const flat = (x: number, y: number, w: number, h: number, v: number): Layer => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = v;
    data[p + 1] = v + 2;
    data[p + 2] = v + 6;
    data[p + 3] = 255;
  }
  return { x, y, w, h, data };
};

const style = (o: Partial<TitleStyle>): TitleStyle => ({
  font: null,
  size: 0.05,
  color: [0.93, 0.93, 0.9, 1],
  align: 'LEFT',
  x: 0.08,
  y: 0.1,
  tracking: 0,
  leading: 1.3,
  outline: 0,
  outline_color: [0, 0, 0, 1],
  shadow: 0,
  background: [0, 0, 0, 0],
  animation: 'NONE',
  ...o,
});

/** A few words in the middle of a grey picture. */
export function noteLayers(words: readonly string[], width: number, height: number): (Layer | null)[] {
  const picture: FilmFrame = { aspect: width / height, x0: 0, y0: 0, x1: 1, y1: 1 };
  return words.map((text, i) => {
    const st = style({ size: i ? 0.05 : 0.07, align: 'CENTER', x: 0.5, y: 0.45 + i * 0.12 });
    if (!text.trim()) return null;
    return drawTitle(
      { text, style: st, face: SANS_FACE, picture, at: 0, length: 1, fade_in: 0, fps: 24 },
      width,
      height,
    );
  });
}

export function slateLayers(
  s: FilmShot,
  fps: number,
  picture: FilmFrame,
  width: number,
  height: number,
): (Layer | null)[] {
  const inX = (v: number): number => picture.x0 + v * (picture.x1 - picture.x0);
  const inY = (v: number): number => picture.y0 + v * (picture.y1 - picture.y0);
  const wide = (picture.x1 - picture.x0) * picture.aspect;
  const size = Math.min(picture.y1 - picture.y0, wide);
  const show = (text: string, st: Partial<TitleStyle>): Layer | null =>
    drawTitle(
      { text, style: style(st), face: SANS_FACE, picture, at: 0, length: 1, fade_in: 0, fps },
      width,
      height,
    );
  const plan = s.film.plan;
  const head = [s.film.scene && `Scene ${s.film.scene}`, `${(s.length / fps).toFixed(1)} s`]
    .filter(Boolean)
    .join('   ');
  let what = [plan?.text ?? '', ...(plan?.lines ?? []).map((l) => `${l.speaker}: “${l.text}”`)]
    .filter(Boolean)
    .join('\n');
  if (!what) what = s.shot.notes || '';
  // as much of it as the card has room for
  const text = style({ size: size * 0.062, x: inX(0.08), y: 0 });
  const lines = layoutTitle(what.slice(0, 1200), text, picture)
    .runs.map((r) => r.text)
    .slice(0, 6);
  return [
    flat(0, 0, width, height, 44),
    show(s.shot.name, { size: size * 0.13, x: inX(0.08), y: inY(0.16) }),
    show(head, { size: size * 0.042, x: inX(0.08), y: inY(0.33), color: [0.62, 0.64, 0.68, 1] }),
    lines.length ? show(lines.join('\n'), { size: size * 0.062, x: inX(0.08), y: inY(0.66) }) : null,
  ];
}
