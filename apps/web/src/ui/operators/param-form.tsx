import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { base64Encode } from '@3d-editor/core';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { ColorField, NumberField, Row, SelectField, TextField, VectorField } from '../fields/fields';
import { Icon } from '../icons';
import {
  SchemaForm,
  humanize,
  isNullable,
  typeOf,
  unwrap,
  type FieldContext,
  type JsonSchema,
  type SchemaChoice,
} from '../SchemaForm';
import { FROM_SELECTION, refChoices, refKind, type RefContext, type RefKind } from './param-refs';
import { PickField } from './PickField';
import { presetPreview } from './preset-preview';
import { listOf, recordSchema, takesText } from './schemas';
import './operators.css';

/*
 * The form of an operator's parameters, complete: what SchemaForm draws (numbers, choices, vectors) and
 * what it leaves out, by the parameter's schema and name: colours, long texts, things of the project to
 * pick, lists, parts with parameters of their own, files. Nothing is left without a field; what has no
 * better one is typed as JSON.
 */

type Values = Record<string, unknown>;

export interface ParamFormProps {
  s: ProjectSession;
  op: string;
  schema: JsonSchema;
  /** Only what was given: what is not in it has its default. */
  values: Values;
  onChange: (key: string, value: unknown, final: boolean) => void;
  only?: readonly string[];
  exclude?: readonly string[];
  labels?: Record<string, string>;
  units?: Record<string, string>;
  angleKeys?: string[];
  choices?: Record<string, SchemaChoice[]>;
  /** What is wrong with parameters, by name. */
  errors?: Record<string, string>;
  /** The values of the whole form, when this is a part of it. */
  root?: Values;
  testIdPrefix?: string;
}

/** What is selected, the active object first. */
export function selectionOf(s: ProjectSession): string[] {
  const active = s.state.$activeId.value;
  const ids = s.state.$selectedIds.value;
  return active && ids.includes(active) ? [active, ...ids.filter((x) => x !== active)] : [...ids];
}

export function ParamForm(p: ParamFormProps) {
  // what there is to pick from follows the project
  void sceneRevisionOf(p.s).value;
  void filmRevisionOf(p.s).value;
  return (
    <SchemaForm
      schema={p.schema}
      values={p.values}
      doc={p.s.doc}
      only={p.only ? [...p.only] : undefined}
      exclude={p.exclude ? [...p.exclude] : undefined}
      labels={p.labels}
      units={p.units}
      angleKeys={p.angleKeys}
      choices={p.choices}
      testIdPrefix={p.testIdPrefix}
      onChange={p.onChange}
      field={(c) => drawField(p, c)}
      wrap={(key, row) => {
        const given = p.values[key] !== undefined;
        const required = p.schema.required?.includes(key);
        const error = p.errors?.[key];
        return (
          <div
            key={key}
            class={`param ${given ? 'given' : ''} ${required && !given ? 'wanted' : ''} ${error ? 'wrong' : ''}`}
            data-param={key}
          >
            {row}
            {given && !required && (
              <button
                type="button"
                class="param-reset"
                title="Back to its default"
                aria-label={`${p.labels?.[key] ?? humanize(key)}: back to its default`}
                onClick={() => p.onChange(key, undefined, true)}
              >
                <Icon name="close" size={9} />
              </button>
            )}
            {error && <div class="param-error">{error}</div>}
          </div>
        );
      }}
    />
  );
}

const COLOR_KEY = /(^|_)colou?rs?$|^(skin|trim|lid|palette)$/;
const LONG_TEXT = new Set(['text', 'body', 'script', 'notes', 'description', 'logline', 'cube']);
const FRAME_KEY = /^(frame|from|to|until|start|end|frame_start|frame_end|reference_frame)$/;
const POINT_KEY = /^(location|at|point|center|centre)$/;
const HEX = /^#[0-9a-f]{6}$/i;

function alternatives(raw: JsonSchema): JsonSchema[] {
  return (raw.anyOf ?? raw.oneOf ?? [raw]).filter((a) => a.type !== 'null');
}

const isNumbers = (s: JsonSchema): boolean => {
  const items = s.prefixItems ?? (Array.isArray(s.items) ? s.items : null);
  if (items) return items.every((i) => ['number', 'integer'].includes(String(typeOf(unwrap(i)))));
  return (
    !!s.items && !Array.isArray(s.items) && ['number', 'integer'].includes(String(typeOf(unwrap(s.items))))
  );
};
/** How many numbers a tuple has; 0: it is none. */
const tupleSize = (s: JsonSchema): number => {
  if (typeOf(s) !== 'array' || !isNumbers(s)) return 0;
  if (s.prefixItems) return s.prefixItems.length;
  if (Array.isArray(s.items)) return s.items.length;
  return s.minItems !== undefined && s.minItems === s.maxItems && s.minItems <= 4 ? s.minItems : 0;
};

