/* What a level meter shows: levels in dB, their place on its scale, and a needle that falls slowly. */

/** The lowest level a meter shows. */
export const METER_FLOOR = -60;

/** A sample's level in dB, 0 = full scale. */
export const dbOf = (sample: number): number =>
  sample > 1e-3 ? Math.max(METER_FLOOR, 20 * Math.log10(sample)) : METER_FLOOR;

/** Where a level stands on the meter, 0 at the bottom … 1 at 0 dB: the upper 20 dB take the most room. */
export function placeOfDb(db: number): number {
  const x = Math.max(0, Math.min(1, 1 - db / METER_FLOOR));
  return x ** 1.7;
}

/** dB a second a needle falls, and how long the line of the highest level stays (ms). */
const FALL = 24;
const HOLD = 1200;

export class Needle {
  level = METER_FLOOR;
  held = METER_FLOOR;
  private at = 0;
  private heldAt = 0;

  take(db: number, now: number): void {
    const fallen = this.level - (FALL * Math.min(200, now - this.at)) / 1000;
    this.at = now;
    this.level = Math.max(METER_FLOOR, db, fallen);
    if (this.level >= this.held) {
      this.held = this.level;
      this.heldAt = now;
    } else if (now - this.heldAt > HOLD) this.held = Math.max(this.level, this.held - 1);
  }
}
