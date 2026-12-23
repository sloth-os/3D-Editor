/*
 * A limiter that looks ahead: it lowers the level just before a peak and lets it rise after it. The
 * level at any moment depends on the peaks of a fixed stretch around it and on nothing else, so a sound
 * limited in blocks is the sound limited at once.
 */

/** Samples of one cell: peaks and levels are worked out per cell and run straight in between. */
export const LIMIT_CELL = 32;
/** Cells the level needs to go down before a peak (5 ms), and the longest it takes to come back (320 ms). */
export const LIMIT_AHEAD = 8;
export const LIMIT_BEHIND = 480;
/** How fast it comes back: decibels per cell (60 dB per second). */
const RELEASE = (60 * LIMIT_CELL) / 48000;

/** How many cells around a stretch of cells `limitGains` must know the peaks of: before and after it. */
export const LIMIT_BEFORE = LIMIT_BEHIND + LIMIT_AHEAD + 1;
export const LIMIT_AFTER = LIMIT_AHEAD + 1;

/**
 * Levels (gains) at the starts of `count + 1` cells, from the peaks of the cells around them: `peaks[0]`
 * is the peak of the cell LIMIT_BEFORE cells before the first of them, and there are
 * LIMIT_BEFORE + count + LIMIT_AFTER peaks.
 */
export function limitGains(peaks: Float32Array, count: number, ceiling: number): Float32Array {
  const n = peaks.length;
  // decibels each cell has to come down by
  const need = new Float32Array(n);
  let any = false;
  for (let i = 0; i < n; i++)
    if (peaks[i] > ceiling) {
      need[i] = 20 * Math.log10(peaks[i] / ceiling);
      any = true;
    }
  const out = new Float32Array(count + 1).fill(1);
  if (!any) return out;
  // coming back takes its time, but never longer than LIMIT_BEHIND cells
  const held = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!need[i]) continue;
    for (let k = i, v = need[i]; k < n && k - i <= LIMIT_BEHIND && v > 0; k++, v -= RELEASE) {
      if (v > held[k]) held[k] = v;
      else if (need[k] > v) break; // from here on the later peak decides
    }
  }
  // the highest need of the cells ahead, then its mean over as many: the way down is a ramp
  const ahead = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = Math.max(0, i - 1); k <= Math.min(n - 1, i + LIMIT_AHEAD); k++) if (held[k] > v) v = held[k];
    ahead[i] = v;
  }
  for (let c = 0; c <= count; c++) {
    const i = c + LIMIT_BEFORE;
    let sum = 0;
    for (let k = i - LIMIT_AHEAD + 1; k <= i; k++) sum += ahead[k];
    out[c] = 10 ** (-sum / LIMIT_AHEAD / 20);
  }
  return out;
}

/** Limits a whole sound in place: no sample ends above `ceiling`. */
export function limitPeaks(channels: readonly Float32Array[], ceiling: number, loop = false): void {
  const n = channels[0]?.length ?? 0;
  const cells = Math.ceil(n / LIMIT_CELL);
  if (!cells) return;
  const own = new Float32Array(cells);
  let most = 0;
  for (const x of channels)
    for (let i = 0; i < n; i++) {
      const v = Math.abs(x[i]);
      const c = Math.floor(i / LIMIT_CELL);
      if (v > own[c]) own[c] = v;
      if (v > most) most = v;
    }
  if (most <= ceiling) return;
  const peaks = new Float32Array(LIMIT_BEFORE + cells + LIMIT_AFTER);
  for (let i = 0; i < peaks.length; i++) {
    const c = i - LIMIT_BEFORE;
    peaks[i] = loop ? own[((c % cells) + cells) % cells] : (own[c] ?? 0);
  }
  const gains = limitGains(peaks, cells, ceiling);
  if (loop) gains[cells] = gains[0];
  for (const x of channels)
    for (let i = 0; i < n; i++) {
      const c = Math.floor(i / LIMIT_CELL);
      const t = (i - c * LIMIT_CELL) / LIMIT_CELL;
      x[i] *= gains[c] + (gains[c + 1] - gains[c]) * t;
    }
}
