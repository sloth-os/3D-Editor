import { z } from 'zod';
import type { SetSwap } from '../doc/film-types';
import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { pollObjectMode } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { suggestNames } from '../operators/params-check';
import { jsonEqual } from '../util/json';
import { rewrite } from './change-operators';
import { checkSetParams, findSet } from './operators';
import { OWN, STANDING, isOutdated, listOwn, readOwn, takeOwn, type OwnAnchor, type OwnModel } from './own';
import { SET_KINDS } from './plan';
import { SET_PROPS, buildProp } from './props';
import { requestOf } from './request';
import { anchorOf, ownInUse, planFor, swapsOf, usualFit } from './swap';
import type { SetPiece, SetPlan, SetScatter } from './types';
import { listSets, objectsOfSet, SET_PROPS_KEYS, type SetRecord } from './write';

/*
 * set.swap: the film's own lamp, door and bench in the place of those of the catalogue (sets/swap.ts).
 */

const FRONTS = { '-Y': 0, '+X': 90, '+Y': 180, '-X': -90 } as const;
const round = (v: number): number => Math.round(v * 1e3) / 1e3;

const swapSchema = z.object({
  what: z
    .union([z.string().trim().min(1).max(200), z.array(z.string().trim().min(1).max(200)).min(1).max(100)])
    .optional()
    .describe(
      "What gives up its place: a model of the catalogue ('bench'), one choice of it ('lamp/FLOOR', 'tableware/CUP'), or " +
        "pieces of the set by key, name or id ('door'; 'key:sofa' where a model has that name too); several as a list. With `remove`, left out: everything",
    ),
  params: z
    .record(z.string(), z.union([z.number(), z.string(), z.boolean()]))
    .default({})
    .describe('Only those of the model that have these parameters: {"form": "FLOOR"}'),
  by: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'What takes it: an object of the project with all that hangs from it, or a collection, by id or name. A thing of the ' +
        'library is brought in first (library_add)',
    ),
  set: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('In this set alone: id of its collection or its root, or its name'),
  film: z.boolean().default(false).describe('In every set of the film, also in those still to be made'),
  fit: z
    .enum(['HEIGHT', 'WIDTH', 'BOX', 'AS_IS'])
    .optional()
    .describe(
      'Its size: as high as what stood there, as wide, as wide and as high (BOX), or as it is modelled. Default: a door BOX, all else HEIGHT',
    ),
  size: z.number().min(0.01).max(100).default(1).describe('That much larger or smaller than `fit` makes it'),
  place: z
    .enum(['AUTO', 'MIDDLE', 'BACK', 'FRONT'])
    .default('AUTO')
    .describe(
      'Which side of it stays where that of the old one was. AUTO: the middle; the back of what stands at a wall',
    ),
  front: z
    .enum(['-Y', '+X', '+Y', '-X'])
    .optional()
    .describe('Where the front of the own model looks, in its own axes; default -Y, or as last given'),
  turn_deg: z
    .number()
    .min(-360)
    .max(360)
    .default(0)
    .describe('Turned from where the old one looked (degrees)'),
  seat: z
    .number()
    .min(0.05)
    .max(5)
    .optional()
    .describe(
      'Height of its seat over its foot, as modelled (m); default: its broadest level at that height',
    ),
  light_at: z
    .array(z.number().min(-100).max(100))
    .length(3)
    .optional()
    .describe(
      'Where its light is: x, y and z from the middle of its foot, its front towards -Y (m, as modelled). Default: ' +
        'where its own lamp hangs, else the middle of what glows',
    ),
  keep_light: z
    .boolean()
    .default(true)
    .describe('The light of a lamp goes on burning in the own one; false: it goes with the old one'),
  keep_source: z
    .boolean()
    .default(false)
    .describe('Leave what was taken visible where it stands; else it is hidden: the sets show its likeness'),
  name: z.string().trim().min(1).max(80).optional().describe('What the own model is called'),
  remove: z
    .boolean()
    .default(false)
    .describe("Bring the catalogue's back; in a set, also where the film says otherwise"),
  renew: z
    .boolean()
    .default(false)
    .describe('The own models were changed: bring every set that shows them up to date'),
});

type Params = z.output<typeof swapSchema>;
type What = Pick<SetSwap, 'model' | 'params' | 'key'>;

