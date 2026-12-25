/*
 * SMPTE timecode as editing programs write it. At 29.97 and 59.94 frames a second drop-frame timecode leaves out
 * the first numbers of each minute but the tenth, so that it keeps to the clock.
 */

/** Frame numbers dropped a minute at a rate (0: the rate has no drop-frame timecode). */
export function droppedNumbers(fps: number): number {
  const rate = Math.round(fps);
  return (rate === 30 || rate === 60) && Math.abs(fps - (rate * 1000) / 1001) < 0.005 ? rate / 15 : 0;
}

const two = (n: number): string => String(n).padStart(2, '0');

/** hh:mm:ss:ff of a frame; with `drop` hh:mm:ss;ff where the rate has it. */
export function smpteTimecode(frame: number, fps: number, drop = false): string {
  const rate = Math.max(1, Math.round(fps));
  const gone = drop ? droppedNumbers(fps) : 0;
  let f = Math.max(0, Math.round(frame));
  if (gone) {
    const minute = rate * 60 - gone;
    const ten = minute * 10 + gone;
    const rest = f % ten;
    f += Math.floor(f / ten) * 9 * gone + (rest >= rate * 60 ? Math.floor((rest - gone) / minute) * gone : 0);
  }
  const s = Math.floor(f / rate);
  return `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${gone ? ';' : ':'}${two(f % rate)}`;
}

/** The frame of a timecode (a ; or . before the frames: drop-frame); null when it is none. */
export function readSmpte(text: string, fps: number, drop = /[;.]\d+$/.test(text.trim())): number | null {
  const m = /^(\d{1,2})[:;](\d{2})[:;](\d{2})[:;.](\d{2,3})$/.exec(text.trim());
  if (!m) return null;
  const [h, min, s, f] = m.slice(1).map(Number);
  const rate = Math.max(1, Math.round(fps));
  if (min > 59 || s > 59 || f >= rate) return null;
  const minutes = h * 60 + min;
  const gone = drop ? droppedNumbers(fps) : 0;
  return (minutes * 60 + s) * rate + f - gone * (minutes - Math.floor(minutes / 10));
}
