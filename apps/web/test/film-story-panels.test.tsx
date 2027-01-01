import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/preact';
import { SceneDoc, filmStrips, filmTimeline, getShots, setShots, type FilmFinding } from '@3d-editor/core';
import { prefs } from '../src/app/prefs';
import { session as sessionSignal, toasts } from '../src/app/store';
import { run } from '../src/editor/editor';
import { Mixer } from '../src/film/mixer/Mixer';
import { picturesOf } from '../src/film/pictures';
import { ReviewPanel } from '../src/film/review/ReviewPanel';
import { reviewOf } from '../src/film/review/state';
import { BoardsPage } from '../src/film/story/BoardsPage';
import { ScenePanel, voiceName } from '../src/film/story/ScenePanel';
import { ScriptPage } from '../src/film/story/ScriptPage';
import { runTogether } from '../src/film/edit/actions';
import { transportOf } from '../src/playback/transport';
import { revisionOfPictures } from '../src/project/revisions';
import { closeOperator, operatorWindow } from '../src/ui/operators/state';
import type { ProjectSession } from '../src/project/session';
import { filmSession } from './film-session';

/* The pages and panels of the story, the mixer and the notes, on a document, without drawn pictures. */

const SCRIPT = `EXT. HILL - DAY

Wind. ANNA, 8, holds a kite.

ANNA
Now!

BEN
Not yet.
`;

let s: ProjectSession;
beforeEach(() => {
  s = filmSession(SceneDoc.create());
  sessionSignal.value = s;
});
afterEach(() => {
  cleanup();
  transportOf(s).dispose();
  vi.restoreAllMocks();
  sessionSignal.value = null;
});

describe('the script page', () => {
  const page = (ui: ReturnType<typeof render>) => ui.getByTestId('script-page');
  it('shows each line as what it is, and the scenes beside it', () => {
    run('film.script_set', { text: SCRIPT }, 'ui');
    const ui = render(<ScriptPage s={s} />);
    const lines = [...page(ui).children];
    expect(lines.map((l) => l.textContent).join('\n')).toBe(SCRIPT);
    expect(lines[4].className).toContain('character');
    expect(lines[5].className).toContain('dialogue');
    expect(ui.getAllByTestId('script-scene')).toHaveLength(1);
    expect(ui.getByTestId('script-length').textContent).toContain('pages');
  });

  it('takes in what others write, line by line', () => {
    run('film.script_set', { text: SCRIPT }, 'ui');
    const ui = render(<ScriptPage s={s} />);
    const before = [...page(ui).children];
    act(() => void run('film.script_set', { text: SCRIPT.replace('Not yet.', 'Wait.') }, 'ui'));
    const after = [...page(ui).children];
    expect(after.map((l) => l.textContent).join('\n')).toContain('BEN\nWait.');
    // (only the line that changed is made anew: the caret and the scroll stay where they are)
    expect(after.filter((l) => !before.includes(l))).toHaveLength(1);
  });

  it('begins with an example, which undo takes back', () => {
    const ui = render(<ScriptPage s={s} />);
    act(() => ui.getByTestId('script-example').click());
    act(() => void fireEvent.blur(page(ui)));
    expect(s.doc.getScript()).toContain('EXT. HARBOUR');
    expect(ui.queryByTestId('script-example')).toBeNull();
    act(() => void s.undo.undo());
    expect(s.doc.getScript()).toBe('');
  });
});

