import { useState } from 'preact/hooks';
import { filmTimecode, noteState, type FilmNote } from '@3d-editor/core';
import { prefs } from '../../app/prefs';
import { run } from '../../editor/editor';
import { transportOf } from '../../playback/transport';
import { EnumButtons, SelectField, TextField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { chooseShots, editStateOf } from '../edit/state';
import { focusField, goTo } from './go';
import { PENS, reviewOf } from './state';

/*
 * The notes of a review: written on the frame that shows, with lines over the picture, for somebody or for whoever
 * takes them; answered, done by one and settled by another.
 */

/** Which notes the list shows: a state, or whom they are for. */
type Shown = 'OPEN' | 'TO_DO' | 'DONE' | 'SETTLED' | 'ALL' | `for ${string}`;

const meant = (n: FilmNote, which: Shown): boolean =>
  which === 'ALL' ||
  (which.startsWith('for ')
    ? !n.note.resolved && n.note.for === which.slice(4)
    : which === 'OPEN'
      ? !n.note.resolved
      : noteState(n.note) === which);

const NONE: Partial<Record<Shown, string>> = {
  OPEN: 'Every note is settled.',
  TO_DO: 'Nothing is left to do.',
  DONE: 'Nothing waits for a look.',
};

export function Notes({ s, notes }: PanelProps & { notes: FilmNote[] }) {
  const review = reviewOf(s);
  const [picked, pick] = useState<Shown>('OPEN');
  const people = [
    ...new Set(notes.flatMap((n) => (n.note.resolved || !n.note.for ? [] : [n.note.for]))),
  ].sort();
  const choices = (
    [
      ['OPEN', 'Open'],
      ['TO_DO', 'To do'],
      ['DONE', 'Done, to look at'],
      ...people.map((p) => [`for ${p}`, `For ${p}`]),
      ['SETTLED', 'Settled'],
      ['ALL', 'All'],
    ] as [Shown, string][]
  )
    .map(([value, label]) => ({ value, label, count: notes.filter((n) => meant(n, value)).length }))
    .filter((c) => c.count || c.value === 'OPEN');
  // (the last note for somebody may be settled while they are chosen)
  const which = choices.some((c) => c.value === picked) ? picked : 'OPEN';
  const shown = notes.filter((n) => meant(n, which) || n.note.id === review.note.value);
  // as long as every note is open, to do and for nobody there is nothing to choose
  const different = notes.some((n) => noteState(n.note) !== 'TO_DO' || n.note.for);
  return (
    <>
      <Composer s={s} notes={notes} />
      {different && (
        <div class="review-pick">
          <SelectField
            value={which}
            testId="notes-shown"
            title="Which notes are shown"
            options={choices.map((c) => ({ value: c.value, label: `${c.label} (${c.count})` }))}
            onChange={pick}
          />
        </div>
      )}
      {shown.length === 0 && (
        <p class="hint">
          {notes.length
            ? (NONE[which] ?? 'There are none.')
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

/** Whom notes are mostly for, beside the people who wrote, answered or got some. */
const DEPARTMENTS = ['animation', 'camera', 'edit', 'effects', 'light', 'sets', 'sound', 'story'];

/** Writes a note on the frame that shows, with lines over the picture. */
function Composer({ s, notes }: PanelProps & { notes: FilmNote[] }) {
  const review = reviewOf(s);
  const t = transportOf(s);
  const frame = t.frame.value;
  const [text, setText] = useState('');
  const [whole, setWhole] = useState(false);
  const [whom, setWhom] = useState('');
  const strokes = review.strokes.value;
  const shot = t.shotNow();
  const { fps } = t.cut.value.film;
  const people = new Set(
    notes.flatMap(({ note }) => [note.for, note.author, ...(note.answers ?? []).map((a) => a.author)]),
  );
  const send = () => {
    if (!shot || (!text.trim() && !strokes?.length)) return;
    const done = run(
      'film.note_set',
      {
        shot: shot.shot.id,
        text: text.trim() || 'See the drawing',
        author: prefs.peek().userName,
        ...(whom.trim() ? { for: whom.trim() } : {}),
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
        {strokes ? (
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
        ) : (
          <TextField
            value={whom}
            placeholder="For whom"
            ariaLabel="For whom the note is"
            title="A name or a department; empty: for whoever takes it"
            list="note-people"
            testId="note-for"
            onChange={setWhom}
          />
        )}
        <datalist id="note-people">
          {[...new Set([...people, ...DEPARTMENTS])].filter(Boolean).map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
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
  const state = noteState(note);
  const set = (patch: Record<string, unknown>) =>
    run('film.note_set', { shot: shot.id, note: note.id, ...patch }, 'ui');
  const save = () => {
    if (editing?.trim() && editing !== note.text) set({ text: editing.trim() });
    setEditing(null);
  };
  return (
    <li
      class={`${chosen ? 'active' : ''} ${state === 'SETTLED' ? 'settled' : ''}`}
      data-testid="note"
      data-state={state}
    >
      <input
        type="checkbox"
        checked={note.resolved}
        aria-label="Settled"
        title={note.resolved ? 'Open it again' : 'It is good so: settled'}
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
            {note.for && ` for ${note.for}`}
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
        {!!note.answers?.length && (
          <ul class="note-answers">
            {note.answers.map((a, i) => (
              <li key={i} data-testid="note-said">
                {a.author && <b>{a.author}</b>} {a.text}
              </li>
            ))}
          </ul>
        )}
        {state === 'DONE' && (
          <div class="note-done" data-testid="note-is-done">
            <Icon name="check" size={13} /> Done{note.done!.by && ` by ${note.done!.by}`}
          </div>
        )}
        {chosen && editing === null && (
          <>
            <Answer n={n} />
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
          </>
        )}
      </div>
    </li>
  );
}

/** What is said to a note: what was done about it, a question, or what is still missing. */
function Answer({ n }: { n: FilmNote }) {
  const [text, setText] = useState('');
  const todo = noteState(n.note) === 'TO_DO';
  const say = (done?: boolean) => {
    const said = text.trim();
    if (!said && done === undefined) return;
    const params = {
      shot: n.shot.id,
      note: n.note.id,
      author: prefs.peek().userName,
      ...(said ? { text: said } : {}),
      ...(done === undefined ? {} : { done }),
    };
    if (run('film.note_answer', params, 'ui')) setText('');
  };
  return (
    <form
      class="note-answer"
      onSubmit={(e) => {
        e.preventDefault();
        say();
      }}
    >
      <input
        class="textfield"
        value={text}
        placeholder={todo ? 'What was done, or a question' : 'What is still missing'}
        aria-label="Answer"
        data-testid="note-answer"
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <button type="submit" class="btn" disabled={!text.trim()} data-testid="note-say">
        Answer
      </button>
      <button
        type="button"
        class="btn"
        title={todo ? 'What the note asks for is done; who wrote it looks at it' : 'It is to do once more'}
        data-testid={todo ? 'note-done' : 'note-again'}
        onClick={() => say(todo)}
      >
        {todo ? 'Done' : 'Still to do'}
      </button>
    </form>
  );
}
