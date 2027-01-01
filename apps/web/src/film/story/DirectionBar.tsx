import {
  placedDirections,
  STROKES,
  toldInWords,
  type DirectedStroke,
  type SceneDirection,
  type ScriptLine,
  type ScriptScene,
} from '@3d-editor/core';
import { backgroundRun, runInBackground } from '../../editor/background/run';
import { run } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { EnumButtons, NumberField, SelectField } from '../../ui/fields/fields';
import type { LineKind } from './script-model';

/*
 * How a line is to be played (docs/film-interface.md, "Directing a line"): the strip over the script page that says,
 * for the line at the caret or for the scene, how much there is of it, what the hands do on which word, where the eyes
 * are, the pause before it, and which take counts; and the same in words on the page (film.direction, film.perform).
 */

const FREE = '';
const STILL = 'still';
const TAKES = [
  { value: '1', label: 'As meant' },
  { value: '2', label: 'Smaller' },
  { value: '3', label: 'Bigger' },
];

/** The rows of a page over which a direction stands in words, by their number from 0. */
export function toldOnPage(
  text: string,
  kinds: readonly LineKind[],
  scenes: readonly ScriptScene[],
  of: (scene: string) => readonly SceneDirection[],
): Map<number, string> {
  const out = new Map<number, string>();
  for (const scene of scenes) {
    const list = of(scene.number);
    if (!list.length) continue;
    for (const { d, line } of placedDirections(scene, list)) {
      if (line === null) continue;
      const l = scene.lines[line];
      let row = text.slice(0, l.from).split('\n').length - 1;
      while (row < kinds.length - 1 && kinds[row] !== 'DIALOGUE' && kinds[row] !== 'LYRICS') row++;
      const words = `${d.who && d.who !== l.speaker ? `${d.who}: ` : ''}${toldInWords(d)}`;
      out.set(row, [out.get(row), words].filter(Boolean).join(' · '));
    }
  }
  return out;
}

