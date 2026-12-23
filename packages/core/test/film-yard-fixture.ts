import type { Vec3 } from '../src';
import { filmEditor, type FilmEditor } from './film-script-fixture';

export interface Yard extends FilmEditor {
  /** The collection that is the set. */
  yard: string;
  id: (name: string) => string;
  /** A box of the set: its middle and its size in metres. */
  box: (name: string, at: Vec3, size: Vec3) => string;
  /** A mark of the set, by hand: an empty called 'Mark …'. */
  mark: (name: string, at: Vec3, facing_deg?: number) => string;
  /** Puts somebody into the project, away from everything. */
  actor: (name: string, kind?: string) => string;
}

/**
 * A yard made by hand that is the set of the scenes `numbers` of a script: 30 by 30 m of level ground with its
 * top at 0, open to −Y. Nothing stands on it yet.
 */
export function yardFilm(script: string, numbers: readonly string[] = ['1']): Yard {
  const e = filmEditor();
  const { doc, ok } = e;
  doc.updateScene({ fps: 24 });
  const yard = doc.addCollection({ name: 'Yard' });
  const id = (name: string): string => {
    const o = doc.listObjects().find((x) => x.name === name);
    if (!o) throw new Error(`nothing is called ${name}`);
    return o.id;
  };
  /** The object an operator adds. */
  const added = (operator: string, params: object): string => {
    const before = new Set(doc.listObjects().map((o) => o.id));
    ok(operator, params);
    return doc.listObjects().find((o) => !before.has(o.id))!.id;
  };
  const box = (name: string, location: Vec3, scale: Vec3): string => {
    const o = added('mesh.primitive_cube_add', { size: 1 });
    doc.updateObject(o, { name, location, scale, collection: yard });
    return o;
  };
  const mark = (name: string, location: Vec3, facing = 0): string => {
    const o = added('object.empty_add', {});
    const rotation_euler: Vec3 = [0, 0, (facing * Math.PI) / 180];
    doc.updateObject(o, { name: `Mark ${name}`, location, rotation_euler, collection: yard });
    return o;
  };
  const actor = (name: string, kind = 'man'): string => {
    ok('desk.actor_add', { kind, name });
    return id(name);
  };
  box('Ground', [0, 0, -0.1], [30, 30, 0.2]);
  ok('film.script_set', { text: script });
  for (const number of numbers) ok('film.scene', { number, set: yard });
  e.reports.length = 0;
  return { ...e, yard, id, box, mark, actor };
}

/** Distance on the floor (m). */
export const apart = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
