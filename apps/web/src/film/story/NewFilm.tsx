import { useState } from 'preact/hooks';
import { COVERAGE_STYLES, FILM_TEMPLATES, LOOK_PRESETS, type QuickstartStage } from '@3d-editor/core';
import { closeDialog, session, toast } from '../../app/store';
import { runInBackground } from '../../editor/background/run';
import { run } from '../../editor/editor';
import { createProject } from '../../project/manager';
import type { ProjectSession } from '../../project/session';
import { transportOf } from '../../playback/transport';
import { Modal } from '../../ui/dialogs/Dialogs';
import { Checkbox, Row, SelectField, TextField } from '../../ui/fields/fields';
import { showMain, showSide } from '../../ui/panels';
import { cutOf } from '../../playback/film';
import { minutesOf } from './script-model';
import type { NewFilmProps } from './new-film';
import { storyOf } from './state';
import './story.css';

/*
 * New film (docs/film-interface.md, "A new film"): a ready story or an empty page to write on, and how far
 * the editor is to make it by itself (`film.quickstart`). With `here` it goes on with the script of the
 * open project.
 */

const OWN = '';
const AS_IT_SUITS = '';

const STYLE_WORDS: Record<(typeof COVERAGE_STYLES)[number], string> = {
  CLASSIC: 'Classic: who speaks is seen',
  LYRICAL: 'Lyrical: long, calm shots',
  DYNAMIC: 'Dynamic: many cuts, moving cameras',
  COMEDY: 'Comedy: wide, and time for the joke',
  SUSPENSE: 'Suspense: slow and close',
};

const FAR: { value: QuickstartStage; label: string; about: string }[] = [
  { value: 'FILM', label: 'The whole film', about: 'People, places, shots, voices, acting, light, music.' },
  {
    value: 'SHOTS',
    label: 'People, places, shots',
    about: 'The voices, the acting and the light are yours.',
  },
  { value: 'SCRIPT', label: 'Only the script', about: 'With the cast and the scenes it calls for.' },
];

const count = (n: number, one: string, more = `${one}s`): string => `${n || 'no'} ${n === 1 ? one : more}`;

/** Makes the film in the background and then shows it. */
async function make(s: ProjectSession, params: Record<string, unknown>, to: QuickstartStage): Promise<void> {
  const res = await runInBackground(s, 'film.quickstart', { ...params, to });
  if (!res?.ok || session.peek() !== s) return;
  // what was not made is what comes next
  if (to !== 'FILM') showSide(to === 'SCRIPT' ? 'Story' : 'Edit', 'steps');
  if (to === 'SCRIPT') return;
  const { seconds, title } = res.result as { seconds: number; title: string };
  run('screen.workspace_set', { name: 'Edit' });
  // (the first picture fades in from black: what shows is the film with its title, or what stands after the fade)
  const first = cutOf(s)
    .peek()
    .strips.find((x) => x.strip.type === 'TITLE');
  transportOf(s).seek(first ? Math.round(first.start + first.length / 2) : s.doc.getFilm().fade_in);
  toast(`“${title}” is there, ${minutesOf(seconds)} min long: Home and Space play it from the beginning`);
}

