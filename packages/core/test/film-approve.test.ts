import { beforeEach, describe, expect, it } from 'vitest';
import { getShots } from '../src/desk/shots';
import type { SceneDoc } from '../src/doc/scene-doc';
import { filmChecks } from '../src/film';
import { shownParts } from '../src/film/shown';
import { filmEditor } from './film-script-fixture';

const SCRIPT = `INT. KITCHEN - DAY

ANA and BEN stand at the table.

ANA
Did you hear that?

BEN
It was only the wind.

EXT. YARD - NIGHT

Ana walks to the gate.
`;

let doc: SceneDoc;
let ok: ReturnType<typeof filmEditor>['ok'];
let no: ReturnType<typeof filmEditor>['no'];
let lamp: string;

const shot = (name: string) => getShots(doc).find((s) => s.name === name)!;
const changed = () => filmChecks(doc).filter((f) => f.code === 'approved_changed');

beforeEach(() => {
  ({ doc, ok, no } = filmEditor());
  ok('film.script_set', { text: SCRIPT });
  ok('film.script_breakdown', { apply: true });
  for (const [name, x] of [
    ['ANA', 0],
    ['BEN', 1.4],
  ] as const) {
    const a = ok('desk.actor_add', { kind: name === 'ANA' ? 'woman' : 'man', name, location: [x, 0, 0] }) as { actor: string };
    ok('film.role', { name, actor: a.actor });
  }
  lamp = (
    ok('object.light_add', { type: 'AREA', name: 'Window light', location: [2, -2, 3] }) as { object: string }
  ).object;
  for (const [name, from, to, scene] of [
    ['1-010', 1, 48, '1'],
    ['1-020', 49, 96, '1'],
    ['2-010', 97, 168, '2'],
  ] as const) {
    ok('desk.shot_add', {
      name,
      from_view: { position: [0.7, -4, 1.5], target: [0.7, 0, 1.3], lens_mm: 35 },
      frame_start: from,
      frame_end: to,
      solve: false,
    });
    ok('film.shot', { shot: name, scene });
  }
});

describe('an approved shot', () => {
  it('names what has changed', () => {
    ok('film.approve', { shots: ['1-010'], by: 'Ana' });
    expect(changed()).toEqual([]);
    expect(shownParts(doc, shot('1-010')).map((p) => p[1])).toEqual(
      expect.arrayContaining(['the camera', 'the look', 'the sky', 'ANA', 'BEN', 'Window light']),
    );
    ok('light.properties_set', { object: lamp, energy: 900 });
    expect(changed()).toHaveLength(1);
    expect(changed()[0]!.message).toMatch(
      /^Shot 1-010, approved by Ana on \d{4}-\d\d-\d\d, is no longer as it was: changed: Window light$/,
    );
  });
});
