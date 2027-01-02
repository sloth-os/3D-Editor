import {
  getShots,
  marksSeen,
  TITLE_PRESETS,
  TRANSITION_TYPES,
  type FilmStrip,
  type TitlePreset,
  type TransitionType,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { run, runResult } from '../../editor/editor';
import type { MenuItem } from '../../editor/menus';
import { foldStep } from '../../editor/runner';
import { importFiles } from '../../io/import-export';
import { importMedia } from '../../io/media';
import { MOVIE_EXTENSIONS } from '../../io/media-hook';
import { pickSeveral } from '../../io/movies';
import { cutOf } from '../../playback/film';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import { markHere, takeMarkOut } from './camera-marks';
import { openOperator } from '../../ui/operators/state';
import { stripsOfShot } from './model';
import { chooseShots, chooseStrips, editStateOf, known, NOTHING } from './state';

/* What the edit timeline's keys, buttons and menus do. Each is one step of the undo history. */

/** An operator; its parameters may come from what those before it answered. */
type Op = readonly [
  id: string,
  params: Record<string, unknown> | ((results: readonly unknown[]) => Record<string, unknown>),
];

/** Runs operators that belong together as one step; stops at the first that refuses. */
export function runTogether(s: ProjectSession, ops: readonly Op[]): unknown[] | null {
  const results: unknown[] = [];
  const { undo } = s;
  for (const [i, [id, params]] of ops.entries()) {
    const steps = undo.undoStack.length;
    const r = runResult(id, typeof params === 'function' ? params(results) : params, 'ui');
    if (!r?.ok) return null;
    results.push(r.result);
    if (i > 0 && undo.undoStack.length > steps && steps > 0) {
      const [extra] = undo.undoStack.splice(undo.undoStack.length - 2, 1);
      foldStep(undo, undo.undoStack[undo.undoStack.length - 1], extra);
    }
  }
  return results;
}

const under = (list: readonly FilmStrip[], frame: number) =>
  list.filter((x) => x.start < frame && x.start + x.length > frame);

/** S: cuts the chosen strips at the playhead; without any, the shot there. */
export function split(s: ProjectSession): void {
  const frame = transportOf(s).frame.peek();
  const { strips, film } = cutOf(s).peek();
  const { chosen } = editStateOf(s);
  const mine = strips.filter((x) => chosen.peek().strips.has(x.strip.id));
  if (mine.length) {
    const here = under(mine, frame);
    if (!here.length) return toast('Move the playhead into the chosen strip to cut it there');
    const made = runTogether(
      s,
      here.map((x) => ['film.strip_split', { strip: x.strip.id, frame }] as const),
    ) as { strips: { strip: string }[] }[] | null;
    // the second parts are chosen: what comes next is mostly done to them
    if (made) chosen.value = chooseStrips(made.map((r) => r.strips[1].strip));
    return;
  }
  if (!film.shots.length) return toast('The film has no shots yet');
  const r = runResult('film.shot_split', { frame }, 'ui');
  if (r?.ok) chosen.value = chooseShots([(r.result as { shots: { id: string }[] }).shots[1].id]);
}

/** X: takes the chosen strips, transition, mark of a camera or shots out. */
export function remove(s: ProjectSession): void {
  const { chosen } = editStateOf(s);
  const c = chosen.peek();
  const { strips, film } = cutOf(s).peek();
  const ids = known(c, strips).map((x) => x.strip.id);
  if (ids.length) {
    if (run('film.strip_remove', { strip: ids }, 'ui')) chosen.value = NOTHING;
  } else if (c.transition) {
    if (run('film.transition', { shot: c.transition, type: 'CUT' }, 'ui')) chosen.value = NOTHING;
  } else if (c.mark !== null) {
    // never the shot, also when somebody else took the mark out meanwhile
    const shot = film.shots.find((x) => c.shots.has(x.shot.id));
    if (shot && marksSeen(shot)[c.mark - 1]) takeMarkOut(s, shot, c.mark);
    else chosen.value = chooseShots(c.shots);
  } else if (c.shots.size) {
    const shots = film.shots.filter((x) => c.shots.has(x.shot.id)).map((x) => x.shot.id);
    if (!shots.length) return;
    // what hangs on a shot goes with it: nothing would show it any more
    const hung = shots.flatMap((id) => stripsOfShot(strips, id).map((x) => x.strip.id));
    const ops: Op[] = [
      ...(hung.length ? [['film.strip_remove', { strip: hung }] as const] : []),
      ['desk.shot_remove', { shots }],
    ];
    if (runTogether(s, ops)) chosen.value = NOTHING;
  } else toast('Choose a strip, a shot or a transition first');
}

/** Takes shots out, whatever else is chosen. */
export function removeShots(s: ProjectSession, shots: readonly string[]): void {
  editStateOf(s).chosen.value = chooseShots(shots);
  remove(s);
}

/** Lays copies of strips after the originals, or at a frame. */
function copyStrips(s: ProjectSession, ids: readonly string[], to?: number): void {
  const list = cutOf(s)
    .peek()
    .strips.filter((x) => ids.includes(x.strip.id));
  if (!list.length) return toast('Choose the strips to copy first');
  const from = Math.min(...list.map((x) => x.start));
  const end = Math.max(...list.map((x) => (Number.isFinite(x.length) ? x.start + x.length : x.start + 1)));
  const r = runResult(
    'film.strip_copy',
    { strip: list.map((x) => x.strip.id), to: to ?? Math.ceil(from + (end - from)) },
    'ui',
  );
  if (r?.ok)
    editStateOf(s).chosen.value = chooseStrips(
      (r.result as { strips: { strip: string }[] }).strips.map((x) => x.strip),
    );
}

export const duplicate = (s: ProjectSession): void => copyStrips(s, [...editStateOf(s).chosen.peek().strips]);

export function copy(s: ProjectSession): void {
  const e = editStateOf(s);
  e.copied = [...e.chosen.peek().strips];
  if (e.copied.length) toast(`${e.copied.length === 1 ? 'Strip' : `${e.copied.length} strips`} copied`);
}

export const paste = (s: ProjectSession): void => {
  const { copied } = editStateOf(s);
  if (copied.length) copyStrips(s, copied, transportOf(s).frame.peek());
};

/** M: a marker at the playhead, also while the film plays. */
export function mark(s: ProjectSession): void {
  const frame = transportOf(s).frame.peek();
  const n = s.doc.listMarkers().length + 1;
  run('film.marker_set', { name: `Marker ${n}`, frame, space: 'FILM' }, 'ui');
}

export function nudge(s: ProjectSession, by: number): void {
  const c = editStateOf(s).chosen.peek();
  if (c.strips.size) run('film.strip_move', { strip: [...c.strips], by }, 'ui');
}

export function mute(s: ProjectSession, strips: readonly FilmStrip[]): void {
  const on = strips.every((x) => x.strip.mute);
  run('film.strip_update', { strip: strips.map((x) => x.strip.id), mute: !on }, 'ui');
}

/** Adds a shot after the one at the playhead, seen as the viewport's scene camera or the shot sees it. */
export function addShot(s: ProjectSession): void {
  const t = transportOf(s);
  const now = t.shotNow();
  const shots = getShots(s.doc);
  const end = shots.reduce((n, x) => Math.max(n, x.frame_end), 0);
  const scene = s.doc.getScene();
  const from = shots.length ? end + 1 : scene.frame_start;
  const length = Math.round(scene.fps * 3);
  const names = new Set(shots.map((x) => x.name));
  let n = shots.length + 1;
  while (names.has(`Shot ${n}`)) n++;
  const r = runResult(
    'desk.shot_add',
    {
      name: `Shot ${n}`,
      frame_start: from,
      frame_end: from + length - 1,
      ...((now?.shot.camera ?? scene.camera) ? { camera: now?.shot.camera ?? scene.camera } : {}),
      ...(now ? { index: shots.findIndex((x) => x.id === now.shot.id) + 1 } : {}),
    },
    'ui',
  );
  if (!r?.ok) return;
  const shot = cutOf(s)
    .peek()
    .film.shots.find((x) => x.shot.name === `Shot ${n}`);
  if (shot) {
    editStateOf(s).chosen.value = chooseShots([shot.shot.id]);
    t.seek(shot.start);
  }
}

const PRESET_NAMES: Readonly<Record<TitlePreset, string>> = {
  OPENING: 'Opening title',
  CHAPTER: 'Chapter',
  LOWER_THIRD: 'Name, low on the left',
  CAPTION: 'Place or time',
  BIG_WORD: 'One big word',
  CARD: 'Card to read',
  CREDIT: 'Single credit',
  THE_END: 'The end',
};
const PRESET_TEXT: Partial<Record<TitlePreset, string>> = {
  CHAPTER: 'Chapter one',
  LOWER_THIRD: 'Name',
  CAPTION: 'The next morning',
  BIG_WORD: 'WHOOSH',
  CARD: 'Once upon a time',
  CREDIT: 'Written by\nName',
};

/** Runs an operator that makes strips and chooses them. */
export function make(s: ProjectSession, id: string, params: Record<string, unknown>): boolean {
  const r = runResult(id, params, 'ui');
  if (!r?.ok) return false;
  const out = r.result as { strip?: string; strips?: { strip: string }[] };
  const ids = out.strip ? [out.strip] : (out.strips ?? []).map((x) => x.strip);
  if (ids.length) {
    editStateOf(s).chosen.value = chooseStrips(ids);
    editStateOf(s).made.value = ids[0];
  }
  return true;
}

export function titleItems(s: ProjectSession): MenuItem[] {
  return TITLE_PRESETS.map((preset) => ({
    label: PRESET_NAMES[preset],
    action: () => {
      const frame = transportOf(s).frame.peek();
      const title = s.doc.getFilm().title;
      const text = preset === 'OPENING' && !title ? 'Title of the film' : PRESET_TEXT[preset];
      make(s, 'film.title', { preset, frame, ...(text ? { text } : {}) });
    },
  }));
}

/** What can be laid into the film at the playhead. */
export function addItems(s: ProjectSession, openSounds: () => void): MenuItem[] {
  const frame = () => transportOf(s).frame.peek();
  const images = s.doc.listImages();
  return [
    { label: 'Shot', action: () => addShot(s) },
    { sep: true },
    { label: 'Title', submenu: () => titleItems(s) },
    { label: 'Subtitles of the script', action: () => make(s, 'film.subtitles', {}) },
    { label: 'Credits', action: () => make(s, 'film.credits', {}) },
    { sep: true },
    { label: 'Sound…', action: openSounds },
    {
      label: 'Sound file…',
      action: () => pickFiles('audio/*', (f) => void importMedia(f, { frame: frame() })),
    },
    { sep: true },
    {
      label: 'Image',
      submenu: () => [
        ...images.slice(0, 30).map((im) => ({
          label: im.name,
          action: () =>
            void make(s, 'film.strip_add', {
              type: 'IMAGE',
              image: im.id,
              frame_start: frame(),
              frame_length: 72,
            }),
        })),
        ...(images.length ? [] : [{ label: 'The project has no images', enabled: () => false }]),
      ],
    },
    {
      label: 'Moving picture',
      submenu: () => [
        ...s.doc
          .listMovies()
          .slice(0, 30)
          .map((m) => ({
            label: m.name,
            action: () =>
              void make(s, 'film.strip_add', {
                type: 'CLIP',
                movie: m.id,
                frame_start: frame(),
                with_sound: !!m.sound,
              }),
          })),
        ...(s.doc.hasMovies() ? [{ sep: true as const }] : []),
        {
          label: 'From a file…',
          action: () =>
            pickSeveral(
              ['.gif', '.png', '.jpg', '.exr', ...MOVIE_EXTENSIONS.map((e) => `.${e}`)].join(),
              (f) => void importFiles(f, { frame: frame() }),
            ),
        },
        {
          label: 'Another shot, inside of this one',
          submenu: () =>
            getShots(s.doc)
              .slice(0, 60)
              .map((k) => ({
                label: k.name,
                action: () =>
                  void make(s, 'film.strip_add', { type: 'CLIP', source_shot: k.id, frame_start: frame() }),
              })),
        },
      ],
    },
    { label: 'Split screen…', action: () => openOperator('film.split_screen') },
    {
      label: 'Colour',
      action: () =>
        void make(s, 'film.strip_add', {
          type: 'COLOR',
          color: [0, 0, 0],
          frame_start: frame(),
          frame_length: 48,
        }),
    },
    {
      label: 'Look over the edit',
      action: () =>
        void make(s, 'film.strip_add', {
          type: 'ADJUSTMENT',
          look: { saturation: 0 },
          frame_start: frame(),
          frame_length: 72,
        }),
    },
    { label: 'Marker', shortcut: 'M', action: () => mark(s) },
    { label: 'Camera mark', shortcut: 'Shift M', action: () => markHere(s) },
  ];
}

export const TRANSITION_NAMES: Readonly<Record<TransitionType, string>> = {
  DISSOLVE: 'Dissolve',
  DIP: 'Dip through a colour',
  WIPE: 'Wipe',
  PUSH: 'Push',
  IRIS: 'Iris',
  WHIP: 'Whip',
};

export function transitionItems(s: ProjectSession, shot: string): MenuItem[] {
  const now = s.doc.getShotFilm(shot).transition;
  const set = (type: TransitionType | 'CUT') => () => {
    if (!run('film.transition', { shot, type, ...(now ? { length: now.length } : {}) }, 'ui')) return;
    editStateOf(s).chosen.value = type === 'CUT' ? NOTHING : { ...NOTHING, transition: shot };
  };
  return [
    { label: 'Straight cut', checked: () => !now, action: set('CUT') },
    ...TRANSITION_TYPES.map((type) => ({
      label: TRANSITION_NAMES[type],
      checked: () => now?.type === type,
      action: set(type),
    })),
  ];
}

/** How a shot can end by itself, into its colour. */
export const ENDINGS = {
  DISSOLVE: 'Fade into a colour',
  IRIS: 'A circle closes',
  WIPE: 'Wiped away',
} as const;

export function endingItems(s: ProjectSession, shot: string): MenuItem[] {
  const now = s.doc.getShotFilm(shot).transition_out;
  const set = (type: string) => () => {
    if (run('film.transition', { shot, type, end: true }, 'ui'))
      editStateOf(s).chosen.value = chooseShots([shot]);
  };
  return [
    { label: 'With the cut', checked: () => !now, action: set('CUT') },
    ...Object.entries(ENDINGS).map(([type, label]) => ({
      label,
      checked: () => now?.type === type,
      action: set(type),
    })),
  ];
}

// ---------------------------------------------------------------- files

export function pickFiles(accept: string, use: (f: File) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) use(f);
  };
  input.click();
}

/** Gives look strips what the shot at the playhead has of its own. */
export function copyLook(s: ProjectSession, strips: readonly string[]): void {
  const shot = transportOf(s).shotNow();
  const look = shot?.film.look;
  if (!look || !Object.keys(look).length) return toast('The shot at the playhead has no look of its own');
  run('film.strip_update', { strip: strips, look }, 'ui');
}
