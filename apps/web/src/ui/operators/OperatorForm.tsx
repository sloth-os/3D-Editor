import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { RunResult } from '@3d-editor/core';
import { registry } from '../../editor/editor';
import { backgroundRun, isSlow, runInBackground } from '../../editor/background/run';
import { canRedoRun, lastRun, redoRun, runOperator, type LastOperator } from '../../editor/runner';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { Icon } from '../icons';
import type { SchemaChoice } from '../SchemaForm';
import './look-previews';
import { ParamForm, selectionOf } from './param-form';
import { namesOf, objectsIn, resultWords } from './result-words';
import { paramSchema } from './schemas';
import { draftsOf, formRun, usedOperator } from './state';

/*
 * An operator with its parameters, its button and its answer: the body of the operator window and of
 * each row of an OperatorPanel. After a run the same parameters can be changed in place (the run is
 * taken back and done again, one undo step) for as long as nothing else was done.
 */

type Values = Record<string, unknown>;

export interface OperatorFormProps {
  s: ProjectSession;
  id: string;
  /** Parameters shown, in this order (default: all). */
  only?: readonly string[];
  exclude?: readonly string[];
  /** Always given to the operator, and not shown. */
  preset?: Values;
  /** What the form starts with, unless it was filled in before. */
  start?: Values;
  labels?: Record<string, string>;
  units?: Record<string, string>;
  angleKeys?: string[];
  choices?: Record<string, SchemaChoice[]>;
  /** The button's word (default: Run). */
  verb?: string;
  /** Under which name the values are kept while the project is open (default: the operator). */
  draft?: string;
  testId: string;
  /** Opens the whole form, from a row that shows a part of it. */
  onMore?: (values: Values) => void;
}

/** Whether a changed value is applied to the last run at once; as the person left it. */
const live = signal(true);
/** A run longer than this is not repeated with every value changed (milliseconds). */
const QUICK = 400;

/** Why an operator cannot run now; null: it can. Reads the selection and the project (subscribes). */
export function refusal(s: ProjectSession, id: string): string | null {
  void s.state.$mode.value;
  void s.state.$selectedIds.value;
  void s.state.$activeId.value;
  void sceneRevisionOf(s).value;
  void filmRevisionOf(s).value;
  const r = registry.poll(
    { doc: s.doc, state: s.state, origin: s.doc.origin, source: 'ui', report: () => undefined, ui: {} },
    id,
  );
  return r === true ? null : r;
}

/** What a schema finds wrong with values, by parameter. */
export function formErrors(id: string, values: Values): Record<string, string> {
  const res = registry.get(id)?.schema.safeParse(values);
  if (!res || res.success) return {};
  const out: Record<string, string> = {};
  for (const issue of res.error.issues) {
    const [key, ...rest] = issue.path.map(String);
    const missing = values[key] === undefined;
    const at = rest.length ? `${rest.join(' › ')}: ` : '';
    out[key ?? ''] ??= missing ? 'Needed' : `${at}${issue.message}`;
  }
  return out;
}

type Outcome =
  { ok: true; result: unknown; run: LastOperator | null; ms: number } | { ok: false; error: string };

/** The run a form was closed on, when nothing else was done since: it goes on with it. */
function lastOf(s: ProjectSession, id: string): Outcome | null {
  const run = lastRun.peek();
  const from = formRun.peek();
  if (!run || run.id !== id || from?.serial !== run.serial || !canRedoRun(s, run)) return null;
  return { ok: true, result: run.result, run, ms: from.ms };
}

/** Parameters with a form of more than this many get a field to find one, and a fold. */
const MANY = 14;
const SHOWN_OF_MANY = 10;

