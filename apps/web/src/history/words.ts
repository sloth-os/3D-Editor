import type { Compared, Version } from './versions';

/** What the window of versions says. */

const MIN = 60_000;
const two = (n: number): string => String(n).padStart(2, '0');

/** The day a list goes under: today, yesterday, or its date. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(now) - day(d)) / (24 * 60 * MIN));
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

export function clock(iso: string): string {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Why a state was kept. `label` names an operator as the menus do. */
export function reason(why: string, label: (operator: string) => string | undefined): string {
  if (why === 'auto') return 'Kept while it was worked on';
  if (why === 'named') return 'Kept by hand';
  if (why === 'exported') return 'A film was exported';
  const before = /^before (\S+)$/.exec(why);
  const name = before && label(before[1]!);
  if (name) return `Before “${name}”`;
  return why.charAt(0).toUpperCase() + why.slice(1);
}

const length = (seconds: number): string =>
  `${Math.floor(Math.round(seconds) / 60)}:${two(Math.round(seconds) % 60)}`;

/** How much there was of it. */
export const counts = (v: Version): string =>
  [
    v.shots ? `${v.shots} ${v.shots === 1 ? 'shot' : 'shots'}, ${length(v.seconds)}` : '',
    `${v.objects} objects`,
  ]
    .filter(Boolean)
    .join(' · ');

export interface Difference {
  /** The shot or the thing it is about; null: the film. */
  name: string | null;
  text: string;
  /** What can be taken back of it. */
  take: { shots: string[] } | { things: string[] } | null;
  /** The shot is in both: pictures can be compared. */
  both: boolean;
}

/** What is otherwise, a row for each, with what can be taken back first. */
export function differences(c: Compared): Difference[] {
  const named = new Set([...c.changed.map((s) => s.shot)]);
  const lineOf = (shot: string): string =>
    c.words.find((w) => w.startsWith(`${shot}: `))?.slice(shot.length + 2) ?? 'otherwise';
  const covered = (w: string): boolean =>
    /^(?:Gone|No longer in the project): /.test(w) || named.has(w.slice(0, Math.max(0, w.indexOf(': '))));
  return [
    ...c.things.gone.map((name) => ({
      name,
      text: 'no longer in the project',
      take: { things: [name] },
      both: false,
    })),
    ...c.gone.map((shot) => ({
      name: shot,
      text: 'no longer in the film',
      take: { shots: [shot] },
      both: false,
    })),
    ...c.changed.map((s) => ({ name: s.shot, text: lineOf(s.shot), take: { shots: [s.shot] }, both: true })),
    ...c.words
      .slice(1)
      .filter((w) => !covered(w))
      .map((text) => ({ name: null, text, take: null, both: false })),
  ];
}
