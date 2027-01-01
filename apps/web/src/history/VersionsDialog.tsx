import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Told } from '@3d-editor/core';
import { closeDialog, session, toast } from '../app/store';
import { registry } from '../editor/editor';
import { isAbort } from '../io/store-client';
import { openProject } from '../project/manager';
import type { ProjectSession } from '../project/session';
import { Modal } from '../ui/dialogs/Dialogs';
import {
  compareVersion,
  goBack,
  listVersions,
  openVersion,
  removeVersion,
  renameVersion,
  saveVersion,
  shotPictures,
  type Compared,
  type GoBack,
  type Version,
} from './versions';
import { clock, counts, dayLabel, differences, reason, type Difference } from './words';
import './versions.css';

/*
 * File > Versions: what the project was (docs/storage-and-sync.md "Versions"). The states by day; of the one that is
 * chosen what is otherwise now, and back with a shot, a person, or all of it. On a phone one of the two at a time.
 */

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const label = (operator: string): string | undefined => registry.get(operator)?.label.replace(/…$/, '');
const titleOf = (v: Version): string => v.name ?? reason(v.why, label);

/** What came back, in a line. */
function said(t: Told, all: boolean): string {
  const some = (list: string[]) =>
    `${list.slice(0, 4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}`;
  const left = t.left.length ? `. Still otherwise: ${some(t.left)}` : '';
  if (all) return `The project is as it was${left}. Undo takes it back`;
  return t.taken.length
    ? `Back: ${some(t.taken)}${left}. Undo takes it away again`
    : `Nothing was otherwise${left}`;
}

export function VersionsDialog() {
  const s = session.value;
  return s && <Versions key={s.id} s={s} />;
}

function Versions({ s }: { s: ProjectSession }) {
  const [list, setList] = useState<Version[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [doing, setDoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // counts what went back, so that the comparison is made anew
  const [turn, setTurn] = useState(0);
  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);

  const work = (what: string, run: () => Promise<void>): void => {
    setDoing(what);
    setError(null);
    run()
      .catch((err: unknown) => {
        if (open.current) setError(messageOf(err));
        else toast(messageOf(err), 'error', 6000);
      })
      .finally(() => open.current && setDoing(null));
  };
  const read = async (): Promise<void> => {
    const { states } = await listVersions(s);
    if (open.current) setList(states);
  };
  useEffect(() => work('Reading the versions…', read), []);

  const keep = () =>
    work('Keeping this version…', async () => {
      await saveVersion(s, name.trim());
      setName('');
      await read();
    });
  const back = (v: Version, what: GoBack) =>
    work('restore' in what ? 'Going back…' : 'Taking it back…', async () => {
      const t = await goBack(s, v.id, what);
      toast(said(t, 'restore' in what), 'info', 6000);
      setTurn((n) => n + 1);
      await read();
    });

  const chosen = list?.find((v) => v.id === at);
  return (
    <Modal title="Versions" width="880px" testId="versions-dialog">
      <div class={`versions ${chosen ? 'chosen' : ''}`}>
        <div class="versions-list">
          <form
            class="versions-keep"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && !doing) keep();
            }}
          >
            <input
              type="text"
              class="input"
              placeholder="A name for the film as it is"
              aria-label="Name of this version"
              maxLength={200}
              value={name}
              onInput={(e) => setName(e.currentTarget.value)}
              data-testid="versions-name"
            />
            <button class="btn" disabled={!name.trim() || !!doing} data-testid="versions-keep">
              Keep
            </button>
          </form>
          <List list={list} at={at} choose={setAt} />
        </div>
        <div class="versions-detail">
          {chosen ? (
            <Detail
              key={chosen.id}
              s={s}
              v={chosen}
              turn={turn}
              busy={!!doing}
              leave={() => setAt(null)}
              back={(what) => back(chosen, what)}
              rename={(next) =>
                work('Naming…', async () => {
                  await renameVersion(s, chosen.id, next);
                  await read();
                })
              }
              remove={() =>
                work('Removing…', async () => {
                  await removeVersion(s, chosen.id);
                  setAt(null);
                  await read();
                })
              }
              openIt={() =>
                work('Opening it as a project…', async () => {
                  const made = await openVersion(s, chosen.id);
                  closeDialog();
                  await openProject(made.id);
                  toast(`${made.name}: a project of its own`);
                })
              }
            />
          ) : (
            <p class="hint versions-none">
              The server keeps the project while it is worked on, and before anything replaces much of it.
              Choose a version to see what is otherwise now.
            </p>
          )}
        </div>
      </div>
      <div class="versions-status" role="status" aria-live="polite" data-testid="versions-status">
        {doing && <span class="hint">{doing}</span>}
        {error && (
          <span class="error-text" role="alert" data-testid="versions-error">
            {error}
          </span>
        )}
      </div>
    </Modal>
  );
}