describe('a line is directed on the script page', () => {
  const caretIn = (ui: ReturnType<typeof render>, words: string) => {
    const el = within(ui.getByTestId('script-page')).getByText(words);
    document.getSelection()!.setBaseAndExtent(el.firstChild!, 2, el.firstChild!, 2);
    act(() => void document.dispatchEvent(new Event('selectionchange')));
  };
  const directions = () => s.doc.getFilm().scenes['1']?.directions;
  const choose = (el: HTMLElement, value: string) =>
    act(() => void fireEvent.change(el, { target: { value } }));

  beforeEach(() => {
    run('film.script_set', { text: SCRIPT.replace('DAY', 'DAY #1#') }, 'ui');
  });

  it('says for the line at the caret what hands and eyes do, and writes it over the line', () => {
    const ui = render(<ScriptPage s={s} />);
    expect(ui.queryByTestId('script-direct')).toBeNull();
    caretIn(ui, 'Not yet.');
    expect(ui.getByTestId('script-direct').textContent).toContain('BEN Not yet.');
    choose(ui.getByTestId('direct-hands'), 'shake');
    choose(ui.getByTestId('direct-word'), 'not');
    choose(ui.getByTestId('direct-look'), 'ANNA');
    expect(directions()).toEqual([
      {
        id: 'd1',
        line: { index: 1, text: 'Not yet.' },
        hands: [{ stroke: 'shake', word: 'not' }],
        look: 'ANNA',
      },
    ]);
    const line = within(ui.getByTestId('script-page')).getByText('Not yet.');
    expect(line.dataset.told).toBe("shake the head on 'not'; looks at ANNA");
    // the script itself is as it was
    expect(s.doc.getScript()).not.toContain('shake');
    choose(ui.getByTestId('direct-hands'), '');
    expect(directions()![0]).not.toHaveProperty('hands');
    choose(ui.getByTestId('direct-look'), '');
    expect(directions()).toBeUndefined();
    expect(line.dataset.told).toBeUndefined();
  });

  it('is about the whole scene with the caret in its action, and cannot act before there are shots', () => {
    const ui = render(<ScriptPage s={s} />);
    caretIn(ui, 'Wind. ANNA, 8, holds a kite.');
    expect(ui.getByTestId('script-direct').textContent).toContain('Scene 1');
    expect(ui.queryByTestId('direct-pause')).toBeNull();
    choose(ui.getByTestId('direct-hands'), 'still');
    expect(directions()).toEqual([{ id: 'd1', hands: 'still' }]);
    expect((ui.getByTestId('direct-act') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the scene and the cast', () => {
  it('casts the names of the script and gives them voices', () => {
    run('film.script_set', { text: SCRIPT }, 'ui');
    const ui = render(<ScenePanel s={s} />);
    expect(ui.getByTestId('scene-panel').textContent).toContain('Not cast yet: BEN, ANNA');
    act(() => ui.getByTestId('cast-all').click());
    expect(
      s.doc
        .getFilm()
        .cast.map((r) => r.name)
        .sort(),
    ).toEqual(['ANNA', 'BEN']);
    const voice = ui.getByTestId('role-anna').querySelector<HTMLSelectElement>('[data-testid=role-voice]')!;
    act(() => void fireEvent.change(voice, { target: { value: 'GIRL' } }));
    expect(voiceName(s.doc.getFilm().cast.find((r) => r.name === 'ANNA')!.voice)).toBe('GIRL');
    // a new character begins with what the script says of the role
    const played = ui.getByTestId('role-anna').querySelector<HTMLSelectElement>('[data-testid=role-actor]')!;
    const make = [...played.options].find((o) => o.textContent === 'Make a character…')!;
    act(() => void fireEvent.change(played, { target: { value: make.value } }));
    expect(operatorWindow.value).toMatchObject({
      id: 'character.create',
      params: { name: 'Anna', about: '8' },
    });
    act(closeOperator);
    const mood = ui.getByTestId('scene-mood');
    act(() => {
      fireEvent.input(mood, { target: { value: 'windy' } });
      fireEvent.change(mood);
    });
    expect(s.doc.getFilm().scenes['1'].mood).toBe('windy');
  });
});

describe('a scene that is rewritten', () => {
  const marks = (ui: ReturnType<typeof render>) =>
    ([...ui.getByTestId('script-page').querySelectorAll('[data-change]')] as HTMLElement[]).map((l) => [
      l.textContent,
      l.dataset.change,
      l.title,
    ]);
  const LATER = SCRIPT.replace('Not yet.', 'Not yet. Wait for the wind.\n\nANNA\nHow long?');

  beforeEach(() => {
    run('film.script_set', { text: SCRIPT }, 'ui');
    run('film.shots_from_script', { cameras: 'NONE', stage: 'NONE' }, 'ui');
  });

  it('has its changes marked on the page once nobody types', async () => {
    const ui = render(<ScriptPage s={s} />);
    expect(marks(ui)).toEqual([]);
    expect(ui.queryByTestId('script-rewritten')).toBeNull();
    act(() => void run('film.script_set', { text: LATER }, 'ui'));
    expect(marks(ui)).toEqual([]);
    await vi.waitFor(() => expect(marks(ui)).toHaveLength(2));
    expect(marks(ui)).toEqual([
      ['Not yet. Wait for the wind.', 'other', 'The shots have “Not yet.”'],
      ['How long?', 'other', 'No shot has this yet'],
    ]);
    expect(ui.getByTestId('script-rewritten').textContent).toContain('rewritten');
    // and no more once the shots have them
    act(() => void run('film.conform', { scene: '1', apply: true }, 'ui'));
    await vi.waitFor(() => expect(marks(ui)).toEqual([]));
    expect(ui.queryByTestId('script-rewritten')).toBeNull();
  });

  it('is listed in the panel, which says what it does and fits the shots in one step', async () => {
    const ui = render(<ScenePanel s={s} />);
    expect(ui.queryByTestId('scene-rewritten')).toBeNull();
    act(() => void run('film.script_set', { text: LATER }, 'ui'));
    const rows = () => [...ui.getByTestId('scene-rewritten').children].map((l) => l.textContent);
    expect(rows()).toEqual(['Other wordsBEN Not yet. Wait for the wind.Not yet.', 'NewANNA How long?']);
    act(() => ui.getByTestId('rewritten-look').click());
    await vi.waitFor(() => expect(rows()[1]).toMatch(/How long\?(gets|comes|goes)/));
    const names = () => getShots(s.doc).map((x) => x.name);
    const before = names();
    s.undo.clear();
    act(() => ui.getByTestId('rewritten-then').click());
    act(() => ui.getByTestId('rewritten-fit').click());
    await vi.waitFor(() => expect(ui.queryByTestId('scene-rewritten')).toBeNull());
    expect(names().length).toBeGreaterThanOrEqual(before.length);
    expect(toasts.value.map((t) => t.message).join()).toMatch(/Scene 1: .*(longer|shorter|as long as)/);
    act(() => void s.undo.undo());
    expect(names()).toEqual(before);
    expect(rows()).toHaveLength(2);
  });
});

describe('the boards', () => {
  it('makes cards from the script, orders them and sets their length', () => {
    run('film.script_set', { text: SCRIPT }, 'ui');
    const ui = render(<BoardsPage s={s} />);
    s.undo.clear();
    act(() => ui.getByTestId('boards-plan').click());
    const names = () => getShots(s.doc).map((x) => x.name);
    const before = names();
    expect(before.length).toBeGreaterThan(1);
    expect(getShots(s.doc).every((x) => !x.camera)).toBe(true);
    expect(ui.getAllByTestId('board')).toHaveLength(before.length);
    // each has a sketch of what happens, in the same step of the undo
    expect(filmTimeline(s.doc).shots.every((x) => s.doc.getImage(x.film.board ?? ''))).toBe(true);
    expect(s.undo.undoStack).toHaveLength(1);
    expect(ui.queryByTestId('boards-sketch')).toBeNull();
    act(() => ui.getAllByLabelText('Later')[0].click());
    expect(names().slice(0, 2)).toEqual([before[1], before[0]]);
    act(() => ui.getAllByLabelText('Earlier')[1].click());
    expect(names()).toEqual(before);
  });

  it('sketches the cards that are empty, and leaves the others', () => {
    for (const name of ['A', 'B']) run('desk.shot_add', { name, frame_start: 1, frame_end: 24 }, 'ui');
    setShots(
      s.doc,
      getShots(s.doc).map((x) => ({ ...x, camera: null })),
    );
    run('film.board', { shot: 'A' }, 'ui');
    const board = (i: number) => filmTimeline(s.doc).shots[i].film.board;
    const drawn = board(0);
    expect(drawn).toBeTruthy();
    const ui = render(<BoardsPage s={s} />);
    act(() => ui.getByTestId('boards-sketch').click());
    expect(board(1)).toBeTruthy();
    expect(board(0)).toBe(drawn);
    expect(ui.queryByTestId('boards-sketch')).toBeNull();
  });

  it('keeps a drawing with its image as one step of the undo', () => {
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 }, 'ui');
    s.undo.clear();
    // one grey pixel
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==';
    const done = runTogether(s, [
      ['texture.image_import', { data_base64: png, name: 'Board A' }],
      ['film.shot', (r) => ({ shot: 'A', board: (r[0] as { image: string }).image })],
    ]);
    expect(done).not.toBeNull();
    const shot = filmTimeline(s.doc).shots[0];
    expect(s.doc.getImage(shot.film.board!)?.name).toBe('Board A');
    expect(s.undo.undoStack).toHaveLength(1);
    s.undo.undo();
    expect(s.doc.listImages()).toHaveLength(0);
    expect(filmTimeline(s.doc).shots[0].film.board).toBeNull();
  });
});

describe('the mixer', () => {
  it('finds sounds for a strip and lays one at the playhead', async () => {
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 96 }, 'ui');
    const ui = render(<Mixer s={s} />);
    expect(ui.queryByTestId('mixer-music-sounds')).toBeNull();
    act(() => ui.getByTestId('mixer-ambience-sounds').click());
    const shown = () =>
      [...ui.getByTestId('sound-picker').querySelectorAll('[data-testid^="sound-"]')].map((e) =>
        e.getAttribute('data-testid')!,
      );
    expect(shown()).toContain('sound-ambience.rain');
    expect(shown()).not.toContain('sound-sfx.bell');
    await act(() => void fireEvent.input(ui.getByTestId('sound-search'), { target: { value: 'bell' } }));
    expect(shown()).toContain('sound-sfx.bell');
    act(() => ui.getByTestId('sound-sfx.bell').click());
    expect(filmStrips(s.doc, filmTimeline(s.doc)).map((x) => x.strip.type)).toEqual(['SOUND']);
    expect(ui.queryByTestId('sound-picker')).toBeNull();
  });

  it('sets levels in the film, and keeps solo to the one who listens', () => {
    const ui = render(<Mixer s={s} />);
    const fader = ui.getByTestId('mixer-fader-music') as HTMLInputElement;
    act(() => {
      fireEvent.input(fader, { target: { value: '-6' } });
    });
    expect(s.doc.getFilm().mix.gain_db.MUSIC).toBe(0);
    act(() => void fireEvent.change(fader, { target: { value: '-6' } }));
    expect(s.doc.getFilm().mix.gain_db.MUSIC).toBe(-6);
    act(() => ui.getByTestId('mixer-effects-mute').click());
    expect(s.doc.getFilm().mix.mute).toEqual(['EFFECTS']);
    const steps = s.undo.undoStack.length;
    act(() => ui.getByTestId('mixer-dialogue-solo').click());
    expect([...transportOf(s).solo.value]).toEqual(['DIALOGUE']);
    expect(s.undo.undoStack).toHaveLength(steps);
    act(() => ui.getByTestId('mixer-dialogue-solo').click());
    expect(transportOf(s).solo.value.size).toBe(0);
  });
});

