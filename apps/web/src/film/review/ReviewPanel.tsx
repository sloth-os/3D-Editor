import { useState } from 'preact/hooks';
import { filmNotes, filmTimecode, markAccepted, type FilmFinding, type FilmNote } from '@3d-editor/core';
import { prefs } from '../../app/prefs';
import { workspace } from '../../app/store';
import { registry, run } from '../../editor/editor';
import { operatorWords } from '../../editor/words';
import { filmRevisionOf, revisionOfPictures } from '../../project/revisions';
import { transportOf } from '../../playback/transport';
import { EnumButtons } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { showMain, type PanelProps } from '../../ui/panels';
import { chooseShots, chooseStrips, editStateOf } from '../edit/state';
import { Dropped } from '../frames/pool';
import { picturesOf } from '../pictures';
import { approve } from './approval';
import { PENS, reviewOf } from './state';
import '../edit/edit.css';
import './review.css';

/*
 * Going through the film: notes on its frames, with lines drawn over the picture, and what the checks
 * find. Both are lists in which a press leads to the place.
 */

export function ReviewPanel({ s }: PanelProps) {
  const review = reviewOf(s);
  const { film } = transportOf(s).cut.value;
  void filmRevisionOf(s).value;
  const notes = filmNotes(film);
  const open = notes.filter((n) => !n.note.resolved).length;
  const found = foundOf(s)?.wrong.length;
  return (
    <div class="film-panel review" data-testid="review">
      <div class="review-tabs">
        <EnumButtons
          value={review.tab.value}
          testId="review-tab"
          options={[
            { value: 'NOTES', label: open ? `Notes (${open})` : 'Notes' },
            { value: 'CHECKS', label: found ? `Checks (${found})` : 'Checks' },
          ]}
          onChange={(v) => (review.tab.value = v)}
        />
      </div>
      {!film.length ? (
        <p class="hint">The film has no shots yet.</p>
      ) : review.tab.value === 'NOTES' ? (
        <Notes s={s} notes={notes} />
      ) : (
        <Checks s={s} />
      )}
    </div>
  );
}

/** A field that opens takes the keyboard (once: one and the same function is called for a new field only). */
const focusField = (el: HTMLElement | null): void => el?.focus();

/** Goes to a frame of the film, and shows its picture. */
export function goTo(s: PanelProps['s'], frame: number): void {
  s.view.filmView.value = true;
  showMain(workspace.peek(), null);
  const t = transportOf(s);
  t.pause();
  t.seek(frame);
}

// -------------------------------------------------------------------- notes

function Notes({ s, notes }: PanelProps & { notes: FilmNote[] }) {
  const review = reviewOf(s);
  const [all, setAll] = useState(false);
  const shown = notes.filter((n) => all || !n.note.resolved || n.note.id === review.note.value);
  const settled = notes.filter((n) => n.note.resolved).length;
  return (
    <>
      <Composer s={s} />
      {settled > 0 && (
        <button type="button" class="review-more" onClick={() => setAll(!all)}>
          {all ? 'Hide' : 'Show'} the {settled} settled
        </button>
      )}
      {shown.length === 0 && (
        <p class="hint">
          {notes.length
            ? 'Every note is settled.'
            : 'No notes yet. Stop the film where something should change, and write it down above.'}
        </p>
      )}
      <ul class="review-notes">
        {shown.map((n) => (
          <NoteItem key={n.note.id} s={s} n={n} />
        ))}
      </ul>
    </>
  );
}

