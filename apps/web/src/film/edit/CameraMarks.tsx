import type { ComponentChildren } from 'preact';
import { useMemo } from 'preact/hooks';
import { useComputed } from '@preact/signals';
import {
  cameraMarkRows,
  DESK_FRAMINGS,
  marksStand,
  MARK_CLEAR,
  saidOf,
  setCameraSpots,
  stageMarks,
  thingIn,
  type CameraMarkData,
  type FilmShot,
  type MarkRow,
} from '@3d-editor/core';
import { cutOf } from '../../playback/film';
import { transportOf } from '../../playback/transport';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { humanize } from '../../ui/director/widgets';
import { EnumButtons, NumberField, Panel, Row, SelectField, TextField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { PickField } from '../../ui/operators/PickField';
import { refChoices, type RefChoice } from '../../ui/operators/param-refs';
import { Thumb } from '../review/Overview';
import { thumbsOf } from '../thumbs';
import {
  arriveAt,
  calledIn,
  cueWords,
  framesIn,
  goToMark,
  layMarksAgain,
  leaveAt,
  markFromView,
  markHere,
  markTimes,
  markWords,
  nameFor,
  placeWords,
  setMark,
  takeMarkOut,
} from './camera-marks';
import { lastFrame, markPlaces, markRoom } from './model';
import { editStateOf } from './state';

/*
 * The camera of a shot in the panel Clip: the pictures it goes through, one under the other, and the settings of the
 * chosen one (docs/film-interface.md "The marks of a camera"). What a mark has from the one before it stands there
 * too, paler, until it says something of its own.
 */

type Word = (typeof MARK_CLEAR)[number];

export function CameraMarks({ s, shot }: { s: ProjectSession; shot: FilmShot }) {
  // (people who walk elsewhere, or a camera moved by hand, change what stands here)
  void sceneRevisionOf(s).value;
  const thumbs = thumbsOf(s);
  void thumbs.revision.value;
  const { id } = shot.shot;
  const rows = cameraMarkRows(s.doc, shot);
  const chosen = editStateOf(s).chosen.value.mark;
  const row = rows.find((r) => r.mark === chosen);
  const places = markPlaces(shot);
  const byHand = rows.length > 0 && !marksStand(s.doc, shot.shot);
  // the one the camera is at, or on its way to, where the playhead is
  const now = useComputed(() => {
    void transportOf(s).frame.value;
    void s.view.filmView.value;
    void s.state.$frame.value;
    const x = cutOf(s).value.film.shots.find((k) => k.shot.id === id);
    const at = x ? framesIn(s, x) : null;
    if (!x || at === null) return 0;
    return (x.film.camera_marks?.marks ?? []).filter((m, i) => !i || m.from <= at).length;
  });
  /** Its moment for a picture, past what the shots before and after it share with this one. */
  const picture = (r: MarkRow) => {
    const first = shot.start + Math.ceil((shot.transition?.length ?? 0) / 2);
    const last = shot.start + shot.length - 1;
    const frame = Math.min(last, Math.max(first, Math.round(places[r.mark - 1].there)));
    return thumbs.get(shot, { name: `mark ${r.mark}`, frame });
  };
  return (
    <Panel title="Camera" id="shot-camera">
      {rows.length === 0 ? (
        <p class="hint" data-testid="camera-marks-none">
          The camera has one picture or one move for the whole shot. To lead it from picture to picture: go to
          a moment, press <b>Look round</b> in the picture, turn the view until it is right, and press{' '}
          <b>Mark here</b>.
        </p>
      ) : (
        <ol class="cam-marks" data-testid="camera-marks">
          {rows.map((r) => (
            <li key={r.mark}>
              <button
                type="button"
                class={`cam-mark ${r.mark === chosen ? 'chosen' : ''} ${r.mark === now.value ? 'now' : ''}`}
                aria-pressed={r.mark === chosen}
                aria-current={r.mark === now.value ? 'true' : undefined}
                data-testid={`camera-mark-${r.mark}`}
                onClick={() => goToMark(s, shot, r.mark)}
              >
                <Thumb canvas={picture(r)} />
                <span class="cam-mark-n">{r.mark}</span>
                <span class="cam-mark-when">
                  {markTimes(r)}
                  {r.own.on && <em> “{r.own.on}”</em>}
                </span>
                <span class="cam-mark-words">{markWords(s.doc, r)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {byHand && (
        <p class="hint" data-testid="camera-by-hand">
          The camera was changed by hand since. It goes to its marks again when one of them changes, or with{' '}
          <b>Lay again</b>.
        </p>
      )}
      <div class="film-buttons">
        <button
          type="button"
          class="btn"
          title="A mark at the playhead: the camera is there then, with the picture the viewport shows (Shift M)"
          data-testid="camera-mark-here"
          onClick={() => markHere(s, shot)}
        >
          <Icon name="cameraAdd" /> Mark here
        </button>
        {rows.length > 0 && (
          <button
            type="button"
            class="btn"
            title="The camera goes to its marks anew, where people stand and walk by now"
            data-testid="camera-lay-again"
            onClick={() => layMarksAgain(shot)}
          >
            Lay again
          </button>
        )}
      </div>
      {row && <MarkSettings key={row.mark} s={s} shot={shot} row={row} />}
    </Panel>
  );
}

const COUNT = 1000;
const fine = (v: number) => Math.round(v * COUNT) / COUNT;

/** Whom and what a mark can name: the people first, then things, then places of the set. */
function useNames(s: ProjectSession, shot: FilmShot) {
  const { doc } = s;
  const revision = sceneRevisionOf(s).value;
  return useMemo(() => {
    const said = saidOf(doc, shot.film);
    const ctx = { doc, op: 'film.camera_mark', values: {}, root: { scene: shot.film.scene } };
    const all = refChoices('object', 'target', ctx);
    const own = new Set([
      ...shot.shot.subjects,
      ...(shot.film.plan?.who ?? []).flatMap((n) => thingIn(doc, n, said) ?? []),
    ]);
    const isPerson = (c: RefChoice) =>
      c.group === 'Characters' || doc.getFilm().cast.some((r) => r.actor === c.value);
    const people = all
      .filter(isPerson)
      .map((c) => ({
        ...c,
        label: calledIn(doc, c.value),
        group: own.has(c.value) ? 'In this shot' : 'People',
      }))
      .sort((a, b) => Number(b.group === 'In this shot') - Number(a.group === 'In this shot'));
    const things = all
      .filter((c) => !isPerson(c) && c.group !== 'Parts of characters' && c.group !== 'Cameras')
      .map((c) => (own.has(c.value) ? { ...c, group: 'In this shot' } : c))
      .sort((a, b) => Number(b.group === 'In this shot') - Number(a.group === 'In this shot'));
    const marks = stageMarks(doc, said.set).map((m) => ({
      value: m.name,
      label: m.name,
      group: 'Places of the set',
      hint: m.note || undefined,
    }));
    const spots = setCameraSpots(doc, said.set).map((x) => ({
      value: `spot:${x.name}`,
      label: x.name,
      group: 'Camera places of the set',
      hint: x.note || undefined,
    }));
    /** What a stored word stands for in these lists. */
    const valueOf = (v: CameraMarkData['focus']): string =>
      typeof v !== 'string' ? '' : (thingIn(doc, v, said) ?? v);
    return { people, things, marks, spots, valueOf };
  }, [doc, shot, revision]);
}

/** What one mark says: each value is its own, or paler the one it has from the mark before it. */
function MarkSettings({ s, shot, row }: { s: ProjectSession; shot: FilmShot; row: MarkRow }) {
  const { mark, own, all } = row;
  const { doc } = s;
  const names = useNames(s, shot);
  const fps = doc.getScene().fps * shot.speed;
  const set = (params: Record<string, unknown>) => void setMark(s, shot, mark, params);
  const first = mark === 1;
  const room = markRoom(shot, mark);

  /** A line of the settings: the words of the mark it is about say whether it is its own. */
  const line = (
    label: string,
    words: readonly Word[],
    children: ComponentChildren,
    o: { title?: string } = {},
  ) => {
    const mine = words.filter((w) => own[w] !== undefined);
    return (
      <Row label={label} title={o.title}>
        <div class={`cam-word ${mine.length || first ? '' : 'inherited'}`}>
          <div>{children}</div>
          {mine.length > 0 && !(first && words.includes('who')) && (
            <button
              type="button"
              class="btn flat icon"
              title={first ? 'As it comes by itself' : 'As at the mark before it'}
              aria-label={`${label}: ${first ? 'as it comes by itself' : 'as at the mark before it'}`}
              data-testid={`mark-clear-${words[0]}`}
              onClick={() => set({ clear: mine })}
            >
              <Icon name="close" size={9} />
            </button>
          )}
        </div>
      </Row>
    );
  };
  const number = (
    label: string,
    word: Word & keyof CameraMarkData,
    o: {
      min: number;
      max: number;
      unit: string;
      title?: string;
      step?: number;
      precision?: number;
      /** How much of what is shown one of what is stored is. */
      by?: number;
      empty: string;
    },
  ) => {
    const { by = 1, empty, ...range } = o;
    const v = all[word] as number | undefined;
    return line(
      label,
      [word],
      <NumberField
        step={1}
        precision={0}
        {...range}
        value={v === undefined ? NaN : v * by}
        placeholder={empty}
        testId={`mark-${word}`}
        onChange={(x, final) => final && x !== (v ?? NaN) * by && set({ [word]: fine(x / by) })}
      />,
      { title: o.title },
    );
  };

  // where it stands: round somebody, at a camera place, or where somebody put it
  const before = all.who !== undefined ? names.valueOf(all.who) : all.spot ? `spot:${all.spot}` : '';
  const person = (v: string) => nameFor(doc, shot, v);
  const looksAt = all.look === undefined ? '' : names.valueOf(all.look);
  const sharp = names.valueOf(all.focus);
  const who = calledIn(doc, all.who ?? (typeof all.look === 'string' ? all.look : 'them'));
  const cues = cueWords(shot);

  return (
    <section class="cam-settings" data-testid="mark-settings" aria-label={`Mark ${mark}`}>
      <h4>{first ? 'Mark 1, where the shot begins' : `Mark ${mark}`}</h4>
      {!first && (
        <>
          <Row label="Sets off" title="When the camera leaves the mark before it">
            <NumberField
              value={own.from / fps}
              min={room[0] / fps}
              max={(own.to - 1) / fps}
              step={0.1}
              precision={2}
              unit=" s"
              testId="mark-leaves"
              onChange={(v, final) =>
                final && Math.round(v * fps) !== own.from && leaveAt(s, shot, mark, v * fps)
              }
            />
          </Row>
          <Row label="Is there" title="When the camera has come to this picture">
            <NumberField
              value={own.to / fps}
              min={(own.from + 1) / fps}
              max={Math.min(lastFrame(shot), Math.max(room[1], own.to)) / fps}
              step={0.1}
              precision={2}
              unit=" s"
              testId="mark-there"
              onChange={(v, final) =>
                final && Math.round(v * fps) !== own.to && arriveAt(s, shot, mark, v * fps)
              }
            />
          </Row>
          <Row
            label="At the words"
            title="Of a line heard in the shot, or of something done in it: the mark goes by them"
          >
            <TextField
              value={own.on ?? ''}
              placeholder="goes by the time"
              list="mark-cues"
              testId="mark-on"
              ariaLabel="Words the mark goes by"
              onChange={(v) =>
                set(v.trim() ? { on: v.trim() } : { time: (own.lands ? own.to : own.from) / fps })
              }
            />
            <datalist id="mark-cues">
              {cues.map((c) => (
                <option key={c.words} value={c.words}>
                  {c.of}
                </option>
              ))}
            </datalist>
          </Row>
          {own.on !== undefined && (
            <Row label="At them it">
              <EnumButtons
                value={own.lands ? 'THERE' : 'LEAVES'}
                options={[
                  { value: 'LEAVES', label: 'Sets off' },
                  { value: 'THERE', label: 'Is there' },
                ]}
                testId="mark-lands"
                onChange={(v) => set({ lands: v === 'THERE' })}
              />
            </Row>
          )}
        </>
      )}
      {line(
        'Before',
        ['who', 'spot', 'at'],
        <PickField
          value={before}
          choices={() => [...names.people, ...names.spots, ...names.things]}
          placeholder={all.at ? 'A place of its own' : 'Nobody'}
          testId="mark-who"
          label="Whom the camera stands before"
          onChange={(v) => v && set(v.startsWith('spot:') ? { spot: v.slice(5) } : { who: person(v) })}
        />,
        { title: 'Whom the camera is put before, or a camera place of the set' },
      )}
      {line(
        'Shows',
        ['framing'],
        <SelectField
          value={all.framing ?? ''}
          options={[
            ...(all.framing ? [] : [{ value: '', label: 'What is there' }]),
            ...DESK_FRAMINGS.map((value) => ({ value: value as string, label: humanize(value) })),
          ]}
          testId="mark-framing"
          onChange={(framing) => framing && set({ framing })}
        />,
        { title: `How much of ${who} the picture shows` },
      )}
      {number('Round them', 'side_deg', {
        min: -180,
        max: 180,
        unit: '°',
        empty: 'as it stands',
        title: '0 before their face, 90 at their left hand, −90 at their right, 180 behind them',
      })}
      {number('Lens', 'lens_mm', { min: 8, max: 300, unit: ' mm', empty: 'as it is' })}
      {line(
        'Looks at',
        ['look'],
        <PickField
          value={looksAt}
          choices={() => [...names.people, ...names.marks, ...names.things]}
          empty="Whom it stands before"
          placeholder={Array.isArray(all.look) ? placeWords(doc, all.look) : undefined}
          testId="mark-look"
          label="What the camera looks at"
          onChange={(v) =>
            set(!v ? { clear: ['look'] } : { look: names.marks.some((m) => m.value === v) ? v : person(v) })
          }
        />,
      )}
      {line(
        'Sharp on',
        ['focus'],
        <PickField
          value={sharp}
          choices={() => [...names.people, ...names.things]}
          empty="What it looks at"
          placeholder={
            typeof all.focus === 'number'
              ? `${+all.focus.toFixed(2)} m away`
              : Array.isArray(all.focus)
                ? placeWords(doc, all.focus)
                : undefined
          }
          testId="mark-focus"
          label="What is sharp"
          onChange={(v) => set(v ? { focus: person(v) } : { clear: ['focus'] })}
        />,
      )}
      {line(
        'Once there',
        ['then'],
        <EnumButtons
          value={all.then ?? 'TURN'}
          options={[
            { value: 'STAY', label: 'Stands still' },
            { value: 'TURN', label: 'Turns' },
            { value: 'FOLLOW', label: 'Goes along' },
          ]}
          testId="mark-then"
          title={`Turns: keeps ${who} in the picture from where it stands. Goes along: walks beside ${who}`}
          onChange={(then) => set({ then })}
        />,
      )}
      <Panel title="More" id="shot-camera-more" defaultOpen={false}>
        {number('Height', 'height', {
          min: -50,
          max: 500,
          step: 0.05,
          precision: 2,
          unit: ' m',
          empty: 'by itself',
          title: 'Over the floor they stand on',
        })}
        {number('Distance', 'distance', {
          min: 0.1,
          max: 1000,
          step: 0.1,
          precision: 2,
          unit: ' m',
          empty: 'by what it shows',
          title: 'Instead of how much it shows',
        })}
        {number('Across', 'x', {
          min: -95,
          max: 95,
          by: 100,
          unit: ' %',
          empty: 'the middle',
          title:
            'Where whom it looks at is across the picture: −100 the left edge, 0 the middle, 100 the right',
        })}
        {number('Up', 'y', {
          min: -95,
          max: 95,
          by: 100,
          unit: ' %',
          empty: 'by itself',
          title: 'Where their face is up the picture: −100 the bottom, 0 the middle, 100 the top',
        })}
        {!first &&
          line(
            'The way',
            ['path'],
            <SelectField
              value={own.path ?? ''}
              options={[
                { value: '', label: 'Whichever is free' },
                { value: 'STRAIGHT', label: 'Straight' },
                { value: 'ARC', label: 'Round them' },
              ]}
              testId="mark-path"
              onChange={(path) => set(path ? { path } : { clear: ['path'] })}
            />,
            { title: 'Round them: where this mark and the one before it are on the same person' },
          )}
      </Panel>
      <div class="film-buttons">
        <button
          type="button"
          class="btn"
          title="Look round from the film first: this mark then shows what you found"
          data-testid="mark-from-view"
          onClick={() => markFromView(s, shot, mark)}
        >
          From this view
        </button>
        <button
          type="button"
          class="btn"
          title="The marks beside it stay as they are (X)"
          data-testid="mark-take-out"
          onClick={() => takeMarkOut(s, shot, mark)}
        >
          Take out
        </button>
      </div>
    </section>
  );
}
