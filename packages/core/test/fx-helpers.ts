import {
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createOperatorRegistry,
  type EmitterPatch,
  type EvaluatedScene,
  type OperatorContext,
} from '../src/index';

/** A document without objects, and what runs operators on it and evaluates it. */
export function fxScene() {
  const doc = SceneDoc.create({ empty: true });
  const registry = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp',
    report: () => {},
  };
  const run = (id: string, params: unknown = {}) => registry.run<any>(ctx, id, params);
  const ok = (id: string, params: unknown = {}): any => {
    const r = run(id, params);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const evaluator = new SceneEvaluator(doc);
  return {
    doc,
    ctx,
    run,
    ok,
    at: (frame: number): EvaluatedScene => evaluator.evaluate(frame, { forRender: true }),
    /** The same without anything kept from other frames. */
    cold: (frame: number): EvaluatedScene =>
      new SceneEvaluator(SceneDoc.fromUpdate(doc.encodeState())).evaluate(frame, { forRender: true }),
  };
}

export type FxScene = ReturnType<typeof fxScene>;

/** An empty with emitters of these settings; its id. */
export function addEmitters(
  s: FxScene,
  emitters: Record<string, EmitterPatch>,
  object: { location?: [number, number, number]; scale?: number; name?: string } = {},
): string {
  const k = object.scale ?? 1;
  const id = s.doc.addObject({
    type: 'EMPTY',
    name: object.name ?? 'Emitter',
    location: object.location ?? [0, 0, 0],
    scale: [k, k, k],
  });
  s.doc.updateObject(id, {
    particle_systems: Object.entries(emitters).map(([name, emitter]) => ({
      id: `system-${name}`,
      name,
      type: 'EMITTER' as const,
      show_viewport: true,
      show_render: true,
      settings: { instance_type: 'NONE' as const },
      emitter,
    })),
  });
  return id;
}

/** Everything a frame's sprites and copies are, as text to compare. */
export function shown(scene: EvaluatedScene): string {
  return JSON.stringify({
    sprites: scene.sprites.map((b) => [
      b.shape,
      b.count,
      [...b.positions],
      [...b.sizes],
      [...b.colors],
      [...(b.velocities ?? [])],
      [...(b.ages ?? [])],
    ]),
    copies: scene.instances.map((i) => i.matrix),
  });
}

/** Position of every sprite of the first batch. */
export function points(scene: EvaluatedScene, batch = 0): [number, number, number][] {
  const b = scene.sprites[batch];
  if (!b) return [];
  return Array.from({ length: b.count }, (_, i) => [
    b.positions[i * 3],
    b.positions[i * 3 + 1],
    b.positions[i * 3 + 2],
  ]);
}