describe('notes', () => {
  it('are written on the frame that shows, settled and gone to', () => {
    for (const [i, name] of ['A', 'B'].entries())
      run('desk.shot_add', { name, frame_start: 1 + i * 24, frame_end: 24 + i * 24 }, 'ui');
    transportOf(s).seek(30);
    const ui = render(<ReviewPanel s={s} />);
    act(() => void fireEvent.input(ui.getByTestId('note-text'), { target: { value: 'Slower' } }));
    act(() => ui.getByTestId('note-send').click());
    const b = getShots(s.doc)[1];
    expect(s.doc.getShotFilm(b.id).notes).toMatchObject([{ text: 'Slower', frame: 6, resolved: false }]);
    act(() => transportOf(s).seek(0));
    act(() => ui.getAllByTestId('note-go')[0].click());
    expect(transportOf(s).frame.value).toBe(30);
  });
});

describe('the round of a note', () => {
  it('is for somebody, answered, done by one and settled by another', () => {
    for (const [i, name] of ['A', 'B'].entries())
      run('desk.shot_add', { name, frame_start: 1 + i * 24, frame_end: 24 + i * 24 }, 'ui');
    const was = prefs.peek();
    const as = (userName: string) => act(() => void (prefs.value = { ...was, userName }));
    const ui = render(<ReviewPanel s={s} />);
    const type = (id: string, value: string) =>
      act(() => void fireEvent.input(ui.getByTestId(id), { target: { value } }));
    const press = (id: string) => act(() => ui.getByTestId(id).click());
    const [a] = getShots(s.doc);
    const note = (i = 0) => s.doc.getShotFilm(a!.id).notes[i]!;

    as('Ana');
    type('note-text', 'Too dark at the door');
    type('note-for', 'light');
    act(() => void fireEvent.blur(ui.getByTestId('note-for')));
    press('note-send');
    type('note-text', 'Slower');
    type('note-for', '');
    act(() => void fireEvent.blur(ui.getByTestId('note-for')));
    press('note-send');
    expect(s.doc.getShotFilm(a!.id).notes.map((n) => n.for)).toEqual(['light', undefined]);
    expect(ui.getAllByTestId('note')[0]!.textContent).toContain('A, Ana for light');
    const shown = () => ui.getByTestId('notes-shown') as HTMLSelectElement;
    const options = () => [...shown().options].map((o) => o.text);
    expect(options()).toEqual(['Open (2)', 'To do (2)', 'For light (1)', 'All (2)']);
    act(() => void fireEvent.change(shown(), { target: { value: 'for light' } }));
    expect(ui.getAllByTestId('note')).toHaveLength(1);

    // who takes it asks, and says that it is done
    as('Ben');
    act(() => ui.getAllByTestId('note-go')[0]!.click());
    type('note-answer', 'Only the door?');
    press('note-say');
    expect((ui.getByTestId('note-answer') as HTMLInputElement).value).toBe('');
    type('note-answer', 'The lamp is brighter now');
    press('note-done');
    expect(note()).toMatchObject({
      done: { by: 'Ben' },
      answers: [{ author: 'Ben', text: 'Only the door?' }, { text: 'The lamp is brighter now' }],
    });
    expect(ui.getAllByTestId('note-said').map((x) => x.textContent)).toEqual([
      'Ben Only the door?',
      'Ben The lamp is brighter now',
    ]);
    expect(ui.getByTestId('note-is-done').textContent).toContain('Done by Ben');
    expect(options()).toEqual(['Open (2)', 'To do (1)', 'Done, to look at (1)', 'For light (1)', 'All (2)']);

    // who wrote it wants more, then is content
    as('Ana');
    type('note-answer', 'The frame too');
    press('note-again');
    expect(note()).not.toHaveProperty('done');
    press('note-done');
    expect(note().answers).toHaveLength(3);
    act(() => within(ui.getAllByTestId('note')[0]!).getByTestId('note-resolved').click());
    expect(note()).toMatchObject({ resolved: true });
    // the last one for the light is gone: all that are open show
    act(() => void (reviewOf(s).note.value = null));
    expect(shown().value).toBe('OPEN');
    expect(ui.getAllByTestId('note').map((x) => x.textContent)).toEqual([expect.stringContaining('Slower')]);
    act(() => void fireEvent.change(shown(), { target: { value: 'SETTLED' } }));
    expect(ui.getAllByTestId('note')[0]!.getAttribute('data-state')).toBe('SETTLED');
    act(() => void (prefs.value = was));
  });
});