/** What a rule is about, in words. */
export const swapWords = (r: What): string =>
  r.key ??
  `${r.model}${Object.keys(r.params ?? {}).length ? ` ${Object.values(r.params!).join(' ')}` : ''}`.trim();

const known = (doc: SceneDoc): SetRecord[] => listSets(doc).filter((s) => SET_KINDS[s.info.kind]);

/** 'lamp/FLOOR': the model and which of its parameters has that choice. */
function modelNamed(text: string): What | null {
  const [id, choice] = text.split('/');
  const def = SET_PROPS.get(id.trim().toLowerCase());
  if (!def) return null;
  if (!choice) return { model: def.id };
  for (const [k, v] of Object.entries(def.schema.shape)) {
    const options = (v as z.ZodDefault<z.ZodEnum>).unwrap?.()?.options as unknown[] | undefined;
    const option = options?.find((q) => String(q).toUpperCase() === choice.trim().toUpperCase());
    if (option !== undefined) return { model: def.id, params: { [k]: option } };
  }
  throw new OperatorError(
    `'${def.id}' has no choice '${choice}': set.catalog {model: '${def.id}'} lists its parameters`,
    'NOT_FOUND',
  );
}

/** The models a plan uses, with how often, before anything is swapped. */
function usedIn(plan: SetPlan): Map<string, number> {
  const out = new Map<string, number>();
  for (const q of [...plan.pieces, ...plan.scatters] as (SetPiece | SetScatter)[]) {
    const model = (q.instead ?? q).model;
    if (!model.startsWith(OWN)) out.set(model, (out.get(model) ?? 0) + 1);
  }
  return out;
}

function whatOf(doc: SceneDoc, set: SetRecord | null, text: string, params: Params['params']): What {
  const more = Object.keys(params).length > 0;
  const exact = /^key:\s*(.+)$/.exec(text)?.[1];
  if (exact !== undefined) {
    if (!set) return { key: exact };
    const piece = objectsOfSet(doc, set.root).find((o) => o.custom_props[SET_PROPS_KEYS.key] === exact);
    if (piece) return { key: exact };
    throw new OperatorError(
      `'${set.name}' has no piece with the key '${exact}': set.describe {objects: true} lists them`,
      'NOT_FOUND',
    );
  }
  const model = modelNamed(text);
  if (set && !(model && (more || text.includes('/')))) {
    const parts = objectsOfSet(doc, set.root).filter(
      (o) => typeof o.custom_props[SET_PROPS_KEYS.placed] === 'string',
    );
    const key = (o: (typeof parts)[number]): string => String(o.custom_props[SET_PROPS_KEYS.key]);
    const piece =
      parts.find((o) => o.id === text || key(o) === text) ??
      (model ? undefined : parts.find((o) => o.name.toLowerCase() === text.toLowerCase()));
    // a key that is a model's id as well means all of that model
    if (piece && !model) return { key: key(piece) };
  }
  if (!model) {
    const sets = set ? [set] : known(doc);
    const used = new Set(sets.flatMap((s) => [...usedIn(planFor(doc, requestOf(s), s.info.extras)).keys()]));
    const near = suggestNames(text, [...SET_PROPS.keys()]);
    throw new OperatorError(
      `${set ? `'${set.name}' has no piece '${text}', and there` : 'There'} is no model of that name` +
        `${near.length ? ` (did you mean ${near.join(' or ')}?)` : ''}. ` +
        `${set ? 'Models in it' : 'Models in the sets of the film'}: ${[...used].sort().join(', ') || 'none yet'}. ` +
        (set ? 'set.describe {objects: true} lists its pieces by key' : 'Pieces of one set need `set`'),
      'NOT_FOUND',
    );
  }
  if (!more) return model;
  const all = { ...model.params, ...params };
  checkSetParams(model.model!, SET_PROPS.get(model.model!)!.schema, all);
  return { model: model.model, params: all };
}

const alike = (a: What, b: What): boolean =>
  a.model === b.model && a.key === b.key && jsonEqual(a.params ?? {}, b.params ?? {});

/** What a rule takes the place of in a plan: its prop, for the anchor of the own model. */
function example(
  doc: SceneDoc,
  sets: readonly SetRecord[],
  w: What,
): { model: string; params: Record<string, unknown> } | null {
  if (w.key === undefined) return { model: w.model!, params: w.params ?? {} };
  for (const s of sets) {
    const plan = planFor(doc, requestOf(s), s.info.extras);
    const p = plan.pieces.find((q) => q.key === w.key);
    if (p) return p.instead ?? p;
  }
  return null;
}