/** Writes a note on the frame that shows, with lines over the picture. */
function Composer({ s }: PanelProps) {
  const review = reviewOf(s);
  const t = transportOf(s);
  const frame = t.frame.value;
  const [text, setText] = useState('');
  const [whole, setWhole] = useState(false);
  const strokes = review.strokes.value;
  const shot = t.shotNow();
  const { fps } = t.cut.value.film;
  const send = () => {
    if (!shot || (!text.trim() && !strokes?.length)) return;
    const done = run(
      'film.note_set',
      {
        shot: shot.shot.id,
        text: text.trim() || 'See the drawing',
        author: prefs.peek().userName,
        frame: whole && !strokes?.length ? null : frame - shot.start,
        ...(strokes?.length ? { drawing: strokes } : {}),
      },
      'ui',
    );
    if (!done) return;
    setText('');
    review.strokes.value = null;
  };
  const draw = () => {
    if (strokes) return void (review.strokes.value = null);
    t.pause();
    goTo(s, frame);
    review.strokes.value = [];
  };
  return (
    <div class="review-new">
      <textarea
        class="input"
        rows={3}
        value={text}
        placeholder={
          shot ? 'What should change here?' : 'There is no shot at this frame: go to one to write a note'
        }
        disabled={!shot}
        data-testid="note-text"
        aria-label="Note"
        onFocus={() => t.pause()}
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
        }}
      />
      <div class="review-draw">
        <button
          type="button"
          class={`btn ${strokes ? 'active' : ''}`}
          disabled={!shot}
          aria-pressed={!!strokes}
          data-testid="note-draw"
          onClick={draw}
        >
          <Icon name="brush" /> {strokes ? 'Drawing on the picture' : 'Draw on the picture'}
        </button>
        {strokes && (
          <>
            {PENS.map((c) => (
              <button
                key={c}
                type="button"
                class={`review-pen ${review.pen.value === c ? 'active' : ''}`}
                style={{ background: c }}
                aria-label={`Pen ${c}`}
                aria-pressed={review.pen.value === c}
                onClick={() => (review.pen.value = c)}
              />
            ))}
            <button
              type="button"
              class="btn"
              disabled={!strokes.length}
              onClick={() => (review.strokes.value = strokes.slice(0, -1))}
            >
              Undo line
            </button>
          </>
        )}
      </div>
      <div class="review-send">
        <EnumButtons
          value={whole && !strokes?.length ? 'SHOT' : 'FRAME'}
          options={[
            { value: 'FRAME', label: `At ${filmTimecode(frame, fps)}` },
            { value: 'SHOT', label: shot ? `All of ${shot.shot.name}` : 'The shot' },
          ]}
          onChange={(v) => setWhole(v === 'SHOT')}
          compact
        />
        <button
          type="button"
          class="btn primary"
          disabled={!shot || (!text.trim() && !strokes?.length)}
          data-testid="note-send"
          title="Ctrl+Enter"
          onClick={send}
        >
          Add note
        </button>
      </div>
    </div>
  );
}