describe('what the checks find', () => {
  const look = (): ReturnType<typeof render> => {
    for (const [i, name] of ['A', 'B'].entries())
      run('desk.shot_add', { name, frame_start: 1 + i * 24, frame_end: 24 + i * 24 }, 'ui');
    const shots = getShots(s.doc);
    const review = reviewOf(s);
    review.tab.value = 'CHECKS';
    review.checked.value = {
      revision: revisionOfPictures(s),
      heard: true,
      findings: shots.map((x) => ({
        code: 'face_dark',
        severity: 'warning',
        shot: x.id,
        strip: null,
        frame: null,
        message: `Her face in ${x.name} is at 4 % of white`,
        fix: 'Light it',
      })),
    };
    return render(<ReviewPanel s={s} />);
  };

  it('is accepted as meant with a reason, and told again on request', () => {
    const ui = look();
    const tab = () => ui.getByTestId('review-tab').textContent;
    expect(tab()).toContain('Checks (2)');
    expect(ui.queryByTestId('findings-meant')).toBeNull();
    const first = ui.getAllByTestId('finding')[0]!;
    act(() => within(first).getByText('As meant…').click());
    const why = within(first).getByLabelText('Why it is meant so') as HTMLInputElement;
    expect(document.activeElement).toBe(why);
    // (only then: whoever goes on elsewhere while the film changes is left there)
    const again = ui.getByTestId('film-check');
    again.focus();
    act(() => void run('film.shot', { shot: 'B', status: 'ANIMATION' }, 'ui'));
    expect(document.activeElement).toBe(again);
    const accept = within(first).getByText('Accept') as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    act(() => void fireEvent.input(why, { target: { value: 'It is night' } }));
    act(() => void fireEvent.submit(why.form!));
    expect(tab()).toContain('Checks (1)');
    const meant = ui.getByTestId('findings-meant');
    expect(meant.textContent).toMatch(/As meant \(1\).*Her face in A.*“It is night”/);
    expect(ui.getAllByTestId('finding')[0]!.textContent).toContain('Her face in B');
    // the next finding asks for a reason of its own
    expect(ui.queryByLabelText('Why it is meant so')).toBeNull();
    // an answer makes what was looked through no older; the change of shot B did
    const old = () => ui.queryByText('The film was changed since.');
    expect(old()).not.toBeNull();
    const { checked } = reviewOf(s);
    act(() => void (checked.value = { ...checked.value!, revision: revisionOfPictures(s) }));
    expect(old()).toBeNull();
    act(() => within(meant).getByText('Tell it again').click());
    expect(old()).toBeNull();
    expect(tab()).toContain('Checks (2)');
    expect(ui.queryByTestId('findings-meant')).toBeNull();
    // one step back: accepted again
    act(() => void s.undo.undo());
    expect(tab()).toContain('Checks (1)');
  });

  it('that an approved shot has changed goes when it is approved again', () => {
    look();
    cleanup();
    const shot = getShots(s.doc)[0]!;
    run('film.approve', { shots: [shot.name], what: 'TIMING', by: 'Ana' }, 'ui');
    const { checked } = reviewOf(s);
    checked.value = {
      heard: true,
      revision: revisionOfPictures(s),
      findings: [
        {
          code: 'approved_changed',
          severity: 'warning',
          shot: shot.id,
          strip: null,
          frame: 0,
          message: `Shot ${shot.name}, approved by Ana, is no longer as it was: it had 20 frames and has 24`,
          fix: 'Look at it: approve it again with film.approve when it is fine so, or take the change back',
        },
        ...checked.value!.findings,
      ],
    };
    const ui = render(<ReviewPanel s={s} />);
    const finding = ui.getAllByTestId('finding')[0]!;
    expect(finding.textContent).toContain('approve it again with “Approve Shots” when it is fine so');
    act(() => within(finding).getByTestId('approve-again').click());
    expect(s.doc.getShotFilm(shot.id).approved).toMatchObject({ what: 'TIMING', frames: 24 });
    expect(ui.queryByTestId('approve-again')).toBeNull();
    expect(ui.getByTestId('review-tab').textContent).toContain('Checks (2)');
    expect(ui.queryByText('The film was changed since.')).toBeNull();
  });

  describe('while it still watches everybody move', () => {
    const of = (code: FilmFinding['code'], message: string): FilmFinding => ({
      code,
      severity: 'warning',
      shot: getShots(s.doc)[0]!.id,
      strip: null,
      frame: 0,
      message,
      fix: 'Light it',
    });
    /** Presses the button, and gives what is found as soon as the film has been looked through. */
    const begin = async (found: () => FilmFinding[]) => {
      look();
      cleanup();
      reviewOf(s).checked.value = null;
      const { pool } = picturesOf(s);
      const checks = vi.spyOn(pool, 'checks').mockImplementation(() => Promise.resolve(found()));
      const watched: ((moves: FilmFinding[]) => void)[] = [];
      vi.spyOn(pool, 'motion').mockImplementation(() => new Promise((done) => watched.push(done)));
      const ui = render(<ReviewPanel s={s} />);
      act(() => ui.getByTestId('film-check').click());
      await ui.findAllByTestId('finding');
      expect(ui.getByTestId('film-check').textContent).toBe('Watching everybody move…');
      const codes = () => ui.queryAllByTestId('finding').map((f) => f.dataset.code);
      return { ui, checks, codes, moves: (x: FilmFinding[]) => act(async () => watched.shift()!(x)) };
    };

    it('does not tell again what was settled meanwhile', async () => {
      const { ui, codes, moves } = await begin(() => [
        of('approved_changed', 'Shot A is no longer as it was'),
        of('face_dark', 'Her face in A is dark'),
      ]);
      act(() => ui.getByTestId('approve-again').click());
      expect(codes()).toEqual(['face_dark']);
      await moves([of('foot_slides', 'Her foot slides')]);
      expect(ui.getByTestId('film-check').textContent).toBe('Check again');
      expect(codes()).toEqual(['face_dark', 'foot_slides']);
      expect(ui.queryByText('The film was changed since.')).toBeNull();
    });

    it('looks once more when something was mended meanwhile', async () => {
      const call = { operator: 'film.shot', params: { shot: 'A', status: 'ANIMATION' } };
      const mended = () => s.doc.getShotFilm(getShots(s.doc)[0]!.id).status === 'ANIMATION';
      const { ui, checks, codes, moves } = await begin(() => [
        of('face_dark', 'Her face in A is dark'),
        ...(mended() ? [] : [{ ...of('no_scene', 'It is in no scene'), call }]),
      ]);
      await act(async () => ui.getByText('Do it').click());
      expect(checks).toHaveBeenCalledTimes(1);
      await moves([]);
      await vi.waitFor(() => expect(codes()).toEqual(['face_dark']));
      await moves([]);
      expect(checks).toHaveBeenCalledTimes(2);
      expect(ui.getByTestId('film-check').textContent).toBe('Check again');
      expect(ui.queryByText('The film was changed since.')).toBeNull();
    });
  });

  it('asks why, and goes back on Escape', () => {
    const ui = look();
    act(() => ui.getAllByText('As meant…')[1]!.click());
    act(() => void fireEvent.keyDown(ui.getByLabelText('Why it is meant so'), { key: 'Escape' }));
    expect(ui.queryByLabelText('Why it is meant so')).toBeNull();
    expect(getShots(s.doc).flatMap((x) => s.doc.getShotFilm(x.id).accepted ?? [])).toEqual([]);
  });
});