function swap(ctx: OperatorContext, p: Params) {
  const { doc } = ctx;
  if (p.set && p.film) throw new OperatorError('Give `set` or film: true, not both', 'INVALID_PARAMS');
  const set = p.set ? findSet(doc, p.set) : null;
  if (p.renew) return renewAll(ctx, set);
  if (!set && !p.film)
    throw new OperatorError(
      'Say where: `set` for one place, or film: true for every set of the film',
      'INVALID_PARAMS',
    );
  if (!p.remove && (!p.what || !p.by))
    throw new OperatorError(
      'Say what gives up its place (`what`) and what takes it (`by`)',
      'INVALID_PARAMS',
    );
  const sets = set ? [set] : known(doc);
  const list = p.what === undefined ? [] : [p.what].flat();
  const whats = list.map((t) => whatOf(doc, set, t, p.params));
  if (!set && whats.some((w) => w.key !== undefined))
    throw new OperatorError('A single piece belongs to one set: give `set`', 'INVALID_PARAMS');
  const film = doc.getFilm();
  const had = set ? (set.info.extras?.swaps ?? []) : (film.set_swaps ?? []);
  const warnings: string[] = [];
  let hidden: string[] = [];
  const models = new Map<string, OwnModel>();
  let rules: SetSwap[];
  if (p.remove) {
    rules = whats.length ? had.filter((r) => !whats.some((w) => alike(r, w))) : [];
    // in this set the catalogue's stays although the film has its own
    if (set)
      for (const w of whats)
        if (
          (film.set_swaps ?? []).some(
            (r) => r.own && (alike(r, w) || (w.key === undefined && r.model === w.model)),
          )
        )
          rules.push({ ...w, own: null, fit: 'AS_IS' });
    if (jsonEqual(rules, had))
      throw new OperatorError(
        `Nothing is swapped ${list.length ? `for ${list.join(', ')} ` : ''}${set ? `in '${set.name}'` : 'in the whole film'}${
          had.length ? `. Swapped: ${had.map(swapWords).join(', ')}` : ''
        }`,
        'NOT_FOUND',
      );
  } else {
    const fresh = whats.map((w): SetSwap => {
      const at = example(doc, sets, w);
      const anchor: OwnAnchor = at ? anchorOf(at.model, buildProp(at.model, at.params)) : STANDING;
      const k = JSON.stringify(anchor);
      let own = models.get(k);
      if (!own) {
        const got = takeOwn(
          doc,
          p.by!,
          anchor,
          {
            ...(p.front ? { front: (FRONTS[p.front] * Math.PI) / 180 } : {}),
            ...(p.seat === undefined ? {} : { seat: p.seat }),
            ...(p.light_at ? { light_at: p.light_at as Vec3 } : {}),
            ...(p.name ? { name: p.name } : {}),
          },
          { frame: ctx.state.frame, hide: !p.keep_source },
        );
        own = got.own;
        models.set(k, own);
        warnings.push(...got.warnings);
        hidden = [...new Set([...hidden, ...got.hidden])];
      }
      return {
        ...w,
        own: own.id,
        fit: p.fit ?? usualFit(at?.model ?? ''),
        ...(p.size === 1 ? {} : { size: p.size }),
        ...(p.place === 'AUTO' ? {} : { place: p.place }),
        ...(p.turn_deg ? { turn_deg: p.turn_deg } : {}),
        ...(p.keep_light ? {} : { light: false }),
      };
    });
    rules = [...had.filter((r) => !fresh.some((f) => alike(f, r))), ...fresh];
  }
  if (!set) doc.updateFilm({ set_swaps: rules });
  const own = new Set([...models.values()].map((m) => m.id));
  const done = sets.map((s) => {
    const { swaps: _s, ...rest } = s.info.extras ?? {};
    const extras = set ? { ...rest, ...(rules.length ? { swaps: rules } : {}) } : (s.info.extras ?? {});
    return { s, r: rewrite(ctx, s, requestOf(s), extras) };
  });
  const answer = done.flatMap(({ s, r }) => {
    const mine = r.plan.pieces.filter((q) => own.has(q.model.slice(OWN.length)));
    const strewn = r.plan.scatters.filter((q) => own.has(q.model.slice(OWN.length)));
    const scales = mine.map((q) => (typeof q.scale === 'number' ? q.scale : q.scale[2]));
    for (const w of r.plan.warnings) if (/ own (?:model|that stands)/.test(w)) warnings.push(w);
    if (!p.remove && !mine.length && !strewn.length) return [];
    return [
      {
        set: s.collection,
        name: s.name,
        ...(p.remove
          ? {}
          : {
              pieces: mine.length,
              ...(strewn.length ? { copies: strewn.reduce((n, q) => n + q.points.length / 3, 0) } : {}),
              ...(scales.length
                ? { shown_at: [round(Math.min(...scales)), round(Math.max(...scales))] }
                : {}),
              keys: mine.slice(0, 20).map((q) => q.key),
            }),
        faces: r.made.faces,
        ...(r.made.kept.length ? { kept: [...new Set(r.made.kept)].sort() } : {}),
      },
    ];
  });
  if (!p.remove && !answer.length)
    warnings.push(
      `Nothing of ${list.join(', ')} stands in ${set ? `'${set.name}'` : 'the sets there are'} now: the rule holds when something does`,
    );
  for (const a of answer) {
    const [least, most] = a.shown_at ?? [1, 1];
    if (least < 0.2 || most > 5)
      warnings.push(
        `In '${a.name}' the own model is shown at ${least} to ${most} times the size it was modelled in: was it made in metres?`,
      );
    else if (most > 1.5 * least)
      warnings.push(
        `In '${a.name}' it stands for things of several sizes and is shown at ${least} to ${most} times its own (${(a.keys ?? []).join(', ')}): name one alone by its key ('key:${a.keys![0]}'), or its \`params\``,
      );
  }
  for (const w of new Set(warnings)) ctx.report('WARNING', w);
  return {
    ...(models.size ? { models: [...models.values()].map(ownLine) } : {}),
    sets: answer,
    ...(p.remove ? { back: whats.length ? whats.map(swapWords) : had.map(swapWords) } : {}),
    ...(hidden.length ? { hidden: hidden.map((id) => doc.getObject(id)!.name) } : {}),
    swaps: rules.map((r) => swapLine(doc, r)),
    ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}),
  };
}

