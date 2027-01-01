import type { StateLine } from './store';

/*
 * Which states of a project are kept (docs/storage-and-sync.md "Versions"): all of the last two hours, one an hour for
 * a day, one a day for a month, one a week after that. What somebody named, published or approved stays.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** From what age on only one state is kept in each stretch of time. */
const STEPS: readonly { age: number; every: number }[] = [
  { age: 30 * DAY, every: 7 * DAY },
  { age: DAY, every: DAY },
  { age: 2 * HOUR, every: HOUR },
];

/** Whether a state stays until somebody removes it. */
export const isForever = (s: Pick<StateLine, 'name' | 'why'>): boolean =>
  s.name !== null || /^(?:named|published|approved)\b/.test(s.why);

/** The lines that go by their age: of each stretch of time the last state stays. */
export function tooMany(lines: readonly StateLine[], now: number): Set<string> {
  const gone = new Set<string>();
  const taken = new Set<string>();
  for (const s of [...lines].sort((a, b) => b.time - a.time)) {
    if (s.hidden || isForever(s)) continue;
    const step = STEPS.find((x) => now - s.time > x.age);
    if (!step) continue;
    const key = `${step.every} ${Math.floor(s.time / step.every)}`;
    if (taken.has(key)) gone.add(s.id);
    taken.add(key);
  }
  return gone;
}

/**
 * The lines left when those of `gone` go: a whole state that others are written as changes to stays as a hidden line.
 * Hidden ones nobody needs go too, but for the newest, which the next states will be changes to.
 */
export function without(lines: readonly StateLine[], gone: ReadonlySet<string>): StateLine[] {
  const shown = lines.filter((s) => !s.hidden && !gone.has(s.id));
  const needed = new Set(shown.flatMap((s) => s.base ?? []));
  const newest = lines.reduce<StateLine | null>(
    (best, s) => (!s.base && (!best || s.time >= best.time) ? s : best),
    null,
  );
  return lines.flatMap((s) => {
    if (!s.hidden && !gone.has(s.id)) return [s];
    return needed.has(s.id) || s === newest ? [{ ...s, hidden: true }] : [];
  });
}

/** Lets the oldest states go until all files take `limit` bytes at most; what is to stay stays. */
export function within(lines: readonly StateLine[], limit: number): StateLine[] {
  let left = [...lines];
  const size = (list: readonly StateLine[]) => list.reduce((n, s) => n + s.bytes, 0);
  const oldest = [...lines].filter((s) => !s.hidden && !isForever(s)).sort((a, b) => a.time - b.time);
  for (const s of oldest) {
    if (size(left) <= limit) break;
    left = without(left, new Set([s.id]));
  }
  return left;
}