export function DirectionBar(p: {
  s: ProjectSession;
  scene: ScriptScene;
  /** The line at the caret; null: all of the scene. */
  line: ScriptLine | null;
  /** The scene has shots, so that it can be acted. */
  shots: boolean;
  /** Keeps what was typed first: lines are found by the script of the document. */
  onBefore: () => void;
}) {
  const { s, scene, line } = p;
  const info = s.doc.getFilm().scenes[scene.number];
  const placed = placedDirections(scene, info?.directions ?? []);
  const mine = placed.find(({ d, line: at }) =>
    line
      ? at === line.index && (!d.who || d.who === line.speaker)
      : !d.line && !d.beat && !d.who && d.from === undefined && d.to === undefined,
  )?.d;
  const busy = backgroundRun.value !== null;
  const hands = mine?.hands;
  const stroke = typeof hands === 'object' ? hands[0] : null;

  /** Puts the direction in its place whole, changed in some fields; undefined takes a field out. */
  const set = (patch: Partial<SceneDirection>): void => {
    p.onBefore();
    const { id, paused: _paused, line: _line, note: _note, ...had } = mine ?? ({} as Partial<SceneDirection>);
    const now = Object.entries({ ...had, ...patch }).filter(([k, v]) => v !== undefined && k !== 'take');
    const at = line ? { line: line.index + 1 } : {};
    // (another take of the line stays with its direction)
    if (!now.length && mine?.take) now.push(['energy', 1]);
    const call = now.length
      ? { direct: [{ ...at, ...Object.fromEntries(now) }], anew: true }
      : id
        ? { remove: [id] }
        : null;
    if (call) run('film.direction', { scene: scene.number, ...call }, 'ui');
  };
  const act = (): void => {
    p.onBefore();
    void runInBackground(s, 'film.perform', { scene: scene.number });
  };
  const use = (take: string): void => {
    p.onBefore();
    const at = line ? { line: line.index + 1 } : {};
    void runInBackground(s, 'film.take_use', { scene: scene.number, take: Number(take), ...at });
  };
  const words = line?.text.match(/[\p{L}\p{N}'’]+/gu) ?? [];
  const people = scene.characters.filter((n) => n !== line?.speaker);
  const looks = ['away', 'down', 'up', ...people];
  return (
    <div class="script-direct" data-testid="script-direct" role="group" aria-label="Direction">
      <p>
        <b>{line ? line.speaker : `Scene ${scene.number}`}</b>{' '}
        <span>{line ? line.text : 'everybody in it'}</span>
      </p>
      <label title="0: hardly a thing, 1: as the line has it, 2: twice that">
        <span>Energy</span>
        <NumberField
          value={mine?.energy ?? 1}
          min={0}
          max={2}
          step={0.05}
          precision={2}
          slider
          testId="direct-energy"
          onChange={(v, final) => final && set({ energy: v === 1 ? undefined : Math.round(v * 100) / 100 })}
        />
      </label>
      <label>
        <span>Hands</span>
        <SelectField
          value={hands === STILL ? STILL : (stroke?.stroke ?? FREE)}
          testId="direct-hands"
          options={[
            { value: FREE, label: line ? 'By the words' : 'By the lines' },
            { value: STILL, label: 'Still' },
            ...(line ? STROKES.map((x) => ({ value: x.id, label: x.label })) : []),
            // (a clip of the library somebody gave by its name)
            ...(stroke && !STROKES.some((x) => x.id === stroke.stroke)
              ? [{ value: stroke.stroke, label: stroke.stroke }]
              : []),
          ]}
          onChange={(v) =>
            set({
              hands:
                v === FREE
                  ? undefined
                  : v === STILL
                    ? 'still'
                    : [
                        { ...stroke, stroke: v } as DirectedStroke,
                        ...(Array.isArray(hands) ? hands.slice(1) : []),
                      ],
            })
          }
        />
      </label>
      {line && stroke && typeof hands === 'object' && (
        <label>
          <span>on</span>
          <SelectField
            value={stroke.word?.toLowerCase() ?? FREE}
            testId="direct-word"
            title="The word the stroke falls on"
            options={[
              { value: FREE, label: 'the strongest word' },
              ...[...new Set(words.map((w) => w.toLowerCase()))].map((w) => ({ value: w, label: w })),
              ...(stroke.word && !words.some((w) => w.toLowerCase() === stroke.word!.toLowerCase())
                ? [{ value: stroke.word.toLowerCase(), label: stroke.word }]
                : []),
            ]}
            onChange={(v) => {
              const { word: _word, ...rest } = stroke;
              set({ hands: [v ? { ...rest, word: v } : rest, ...hands.slice(1)] });
            }}
          />
        </label>
      )}
      <label>
        <span>Looks</span>
        <SelectField
          value={mine?.look ?? FREE}
          testId="direct-look"
          options={[
            { value: FREE, label: 'as it comes' },
            ...looks.map((v) => ({ value: v, label: people.includes(v) ? `at ${v}` : v })),
            ...(mine?.look && !looks.includes(mine.look)
              ? [{ value: mine.look, label: `at ${mine.look}` }]
              : []),
          ]}
          onChange={(v) => set({ look: v || undefined })}
        />
      </label>
      {line && (
        <label title="Silence before the line; all that follows comes later">
          <span>Pause</span>
          <NumberField
            value={mine?.pause_before ?? 0}
            min={0}
            max={20}
            step={0.1}
            precision={1}
            unit="s"
            testId="direct-pause"
            onChange={(v, final) =>
              final && set({ pause_before: v > 0 ? Math.round(v * 10) / 10 : undefined })
            }
          />
        </label>
      )}
      <div class="script-take">
        <span>Take</span>
        <EnumButtons
          value={String((line && mine?.take) || (info?.take ?? 1))}
          testId="direct-take"
          title="Three ways it can be acted; one counts"
          options={TAKES}
          compact
          onChange={(v) => p.shots && !busy && use(v)}
        />
      </div>
      <button
        type="button"
        class="btn primary"
        disabled={!p.shots || busy}
        title={p.shots ? 'The scene is acted again as it was directed' : 'The scene has no shots yet'}
        data-testid="direct-act"
        onClick={act}
      >
        Act it
      </button>
    </div>
  );
}