/** One own model in an answer. */
export const ownLine = (m: OwnModel) => ({
  object: m.id,
  name: m.name,
  faces: m.built.mesh.faces.length,
  size: [0, 1, 2].map((k) => round(m.built.max[k] - m.built.min[k])),
  ...(m.light_at || m.light ? { light_at: (m.light_at ?? m.light)!.map(round) } : {}),
});

/** One rule in an answer. */
export const swapLine = (doc: SceneDoc, r: SetSwap) => ({
  what: swapWords(r),
  by: r.own ? (readOwn(doc, r.own)?.name ?? 'a model that is gone') : 'the catalogue',
  ...(r.own ? { fit: r.fit } : {}),
});

function renewAll(ctx: OperatorContext, set: SetRecord | null) {
  const { doc } = ctx;
  const used = ownInUse(doc);
  const changed = listOwn(doc).filter((m) => used.has(m.id) && isOutdated(doc, m));
  const ids = new Set(changed.map((m) => m.id));
  const uses = (s: SetRecord): boolean =>
    [
      ...swapsOf(doc, s.info.extras).map((r) => r.own ?? ''),
      ...(s.info.extras?.dress ?? []).flatMap((d) => (d.items ?? []).map((q) => q.model.slice(OWN.length))),
    ].some((id) => ids.has(id));
  const sets = (set ? [set] : known(doc)).filter(uses);
  const done = sets.map((s) => {
    const { made } = rewrite(ctx, s, requestOf(s), s.info.extras ?? {});
    return { set: s.collection, name: s.name, faces: made.faces };
  });
  return { renewed: changed.map((m) => m.name), sets: done };
}

export function registerOwnModels(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'set.swap',
      label: 'Swap Models',
      description:
        "Put the film's own models in the place of the catalogue's: its lamp, door or bench for all of them in a set or " +
        'in every set of the film. Each piece keeps its place, key and name; the light goes to where the own lamp has it, ' +
        'a door hangs in its frame, seats and what stands on a table follow. Kept as a rule: updates, other hours and new ' +
        'sets use it. `remove` brings the old ones back, `renew` takes changed models again. Returns {models, sets: ' +
        '[{set, pieces, shown_at}], hidden, swaps, warnings}.',
      category: 'Sets',
      poll: pollObjectMode,
      schema: swapSchema,
      execute: swap,
    }),
  );
}
