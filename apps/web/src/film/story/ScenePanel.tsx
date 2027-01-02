import { useState } from 'preact/hooks';
import { VOICE_NAMES, VOICES, type FilmRole, type VoiceName, type VoiceSettings } from '@3d-editor/core';
import { toast } from '../../app/store';
import { run } from '../../editor/editor';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { transportOf } from '../../playback/transport';
import { Panel, Row, SelectField, TextField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { openOperator } from '../../ui/operators/state';
import { Thumb } from '../review/Overview';
import { goTo } from '../review/go';
import { thumbsOf } from '../thumbs';
import { Costumes } from './Costumes';
import { Rewritten } from './Rewritten';
import { minutesOf, pagesOf } from './script-model';
import { openScene, storyOf } from './state';
import './story.css';

/*
 * What a scene of the script needs to become film: the place it plays in, its mood, who is in it, the
 * steps from words to acting, and the shots that show it; and the cast with its voices.
 */

const NONE = '';
const MAKE = '+';

const wordsOf = (id: string): string => id.charAt(0) + id.slice(1).toLowerCase().replace(/_/g, ' ');

/** The ready voice whose settings these are. */
export const voiceName = (v: VoiceSettings): VoiceName | null =>
  VOICE_NAMES.find((n) => {
    const r: VoiceSettings = VOICES[n];
    return (
      r.style === v.style &&
      r.pitch === v.pitch &&
      r.size === v.size &&
      r.rate === v.rate &&
      r.breath === v.breath &&
      r.expression === v.expression &&
      (r.rough ?? 0) === (v.rough ?? 0)
    );
  }) ?? null;

export function ScenePanel({ s }: PanelProps) {
  const story = storyOf(s);
  void filmRevisionOf(s).value;
  void sceneRevisionOf(s).value;
  const { breakdown, film } = story.told.value;
  const scenes = breakdown.scenes.filter((x) => x.heading);
  const scene = scenes.find((x) => x.number === story.scene.value) ?? scenes[0];
  const thumbs = thumbsOf(s);
  void thumbs.revision.value;
  if (!scene)
    return (
      <div class="scene-panel">
        <p class="hint">
          The script has no scenes yet. A line like “EXT. HARBOUR - MORNING” begins one; what it needs then
          stands here.
        </p>
      </div>
    );
  const data = s.doc.getFilm();
  const info = data.scenes[scene.number];
  const shots = film.shots.filter((x) => x.film.scene === scene.number);
  const sets = data.sets.flatMap((id) => s.doc.getCollection(id) ?? []);
  const cast = data.cast;
  const has = new Set(cast.map((r) => r.name.toUpperCase()));
  const missing = breakdown.cast.filter((r) => !has.has(r.name.toUpperCase()));
  const inScene = new Set(scene.characters.map((n) => n.toUpperCase()));
  const roles = [...cast].sort(
    (a, b) => Number(inScene.has(b.name.toUpperCase())) - Number(inScene.has(a.name.toUpperCase())),
  );
  return (
    <div class="scene-panel" data-testid="scene-panel">
      <div class="scene-head">
        <SelectField
          value={scene.number}
          testId="scene-choose"
          title="The scene"
          options={scenes.map((x) => ({ value: x.number, label: `${x.number}. ${x.heading}` }))}
          onChange={(n) => openScene(s, n)}
        />
        <p>
          {[
            `${pagesOf(scene.eighths)} pages`,
            `about ${minutesOf(scene.seconds)} min`,
            scene.lines.length === 1 ? 'one line' : `${scene.lines.length} lines`,
          ].join(' · ')}
        </p>
        {scene.synopsis && <p class="scene-synopsis">{scene.synopsis}</p>}
      </div>
      <Panel title="Place and mood" id="story:place">
        <Row label="Set">
          <SelectField
            value={info?.set ?? NONE}
            testId="scene-set"
            options={[
              { value: NONE, label: 'None yet' },
              ...sets.map((c) => ({ value: c.id, label: c.name })),
              { value: MAKE, label: 'Build one…' },
            ]}
            onChange={(v) =>
              v === MAKE
                ? openOperator('set.create', { scene: scene.number })
                : run('film.scene', { number: scene.number, set: v || null }, 'ui')
            }
          />
        </Row>
        <Row label="Mood">
          <TextField
            value={info?.mood ?? ''}
            placeholder="quiet, a little sad"
            testId="scene-mood"
            onChange={(mood) => run('film.scene', { number: scene.number, mood }, 'ui')}
          />
        </Row>
      </Panel>
      <Costumes key={`worn ${scene.number}`} s={s} scene={scene} film={film} breakdown={breakdown} />
      <Rewritten key={scene.number} s={s} scene={scene} film={film} />
      <Panel title="From words to film" id="story:steps">
        <ol class="scene-steps">
          <Step
            done={shots.length > 0}
            text={shots.length ? `${shots.length} shot${shots.length > 1 ? 's' : ''}` : 'Which shots show it'}
            action="Shots…"
            onClick={() => openOperator('film.shots_from_script', { scene: scene.number })}
          />
          <Step
            done={
              scene.lines.length > 0 &&
              shots.some((x) =>
                s.doc
                  .listStrips()
                  .some((y) => y.type === 'SOUND' && y.bus === 'DIALOGUE' && y.shot === x.shot.id),
              )
            }
            text="Its lines are spoken"
            action="Speak…"
            disabled={!shots.length || !scene.lines.length}
            onClick={() => openOperator('sound.speak_script', { scene: scene.number })}
          />
          <Step
            done={!!info?.acting}
            text="Its people act"
            action="Act…"
            disabled={!shots.length}
            onClick={() => openOperator('film.perform', { scene: scene.number })}
          />
        </ol>
      </Panel>
      {shots.length > 0 && (
        <Panel title={`Shots (${shots.length})`} id="story:shots">
          <ul class="scene-shots">
            {shots.map((x) => (
              <li key={x.shot.id}>
                <button type="button" data-testid="scene-shot" onClick={() => goTo(s, x.start)}>
                  <Thumb canvas={thumbs.get(x)} />
                  <span>
                    <b>{x.shot.name}</b> <i>{(x.length / film.fps).toFixed(1)} s</i>
                    <small>{x.film.plan?.text || x.shot.notes}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Panel title="Cast" id="story:cast">
        {missing.length > 0 && (
          <div class="scene-missing">
            <span>Not cast yet: {missing.map((r) => r.name).join(', ')}</span>
            <button
              type="button"
              class="btn"
              data-testid="cast-all"
              onClick={() => run('film.script_breakdown', { apply: true }, 'ui')}
            >
              Add them
            </button>
          </div>
        )}
        {roles.map((role) => (
          <Role key={role.name} s={s} role={role} line={lineOf(breakdown, role.name)} />
        ))}
        {!roles.length && !missing.length && <p class="hint">Nobody speaks or is seen in the script yet.</p>}
      </Panel>
    </div>
  );
}

/** Something the role says in the script, to hear its voice with. */
function lineOf(b: ReturnType<typeof storyOf>['told']['value']['breakdown'], name: string): string {
  const lines = b.scenes
    .flatMap((x) => x.lines)
    .filter((l) => l.speaker.toUpperCase() === name.toUpperCase());
  const good = lines.find((l) => l.text.length > 12 && l.text.length < 90) ?? lines[0];
  return good?.text ?? 'Hello. This is how I sound.';
}

function Step(p: { done: boolean; text: string; action: string; disabled?: boolean; onClick: () => void }) {
  return (
    <li class={p.done ? 'done' : ''}>
      <span aria-label={p.done ? 'Done' : 'To do'}>{p.done && <Icon name="check" />}</span>
      <p>{p.text}</p>
      <button type="button" class="btn" disabled={p.disabled} onClick={p.onClick}>
        {p.action}
      </button>
    </li>
  );
}

function Role({ s, role, line }: PanelProps & { role: FilmRole; line: string }) {
  const [busy, setBusy] = useState(false);
  const actors = s.doc.listObjects().filter((o) => o.type === 'ARMATURE');
  const voice = voiceName(role.voice);
  const set = (params: Record<string, unknown>) => run('film.role', { name: role.name, ...params }, 'ui');
  const hear = async (): Promise<void> => {
    setBusy(true);
    try {
      await transportOf(s).listen({
        generator: 'voice.speech',
        params: { text: line, ...role.voice },
        seed: 1,
      });
    } catch (e) {
      toast(`The voice could not be made: ${e instanceof Error ? e.message : String(e)}`, 'warning');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="role" data-testid={`role-${role.name.toLowerCase()}`}>
      <input
        type="color"
        value={role.color}
        title="Colour of its lines"
        aria-label={`Colour of ${role.name}`}
        onChange={(e) => set({ color: e.currentTarget.value })}
      />
      <b>{role.name}</b>
      <SelectField
        value={role.actor ?? NONE}
        title="Played by"
        testId="role-actor"
        options={[
          { value: NONE, label: 'Played by nobody' },
          ...actors.map((o) => ({ value: o.id, label: o.name })),
          { value: MAKE, label: 'Make a character…' },
        ]}
        onChange={(v) =>
          v === MAKE
            ? openOperator('character.create', {
                name: wordsOf(role.name),
                ...(role.notes ? { about: role.notes.slice(0, 400) } : {}),
              })
            : set({ actor: v || null })
        }
      />
      <SelectField
        value={voice ?? NONE}
        title="Its voice"
        testId="role-voice"
        options={[
          ...(voice ? [] : [{ value: NONE, label: 'Its own voice' }]),
          ...VOICE_NAMES.map((n) => ({ value: n, label: wordsOf(n) })),
        ]}
        onChange={(v) => v && set({ voice: v })}
      />
      <button
        type="button"
        class="btn icon"
        title={`Hear it say: “${line}”`}
        aria-label={`Hear ${role.name}`}
        disabled={busy}
        data-testid="role-hear"
        onClick={() => void hear()}
      >
        <Icon name="sound" />
      </button>
    </div>
  );
}