/** How long the vectors are that a tuple is made of (`[[x, y, z], [x, y, z]]`, two ends); null: it is made of others. */
const vectorSizes = (s: JsonSchema): number[] | null => {
  const items = s.prefixItems ?? (Array.isArray(s.items) ? s.items : null);
  const sizes = items?.map((i) => tupleSize(unwrap(i))) ?? [];
  return sizes.length && sizes.every((n) => n > 0) ? sizes : null;
};

function drawField(p: ParamFormProps, c: FieldContext): ComponentChildren | undefined {
  const { schema: s, raw, key, value } = c;
  const alts = alternatives(raw);
  const type = typeOf(s);
  const row = (children: ComponentChildren, title = s.description) => (
    <Row label={c.label} title={title}>
      {children}
    </Row>
  );

  // a preset somebody has pictures of
  if (s.enum && s.enum.some((v) => presetPreview(p.op, key, String(v)) !== null))
    return <PresetTiles p={p} c={c} />;

  // a choice that has to be made is not shown as made
  if (s.enum && c.required && (value === undefined || value === null))
    return row(
      <SelectField
        value=""
        testId={c.testId}
        title={s.description}
        options={[
          { value: '', label: '— choose —' },
          ...s.enum.map((v) => ({ value: String(v), label: humanize(String(v).toLowerCase()) })),
        ]}
        onChange={(v) => v && c.onChange(v, true)}
      />,
    );

  // a file
  if (key === 'data_base64' || (key === 'data' && p.op.startsWith('library.')))
    return row(<BytesField c={c} />);

  // something of the project
  const kind = refKind(p.op, key, raw, p.values);
  if (kind) {
    const ctx: RefContext = {
      doc: p.s.doc,
      op: p.op,
      values: p.values,
      root: p.root,
      selected: selectionOf(p.s),
    };
    const several = listOf(raw);
    return several ? (
      <RefList s={p.s} c={c} kind={kind} ctx={ctx} single={alts.length > 1 && takesText(alts[0])} />
    ) : (
      row(<RefField s={p.s} c={c} kind={kind} ctx={ctx} />)
    );
  }

  // colours: as words ('#rrggbb') or as linear numbers
  if (COLOR_KEY.test(key)) {
    const textual = alts.some((a) => typeOf(a) === 'string');
    const n = tupleSize(s);
    if (textual) return row(<HexField c={c} />);
    if (n === 3 || n === 4) return row(<LinearColor c={c} size={n} />);
    if (type === 'array' && s.items && !Array.isArray(s.items) && typeOf(unwrap(s.items)) === 'string')
      return <ColorList c={c} />;
  }

  // a switch that can also say how much
  const amount = alts.find((a) => typeOf(a) === 'number');
  if (alts.length === 2 && amount && alts.some((a) => typeOf(a) === 'boolean'))
    return row(<SwitchOrAmount c={c} amount={amount} />);

  // one thing or another: a point or a name, a number or three
  if (alts.length > 1) return <EitherField p={p} c={c} alts={alts} />;

  if (type === 'string' && !s.enum && (LONG_TEXT.has(key) || (s.maxLength ?? 0) >= 2000))
    return (
      <div class="param-long">
        <label title={s.description}>{c.label}</label>
        <LongText c={c} />
      </div>
    );

  if (
    (type === 'integer' || type === 'number') &&
    FRAME_KEY.test(key) &&
    /frame/i.test(s.description ?? '') &&
    !/seconds/i.test(s.description ?? '')
  )
    return row(<FrameField s={p.s} c={c} unit={p.units?.[key]} />);

  if (type === 'integer' || type === 'number') {
    const { minimum: min, maximum: max } = s;
    // a slider where the whole range fits under the hand (the form draws those up to 10 wide itself)
    if (min === undefined || max === undefined || max - min <= 10 || max - min > 400) return undefined;
    if (/angle|rotation/.test(key) || /radian/i.test(s.description ?? '')) return undefined;
    return row(
      <NumberField
        value={typeof value === 'number' ? value : NaN}
        placeholder={value === undefined || value === null ? 'Auto' : undefined}
        integer={type === 'integer'}
        min={min}
        max={max}
        slider
        step={type === 'integer' ? 1 : (max - min) / 200}
        unit={p.units?.[key]}
        testId={c.testId}
        title={s.description}
        onChange={c.onChange}
      />,
    );
  }

  if (type === 'array') {
    const item = s.items && !Array.isArray(s.items) ? unwrap(s.items) : null;
    const n = tupleSize(s);
    if (n === 3 && POINT_KEY.test(key) && !/degree|radian/i.test(s.description ?? ''))
      return row(<PointField s={p.s} c={c} />);
    if (n || item?.enum) return undefined;
    const sizes = vectorSizes(s);
    if (sizes) return <VectorGroup c={c} sizes={sizes} />;
    if (s.prefixItems) return <JsonField c={c} />;
    if (!item) return <JsonField c={c} />;
    if (typeOf(item) === 'object' && item.properties) return <PartList p={p} c={c} item={item} />;
    if (alternatives(s.items as JsonSchema).length === 1 && tupleSize(item))
      return <TupleList c={c} item={item} />;
    if (typeOf(item) === 'string') return <WordList c={c} />;
    if (isNumbers(s)) return row(<NumberList c={c} />);
    return <JsonField c={c} />;
  }

  if (type === 'object') {
    if (s.properties) return <Part p={p} c={c} schema={s} />;
    const known = recordSchema(p.op, key, p.values, p.s.doc);
    if (known) return <Part p={p} c={c} schema={known} open />;
    const each = typeof s.additionalProperties === 'object' ? s.additionalProperties : null;
    const nested = each && alternatives(each).some((a) => typeOf(a) === 'object');
    return nested ? <JsonField c={c} /> : <NamedValues p={p} c={c} />;
  }

  if (['string', 'boolean'].includes(String(type)) || s.enum) return undefined;
  return <JsonField c={c} />;
}

