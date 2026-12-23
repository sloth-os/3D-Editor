import * as Y from 'yjs';
import { SceneDoc, createEditorState, createOperatorRegistry, type OperatorContext } from '../src';

/** A short script for the tests of the film's script, coverage and edit. */
export const HARBOUR = `Title: The Paper Boat
Credit: written by
Author: M. Lindqvist
Contact:
    The Harbour Office
    Pier 3

FADE IN:

EXT. HARBOUR - DAWN

Grey water. Fishing boats knock against the pier. A gull sits on a post.

MILA (9) runs down the pier, a PAPER BOAT in her hands. Her yellow coat is too big for her.

She kneels at the edge and sets the boat on the water.

OTTO (70), a fisherman with a pipe, looks up from his net.

OTTO
That won't get far.

MILA
(without looking up)
It only has to get to my dad.

Otto puts down the net. He looks at the paper boat. It is already sinking.

OTTO
And where is your dad?

Mila points at the horizon.

MILA
Out there. He said he'd be back before the snow.

Snow begins to fall. Neither of them says anything.

OTTO
Come. I'll show you something.

CUT TO:

INT. OTTO'S SHED - CONTINUOUS

= Otto shows her the red boat.

A tiny room full of ropes, buoys and glass floats. Dust dances in the light of one window.

Otto pulls a cloth from a table. Under it: a wooden MODEL BOAT, half a metre long, painted red.

Mila gasps.

MILA
Did you make it?

OTTO
A long time ago. For somebody who never came to fetch it.
(beat)
It floats.

Mila touches the tiny sail with one finger.

MILA
Can it carry a letter?

OTTO
It can carry anything you can say in one page.

EXT. HARBOUR - DAY

Mila sets the red boat on the water. A rolled LETTER is tied to its mast. [[Is the letter readable?]]

The wind takes the sail. The boat slips between the fishing boats and out, smaller and smaller.

MILA
(whispering)
Go on.

Otto lays a hand on her shoulder. They watch.

Far out, a ship's HORN sounds. Once. Twice.

Mila stands up.

MILA
Otto! OTTO!

FADE OUT.

> THE END <
`;

export interface FilmEditor {
  doc: SceneDoc;
  /** What operators reported, as 'WARNING: …'. */
  reports: string[];
  ctx: OperatorContext;
  /** Runs an operator that must succeed; its result. */
  ok: (id: string, params?: unknown) => any;
  /** Runs one that must refuse; its sentence. */
  no: (id: string, params?: unknown) => string;
}

/** Undoes what the operators of a project do, call by call. */
export const undoManager = (doc: SceneDoc): Y.UndoManager =>
  new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]), captureTimeout: 0 });

/** An empty project and its operators. */
export function filmEditor(doc: SceneDoc = SceneDoc.create({ empty: true })): FilmEditor {
  const reg = createOperatorRegistry();
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp',
    report: (level: string, message: string) => void reports.push(`${level}: ${message}`),
  };
  const run = (id: string, p?: unknown) => reg.run<any>(ctx, id, p as Record<string, unknown>);
  return {
    doc,
    reports,
    ctx,
    ok(id, p = {}) {
      const r = run(id, p);
      if (!r.ok) throw new Error(`${id}: ${r.error}`);
      return r.result;
    },
    no(id, p = {}) {
      const r = run(id, p);
      if (r.ok) throw new Error(`${id} should have refused ${JSON.stringify(p)}`);
      return r.error ?? '';
    },
  };
}

/** The harbour script with its two people and its two boats on the pier. */
export function harbourFilm(): FilmEditor & { mila: string; otto: string } {
  const e = filmEditor();
  e.ok('film.script_set', { text: HARBOUR });
  e.ok('desk.set_build', { width: 14, depth: 10, interior: false, sky: true });
  e.ok('desk.actor_add', { kind: 'child', name: 'Mila', location: [-0.55, 0, 0], facing_deg: 90 });
  e.ok('desk.actor_add', { kind: 'elder', name: 'Otto', location: [0.65, 0.1, 0], facing_deg: -90 });
  const box = (name: string, location: number[], scale: number[]) => {
    const before = new Set(e.doc.listObjects().map((o) => o.id));
    e.ok('mesh.primitive_cube_add', { size: 1 });
    const o = e.doc.listObjects().find((x) => !before.has(x.id))!;
    e.doc.updateObject(o.id, { name, location, scale } as never);
  };
  box('Paper Boat', [-0.1, -1.2, 0.06], [0.22, 0.1, 0.1]);
  box('Model Boat', [1.6, 0.8, 0.95], [0.5, 0.16, 0.2]);
  e.ok('film.script_breakdown', { apply: true });
  const id = (name: string) => e.doc.listObjects().find((o) => o.name === name)!.id;
  e.reports.length = 0;
  return { ...e, mila: id('Mila'), otto: id('Otto') };
}
