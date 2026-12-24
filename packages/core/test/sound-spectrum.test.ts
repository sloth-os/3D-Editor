import { describe, expect, it } from 'vitest';
import { PowerSpectrum, spectrumRows } from '../src';

const RATE = 48000;
const sine = (n: number, freq: number, level = 1, phase = 0) =>
  Float32Array.from({ length: n }, (_, i) => level * Math.sin((2 * Math.PI * freq * i) / RATE + phase));

describe('PowerSpectrum', () => {
  it('is what a plain Fourier transform of the windowed sound gives', () => {
    const n = 64;
    const x = Float32Array.from(
      { length: n },
      (_, i) => Math.sin(i * 1.7) * 0.4 + ((i * 7919) % 13) / 26 - 0.2,
    );
    const out = new Float64Array(n / 2 + 1);
    new PowerSpectrum(n).add(x, 0, out);
    for (let k = 0; k <= n / 2; k++) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < n; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
        re += x[i] * w * Math.cos((2 * Math.PI * k * i) / n);
        im -= x[i] * w * Math.sin((2 * Math.PI * k * i) / n);
      }
      const scale = (k === 0 || k === n / 2 ? 0.25 : 1) / (n / 4) ** 2;
      expect(out[k]).toBeCloseTo((re * re + im * im) * scale, 12);
    }
  });

  it('gives a sine its power at its pitch, whatever its phase, and adds up', () => {
    const s = new PowerSpectrum(1024);
    expect(s.bins).toBe(513);
    expect(s.frequency(64, RATE)).toBe(3000);
    for (const phase of [0, 0.4, Math.PI / 2]) {
      const out = new Float64Array(s.bins);
      s.add(sine(2048, 3000, 0.5, phase), 300, out);
      expect(out[64]).toBeCloseTo(0.25, 6);
      expect(out.indexOf(Math.max(...out))).toBe(64);
      expect(out[80]).toBeLessThan(1e-9);
      s.add(sine(2048, 6000, 0.5, phase), 0, out);
      expect(out[128]).toBeCloseTo(0.25, 6);
      expect(out[64]).toBeCloseTo(0.25, 6);
    }
  });

  it('hears silence before and after a sound', () => {
    const s = new PowerSpectrum(256);
    const out = new Float64Array(s.bins);
    s.add(sine(100, 3000), -400, out);
    s.add(sine(100, 3000), 200, out);
    expect(Math.max(...out)).toBe(0);
    s.add(sine(100, 3000), 50, out);
    expect(Math.max(...out)).toBeGreaterThan(0);
  });

  it('refuses a size it cannot do', () => {
    for (const n of [0, 4, 100, 1000, NaN]) expect(() => new PowerSpectrum(n)).toThrow(/power of two/);
  });
});

describe('spectrumRows', () => {
  it('puts the rows evenly by pitch, the highest first', () => {
    const rows = spectrumRows(8, 50, 12800);
    expect([...rows].map(Math.round)).toEqual([12800, 6400, 3200, 1600, 800, 400, 200, 100, 50]);
  });
});