function List(p: { list: Version[] | null; at: string | null; choose: (id: string) => void }) {
  if (!p.list) return null;
  if (!p.list.length) return <p class="hint">None is kept yet. Give the film as it is a name to keep it.</p>;
  let day = '';
  return (
    <div class="versions-rows" data-testid="versions-rows">
      {p.list.map((v) => {
        const of = dayLabel(v.time);
        const head = of === day ? null : <div class="versions-day">{(day = of)}</div>;
        return (
          <Fragment key={v.id}>
            {head}
            <button
              class={`versions-row ${v.id === p.at ? 'active' : ''}`}
              aria-pressed={v.id === p.at}
              onClick={() => p.choose(v.id)}
              data-testid="versions-row"
              data-why={v.why}
            >
              <span class="time">{clock(v.time)}</span>
              <span class="what">
                <span class={v.passing ? '' : 'stays'}>{titleOf(v)}</span>
                <span class="hint">{[v.who.join(', '), counts(v)].filter(Boolean).join(' · ')}</span>
              </span>
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}

function Detail(p: {
  s: ProjectSession;
  v: Version;
  turn: number;
  busy: boolean;
  leave: () => void;
  back: (what: GoBack) => void;
  rename: (name: string | null) => void;
  remove: () => void;
  openIt: () => void;
}) {
  const { s, v, turn } = p;
  const [c, setC] = useState<Compared | null>(null);
  // the project as it was compared, and another comparison of it
  const [compared, setCompared] = useState(0);
  const [again, setAgain] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [approved, setApproved] = useState(false);
  const [other, setOther] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    setC(null);
    setFailed(null);
    setCompared(s.revision.peek());
    compareVersion(s, v.id, abort.signal).then(setC, (err: unknown) => {
      if (!isAbort(err) && !abort.signal.aborted) setFailed(messageOf(err));
    });
    return () => abort.abort();
  }, [v.id, turn, again]);
  const rows = c && differences(c);
  const hasApproved = s.doc.approvedShots().size > 0;
  return (
    <div data-testid="versions-chosen">
      <div class="versions-title">
        <button class="btn flat versions-leave" onClick={p.leave} data-testid="versions-back">
          ‹ All versions
        </button>
        {naming === null ? (
          <h3>{titleOf(v)}</h3>
        ) : (
          <form
            class="versions-keep"
            onSubmit={(e) => {
              e.preventDefault();
              p.rename(naming.trim() || null);
              setNaming(null);
            }}
          >
            <input
              type="text"
              class="input"
              aria-label="Name"
              maxLength={200}
              value={naming}
              onInput={(e) => setNaming(e.currentTarget.value)}
              data-testid="versions-rename-input"
            />
            <button class="btn">Done</button>
          </form>
        )}
        <div class="hint">
          {[
            `${dayLabel(v.time)}, ${clock(v.time)}`,
            v.name ? reason(v.why, label) : '',
            v.who.join(', '),
            counts(v),
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      <div class="versions-actions">
        <button
          class="btn primary"
          disabled={p.busy}
          onClick={() => p.back({ restore: approved ? { approved: true } : {} })}
          data-testid="versions-restore"
        >
          Restore All of It
        </button>
        <button class="btn" disabled={p.busy} onClick={p.openIt} data-testid="versions-open">
          Open Beside
        </button>
        <button
          class="btn"
          disabled={p.busy}
          onClick={() => setNaming(v.name ?? '')}
          data-testid="versions-rename"
        >
          Rename
        </button>
        <button
          class={`btn ${sure ? 'danger' : ''}`}
          disabled={p.busy}
          onClick={() => (sure ? p.remove() : setSure(true))}
          data-testid="versions-remove"
        >
          {sure ? 'Remove for Good' : 'Remove'}
        </button>
        {hasApproved && (
          <label class="hint">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => setApproved(e.currentTarget.checked)}
            />{' '}
            Also where shots are approved
          </label>
        )}
      </div>
      {!c && !failed && <p class="hint">Comparing it with the project as it is…</p>}
      {failed && <p class="error-text">{failed}</p>}
      {c && s.revision.value !== compared && (
        <p class="versions-stale" data-testid="versions-stale">
          The project has changed since.{' '}
          <button class="btn" onClick={() => setAgain((n) => n + 1)}>
            Compare Again
          </button>
        </p>
      )}
      {c && rows && (
        <>
          <p data-testid="versions-summary">
            {rows.length ? `Now: ${c.words[0]}` : 'The project is as it was then.'}
          </p>
          <ul class="versions-changes" data-testid="versions-changes">
            {rows.map((d, i) => (
              <Change
                key={`${d.name}-${i}`}
                s={s}
                v={v}
                d={d}
                busy={p.busy}
                take={(what) => p.back({ take: what })}
              />
            ))}
          </ul>
          <form
            class="versions-keep"
            onSubmit={(e) => {
              e.preventDefault();
              if (other.trim()) p.back({ take: { things: [other.trim()] } });
            }}
          >
            <input
              type="text"
              class="input"
              placeholder="Take back by name: a person, a set, a prop"
              aria-label="Take back by name"
              value={other}
              onInput={(e) => setOther(e.currentTarget.value)}
              data-testid="versions-take-name"
            />
            <button class="btn" disabled={!other.trim() || p.busy} data-testid="versions-take-run">
              Take Back
            </button>
          </form>
        </>
      )}
    </div>
  );
}

function Change(p: {
  s: ProjectSession;
  v: Version;
  d: Difference;
  busy: boolean;
  take: (what: { shots?: string[]; things?: string[] }) => void;
}) {
  const { s, v, d } = p;
  const [look, setLook] = useState(false);
  const shot = d.take && 'shots' in d.take ? d.name : null;
  return (
    <li data-testid="versions-change" data-name={d.name ?? ''}>
      <div class="text">
        {d.name && <b>{d.name}</b>} {d.text}
      </div>
      {shot && (
        <button
          class="btn flat"
          aria-expanded={look}
          onClick={() => setLook(!look)}
          data-testid="versions-look"
        >
          Look
        </button>
      )}
      {d.take && (
        <button
          class="btn"
          disabled={p.busy}
          onClick={() => p.take(d.take!)}
          aria-label={`Take back ${d.name}`}
          data-testid="versions-take"
        >
          Take Back
        </button>
      )}
      {look && shot && (
        <div class="versions-pictures">
          <Pictures title="Then" src={shotPictures(s, v.id, shot)} />
          {d.both && <Pictures title="Now" src={shotPictures(s, null, shot)} />}
        </div>
      )}
    </li>
  );
}

/** A sheet of two pictures of a shot; the server draws it when it is asked for. */
function Pictures(p: { title: string; src: string }) {
  const [state, setState] = useState<'drawing' | 'shown' | 'failed'>('drawing');
  return (
    <figure>
      <figcaption class="hint">
        {p.title}
        {state === 'drawing' ? ': being drawn…' : state === 'failed' ? ': could not be drawn' : ''}
      </figcaption>
      {state !== 'failed' && (
        <img src={p.src} alt={p.title} onLoad={() => setState('shown')} onError={() => setState('failed')} />
      )}
    </figure>
  );
}
