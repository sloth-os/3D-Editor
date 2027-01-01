import type { Signal } from '@preact/signals';
import {
  ADJUST_FIELDS,
  adjustWords,
  correctionPlaceWords,
  isActor,
  type CorrectionAdjust,
  type CorrectionShapeKind,
  type CorrectionTie,
  type LookCorrection,
} from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { Checkbox, NumberField, Panel, Row, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { triedLook } from '../../viewport/film-hook';
import { run } from '../act';
import { areaOf, freeName, keysAt, newCorrections, withValues } from './correction-edit';
import type { ShotLightPicture, ShotPlace } from './shown-shot';

/*
 * The corrections of a part of the picture in the Look panel (docs/film-interface.md, "Look"): a list with a
 * switch for each, and what the chosen one is tied to and changes.
 */

/** The correction that is worked on, and whether red shows where it is. */
export interface Chosen {
  name: string;
  mask: boolean;
}

/** Ranges one sets by hand. */
const HAND: Partial<Record<keyof CorrectionAdjust, [number, number]>> = {
  exposure: [-3, 3],
  contrast: [0.5, 2],
  saturation: [0, 2],
  blur: [0, 40],
};
const TIES: Record<CorrectionTie, string> = {
  who: 'who it is',
  depth: 'this distance',
  shape: 'the area',
  colour: 'the colour',
};

export function Corrections(p: {
  s: ProjectSession;
  place: ShotPlace;
  target: 'film' | 'scene' | 'shot';
  id?: string;
  /** All that count here, those of the scene and the film too. */
  all: readonly LookCorrection[];
  own: readonly LookCorrection[];
  picture: ShotLightPicture | null;
  chosen: Signal<Chosen | null>;
}) {
  const { s, place, target, id, all, own, chosen } = p;
  const tried = triedLook(s.view);
  const to = { target, ...(id ? { id } : {}), ...(place.id ? { frame: place.frame } : {}), measure: false };
  const set = (name: string, params: Record<string, unknown>) =>
    run('look.correction_set', { ...to, name, ...params });
  const mine = new Set(own.map((c) => c.name));
  const at = all.find((c) => c.name === chosen.value?.name);
  const choices = newCorrections(s.doc, s.state.$activeId.value, p.picture);
  return (
    <Panel title="Parts of the picture" id="look-corrections">
      {all.map((c) => (
        <div
          key={c.name}
          class={`look-correction ${c === at ? 'on' : ''}`}
          data-testid="look-correction"
          data-name={c.name}
        >
          <Checkbox
            value={c.amount > 0}
            testId={`look-correction-on-${c.name}`}
            onChange={(on) => set(c.name, { amount: on ? 1 : 0 })}
          />
          <button
            type="button"
            class="look-correction-name"
            aria-pressed={c === at}
            title={`${correctionPlaceWords(s.doc, c.where)}: ${adjustWords(c.adjust) || 'nothing yet'}`}
            onClick={() => (chosen.value = c === at ? null : { name: c.name, mask: false })}
          >
            <b>{c.name}</b>
            <span>{adjustWords(c.adjust) || 'changes nothing yet'}</span>
          </button>
          {mine.has(c.name) ? (
            <button
              type="button"
              class="btn icon"
              aria-label={`Remove ${c.name}`}
              title="Remove it"
              onClick={() => run('look.correction_remove', { target, ...(id ? { id } : {}), name: c.name })}
            >
              <Icon name="trash" size={12} />
            </button>
          ) : (
            <span
              class="look-by"
              title={`It is not of this ${target}: a change here goes for the ${target} alone`}
            >
              {target === 'shot' ? 'Above' : 'Elsewhere'}
            </span>
          )}
        </div>
      ))}
      <Row label="Add" title="Changes the light of a part of the picture alone">
        <SelectField
          value=""
          testId="look-correction-add"
          options={[{ value: '', label: 'Choose a part…' }, ...choices]}
          onChange={(v) => {
            const c = choices.find((x) => x.value === v);
            if (!c) return;
            const name = freeName(all, c.name);
            if (set(name, c.params)) chosen.value = { name, mask: true };
          }}
        />
      </Row>
      {at && chosen.value && (
        <One
          {...p}
          c={at}
          set={(params) => set(at.name, params)}
          preview={(values) => (tried.value = { corrections: withValues(all, at.name, values) })}
        />
      )}
    </Panel>
  );
}

type Values = Parameters<typeof withValues>[2];

function One(p: {
  s: ProjectSession;
  place: ShotPlace;
  picture: ShotLightPicture | null;
  chosen: Signal<Chosen | null>;
  c: LookCorrection;
  set: (params: Record<string, unknown>) => void;
  preview: (values: Values) => void;
}) {
  const { s, place, c, chosen } = p;
  const { where } = c;
  const { shape, depth, colour } = where;
  /** Shown while it is dragged, written at its end. */
  const slide =
    (params: (v: number) => Record<string, unknown>, values: (v: number) => Values) =>
    (v: number, final: boolean) => {
      if (!final) return p.preview(values(v));
      p.set(params(v));
      triedLook(s.view).value = null;
    };
  const slider = (o: {
    label: string;
    title?: string;
    value: number;
    min: number;
    max: number;
    testId: string;
    onChange: (v: number, final: boolean) => void;
  }) => (
    <Row label={o.label} title={o.title}>
      <NumberField
        slider
        value={o.value}
        min={Math.min(o.min, o.value)}
        max={Math.max(o.max, o.value)}
        step={(o.max - o.min) / 200}
        precision={2}
        testId={o.testId}
        onChange={o.onChange}
      />
    </Row>
  );
  const keys = keysAt(c, place.frame);
  const people = s.doc.listObjects().filter((o) => isActor(s.doc, o.id));
  const follows = shape?.follow ? s.doc.getObject(shape.follow) : null;
  const ties = (['who', 'depth', 'shape', 'colour'] as const).filter((t) => where[t]);
  const aspect = p.picture ? p.picture.width / p.picture.height : 16 / 9;
  const area = areaOf(s.doc, c, place, aspect);
  return (
    <div class="look-correction-edit" data-testid="look-correction-edit">
      <p class="hint">{correctionPlaceWords(s.doc, where)}</p>
      <Checkbox
        label="Show in red where it is"
        testId="look-correction-mask"
        value={chosen.value!.mask}
        onChange={(mask) => (chosen.value = { name: c.name, mask })}
      />
      {slider({
        label: 'Amount',
        value: c.amount,
        min: 0,
        max: 1,
        testId: 'look-correction-amount',
        onChange: slide(
          (amount) => ({ amount }),
          (amount) => ({ amount }),
        ),
      })}
      {ADJUST_FIELDS.filter((f) => f.kind === 'NUMBER').map((f) => {
        const [min, max] = HAND[f.key] ?? [f.min, f.max];
        return (
          <div key={f.key}>
            {slider({
              label: f.label,
              title: f.description,
              value: (c.adjust[f.key] as number | undefined) ?? f.neutral,
              min,
              max,
              testId: `look-correction-${f.key}`,
              onChange: slide(
                (v) => ({ [f.key]: v }),
                (v) => ({ adjust: { [f.key]: v } }),
              ),
            })}
          </div>
        );
      })}
      {shape && (
        <>
          <Row label="Area">
            <SelectField<CorrectionShapeKind>
              value={shape.kind}
              testId="look-correction-kind"
              options={[
                { value: 'ELLIPSE', label: 'Ellipse' },
                { value: 'RECTANGLE', label: 'Rectangle' },
                ...(shape.points ? [{ value: 'OUTLINE' as const, label: 'Outline' }] : []),
              ]}
              onChange={(kind) => p.set({ shape: { kind } })}
            />
          </Row>
          {slider({
            label: 'Soft edge',
            value: shape.soft,
            min: 0,
            max: 1,
            testId: 'look-correction-soft',
            onChange: slide(
              (soft) => ({ shape: { soft } }),
              (soft) => ({ where: { shape: { ...shape, soft } } }),
            ),
          })}
          <Row
            label="Goes with"
            title="The area goes with a face through the shot, and grows as it comes nearer"
          >
            <SelectField
              value={shape.follow ?? ''}
              testId="look-correction-follow"
              options={[
                { value: '', label: 'Nobody' },
                ...people.map((o) => ({ value: o.id, label: `The face of ${o.name}` })),
                ...(follows && !people.some((o) => o.id === follows.id)
                  ? [{ value: follows.id, label: follows.name }]
                  : []),
              ]}
              onChange={(v) => p.set({ shape: { follow: v || null } })}
            />
          </Row>
          <div class="stage-buttons">
            <button
              type="button"
              class="btn"
              data-testid="look-correction-key"
              disabled={!area || !place.id}
              title="Keeps where the area is at this frame; between two such frames it moves"
              onClick={() => {
                const { x, y, width, height } = area!;
                p.set({ key: true, shape: { x, y, width, height } });
              }}
            >
              <Icon name="key" size={11} /> {keys.here ? 'Set here' : 'Set at this frame'}
            </button>
            <span class="hint">{keys.count > 1 ? `${keys.count} frames set` : 'The same all through'}</span>
          </div>
          {!area && <p class="hint">What it goes with is not in the picture at this frame.</p>}
        </>
      )}
      {depth &&
        (['from', 'to'] as const).map((k) => (
          <Row key={k} label={k === 'from' ? 'From' : 'To'} title="Metres before the camera">
            <NumberField
              value={depth[k] ?? NaN}
              placeholder={k === 'from' ? 'The camera' : 'The sky'}
              min={0}
              step={0.1}
              unit="m"
              testId={`look-correction-depth-${k}`}
              onChange={slide(
                (v) => ({ depth: { [k]: v } }),
                (v) => ({ where: { depth: { ...depth, [k]: v } } }),
              )}
            />
          </Row>
        ))}
      {colour?.hue !== undefined &&
        (['hue', 'hue_range'] as const).map((k) => (
          <Row key={k} label={k === 'hue' ? 'Hue' : 'Width'} title="0 red, 60 yellow, 120 green, 240 blue">
            <NumberField
              slider
              value={colour[k] ?? 30}
              min={k === 'hue' ? 0 : 1}
              max={k === 'hue' ? 360 : 180}
              step={1}
              precision={0}
              unit="°"
              testId={`look-correction-${k}`}
              onChange={slide(
                (v) => ({ colour: { [k]: v } }),
                (v) => ({ where: { colour: { ...colour, [k]: v } } }),
              )}
            />
          </Row>
        ))}
      {ties.map((t) => (
        <Checkbox
          key={t}
          label={`Everything but ${TIES[t]}`}
          testId={`look-correction-not-${t}`}
          value={!!where.not?.includes(t)}
          onChange={(on) => p.set({ not: [...(where.not ?? []).filter((x) => x !== t), ...(on ? [t] : [])] })}
        />
      ))}
    </div>
  );
}