export function NewFilm({ here = false }: NewFilmProps) {
  const s = session.peek();
  const film = here && s ? storyOf(s).told.peek() : null;
  const [story, setStory] = useState<string>(here ? OWN : FILM_TEMPLATES[0].id);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [to, setTo] = useState<QuickstartStage>('FILM');
  const [style, setStyle] = useState<string>(AS_IT_SUITS);
  const [look, setLook] = useState<string>(AS_IT_SUITS);
  const [surfaces, setSurfaces] = useState(false);
  const template = FILM_TEMPLATES.find((t) => t.id === story);
  const makes = here || !!template;
  const scenes = film?.breakdown.scenes.filter((x) => x.heading).length ?? 0;

  const begin = async (): Promise<void> => {
    closeDialog();
    const name = title.trim() || template?.label || 'Untitled film';
    const at = here && s ? s : await createProject(name, { empty: true });
    run('screen.workspace_set', { name: 'Story' });
    showMain('Story', 'script');
    const about = {
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(author.trim() ? { author: author.trim() } : {}),
    };
    if (makes)
      await make(
        at,
        {
          ...(template ? { template: template.id } : {}),
          ...about,
          ...(style && to !== 'SCRIPT' ? { style } : {}),
          ...(look && to === 'FILM' ? { look } : {}),
          ...(surfaces && to === 'FILM' ? { surfaces } : {}),
        },
        to,
      );
    else if (Object.keys(about).length) run('film.settings', about);
  };

  return (
    <Modal
      title={here ? 'Make the film' : 'New film'}
      width="640px"
      testId="new-film"
      footer={
        <>
          <button type="button" class="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            class="btn primary"
            data-testid="new-film-make"
            onClick={() => void begin().catch((e: unknown) => toast(String(e), 'error'))}
          >
            {makes ? 'Make it' : 'Begin to write'}
          </button>
        </>
      }
    >
      <div class="new-film">
        {film ? (
          <p>
            From the script to a film that plays: {count(scenes, 'scene')},{' '}
            {count(film.breakdown.cast.length, 'person', 'people')}. What the project has already stays as it
            is; only what is missing is made.
          </p>
        ) : (
          <div class="new-film-stories" role="radiogroup" aria-label="The story">
            {[
              ...FILM_TEMPLATES.map((t) => ({ id: t.id, label: t.label, kind: t.genre, about: t.logline })),
              {
                id: OWN,
                label: 'My own story',
                kind: 'An empty page',
                about: 'The script page waits for you.',
              },
            ].map((t) => (
              <label key={t.id} class={story === t.id ? 'on' : ''}>
                <input
                  type="radio"
                  name="new-film-story"
                  checked={story === t.id}
                  data-testid={`new-film-${t.id || 'own'}`}
                  onChange={() => setStory(t.id)}
                />
                <b>{t.label}</b>
                <small>{t.kind}</small>
                <span>{t.about}</span>
              </label>
            ))}
          </div>
        )}
        <Row label="Title">
          <TextField
            value={title}
            placeholder={template?.label ?? (film?.film ? s?.doc.getFilm().title : '') ?? ''}
            testId="new-film-title"
            onChange={setTitle}
          />
        </Row>
        <Row label="A film by">
          <TextField value={author} testId="new-film-author" onChange={setAuthor} />
        </Row>
        {makes && (
          <>
            <Row label="Make">
              <SelectField
                value={to}
                testId="new-film-to"
                options={FAR.map(({ value, label }) => ({ value, label }))}
                onChange={(v) => setTo(v as QuickstartStage)}
              />
            </Row>
            <p class="hint">{FAR.find((x) => x.value === to)?.about}</p>
            {to !== 'SCRIPT' && (
              <Row label="Cut">
                <SelectField
                  value={style}
                  testId="new-film-style"
                  options={[
                    { value: AS_IT_SUITS, label: 'As it suits the story' },
                    ...COVERAGE_STYLES.map((x) => ({ value: x, label: STYLE_WORDS[x] })),
                  ]}
                  onChange={setStyle}
                />
              </Row>
            )}
            {to === 'FILM' && (
              <>
                <Row label="Look">
                  <SelectField
                    value={look}
                    testId="new-film-look"
                    options={[
                      { value: AS_IT_SUITS, label: 'As it suits the story' },
                      ...LOOK_PRESETS.map((x) => ({ value: x.id, label: x.label })),
                    ]}
                    onChange={setLook}
                  />
                </Row>
                <Row label="">
                  <Checkbox
                    value={surfaces}
                    label="Wood, stone and cloth in place of plain colours"
                    testId="new-film-surfaces"
                    onChange={setSurfaces}
                  />
                </Row>
              </>
            )}
            <p class="hint">
              {to === 'FILM'
                ? 'It takes some minutes. The editor can be used meanwhile, and everything can be changed afterwards.'
                : 'Called again later, it goes on from there.'}
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
