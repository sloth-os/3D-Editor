import type { LookSettings } from '../doc/types';
import type { Vec3 } from '../math/types';
import { completeLook, isNeutralField, LOOK_FIELDS } from './settings';

/*
 * Looks in words: what an operator says of a look to a caller who does not see the picture.
 */

const HUES: readonly (readonly [number, string])[] = [
  [18, 'red'],
  [45, 'orange'],
  [70, 'yellow'],
  [160, 'green'],
  [200, 'teal'],
  [255, 'blue'],
  [290, 'violet'],
  [335, 'pink'],
  [360, 'red'],
];

/** The name of a colour's hue, 'grey' without one. */
export function hueWord(c: Readonly<Vec3>): string {
  const hi = Math.max(...c);
  const lo = Math.min(...c);
  if (!(hi - lo > 0.05 * hi)) return 'grey';
  const [r, g, b] = c;
  const d = hi - lo;
  const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return HUES.find(([to]) => h * 60 <= to)![1];
}

const num = (v: number) => String(Math.round(v * 100) / 100);
const signed = (v: number) => (v > 0 ? `+${num(v)}` : `−${num(-v)}`);
const channels = (v: Readonly<Vec3>) =>
  v.every((c) => c === v[0]) ? num(v[0]) : `(${v.map(num).join(', ')})`;

/** What a look does, in the order of its fields: 'exposure +0.3 stops, warm 0.2, bloom 0.35 …'. */
export function lookWords(from: Partial<LookSettings> | null): string {
  const l = completeLook(from);
  const say: Partial<Record<keyof LookSettings, () => string>> = {
    exposure: () => `exposure ${signed(l.exposure)} stops`,
    temperature: () => `${l.temperature > 0 ? 'warm' : 'cool'} ${num(Math.abs(l.temperature))}`,
    tint: () => `${l.tint > 0 ? 'magenta' : 'green'} tint ${num(Math.abs(l.tint))}`,
    bloom: () => `bloom ${num(l.bloom)} from brightness ${num(l.bloom_threshold)}`,
    distortion: () =>
      `${l.distortion > 0 ? 'barrel' : 'pincushion'} distortion ${num(Math.abs(l.distortion))}`,
    aberration: () => `colour fringes ${num(l.aberration)}`,
    vibrance: () => `vibrance ${signed(l.vibrance)}`,
    lift: () => `lift ${channels(l.lift)}`,
    gamma: () => `gamma ${channels(l.gamma)}`,
    gain: () => `gain ${channels(l.gain)}`,
    shadow_amount: () => `shadows towards ${hueWord(l.shadow_color)} ${num(l.shadow_amount)}`,
    highlight_amount: () => `highlights towards ${hueWord(l.highlight_color)} ${num(l.highlight_amount)}`,
    lut: () => `look-up table at ${num(l.lut_amount)}`,
    grain: () => `grain ${num(l.grain)}`,
    toon: () => `${l.toon} steps of light`,
    outline: () =>
      `${hueWord(l.outline_color) === 'grey' ? 'dark' : hueWord(l.outline_color)} lines ${num(l.outline)} px wide`,
    shafts: () => `light shafts ${num(l.shafts)}`,
  };
  const words = LOOK_FIELDS.filter((f) => !isNeutralField(l, f)).map(
    (f) => say[f.key]?.() ?? `${f.label.toLowerCase()} ${num(l[f.key] as number)}`,
  );
  const parts = l.corrections?.filter((c) => c.amount > 0).length ?? 0;
  if (parts) words.push(`${parts} ${parts === 1 ? 'correction' : 'corrections'} of a part of the picture`);
  return words.length ? words.join(', ') : 'neutral: the picture as it is lit';
}
