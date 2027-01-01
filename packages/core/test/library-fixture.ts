import { insertKeyframe, createFCurve } from '../src/anim/fcurve';
import type { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { renderItems } from '../src/eval/renderables';
import { packProjectFile } from '../src/library';
import { base64Encode } from '../src/util/json';
import { filmEditor, undoManager, type FilmEditor } from './film-script-fixture';

/** A film of two scenes with people, a room, a boat with a wheel that turns, a swarm and a rig of lamps. */
export interface LendingFilm extends FilmEditor {
  mila: string;
  otto: string;
  boat: string;
  wheel: string;
  room: { collection: string; root: string };
}

const SCRIPT = `INT. WORKSHOP - DAY

MILA paints a boat.

MILA
Red. It has to be red.

OTTO watches her.

EXT. HARBOUR - NIGHT

Mila and Otto look at the water.
`;

export function key(
  doc: SceneDoc,
  id: string,
  path: string,
  index: number,
  keys: readonly [number, number][],
): void {
  let curve = createFCurve({ target_type: 'object', target_id: id, path, index });
  for (const [frame, value] of keys) curve = insertKeyframe(curve, frame, value, 'LINEAR');
  doc.setFCurve(curve);
}

const idOf = (doc: SceneDoc, name: string): string => {
  const o = doc.listObjects().find((x) => x.name === name);
  if (!o) throw new Error(`no '${name}' among ${doc.listObjects().map((x) => x.name)}`);
  return o.id;
};

export function box(
  e: FilmEditor,
  name: string,
  location: number[],
  scale: number[],
  parent?: string,
): string {
  const before = new Set(e.doc.listObjects().map((o) => o.id));
  e.ok('mesh.primitive_cube_add', { size: 1 });
  const o = e.doc.listObjects().find((x) => !before.has(x.id))!;
  e.doc.updateObject(o.id, { name, location, scale, ...(parent ? { parent } : {}) } as never);
  return o.id;
}

export function lendingFilm(): LendingFilm {
  const e = filmEditor();
  const { doc, ok } = e;
  ok('film.script_set', { text: SCRIPT });
  ok('film.script_breakdown', { apply: true });
  const room = ok('set.create', {
    kind: 'INTERIOR',
    variant: 'WORKSHOP',
    name: 'Workshop',
    scene: '1',
    density: 0.3,
  });
  ok('character.create', { preset: 'mila', name: 'Mila', location: [1, 0.5, 0] });
  ok('desk.actor_add', { kind: 'elder', name: 'Otto', location: [-1, 0.5, 0] });
  const mila = idOf(doc, 'Mila');
  const otto = idOf(doc, 'Otto');
  ok('film.role', { name: 'Mila', actor: 'Mila', notes: 'Paints everything red' });
  ok('film.role', { name: 'Otto', actor: 'Otto' });
  // what Mila does in this film
  ok('desk.actor_move', { actor: 'Mila', points: [[2.5, 1, 0]], frame_start: 10 });
  ok('desk.actor_look_at', { actor: 'Mila', target: 'Otto', frame: 60 });
  ok('character.expression', { character: 'Mila', expression: 'joy', frame: 30 });
  // a boat that goes somewhere, with a wheel that turns
  const boat = box(e, 'Boat', [3, 1, 0.5], [1, 0.4, 0.5]);
  const wheel = box(e, 'Boat Wheel', [0, 0.6, 0], [0.3, 0.1, 0.3], boat);
  key(doc, boat, 'location', 0, [
    [1, 3],
    [50, 6],
  ]);
  key(doc, wheel, 'rotation_euler', 1, [
    [1, 0],
    [25, Math.PI * 2],
  ]);
  const red = doc.addMaterial({ name: 'Boat Red', base_color: [0.8, 0.05, 0.03, 1] });
  doc.updateObject(boat, { material_slots: [red] });
  e.reports.length = 0;
  return { ...e, mila, otto, boat, wheel, room };
}

/** What `library.append` gets: the whole film as a project file. */
export const lent = (doc: SceneDoc, name = 'The Red Boat'): string =>
  base64Encode(packProjectFile(doc.encodeState(), { name }));

export { filmEditor, undoManager, idOf, type FilmEditor };

/** Every point drawn of some objects at a frame, in the world, by the object's name without its number. */
export function drawn(doc: SceneDoc, ids: ReadonlySet<string>, frame: number): Map<string, number[]> {
  const ev = new SceneEvaluator(doc).evaluate(frame, { forRender: true });
  const out = new Map<string, number[]>();
  for (const it of renderItems(ev, { forRender: true })) {
    if (!ids.has(it.ownerId)) continue;
    const name = doc.getObject(it.ownerId)!.name.replace(/\.\d{3}$/, '');
    const at = out.get(name) ?? [];
    out.set(name, at);
    const m = it.worldMatrix;
    const p = it.mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3)
      for (let k = 0; k < 3; k++)
        at.push(m[k] * p[i] + m[4 + k] * p[i + 1] + m[8 + k] * p[i + 2] + m[12 + k]);
  }
  if (!out.size) throw new Error('nothing is drawn of these objects');
  return out;
}

/** The farthest two drawings lie apart (m); what is only in one of them counts as infinitely far. */
export function apart(a: ReadonlyMap<string, number[]>, b: ReadonlyMap<string, number[]>): number {
  let most = 0;
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    const [p, q] = [a.get(name), b.get(name)];
    if (!p || !q || p.length !== q.length) return Infinity;
    for (let i = 0; i < p.length; i++) most = Math.max(most, Math.abs(p[i] - q[i]));
  }
  return most;
}

/** An object and all that hangs from it. */
export function family(doc: SceneDoc, id: string): Set<string> {
  const out = new Set([id]);
  let n = 0;
  while (out.size !== n) {
    n = out.size;
    for (const o of doc.listObjects()) if (o.parent && out.has(o.parent)) out.add(o.id);
  }
  return out;
}