export function OperatorForm(p: OperatorFormProps) {
  const { s, id } = p;
  const def = registry.get(id)!;
  const schema = paramSchema(id)!;
  const drafts = draftsOf(s);
  const draft = p.draft ?? id;
  const [values, setValues] = useState<Values>(() => ({ ...(drafts.get(draft) ?? p.start) }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // the button that ran it was off meanwhile, or is gone: the window keeps the keyboard (Escape)
  useLayoutEffect(() => {
    if (!busy && document.activeElement === document.body)
      root.current?.closest<HTMLElement>('[role=dialog]')?.focus({ preventScroll: true });
  }, [busy]);
  const [outcome, setOutcome] = useState<Outcome | null>(() => lastOf(s, id));
  const [all, setAll] = useState(false);
  const [find, setFind] = useState('');
  const latest = useRef(values);
  latest.current = values;
  void s.undoRevision.value;
  void lastRun.value;

  const uiOnly = def.uiOnly === true;
  // operators of the page say themselves what they lack: their polls need the viewport's services
  const other = isSlow(id) && !busy ? backgroundRun.value : null;
  const refused = other ? `${other.label} is still at work` : uiOnly ? null : refusal(s, id);
  const run = outcome?.ok ? outcome.run : null;
  const adjustable = !!run && canRedoRun(s, run);

  const start = (again: boolean, given: Values) => {
    const params = { ...given, ...p.preset };
    const wrong = formErrors(id, params);
    setErrors(wrong);
    if (Object.keys(wrong).length) {
      const [key] = Object.keys(wrong);
      setOutcome((o) => (again ? o : null));
      if (!again)
        requestAnimationFrame(() =>
          document
            .querySelector(`[data-testid="${CSS.escape(p.testId)}"] [data-param="${CSS.escape(key)}"]`)
            ?.scrollIntoView?.({ block: 'nearest' }),
        );
      return;
    }
    const work = async () => {
      const began = performance.now();
      let res: RunResult | null;
      try {
        if (isSlow(id)) {
          // changed in place, the last run is taken back first: the new one begins from what was before it
          if (again && run) runOperator(s, registry, 'ed.undo');
          res = await runInBackground(s, registry, id, params);
        } else
          res = again && run ? redoRun(s, registry, run, params) : runOperator(s, registry, id, params, 'ui');
      } catch (err) {
        res = { ok: false, error: err instanceof Error ? err.message : String(err) } as RunResult;
      }
      setBusy(false);
      if (!res) return;
      if (res.ok) {
        const last = lastRun.peek();
        const done = def.undo !== false && !uiOnly && last?.id === id ? last : null;
        const ms = performance.now() - began;
        usedOperator(s, id);
        if (done) formRun.value = { serial: done.serial, ms };
        setOutcome({ ok: true, result: res.result, run: done, ms });
      } else setOutcome({ ok: false, error: res.error ?? 'It could not be done' });
    };
    setBusy(true);
    // the button is seen to work before the page stands still for a long one
    requestAnimationFrame(() => setTimeout(() => void work()));
  };

  const change = (key: string, value: unknown, final: boolean) => {
    const next = { ...latest.current, [key]: value };
    if (value === undefined) delete next[key];
    latest.current = next;
    setValues(next);
    drafts.set(draft, next);
    if (errors[key]) setErrors(({ [key]: _, ...rest }) => rest);
    if (final && adjustable && live.value && outcome?.ok && outcome.ms < QUICK) start(true, next);
  };

  // which parameters show: all of a short form; of a long one the needed, the given and the first
  const keys = useMemo(() => {
    const known = Object.keys(schema.properties ?? {});
    const list = p.only ? p.only.filter((k) => known.includes(k)) : known;
    const hidden = new Set([...(p.exclude ?? []), ...Object.keys(p.preset ?? {})]);
    const shown = list.filter((k) => !hidden.has(k));
    const needed = p.only ? [] : shown.filter((k) => schema.required?.includes(k));
    return [...needed, ...shown.filter((k) => !needed.includes(k))];
  }, [id, p.only]);
  const many = keys.length > MANY;
  const word = find.trim().toLowerCase();
  const visible = !many
    ? keys
    : word
      ? keys.filter((k) =>
          `${k.replace(/_/g, ' ')} ${p.labels?.[k] ?? ''} ${schema.properties?.[k]?.description ?? ''}`
            .toLowerCase()
            .includes(word),
        )
      : all
        ? keys
        : keys.filter(
            (k, i) =>
              i < SHOWN_OF_MANY || values[k] !== undefined || errors[k] || schema.required?.includes(k),
          );

  const general = errors[''];
  return (
    <div
      ref={root}
      class="operator-form"
      data-testid={p.testId}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || busy || refused) return;
        e.preventDefault();
        // the field typed in commits its text when it loses the focus
        (document.activeElement as HTMLElement | null)?.blur?.();
        setTimeout(() => start(false, latest.current));
      }}
    >
      {many && (
        <input
          class="param-find"
          type="search"
          placeholder={`Find a setting among ${keys.length}`}
          aria-label="Find a setting"
          value={find}
          onInput={(e) => setFind((e.target as HTMLInputElement).value)}
        />
      )}
      <ParamForm
        s={s}
        op={id}
        schema={schema}
        values={values}
        only={visible}
        labels={p.labels}
        units={p.units}
        angleKeys={p.angleKeys}
        choices={p.choices}
        errors={errors}
        testIdPrefix={p.testId}
        onChange={change}
      />
      {keys.length === 0 && <p class="hint">It needs no settings.</p>}
      {many && !word && (all || visible.length < keys.length) && (
        <button type="button" class="btn flat param-more" onClick={() => setAll(!all)}>
          <Icon name={all ? 'up' : 'down'} size={10} />{' '}
          {all ? 'Fewer settings' : `${keys.length - visible.length} more settings`}
        </button>
      )}
      <div class="operator-run">
        <button
          type="button"
          class="btn primary"
          disabled={busy || !!refused}
          data-testid={`${p.testId}-run`}
          onClick={() => start(false, latest.current)}
        >
          {busy ? 'Working…' : outcome?.ok && adjustable ? `${p.verb ?? 'Run'} again` : (p.verb ?? 'Run')}
        </button>
        {adjustable && (
          <>
            <button
              type="button"
              class="btn"
              disabled={busy}
              title="Takes the last run back and does it again with these settings"
              data-testid={`${p.testId}-change`}
              onClick={() => start(true, latest.current)}
            >
              Change it
            </button>
            {outcome?.ok && outcome.ms < QUICK && (
              <label class="operator-live" title="Each setting you change is applied to the last run">
                <input
                  type="checkbox"
                  checked={live.value}
                  onChange={(e) => (live.value = (e.target as HTMLInputElement).checked)}
                />{' '}
                as I set it
              </label>
            )}
          </>
        )}
        <span class="spacer" />
        {p.onMore && (
          <button
            type="button"
            class="btn flat"
            onClick={() => p.onMore!({ ...latest.current, ...p.preset })}
          >
            All settings…
          </button>
        )}
        {Object.keys(values).length > 0 && !p.onMore && (
          <button
            type="button"
            class="btn flat"
            title="Every setting back to its default"
            onClick={() => {
              latest.current = {};
              setValues({});
              setErrors({});
              drafts.delete(draft);
            }}
          >
            Reset
          </button>
        )}
      </div>
      {refused && (
        <p class="operator-refused" data-testid={`${p.testId}-refused`}>
          {refused}
        </p>
      )}
      {general && <div class="param-error">{general}</div>}
      {outcome && <Answer s={s} outcome={outcome} testId={p.testId} />}
    </div>
  );
}