function NoteItem({ s, n }: PanelProps & { n: FilmNote }) {
  const review = reviewOf(s);
  const [editing, setEditing] = useState<string | null>(null);
  const { note, shot } = n;
  const { fps } = transportOf(s).cut.value.film;
  const chosen = review.note.value === note.id;
  const set = (patch: Record<string, unknown>) =>
    run('film.note_set', { shot: shot.id, note: note.id, ...patch }, 'ui');
  const save = () => {
    if (editing?.trim() && editing !== note.text) set({ text: editing.trim() });
    setEditing(null);
  };
  return (
    <li class={`${chosen ? 'active' : ''} ${note.resolved ? 'settled' : ''}`} data-testid="note">
      <input
        type="checkbox"
        checked={note.resolved}
        aria-label="Settled"
        title={note.resolved ? 'Open it again' : 'It is done'}
        data-testid="note-resolved"
        onChange={(e) => set({ resolved: e.currentTarget.checked })}
      />
      <div>
        <button
          type="button"
          class="review-go"
          data-testid="note-go"
          onClick={() => {
            goTo(s, n.frame);
            review.strokes.value = null;
            review.note.value = note.id;
            editStateOf(s).chosen.value = chooseShots([shot.id]);
          }}
        >
          <b>{note.frame === null ? shot.name : filmTimecode(n.frame, fps)}</b>
          <span>
            {note.frame === null ? 'whole shot' : shot.name}
            {note.author && `, ${note.author}`}
          </span>
          {!!note.drawing?.length && <Icon name="brush" size={11} />}
        </button>
        {editing === null ? (
          <p>{note.text}</p>
        ) : (
          <textarea
            class="input"
            rows={3}
            value={editing}
            aria-label="Note"
            ref={focusField}
            onInput={(e) => setEditing(e.currentTarget.value)}
            onBlur={save}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
              if (e.key === 'Escape') setEditing(null);
            }}
          />
        )}
        {chosen && editing === null && (
          <div class="review-change">
            <button type="button" onClick={() => setEditing(note.text)}>
              Change
            </button>
            <button
              type="button"
              onClick={() => run('film.note_remove', { shot: shot.id, notes: [note.id] }, 'ui')}
            >
              Delete
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

// -------------------------------------------------------------------- checks

const SEVERITY: Record<FilmFinding['severity'], { title: string; order: number }> = {
  error: { title: 'Has to be mended', order: 0 },
  warning: { title: 'Worth a look', order: 1 },
  info: { title: 'Good to know', order: 2 },
};

/** What the checks found, and what of it somebody wants so. */
function foundOf(s: PanelProps['s']): { wrong: FilmFinding[]; meant: FilmFinding[] } | null {
  const checked = reviewOf(s).checked.value;
  if (!checked) return null;
  const all = markAccepted(s.doc, checked.findings);
  return { wrong: all.filter((f) => !f.accepted), meant: all.filter((f) => f.accepted) };
}

/** Accepts a finding as meant, or has it told again. */
function setMeant(s: PanelProps['s'], f: FilmFinding, how: { why: string } | { remove: true }): boolean {
  const { checked } = reviewOf(s);
  const was = checked.peek();
  const fresh = was?.revision === revisionOfPictures(s);
  const by = prefs.peek().userName;
  const done = run(
    'film.finding_accept',
    {
      code: f.code,
      ...(f.shot && { shot: f.shot }),
      ...(f.strip && { strip: f.strip }),
      says: f.message,
      ...how,
      ...('why' in how && by && { by }),
    },
    'ui',
  );
  // (what was looked through has not changed by it)
  if (done && was && fresh) checked.value = { ...was, revision: revisionOfPictures(s) };
  return !!done;
}

/** Approves a shot as it is now; what was found of it is settled by that, and the rest as true as before. */
function approveAgain(s: PanelProps['s'], f: FilmFinding): void {
  const { checked } = reviewOf(s);
  const was = checked.peek();
  const fresh = was?.revision === revisionOfPictures(s);
  if (!approve([f.shot!], s.doc.getShotFilm(f.shot!).approved?.what ?? 'ALL') || !was) return;
  checked.value = {
    ...was,
    findings: was.findings.filter((x) => x !== f && !(x.code === f.code && x.shot === f.shot)),
    ...(fresh ? { revision: revisionOfPictures(s) } : {}),
  };
}

async function look(s: PanelProps['s']): Promise<void> {
  const review = reviewOf(s);
  if (review.checking.peek()) return;
  const t = transportOf(s);
  review.checking.value = 'Looking through the film…';
  try {
    const revision = revisionOfPictures(s);
    // (the open notes are on the other page of this panel)
    const findings = (await picturesOf(s).pool.checks()).filter((f) => f.code !== 'notes_open');
    review.checked.value = { revision, findings, heard: !t.cut.peek().sounds };
    if (!t.cut.peek().sounds) return;
    review.checking.value = 'Listening to it…';
    const heard = await t.listenThrough();
    if (heard)
      review.checked.value = {
        revision,
        heard: true,
        findings: [...findings, ...heard.filter((h) => !findings.some((f) => f.message === h.message))],
      };
  } catch (e) {
    if (!(e instanceof Dropped)) throw e;
  } finally {
    review.checking.value = null;
  }
}

function Checks({ s }: PanelProps) {
  const review = reviewOf(s);
  void s.revision.value;
  const checked = review.checked.value;
  const checking = review.checking.value;
  const found = foundOf(s);
  const old = !!checked && checked.revision !== revisionOfPictures(s);
  const groups = Object.entries(SEVERITY)
    .sort((a, b) => a[1].order - b[1].order)
    .map(([severity, { title }]) => ({
      severity,
      title,
      list: found?.wrong.filter((f) => f.severity === severity) ?? [],
    }))
    .filter((g) => g.list.length);
  return (
    <>
      <div class="review-check">
        <button
          type="button"
          class={`btn ${checked && !old ? '' : 'primary'}`}
          disabled={!!checking}
          data-testid="film-check"
          onClick={() => void look(s)}
        >
          {checking ?? (checked ? 'Check again' : 'Check the film')}
        </button>
        <p class="hint">
          {!checked
            ? 'Looks through every shot for people out of the picture, jumps over the line, black frames, titles too short to read and missing lines, then listens to the mix.'
            : old
              ? 'The film was changed since.'
              : found?.wrong.length || checking
                ? ''
                : 'Nothing to mend.'}
        </p>
      </div>
      {groups.map((g) => (
        <section key={g.severity} class={`review-found ${g.severity}`}>
          <h3>
            {g.title} ({g.list.length})
          </h3>
          <FoundList s={s} list={g.list} />
        </section>
      ))}
      {!!found?.meant.length && (
        <details class="review-found meant" data-testid="findings-meant">
          <summary>As meant ({found.meant.length})</summary>
          <FoundList s={s} list={found.meant} />
        </details>
      )}
    </>
  );
}

const FoundList = ({ s, list }: PanelProps & { list: readonly FilmFinding[] }) => (
  <ul>
    {list.map((f) => (
      <Finding key={[f.code, f.shot, f.strip, f.message].join(' ')} s={s} f={f} />
    ))}
  </ul>
);

/** What to do, with the names operators have in the editor in place of their calls. */
export const fixWords = (fix: string): string => operatorWords(registry, fix);

function Finding({ s, f }: PanelProps & { f: FilmFinding }) {
  const { film, strips } = transportOf(s).cut.value;
  const shot = f.shot ? film.shots.find((x) => x.shot.id === f.shot) : undefined;
  const strip = f.strip ? strips.find((x) => x.strip.id === f.strip) : undefined;
  const frame = f.frame ?? strip?.start ?? shot?.start ?? null;
  const [why, setWhy] = useState<string | null>(null);
  return (
    <li data-testid="finding" data-code={f.code}>
      <button
        type="button"
        class="review-go"
        data-testid="finding-go"
        disabled={frame === null}
        onClick={() => {
          goTo(s, frame!);
          const { chosen } = editStateOf(s);
          if (strip) chosen.value = chooseStrips([strip.strip.id]);
          else if (shot) chosen.value = chooseShots([shot.shot.id]);
        }}
      >
        <b>{frame === null ? 'The film' : filmTimecode(Math.max(0, Math.floor(frame)), film.fps)}</b>
        <span>{strip?.strip.name || shot?.shot.name}</span>
      </button>
      <p>{f.message}</p>
      {f.accepted ? (
        <p class="review-fix">
          “{f.accepted.why}”{f.accepted.by && ` ${f.accepted.by}`}
          <button type="button" class="btn" onClick={() => setMeant(s, f, { remove: true })}>
            Tell it again
          </button>
        </p>
      ) : (
        <p class="review-fix">
          {fixWords(f.fix)}
          {f.call && (
            <button
              type="button"
              class="btn"
              title={`${f.call.operator} ${JSON.stringify(f.call.params)}`}
              onClick={() => {
                if (run(f.call!.operator, f.call!.params, 'ui')) void look(s);
              }}
            >
              Do it
            </button>
          )}
          {f.code === 'approved_changed' && f.shot && (
            <button
              type="button"
              class="btn"
              title="It is fine as it is now"
              data-testid="approve-again"
              onClick={() => approveAgain(s, f)}
            >
              Approve it again
            </button>
          )}
          <button
            type="button"
            class="btn"
            title="You want it so: say why, and it is no longer told"
            aria-expanded={why !== null}
            onClick={() => setWhy(why === null ? '' : null)}
          >
            As meant…
          </button>
        </p>
      )}
      {why !== null && !f.accepted && (
        <form
          class="review-why"
          onSubmit={(e) => {
            e.preventDefault();
            if (why.trim() && setMeant(s, f, { why: why.trim() })) setWhy(null);
          }}
        >
          <input
            class="textfield"
            ref={focusField}
            value={why}
            maxLength={500}
            placeholder="Why is it meant so?"
            aria-label="Why it is meant so"
            onInput={(e) => setWhy(e.currentTarget.value)}
            onKeyDown={(e) => e.key === 'Escape' && setWhy(null)}
          />
          <button type="submit" class="btn primary" disabled={!why.trim()}>
            Accept
          </button>
        </form>
      )}
    </li>
  );
}
