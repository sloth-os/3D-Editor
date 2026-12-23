import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RECIPE_PEAK,
  SOUND_GENERATORS,
  SOUND_GROUPS,
  clearRenderedRecipes,
  findSoundGenerator,
  measureLoudness,
  recipeInfo,
  renderRecipe,
  type SoundRecipe,
} from '../src';

const recipe = (generator: string, params: Record<string, unknown> = {}, seed = 1): SoundRecipe => ({
  generator,
  params,
  seed,
});

/** Beds are made short here: what holds for four seconds holds for forty. */
const short = (id: string): Record<string, unknown> => (id.startsWith('ambience.') ? { seconds: 5 } : {});

afterEach(() => clearRenderedRecipes());

describe('sound generators', () => {
  it('are listed once each, in every group, with words a person can choose by', () => {
    expect(SOUND_GENERATORS.length).toBeGreaterThanOrEqual(60);
    expect(new Set(SOUND_GENERATORS.map((g) => g.id)).size).toBe(SOUND_GENERATORS.length);
    for (const g of SOUND_GENERATORS) {
      expect(g.id).toMatch(/^(sfx|ambience|voice|music)\.[a-z_]+$/);
      expect(g.about.length).toBeGreaterThan(30);
      // everything has a default, a description and a limit
      expect(g.params.safeParse({}).success, g.id).toBe(true);
      for (const [name, type] of Object.entries(g.params.shape))
        expect((type as { description?: string }).description, `${g.id}.${name}`).toBeTruthy();
      expect(g.params.safeParse({ no_such_parameter: 1 }).success).toBe(false);
    }
    expect(new Set(SOUND_GENERATORS.map((g) => g.group))).toEqual(new Set(SOUND_GROUPS));
  });

  it('are all in the documentation', () => {
    const page = readFileSync(new URL('../../../docs/film-sound.md', import.meta.url), 'utf8');
    for (const g of SOUND_GENERATORS) expect(page).toContain(`\`${g.id}\``);
  });

  for (const group of SOUND_GROUPS)
    it(`make clean sounds at the level of their kind: ${group}`, () => {
      for (const g of SOUND_GENERATORS.filter((x) => x.group === group)) {
        const r = recipe(g.id, short(g.id));
        const info = recipeInfo(r)!;
        const s = renderRecipe(r);
        const [x] = s.channels;
        const n = x.length;
        expect(n / 48000, g.id).toBeCloseTo(info.seconds, 6);
        expect(s.channels.length, g.id).toBe(info.channels);
        const heard = measureLoudness(s);
        const loud = info.loop ? heard.integrated : heard.momentary;
        expect(Math.abs(loud - g.level(info.params)), `${g.id} level ${loud}`).toBeLessThan(1.5);
        let top = 0;
        let sum = 0;
        let step = 0;
        for (let i = 0; i < n; i++) {
          if (Math.abs(x[i]) > top) top = Math.abs(x[i]);
          sum += x[i];
          if (i) step = Math.max(step, Math.abs(x[i] - x[i - 1]));
        }
        expect(top, `${g.id} peak`).toBeLessThanOrEqual(RECIPE_PEAK + 1e-6);
        expect(Math.abs(sum / n), `${g.id} offset`).toBeLessThan(1e-3);
        if (info.loop) {
          // the way from the last sample to the first is one the sound takes anyway
          expect(Math.abs(x[0] - x[n - 1]), `${g.id} seam`).toBeLessThanOrEqual(step);
        } else {
          let end = 0;
          for (let i = n - 480; i < n; i++) end = Math.max(end, Math.abs(x[i]));
          expect(end, `${g.id} tail`).toBeLessThan(top * 0.02);
          expect(Math.abs(x[0]), `${g.id} start`).toBeLessThan(0.05);
        }
        expect(s.accent).toBeGreaterThanOrEqual(0);
        expect(s.accent).toBeLessThanOrEqual(info.seconds);
      }
    }, 60_000);

  it('give the same samples again, and another take for another seed', () => {
    for (const id of ['sfx.footsteps', 'sfx.glass_break', 'sfx.dog', 'sfx.fire']) {
      const a = renderRecipe(recipe(id)).channels[0].slice();
      clearRenderedRecipes();
      renderRecipe(recipe('sfx.pop'));
      const same = (b: Float32Array) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
      expect(same(renderRecipe(recipe(id)).channels[0]), id).toBe(true);
      expect(same(renderRecipe(recipe(id, {}, 2)).channels[0]), id).toBe(false);
    }
  });

  it('put the accent on the loudest moment of a door that creaks and of a bomb with a fuse', () => {
    for (const r of [recipe('sfx.explosion', { kind: 'CARTOON' }), recipe('sfx.door', { action: 'SLAM' })]) {
      const s = renderRecipe(r);
      const [x] = s.channels;
      let at = 0;
      for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > Math.abs(x[at])) at = i;
      expect(Math.abs(at / 48000 - s.accent)).toBeLessThan(0.08);
      expect(s.accent).toBeGreaterThan(0.1);
    }
  });

  it('still make a sound from parameters of another version, and refuse unknown generators', () => {
    const info = recipeInfo(recipe('sfx.engine', { vehicle: 'SPACESHIP', action: 'REV', gone: 1 }))!;
    expect(info.params).toMatchObject({ vehicle: 'CAR', action: 'REV' });
    expect(findSoundGenerator('sfx.nothing')).toBeNull();
    expect(recipeInfo(recipe('sfx.nothing'))).toBeNull();
    expect(() => renderRecipe(recipe('sfx.nothing'))).toThrow(/sfx.nothing/);
  });

  it('keep the last sounds made', () => {
    const r = recipe('sfx.pop');
    expect(renderRecipe(r)).toBe(renderRecipe({ ...r, params: { ...recipeInfo(r)!.params } }));
  });
});
