import { useMemo, useState } from 'preact/hooks';
import {
  USUAL_OUTFIT,
  missingCostumes,
  outfitNamed,
  readCharacterSpec,
  roleActor,
  type CharacterSpec,
  type FilmShot,
  type FilmTimeline,
  type MissingCostume,
  type ScriptBreakdown,
  type ScriptScene,
} from '@3d-editor/core';
import { backgroundRun } from '../../editor/background/run';
import { transportOf } from '../../playback/transport';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { run, runLong } from '../../stage/act';
import { Panel, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { PickField } from '../../ui/operators/PickField';
import { refChoices } from '../../ui/operators/param-refs';
import { goTo } from '../review/go';

/*
 * What the people of a scene wear, and what from one of its shots on (docs/film-interface.md, "What they wear").
 * film.costume does the work; an outfit that has to be made for it is built in the background.
 */

interface Person {
  name: string;
  id: string;
  spec: CharacterSpec;
}

/** Who of the scene can change: the characters of its script, and who has been given something to wear in it. */
function peopleOf(s: ProjectSession, scene: ScriptScene): Person[] {
  const out = new Map<string, Person>();
  const add = (name: string, id: string | null) => {
    const o = id ? s.doc.getObject(id) : null;
    const spec = o && readCharacterSpec(o.custom_props);
    if (spec && !out.has(o.id)) out.set(o.id, { name: name || o.name, id: o.id, spec });
  };
  for (const name of scene.characters) add(name, roleActor(s.doc, name));
  const film = s.doc.getFilm();
  for (const id of Object.keys(film.scenes[scene.number]?.wears ?? {}))
    add(film.cast.find((r) => r.actor === id)?.name ?? '', id);
  return [...out.values()];
}

/** The shots one after the other in which somebody wears the same by their own word. */
export function stretches(shots: readonly FilmShot[], id: string): { shots: FilmShot[]; outfit: string }[] {
  const out: { shots: FilmShot[]; outfit: string }[] = [];
  let last: string | undefined;
  for (const x of shots) {
    const outfit = x.film.wears?.[id];
    if (outfit !== undefined) {
      if (outfit === last) out.at(-1)!.shots.push(x);
      else out.push({ shots: [x], outfit });
    }
    last = outfit;
  }
  return out;
}

/** The shots from one of them on, up to where a shot says something else for the same person. */
export function fromOn(shots: readonly FilmShot[], from: string, id: string): FilmShot[] {
  const rest = shots.slice(
    Math.max(
      0,
      shots.findIndex((x) => x.shot.id === from),
    ),
  );
  const end = rest.findIndex((x, i) => i > 0 && x.film.wears?.[id] !== undefined);
  return end < 0 ? rest : rest.slice(0, end);
}

export function Costumes(p: {
  s: ProjectSession;
  scene: ScriptScene;
  film: FilmTimeline;
  breakdown: ScriptBreakdown;
}) {
  const { s, scene, film, breakdown } = p;
  const people = peopleOf(s, scene);
  const missing = useMemo(
    () => missingCostumes(s.doc, breakdown).filter((c) => c.scene === scene.number),
    [s, scene, breakdown, sceneRevisionOf(s).value],
  );
  if (!people.length) return null;
  const shots = film.shots.filter((x) => x.film.scene === scene.number);
  return (
    <Panel title="What they wear" id="story:costumes">
      {people.map((who) => (
        <Wardrobe
          key={who.id}
          s={s}
          who={who}
          scene={scene.number}
          shots={shots}
          missing={missing.filter((c) => roleActor(s.doc, c.who) === who.id)}
        />
      ))}
    </Panel>
  );
}

function Wardrobe(p: {
  s: ProjectSession;
  who: Person;
  scene: string;
  shots: FilmShot[];
  missing: MissingCostume[];
}) {
  const { s, who, scene, shots } = p;
  /** The shot from which on something else is about to be chosen. */
  const [from, setFrom] = useState<string | null>(null);
  const busy = backgroundRun.value !== null;
  const choices = () =>
    refChoices('costume', 'wears', { doc: s.doc, op: 'film.costume', values: { who: who.id } });
  const put = (where: { scene: string } | { shots: string[] }, wears: string | null): void => {
    const params = { ...where, who: who.id, wears };
    const has = wears === null || wears === USUAL_OUTFIT || outfitNamed(who.spec, wears) !== null;
    if (has) run('film.costume', params);
    else void runLong(s, 'film.costume', params);
  };
  const ids = (list: readonly FilmShot[]) => list.map((x) => x.shot.id);
  const pick = (value: string, label: string, testId: string, onChange: (wears: string) => void) => (
    <PickField
      value={value}
      choices={choices}
      free
      placeholder="What?"
      label={label}
      testId={testId}
      onChange={(v) => v && onChange(v)}
    />
  );
  // somebody changes where one is looking, else from the second shot on
  const here = shots.find((x, i) => {
    const at = transportOf(s).frame.peek();
    return i > 0 && at >= x.start && at < x.start + x.length;
  });
  return (
    <div class="costume" data-testid={`costume-${who.name.toLowerCase()}`}>
      <b>{who.name}</b>
      {pick(
        s.doc.getFilm().scenes[scene]?.wears?.[who.id] ?? USUAL_OUTFIT,
        `${who.name} in this scene`,
        'costume-scene',
        (wears) => put({ scene }, wears),
      )}
      <button
        type="button"
        class="btn icon"
        title="Something else from one of its shots on"
        aria-label={`${who.name}: something else from a shot on`}
        aria-expanded={from !== null}
        disabled={shots.length < 2}
        data-testid="costume-from"
        onClick={() => setFrom(from === null ? (here ?? shots[1]).shot.id : null)}
      >
        <Icon name="plus" size={12} />
      </button>
      {stretches(shots, who.id).map((r) => {
        const [first, last] = [r.shots[0], r.shots.at(-1)!];
        const where = first === last ? first.shot.name : `${first.shot.name} to ${last.shot.name}`;
        return (
          <div key={first.shot.id} class="costume-shots" data-testid="costume-shots">
            <button type="button" class="link" title="Show this shot" onClick={() => goTo(s, first.start)}>
              {where}
            </button>
            {pick(r.outfit, `${who.name} in ${where}`, 'costume-shots-wears', (wears) =>
              put({ shots: ids(r.shots) }, wears),
            )}
            <button
              type="button"
              class="btn icon"
              title="As in the rest of the scene"
              aria-label={`${where}: as in the rest of the scene`}
              data-testid="costume-shots-remove"
              onClick={() => put({ shots: ids(r.shots) }, null)}
            >
              <Icon name="close" size={10} />
            </button>
          </div>
        );
      })}
      {from !== null && (
        <div class="costume-shots" data-testid="costume-new">
          <SelectField
            value={from}
            title="From this shot on"
            testId="costume-new-from"
            options={shots.slice(1).map((x) => ({ value: x.shot.id, label: `From ${x.shot.name}` }))}
            onChange={setFrom}
          />
          {pick('', `${who.name} from this shot on`, 'costume-new-wears', (wears) => {
            put({ shots: ids(fromOn(shots, from, who.id)) }, wears);
            setFrom(null);
          })}
          <button
            type="button"
            class="btn icon"
            title="Nothing else"
            aria-label="Nothing else"
            onClick={() => setFrom(null)}
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      )}
      {p.missing.map((c) => (
        <div key={`${c.after} ${c.wears}`} class="costume-told" data-testid="costume-told">
          <span>
            The script{c.shots ? `, from ${c.shots[0].shot.name} on` : ''}: “{c.text}”
          </span>
          <button
            type="button"
            class="btn"
            disabled={busy}
            title={c.wears === USUAL_OUTFIT ? 'The usual clothes' : c.wears}
            data-testid="costume-put-on"
            onClick={() => put(c.shots ? { shots: ids(c.shots) } : { scene }, c.wears)}
          >
            Put on
          </button>
        </div>
      ))}
    </div>
  );
}