function Answer({ s, outcome, testId }: { s: ProjectSession; outcome: Outcome; testId: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest' });
  }, [outcome]);
  const said = useMemo(() => (outcome.ok ? resultWords(outcome.result, namesOf(s.doc)) : null), [outcome]);
  if (!outcome.ok || !said)
    return (
      <div ref={box} class="operator-answer failed" role="alert" data-testid={`${testId}-answer`}>
        {outcome.ok ? '' : outcome.error}
      </div>
    );
  const objects = objectsIn(outcome.result, s.doc, outcome.run?.created);
  const full = outcome.result === undefined ? '' : JSON.stringify(outcome.result, null, 2);
  const chosen = selectionOf(s);
  return (
    <div ref={box} class="operator-answer" role="status" data-testid={`${testId}-answer`}>
      {said.text && <p>{said.text}</p>}
      {said.lines.length > 0 && (
        <dl>
          {said.lines.map((l) => (
            <div key={l.label}>
              <dt>{l.label}</dt>
              <dd>{l.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {said.warnings.map((w, i) => (
        <p key={i} class="operator-warning">
          <Icon name="warning" size={12} /> {w}
        </p>
      ))}
      <div class="operator-answer-actions">
        {objects.length > 0 && objects.some((o) => !chosen.includes(o)) && (
          <button
            type="button"
            class="btn"
            onClick={() => {
              s.state.selectedIds = objects;
              s.state.activeId = objects[0];
            }}
          >
            Select{' '}
            {objects.length === 1 ? (s.doc.getObject(objects[0])?.name ?? 'it') : `${objects.length} objects`}
          </button>
        )}
        {full.length > 2 && (
          <details>
            <summary>Everything it answered</summary>
            <button
              type="button"
              class="btn"
              onClick={() =>
                void navigator.clipboard?.writeText(full).then(
                  () => toast('Copied'),
                  () => toast('The page may not copy here', 'warning'),
                )
              }
            >
              <Icon name="copy" size={11} /> Copy
            </button>
            <pre>{full.length > 20_000 ? `${full.slice(0, 20_000)}\n…` : full}</pre>
          </details>
        )}
      </div>
    </div>
  );
}