// ----------------------------------------------------------------------------------- one value

/** Sends nothing where an optional parameter was emptied: null if it may be, else its default. */
function cleared(c: FieldContext): void {
  c.onChange(isNullable(c.raw) ? null : undefined, true);
}

function RefField(p: { s: ProjectSession; c: FieldContext; kind: RefKind; ctx: RefContext }) {
  const { c, kind, ctx } = p;
  const value = c.value === undefined || c.value === null ? '' : String(c.value);
  const selected = ctx.selected ?? [];
  const fitting = () => {
    const known = new Set(refChoices(kind, c.key, ctx).map((x) => x.value));
    return selected.find((id) => known.has(id));
  };
  return (
    <div class="with-button">
      <PickField
        value={value}
        choices={() => refChoices(kind, c.key, ctx)}
        empty={c.required ? undefined : isNullable(c.raw) ? '— none —' : '— not set —'}
        placeholder={c.required ? 'Choose…' : '— not set —'}
        free
        label={c.label}
        title={c.schema.description}
        testId={c.testId}
        onChange={(v) => (v ? c.onChange(v, true) : cleared(c))}
      />
      {FROM_SELECTION.has(kind) && (
        <button
          type="button"
          class="btn icon"
          title="Take what is selected"
          aria-label={`${c.label}: take what is selected`}
          data-testid={c.testId ? `${c.testId}-selected` : undefined}
          disabled={!selected.length}
          onClick={() => {
            const id = fitting();
            if (id) c.onChange(id, true);
            else toast('What is selected cannot be used here', 'warning');
          }}
        >
          <Icon name="select" size={12} />
        </button>
      )}
    </div>
  );
}

