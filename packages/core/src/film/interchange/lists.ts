import type { SceneDoc } from '../../doc/scene-doc';
import { filmBreakdown } from '../breakdown';
import { roleActor } from '../stage-shots';
import { filmTimecode, filmTimeline } from '../timeline';

/*
 * Lists for people: the shots and what the script calls for, as Markdown tables or comma-separated values.
 */

type Cell = string | number;
export interface Table {
  title: string;
  head: string[];
  rows: Cell[][];
}

const round = (v: number, by = 10): number => Math.round(v * by) / by;

export function tableMarkdown(t: Table): string {
  const cell = (v: Cell) =>
    String(v)
      .replace(/\s+/g, ' ')
      .replace(/([\\|*_`<>[\]])/g, '\\$1')
      .trim();
  const row = (r: readonly Cell[]) => `| ${r.map(cell).join(' | ')} |`;
  return (
    [
      `## ${t.title}`,
      '',
      row(t.head),
      row(t.head.map(() => '-')).replace(/\\?-/g, '---'),
      ...t.rows.map(row),
    ].join('\n') + '\n'
  );
}

/** The shots with what they show and what is said in them. */
export function shotTable(doc: SceneDoc): Table {
  const film = filmTimeline(doc);
  const script = filmBreakdown(doc);
  return {
    title: `Shots of ${doc.getFilm().title.trim() || 'the film'}`,
    head: ['Shot', 'Scene', 'At', 'Seconds', 'Framing', 'Camera', 'Shows', 'Said', 'Begins with', 'Status'],
    rows: film.shots.map((s) => {
      const lines = script.scenes.find((x) => x.number === s.film.scene)?.lines ?? [];
      const said = (s.film.plan?.lines ?? []).flatMap((l) => {
        const line = lines[l.line];
        return line ? [`${line.speaker}: ${line.text}`] : [];
      });
      return [
        s.shot.name,
        s.film.scene,
        filmTimecode(s.start, film.fps),
        round(s.length / film.fps),
        (s.shot.framing ?? '').toLowerCase().replace(/_/g, ' '),
        s.shot.move ? String(s.shot.move).toLowerCase().replace(/_/g, ' ') : '',
        s.film.plan?.text ?? '',
        said.join(' / '),
        (s.transition ? s.transition.type.toLowerCase() : 'cut') +
          (s.ending ? `, ends with ${s.ending.type.toLowerCase()}` : ''),
        s.film.status.toLowerCase().replace(/_/g, ' '),
      ];
    }),
  };
}

/** What every scene needs: its place and hour, who is in it in which clothes, the things and sounds the script names. */
export function breakdownTables(doc: SceneDoc): Table[] {
  const script = filmBreakdown(doc);
  const film = filmTimeline(doc);
  const settings = doc.getFilm();
  const title = settings.title.trim() || script.title || 'the script';
  const named = (list: readonly { name: string; scenes: string[] }[], n: string) =>
    list
      .filter((x) => x.scenes.includes(n))
      .map((x) => x.name.toLowerCase())
      .join(', ');
  const scenes: Table = {
    title: `Scenes of ${title}`,
    head: [
      'Scene',
      'Heading',
      'Set',
      'People',
      'Costumes',
      'Lines',
      'Things',
      'Sounds',
      'Script s',
      'Shots',
      'Film s',
    ],
    rows: script.scenes
      .filter((s) => s.heading)
      .map((s) => {
        const set = settings.scenes[s.number]?.set;
        const shots = film.shots.filter((x) => x.film.scene === s.number);
        return [
          s.number,
          s.heading,
          (set && doc.getCollection(set)?.name) || '',
          s.characters.join(', '),
          script.costumes
            .filter((c) => c.scene === s.number)
            .map((c) => `${c.who}: ${c.after === null ? '' : 'later '}${c.wears}`)
            .join('; '),
          s.lines.length,
          named(script.things, s.number),
          named(script.sounds, s.number),
          round(s.seconds),
          shots.length,
          round(shots.reduce((n, x) => n + x.length + x.gap, 0) / film.fps),
        ];
      }),
  };
  const cast: Table = {
    title: `Cast of ${title}`,
    head: ['Name', 'Who', 'Scenes', 'Lines', 'Words', 'Speaks s', 'Played by'],
    rows: script.cast.map((r) => {
      const actor = roleActor(doc, r.name);
      return [
        r.name,
        r.description,
        r.scenes.join(', '),
        r.lines,
        r.words,
        round(r.seconds),
        (actor && doc.getObject(actor)?.name) || '',
      ];
    }),
  };
  return [scenes, cast];
}