function RefList(p: { s: ProjectSession; c: FieldContext; kind: RefKind; ctx: RefContext; single: boolean }) {
  const { c, kind, ctx } = p;
  const list = (
    Array.isArray(c.value) ? c.value : c.value === undefined || c.value === null ? [] : [c.value]
  ).map(String);
  const choices = refChoices(kind, c.key, ctx);
  const selected = (ctx.selected ?? []).filter((id) => choices.some((x) => x.value === id));
  const send = (next: string[]) => {
    if (!next.length) cleared(c);
    else c.onChange(p.single && next.length === 1 ? next[0] : next, true);
  };
  const name = (v: string) => choices.find((x) => x.value === v || x.label === v)?.label ?? v;
  return (
    <Row label={c.label} title={c.schema.description}>
      <div class="chips" data-testid={c.testId} data-value={list.join(' ')}>
        {list.map((v, i) => (
          <span key={v} class="chip">
            {name(v)}
            <button
              type="button"
              aria-label={`Take out ${name(v)}`}
              onClick={() => send(list.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={8} />
            </button>
          </span>
        ))}
        <div class="with-button">
          <PickField
            value=""
            placeholder={list.length ? 'Add…' : c.required ? 'Choose…' : '— not set —'}
            choices={() => refChoices(kind, c.key, ctx).filter((x) => !list.includes(x.value))}
            free
            label={`Add to ${c.label}`}
            testId={c.testId ? `${c.testId}-add` : undefined}
            onChange={(v) => v && !list.includes(v) && send([...list, v])}
          />
          {FROM_SELECTION.has(kind) && (
            <button
              type="button"
              class="btn icon"
              title="Take what is selected"
              aria-label={`${c.label}: take what is selected`}
              data-testid={c.testId ? `${c.testId}-selected` : undefined}
              disabled={!selected.length}
              onClick={() => send([...new Set([...list, ...selected])])}
            >
              <Icon name="select" size={12} />
            </button>
          )}
        </div>
      </div>
    </Row>
  );
}

function Swatch(p: { value: string; label: string; onChange: (hex: string) => void }) {
  const hex = HEX.test(p.value) ? p.value.toLowerCase() : '#888888';
  return (
    <span class={`swatch ${HEX.test(p.value) ? '' : 'unset'}`} style={{ background: hex }}>
      <input
        type="color"
        value={hex}
        aria-label={p.label}
        onChange={(e) => p.onChange((e.target as HTMLInputElement).value)}
      />
    </span>
  );
}

function HexField({ c }: { c: FieldContext }) {
  const value = Array.isArray(c.value)
    ? `#${c.value
        .slice(0, 3)
        .map((x) =>
          Math.round(Math.min(1, Math.max(0, Number(x))) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`
    : typeof c.value === 'string'
      ? c.value
      : '';
  return (
    <div class="with-button">
      <Swatch value={value} label={c.label} onChange={(v) => c.onChange(v, true)} />
      <TextField
        value={value}
        placeholder="#rrggbb"
        ariaLabel={c.label}
        testId={c.testId}
        onChange={(v) => (v.trim() ? c.onChange(v.trim(), true) : cleared(c))}
      />
    </div>
  );
}

function LinearColor({ c, size }: { c: FieldContext; size: number }) {
  if (!Array.isArray(c.value))
    return (
      <button
        type="button"
        class="btn param-unset"
        data-testid={c.testId}
        onClick={() => c.onChange(size === 4 ? [0.8, 0.8, 0.8, 1] : [0.8, 0.8, 0.8], true)}
      >
        Choose a colour
      </button>
    );
  return <ColorField value={c.value.map(Number)} testId={c.testId} onChange={c.onChange} />;
}

function ColorList({ c }: { c: FieldContext }) {
  const list = Array.isArray(c.value) ? c.value.map(String) : [];
  const send = (next: string[]) => (next.length ? c.onChange(next, true) : cleared(c));
  return (
    <Row label={c.label} title={c.schema.description}>
      <div class="chips" data-testid={c.testId}>
        {list.map((v, i) => (
          <span key={i} class="chip color">
            <Swatch
              value={v}
              label={`${c.label} ${i + 1}`}
              onChange={(x) => send(list.map((y, j) => (j === i ? x : y)))}
            />
            <button
              type="button"
              aria-label={`Take out colour ${i + 1}`}
              onClick={() => send(list.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={8} />
            </button>
          </span>
        ))}
        <button
          type="button"
          class="btn icon"
          title="Add a colour"
          aria-label={`${c.label}: add a colour`}
          onClick={() => send([...list, list[list.length - 1] ?? '#d9a066'])}
        >
          <Icon name="plus" size={12} />
        </button>
      </div>
    </Row>
  );
}

function LongText({ c }: { c: FieldContext }) {
  const value = typeof c.value === 'string' ? c.value : '';
  const area = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(c);
  latest.current = c;
  return (
    <textarea
      ref={area}
      rows={Math.min(12, Math.max(3, value.split('\n').length + 1))}
      value={value}
      aria-label={c.label}
      data-testid={c.testId}
      spellcheck
      onInput={(e) => latest.current.onChange((e.target as HTMLTextAreaElement).value, true)}
      onKeyDown={(e) => {
        // the keys of a text belong to it; Escape and the run key are the window's
        if (e.key !== 'Escape' && !(e.key === 'Enter' && (e.ctrlKey || e.metaKey))) e.stopPropagation();
      }}
    />
  );
}

/** The frame the playhead is at, in the time the parameter counts in. */
function FrameField({ s, c, unit }: { s: ProjectSession; c: FieldContext; unit?: string }) {
  const unset = c.value === undefined || c.value === null;
  return (
    <div class="with-button">
      <NumberField
        value={unset ? NaN : Number(c.value)}
        placeholder={unset ? 'Auto' : undefined}
        integer={typeOf(c.schema) === 'integer'}
        min={c.schema.minimum}
        max={c.schema.maximum}
        step={1}
        unit={unit}
        testId={c.testId}
        title={c.schema.description}
        onChange={c.onChange}
      />
      <button
        type="button"
        class="btn icon"
        title="The frame shown now"
        aria-label={`${c.label}: the frame shown now`}
        onClick={() => {
          const film = /film(’s|'s)? frame|frame of the film|film’s start|film's start/i.test(
            c.schema.description ?? '',
          );
          void frameNow(s, film).then((f) => c.onChange(f, true));
        }}
      >
        <Icon name="down" size={12} />
      </button>
    </div>
  );
}

async function frameNow(s: ProjectSession, film: boolean): Promise<number> {
  if (film) {
    const { transportOf } = await import('../../playback/transport');
    return Math.round(transportOf(s).frame.peek());
  }
  return Math.round(s.state.$frame.peek());
}

function PointField({ s, c }: { s: ProjectSession; c: FieldContext }) {
  const given = Array.isArray(c.value);
  return (
    <div class="with-button">
      <VectorField
        value={given ? (c.value as unknown[]).map((x) => Number(x ?? 0)) : [NaN, NaN, NaN]}
        placeholder="Auto"
        step={0.01}
        testId={c.testId}
        onChange={(v, final) =>
          c.onChange(
            v.map((x) => (Number.isFinite(x) ? x : 0)),
            final,
          )
        }
      />
      <button
        type="button"
        class="btn icon"
        title="Take the place of the 3D cursor (Shift + right click sets it)"
        aria-label={`${c.label}: the place of the 3D cursor`}
        data-testid={c.testId ? `${c.testId}-cursor` : undefined}
        onClick={() =>
          c.onChange(
            [...s.state.cursorLocation].map((x) => Math.round(x * 1000) / 1000),
            true,
          )
        }
      >
        <Icon name="cursor" size={12} />
      </button>
    </div>
  );
}

/** Largest file a form reads itself; the import of media has its own limits by kind (io/media.ts). */
const MOST_BYTES = 64 * 1024 * 1024;

function BytesField({ c }: { c: FieldContext }) {
  const [name, setName] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const given = typeof c.value === 'string' && c.value.length > 0;
  return (
    <div class="with-button">
      <input
        ref={input}
        type="file"
        hidden
        data-testid={c.testId}
        onChange={(e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          if (!file) return;
          if (file.size > MOST_BYTES) return toast(`${file.name} is larger than 64 MB`, 'error');
          void file.arrayBuffer().then(
            (bytes) => {
              setName(`${file.name}, ${Math.max(1, Math.round(file.size / 1024))} kB`);
              c.onChange(base64Encode(new Uint8Array(bytes)), true);
            },
            () => toast(`${file.name} could not be read`, 'error'),
          );
        }}
      />
      <button type="button" class="btn" onClick={() => input.current?.click()}>
        {given ? (name ?? 'A file is chosen') : 'Choose a file…'}
      </button>
    </div>
  );
}

function PresetTiles({ p, c }: { p: ParamFormProps; c: FieldContext }) {
  const value = c.value === undefined || c.value === null ? '' : String(c.value);
  return (
    <div class="param-long">
      <label title={c.schema.description}>{c.label}</label>
      <div class="preset-tiles" role="listbox" aria-label={c.label} data-testid={c.testId} data-value={value}>
        {(c.schema.enum ?? []).map((v) => {
          const id = String(v);
          return (
            <button
              key={id}
              type="button"
              role="option"
              aria-selected={id === value}
              class={`preset-tile ${id === value ? 'chosen' : ''}`}
              data-value={id}
              onClick={() => c.onChange(v, true)}
            >
              {presetPreview(p.op, c.key, id)}
              <span>{humanize(id.toLowerCase())}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** What has no better field: JSON, taken when it can be read. */
function JsonField({ c }: { c: FieldContext }) {
  const stored = c.value === undefined ? '' : JSON.stringify(c.value, null, 1);
  const [text, setText] = useState(stored);
  const [wrong, setWrong] = useState(false);
  const sent = useRef(stored);
  useEffect(() => {
    if (stored === sent.current) return;
    sent.current = stored;
    setText(stored);
    setWrong(false);
  }, [stored]);
  return (
    <div class="param-long">
      <label title={c.schema.description}>{c.label}</label>
      <textarea
        class={`json ${wrong ? 'wrong' : ''}`}
        rows={Math.min(10, Math.max(2, text.split('\n').length))}
        value={text}
        placeholder={shape(c.schema)}
        aria-label={`${c.label} (JSON)`}
        aria-invalid={wrong}
        data-testid={c.testId}
        spellcheck={false}
        onKeyDown={(e) =>
          e.key !== 'Escape' && !(e.key === 'Enter' && (e.ctrlKey || e.metaKey)) && e.stopPropagation()
        }
        onInput={(e) => {
          const next = (e.target as HTMLTextAreaElement).value;
          setText(next);
          if (!next.trim()) {
            setWrong(false);
            sent.current = '';
            return c.onChange(undefined, true);
          }
          try {
            const v: unknown = JSON.parse(next);
            setWrong(false);
            sent.current = JSON.stringify(v, null, 1);
            c.onChange(v, true);
          } catch {
            setWrong(true);
          }
        }}
      />
      {wrong && <div class="param-error">Not complete yet: this is read as JSON</div>}
    </div>
  );
}

/** What a value of a schema looks like, in short: the hint of an empty JSON field. */
export function shape(s: JsonSchema, depth = 0): string {
  const u = unwrap(s);
  if (u.enum) return JSON.stringify(u.enum[0]);
  switch (typeOf(u)) {
    case 'number':
    case 'integer':
      return String(u.default ?? u.minimum ?? 0);
    case 'boolean':
      return 'true';
    case 'string':
      return '"…"';
    case 'array': {
      const items = u.prefixItems ?? (Array.isArray(u.items) ? u.items : null);
      if (items) return `[${items.map((i) => shape(i, depth + 1)).join(', ')}]`;
      return u.items && !Array.isArray(u.items) ? `[${shape(u.items, depth + 1)}, …]` : '[…]';
    }
    case 'object': {
      if (depth > 2) return '{…}';
      if (u.properties)
        return `{${Object.entries(u.properties)
          .slice(0, 4)
          .map(([k, v]) => `"${k}": ${shape(v, depth + 1)}`)
          .join(', ')}}`;
      return typeof u.additionalProperties === 'object'
        ? `{"name": ${shape(u.additionalProperties, depth + 1)}}`
        : '{"name": …}';
    }
  }
  return '…';
}

// ------------------------------------------------------------------------- several, and parts

function WordList({ c }: { c: FieldContext }) {
  const list = Array.isArray(c.value) ? c.value.map(String) : [];
  const send = (next: string[]) => (next.length ? c.onChange(next, true) : cleared(c));
  return (
    <Row label={c.label} title={c.schema.description}>
      <div class="chips">
        {list.map((v, i) => (
          <span key={`${i}${v}`} class="chip">
            {v}
            <button
              type="button"
              aria-label={`Take out ${v}`}
              onClick={() => send(list.filter((_, j) => j !== i))}
            >
              <Icon name="close" size={8} />
            </button>
          </span>
        ))}
        <TextField
          value=""
          placeholder="Add, Enter"
          ariaLabel={`Add to ${c.label}`}
          testId={c.testId}
          onChange={(v) => {
            const more = v
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean);
            if (more.length) send([...list, ...more]);
          }}
        />
      </div>
    </Row>
  );
}

function NumberList({ c }: { c: FieldContext }) {
  const value = Array.isArray(c.value) ? c.value.join(', ') : '';
  return (
    <TextField
      value={value}
      placeholder="1, 2, 3"
      ariaLabel={c.label}
      testId={c.testId}
      onChange={(v) => {
        const nums = v
          .split(/[\s,;]+/)
          .filter(Boolean)
          .map(Number);
        if (!nums.length) return cleared(c);
        if (nums.some((n) => !Number.isFinite(n)))
          return toast(`${c.label}: numbers with commas between them`, 'warning');
        c.onChange(nums, true);
      }}
    />
  );
}

/** Rows of a list with what adds, copies and takes out one. */
function ListFrame(p: {
  c: FieldContext;
  count: number;
  add: () => void;
  children: ComponentChildren;
  noun: string;
}) {
  const { schema } = p.c;
  return (
    <div class="param-list" data-testid={p.c.testId}>
      <div class="param-list-head">
        <label title={schema.description}>
          {p.c.label} {p.count > 0 && <small>{p.count}</small>}
        </label>
        <button
          type="button"
          class="btn icon"
          title={`Add ${p.noun}`}
          aria-label={`${p.c.label}: add ${p.noun}`}
          data-testid={p.c.testId ? `${p.c.testId}-add` : undefined}
          disabled={schema.maxItems !== undefined && p.count >= schema.maxItems}
          onClick={p.add}
        >
          <Icon name="plus" size={12} />
        </button>
      </div>
      {p.children}
    </div>
  );
}

function TakeOut(p: { label: string; onClick: () => void }) {
  return (
    <button type="button" class="btn icon flat" title="Take out" aria-label={p.label} onClick={p.onClick}>
      <Icon name="close" size={10} />
    </button>
  );
}

/** At most this many rows of a list are drawn: longer ones are data, not something typed. */
const MOST_LIST_ROWS = 60;

/** A few vectors that belong together (the two ends of an edge): all of them, or none. */
function VectorGroup({ c, sizes }: { c: FieldContext; sizes: readonly number[] }) {
  const given = Array.isArray(c.value) ? (c.value as unknown[][]) : null;
  const all = sizes.map((n, i) => Array.from({ length: n }, (_, j) => Number(given?.[i]?.[j] ?? 0)));
  return (
    <div class="param-list" data-testid={c.testId}>
      <div class="param-list-head">
        <label title={c.schema.description}>{c.label}</label>
        {!given ? (
          <button
            type="button"
            class="btn icon"
            title="Set it"
            aria-label={`${c.label}: set it`}
            data-testid={c.testId ? `${c.testId}-add` : undefined}
            onClick={() => c.onChange(all, true)}
          >
            <Icon name="plus" size={12} />
          </button>
        ) : (
          !c.required && <TakeOut label={`${c.label}: leave it out`} onClick={() => cleared(c)} />
        )}
      </div>
      {given &&
        all.map((v, i) => (
          <div key={i} class="param-list-row">
            <VectorField
              value={v}
              step={0.01}
              testId={c.testId ? `${c.testId}-${i}` : undefined}
              onChange={(x, final) =>
                c.onChange(
                  all.map((y, j) => (j === i ? x : y)),
                  final,
                )
              }
            />
          </div>
        ))}
    </div>
  );
}

function TupleList({ c, item }: { c: FieldContext; item: JsonSchema }) {
  const list = Array.isArray(c.value) ? (c.value as number[][]) : [];
  const n = tupleSize(item);
  const last = list[list.length - 1];
  const send = (next: number[][], final = true) => (next.length ? c.onChange(next, final) : cleared(c));
  if (list.length > MOST_LIST_ROWS) return <JsonField c={c} />;
  return (
    <ListFrame
      c={c}
      count={list.length}
      noun="a row"
      add={() => send([...list, last ? [...last] : Array(n).fill(0)])}
    >
      {list.map((v, i) => (
        <div key={i} class="param-list-row">
          <VectorField
            value={Array.from({ length: n }, (_, j) => Number(v?.[j] ?? 0))}
            step={0.01}
            onChange={(x, final) =>
              send(
                list.map((y, j) => (j === i ? x : y)),
                final,
              )
            }
          />
          <TakeOut label={`Take out row ${i + 1}`} onClick={() => send(list.filter((_, j) => j !== i))} />
        </div>
      ))}
    </ListFrame>
  );
}

/** Values of a part with one of them changed; undefined when nothing is left in it. */
function withValue(values: Values, key: string, value: unknown): Values {
  const next = { ...values, [key]: value };
  if (value === undefined) delete next[key];
  return next;
}

const asValues = (v: unknown): Values =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Values) : {};

function PartList({ p, c, item }: { p: ParamFormProps; c: FieldContext; item: JsonSchema }) {
  const list = Array.isArray(c.value) ? c.value.map(asValues) : [];
  const send = (next: Values[], final = true) => (next.length ? c.onChange(next, final) : cleared(c));
  if (list.length > MOST_LIST_ROWS) return <JsonField c={c} />;
  return (
    <ListFrame c={c} count={list.length} noun="one" add={() => send([...list, {}])}>
      {list.map((v, i) => (
        <div key={i} class="param-part">
          <div class="param-part-head">
            <span>{i + 1}</span>
            <TakeOut
              label={`Take out ${c.label} ${i + 1}`}
              onClick={() => send(list.filter((_, j) => j !== i))}
            />
          </div>
          <ParamForm
            s={p.s}
            op={p.op}
            schema={item}
            values={v}
            root={p.root ?? p.values}
            testIdPrefix={c.testId ? `${c.testId}-${i}` : undefined}
            onChange={(k, x, final) =>
              send(
                list.map((y, j) => (j === i ? withValue(y, k, x) : y)),
                final,
              )
            }
          />
        </div>
      ))}
    </ListFrame>
  );
}

/** A parameter with parameters of its own: closed until it is wanted. */
function Part({
  p,
  c,
  schema,
  open,
}: {
  p: ParamFormProps;
  c: FieldContext;
  schema: JsonSchema;
  open?: boolean;
}) {
  const values = asValues(c.value);
  const count = Object.keys(values).length;
  const [shown, setShown] = useState(open === true || count > 0);
  const total = Object.keys(schema.properties ?? {}).length;
  if (!total) return null;
  return (
    <div class="param-group" data-testid={c.testId}>
      <button
        type="button"
        class="param-group-head"
        aria-expanded={shown}
        title={c.schema.description}
        onClick={() => setShown(!shown)}
      >
        <Icon name={shown ? 'chevronDown' : 'chevronRight'} size={10} /> {c.label}
        <small>{count ? `${count} set` : ''}</small>
      </button>
      {shown && (
        <div class="param-group-body">
          <ParamForm
            s={p.s}
            op={p.op}
            schema={schema}
            values={values}
            root={p.root ?? p.values}
            testIdPrefix={c.testId}
            onChange={(k, x, final) => {
              const next = withValue(values, k, x);
              if (Object.keys(next).length || c.required) c.onChange(next, final);
              else c.onChange(undefined, final);
            }}
          />
        </div>
      )}
    </div>
  );
}

/** Words as the value they mean: 3 a number, true a truth, [1, 2] a list, the rest themselves. */
export function readValue(text: string): unknown {
  const t = text.trim();
  if (/^(-?\d|true$|false$|null$|\[|\{|")/.test(t))
    try {
      return JSON.parse(t) as unknown;
    } catch {
      return t;
    }
  return t;
}

function NamedValues({ p, c }: { p: ParamFormProps; c: FieldContext }) {
  const values = asValues(c.value);
  const [name, setName] = useState('');
  const send = (next: Values) => {
    if (Object.keys(next).length || c.required) c.onChange(next, true);
    else c.onChange(undefined, true);
  };
  void p;
  return (
    <div class="param-list" data-testid={c.testId}>
      <div class="param-list-head">
        <label title={c.schema.description}>{c.label}</label>
      </div>
      {Object.entries(values).map(([k, v]) => (
        <div key={k} class="param-list-row named">
          <span title={k}>{k}</span>
          <TextField
            value={typeof v === 'string' ? v : JSON.stringify(v)}
            ariaLabel={k}
            onChange={(t) => send({ ...values, [k]: readValue(t) })}
          />
          <TakeOut label={`Take out ${k}`} onClick={() => send(withValue(values, k, undefined))} />
        </div>
      ))}
      <div class="param-list-row named">
        <TextField value={name} placeholder="Name" ariaLabel={`${c.label}: name`} onChange={setName} />
        <TextField
          value=""
          placeholder="Value, Enter"
          ariaLabel={`${c.label}: value`}
          onChange={(t) => {
            if (!name.trim() || !t.trim()) return;
            send({ ...values, [name.trim()]: readValue(t) });
            setName('');
          }}
        />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------- one thing or another

function fits(s: JsonSchema, v: unknown): boolean {
  const u = unwrap(s);
  if (u.const !== undefined) return v === u.const;
  if (u.enum) return u.enum.includes(v as never);
  switch (typeOf(u)) {
    case 'number':
    case 'integer':
      return typeof v === 'number';
    case 'string':
      return typeof v === 'string';
    case 'boolean':
      return typeof v === 'boolean';
    case 'array':
      return Array.isArray(v) && (!tupleSize(u) || v.length === tupleSize(u));
    case 'object':
      return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  return false;
}

/** What an alternative is called in the list of them. */
function altName(s: JsonSchema): string {
  const u = unwrap(s);
  if (u.const !== undefined) return String(u.const) || 'Nothing';
  if (u.enum) return 'Choice';
  const n = tupleSize(u);
  if (n) return n === 3 ? 'X Y Z' : `${n} numbers`;
  return (
    {
      number: 'Number',
      integer: 'Number',
      string: 'Name',
      boolean: 'Yes or no',
      array: 'List',
      object: 'Settings',
    }[String(typeOf(u))] ?? 'Value'
  );
}

/** What an alternative starts with when it is switched to. */
function starts(s: JsonSchema): unknown {
  const u = unwrap(s);
  if (u.const !== undefined) return u.const;
  if (u.default !== undefined) return u.default;
  if (u.enum) return u.enum[0];
  const n = tupleSize(u);
  if (n) return Array(n).fill(0);
  return { number: u.minimum ?? 0, integer: u.minimum ?? 0, boolean: true, array: [], object: {} }[
    String(typeOf(u))
  ];
}

/** Off, on, or on with a number. */
function SwitchOrAmount({ c, amount }: { c: FieldContext; amount: JsonSchema }) {
  const value = c.value ?? c.raw.default;
  const on = value === true || typeof value === 'number';
  return (
    <div class="with-button">
      <input
        type="checkbox"
        checked={on}
        aria-label={c.label}
        title={c.schema.description}
        data-testid={c.testId}
        onChange={(e) => c.onChange(e.currentTarget.checked, true)}
      />
      {on && (
        <NumberField
          value={typeof value === 'number' ? value : NaN}
          placeholder="As it suits"
          min={amount.minimum}
          max={amount.maximum}
          step={0.05}
          slider={amount.minimum !== undefined && amount.maximum !== undefined}
          testId={c.testId && `${c.testId}-amount`}
          onChange={c.onChange}
        />
      )}
    </div>
  );
}

function EitherField({ p, c, alts }: { p: ParamFormProps; c: FieldContext; alts: JsonSchema[] }) {
  const types = alts.map((a) => typeOf(unwrap(a)));
  // a number or a word (a ratio, a shape): one field that reads both
  const simple =
    types.every((t) => t === 'string' || t === 'number' || t === 'integer') && !alts.some((a) => a.enum);
  const fitting = alts.findIndex((a) => c.value !== undefined && c.value !== null && fits(a, c.value));
  const [at, setAt] = useState(Math.max(0, fitting));
  const shown = fitting >= 0 ? fitting : at;
  if (simple)
    return (
      <Row label={c.label} title={c.schema.description}>
        <TextField
          value={c.value === undefined || c.value === null ? '' : String(c.value)}
          placeholder="Auto"
          ariaLabel={c.label}
          testId={c.testId}
          onChange={(v) => {
            if (!v.trim()) return cleared(c);
            const n = Number(v);
            c.onChange(Number.isFinite(n) && types.some((t) => t !== 'string') ? n : v.trim(), true);
          }}
        />
      </Row>
    );
  const alt = alts[shown];
  return (
    <div class="param-either" data-testid={c.testId}>
      <SchemaForm
        schema={{ properties: { [c.key]: { ...alt, description: c.schema.description } } }}
        values={{ [c.key]: c.value }}
        doc={p.s.doc}
        labels={{ [c.key]: c.label }}
        testIdPrefix={c.testId}
        onChange={(_, v, final) => c.onChange(v, final)}
        field={(inner) => drawField({ ...p, testIdPrefix: undefined }, { ...inner, required: c.required })}
      />
      <div class="alts" role="radiogroup" aria-label={`${c.label}: what it is given as`}>
        {alts.map((a, i) => (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={i === shown}
            class={i === shown ? 'on' : ''}
            onClick={() => {
              setAt(i);
              const v = starts(a);
              c.onChange(v, true);
            }}
          >
            {altName(a)}
          </button>
        ))}
      </div>
    </div>
  );
}
