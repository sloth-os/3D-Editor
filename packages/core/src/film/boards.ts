import type { SceneDoc } from '../doc/scene-doc';
import type { DeskFraming, ShotData, ShotFilmData } from '../doc/types';
import type { ScriptScene } from './scenes';
import type { SketchFacing, SketchItem, SketchPose } from './sketch';

/*
 * A storyboard panel from what is known of a shot before anything is built: its framing says how large the people
 * are, the script who is in it, what they do and whether it is indoors or night, its camera move becomes an arrow.
 */

/** Height of a standing person in the picture and where the top of the head is, by framing. */
const SIZES: Readonly<Record<DeskFraming, readonly [height: number, top: number]>> = {
  extreme_wide: [0.17, 0.6],
  wide: [0.42, 0.4],
  full: [0.78, 0.14],
  medium: [1.45, 0.13],
  medium_close: [2.2, 0.12],
  close_up: [3.4, 0.1],
  extreme_close_up: [5.6, -0.12],
  over_shoulder: [2, 0.16],
  pov: [0.5, 0.34],
  insert: [0.5, 0.34],
};

const POSE_WORDS: readonly (readonly [RegExp, SketchPose])[] = [
  [/\b(?:runs?|running|races|dashes|hurries|chases|flees)\b/i, 'run'],
  [/\b(?:walks?|walking|goes|comes|enters?|leaves|crosses|steps|climbs|follows)\b/i, 'walk'],
  [/\b(?:lies|lying|sleeps|asleep)\b/i, 'lie'],
  [/\b(?:sits?|sitting|seated)\b/i, 'sit'],
  [/\b(?:crouches|kneels|bends|hides|ducks)\b/i, 'crouch'],
  [/\b(?:points?|pointing)\b/i, 'point'],
  [/\b(?:waves|waving)\b/i, 'wave'],
  [/\b(?:carries|carrying|holds|takes|picks|gives|lifts)\b/i, 'carry'],
];

/** The tones people are told apart by. */
const PEOPLE = [0.06, 0.3, 0.18, 0.42] as const;

const MOVES: Readonly<Partial<Record<string, readonly ['ACROSS' | 'DOWN' | 'IN' | 'OUT', 1 | -1]>>> = {
  push_in: ['IN', 1],
  pull_out: ['OUT', 1],
  dolly_left: ['ACROSS', -1],
  pan_left: ['ACROSS', -1],
  dolly_right: ['ACROSS', 1],
  pan_right: ['ACROSS', 1],
  whip_pan: ['ACROSS', 1],
  tilt_up: ['DOWN', -1],
  crane_up: ['DOWN', -1],
  tilt_down: ['DOWN', 1],
  crane_down: ['DOWN', 1],
};

export interface BoardShot {
  shot: Pick<ShotData, 'framing' | 'move'>;
  film: Pick<ShotFilmData, 'plan'>;
  scene: ScriptScene | null;
}

/** The sketch of a shot from what its plan and the script say. */
export function plannedSketch({ shot, film, scene }: BoardShot): SketchItem[] {
  const framing = shot.framing ?? 'medium';
  const [height, top] = SIZES[framing];
  const night = scene?.daytime === 'NIGHT';
  const said = film.plan?.text ?? '';
  const items: SketchItem[] = [...background(scene, framing, night)];

  const speaker = film.plan?.lines[0]?.speaker.toUpperCase() ?? '';
  let who = (film.plan?.who ?? []).slice(0, 4);
  if (framing === 'over_shoulder' && who.length > 1) who = who.slice(0, 2);
  else if (height > 2) who = who.slice(0, 1);
  const what = film.plan?.what || (framing === 'insert' ? said : '');
  if (!who.length) {
    // a place is seen already; its name says which
    const place = PLACES.find(([re]) => re.test(what))?.[1];
    const drawn =
      !!place && height <= 1.2 && place === PLACES.find(([re]) => re.test(scene?.heading ?? ''))?.[1];
    if (framing === 'extreme_wide' || framing === 'wide' || drawn)
      items.push({
        ...{ kind: 'TEXT', at: [0.5, 0.86], text: (what || scene?.heading || '').slice(0, 60) || ' ' },
        ...{ size: 0.055, align: 'CENTER' },
      });
    else if (what) items.push(...thing(what));
  } else if (framing === 'over_shoulder' && who.length > 1) {
    items.push(person(who[0], 0.62, height, top, 'left', 0));
    items.push({ ...person('', 0.2, height * 1.65, top + 0.02, 'back', 1), name: '' });
  } else {
    const span = Math.min(0.72, height > 1 ? 0.5 : height * 0.55 * (who.length - 1));
    who.forEach((name, i) => {
      const x = who.length === 1 ? (height > 2 ? 0.44 : 0.5) : 0.5 - span / 2 + (span * i) / (who.length - 1);
      const facing: SketchFacing =
        who.length === 1 ? (height > 2 ? 'front' : 'right') : i < who.length / 2 ? 'right' : 'left';
      items.push(person(name, x, height, top, facing, i));
    });
  }

  const goes = items.find((x) => x.kind === 'FIGURE' && (x.pose === 'walk' || x.pose === 'run'));
  if (goes?.kind === 'FIGURE' && height < 1) {
    const way = goes.facing === 'left' ? -1 : 1;
    const y = Math.min(0.94, goes.at[1] + 0.03);
    const from = goes.at[0] + way * height * 0.22;
    items.push({ kind: 'ARROW', from: [from, y], to: [from + way * 0.2, y], width: 0.014 });
  }
  items.push(...cameraMove(shot.move));
  return items;

  function person(
    name: string,
    x: number,
    tall: number,
    head: number,
    facing: SketchFacing,
    i: number,
  ): Extract<SketchItem, { kind: 'FIGURE' }> {
    const pose = poseOf(name);
    return {
      kind: 'FIGURE',
      at: [x, head + tall],
      height: tall,
      pose,
      facing,
      name,
      tone: PEOPLE[i % PEOPLE.length] + (night ? 0.08 : 0),
    };
  }

  /** What somebody does, by the sentences of the shot that name them. */
  function poseOf(name: string): SketchPose {
    // (a sentence is about whom it names first: 'Anna runs to Ben')
    const own = said.split(/(?<=[.!?])\s+/).filter((s) => {
      const first = [...who]
        .map((w) => ({ w, at: s.toUpperCase().indexOf(w.toUpperCase()) }))
        .filter((x) => x.at >= 0)
        .sort((a, b) => a.at - b.at)[0];
      return !!name && (first?.w === name || new RegExp(`^\\W*\\w+ and ${escaped(name)}\\b`, 'i').test(s));
    });
    // closer than the waist only what hands do can be seen
    for (const s of own)
      for (const [re, pose] of POSE_WORDS)
        if (re.test(s) && (height < 1.2 || pose === 'point' || pose === 'wave' || pose === 'carry'))
          return pose;
    return name && name.toUpperCase() === speaker ? 'talk' : 'stand';
  }
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What stands along the horizon, by the words of a heading. */
const PLACES: readonly (readonly [RegExp, 'HOUSES' | 'TREES' | 'PEAKS' | 'SEA'])[] = [
  [/\b(?:street|village|town|city|quarter|square|houses?|market|yard|alley|road)\b/i, 'HOUSES'],
  [/\b(?:forest|woods?|trees?|park|garden|orchard|jungle|glade)\b/i, 'TREES'],
  [/\b(?:mountains?|valley|hills?|castle|bridge|pass|cliffs?|desert)\b/i, 'PEAKS'],
  [/\b(?:sea|coast|beach|harbour|harbor|lake|island|pier|ship|boat|lighthouse|shore)\b/i, 'SEA'],
];

/** A circle, as a quarter of it turned four times. */
const ROUND: readonly [number, number][] = [0, 1, 2, 3].flatMap((k) =>
  [
    [1, 0],
    [0.966, 0.259],
    [0.866, 0.5],
    [0.707, 0.707],
    [0.5, 0.866],
    [0.259, 0.966],
  ].map(
    ([x, y]): [number, number] =>
      [
        [x, y],
        [-y, x],
        [-x, -y],
        [y, -x],
      ][k] as [number, number],
  ),
);

/** The place as outlines behind the people, `y` the horizon. */
function skyline(scene: ScriptScene | null, y: number, night: boolean): SketchItem[] {
  const place = PLACES.find(([re]) => re.test(scene?.heading ?? ''))?.[1];
  const fill = night ? 0.56 : 0.1;
  const shape = (points: [number, number][], tone = fill): SketchItem => ({
    ...{ kind: 'LINE', points, width: 0.004, closed: true, fill: tone, tone: night ? 0.85 : 0.55 },
  });
  const out: SketchItem[] = [];
  if (place === 'HOUSES')
    for (const [x, w, h, lit] of [
      [-0.02, 0.17, 0.36, 0.3],
      [0.17, 0.13, 0.26, 0.6],
      [0.68, 0.14, 0.24, 0.3],
      [0.84, 0.18, 0.38, 0.6],
    ]) {
      const top = y - h;
      out.push(
        shape([
          [x, y + 0.03],
          [x, top],
          [x + w / 2, top - 0.09],
          [x + w, top],
          [x + w, y + 0.03],
        ]),
      );
      for (const v of [0.12, 0.6]) {
        const [a, b] = [x + w * (lit === 0.3 ? 0.18 : 0.55), top + h * v];
        out.push(
          shape(
            [
              [a, b],
              [a + w * 0.26, b],
              [a + w * 0.26, b + 0.075],
              [a, b + 0.075],
            ],
            night ? 0 : 0.3,
          ),
        );
      }
    }
  if (place === 'TREES')
    for (const [x, h] of [
      [0.05, 0.4],
      [0.16, 0.3],
      [0.27, 0.24],
      [0.71, 0.26],
      [0.83, 0.34],
      [0.95, 0.42],
    ]) {
      const w = h * 0.2;
      out.push(
        shape(
          [
            [x - w * 0.15, y + 0.03],
            [x - w * 0.15, y - 0.04],
            [x + w * 0.15, y - 0.04],
            [x + w * 0.15, y + 0.03],
          ],
          fill + 0.25,
        ),
      );
      out.push(
        shape(
          [
            [x - w, y - 0.04],
            [x, y - h],
            [x + w, y - 0.04],
          ],
          fill + 0.12,
        ),
      );
    }
  if (place === 'PEAKS')
    for (const [x, w, h] of [
      [0.12, 0.24, 0.3],
      [0.88, 0.28, 0.36],
      [0.58, 0.22, 0.2],
    ])
      out.push(
        shape([
          [x - w, y + 0.02],
          [x - w * 0.2, y - h * 0.8],
          [x, y - h],
          [x + w * 0.35, y - h * 0.6],
          [x + w, y + 0.02],
        ]),
      );
  if (place === 'SEA')
    out.push(
      shape(
        [
          [-0.1, y - 0.02],
          [1.1, y - 0.02],
          [1.1, y + 0.12],
          [-0.1, y + 0.12],
        ],
        fill + 0.14,
      ),
    );
  if (night)
    out.unshift(
      shape(
        ROUND.map(([a, b]): [number, number] => [0.5 + a * 0.035, 0.17 + b * 0.062]),
        0,
      ),
    );
  return out;
}

function background(scene: ScriptScene | null, framing: DeskFraming, night: boolean): SketchItem[] {
  const close = SIZES[framing][0] > 1.2;
  const sky = night ? 0.5 : close ? 0.1 : 0;
  const ground = night ? 0.62 : 0.16;
  if (scene?.int_ext === 'INT') {
    const wall = night ? 0.36 : 0.1;
    const [x0, y0, x1, y1] = close ? [-0.1, -0.2, 1.1, 1.2] : [0.17, 0.12, 0.83, 0.7];
    const line = (points: [number, number][]): SketchItem => ({
      ...{ kind: 'LINE', points, width: 0.004, closed: false, fill: null, tone: 0.6 },
    });
    return [
      { kind: 'TONE', area: [0, 0, 1, 1], tone: wall + 0.06 },
      ...(close
        ? []
        : [
            { kind: 'TONE' as const, area: [x0, y0, x1, y1] as [number, number, number, number], tone: wall },
            {
              ...{ kind: 'LINE' as const, width: 0.004, closed: true, fill: ground, tone: 0.6 },
              points: [
                [x0, y1],
                [x1, y1],
                [1.05, 1.05],
                [-0.05, 1.05],
              ] as [number, number][],
            },
            line([
              [0, 0],
              [x0, y0],
              [x0, y1],
            ]),
            line([
              [1, 0],
              [x1, y0],
              [x1, y1],
            ]),
            line([
              [x0, y0],
              [x1, y0],
            ]),
          ]),
    ];
  }
  const horizon = close ? 0.72 : 0.62;
  return [
    { kind: 'TONE', area: [0, 0, 1, 1], tone: sky },
    ...(close ? [] : skyline(scene, horizon, night)),
    {
      ...{ kind: 'LINE', width: 0.004, closed: true, fill: ground, tone: 0.5 },
      points: [
        [-0.05, horizon],
        [0.18, horizon - 0.035],
        [0.42, horizon - 0.01],
        [0.7, horizon - 0.045],
        [1.05, horizon - 0.005],
        [1.05, 1.05],
        [-0.05, 1.05],
      ],
    },
  ];
}

/** A thing nobody has drawn yet: its place in the picture, with its name. */
function thing(name: string): SketchItem[] {
  return [
    {
      ...{ kind: 'LINE', width: 0.007, closed: true, fill: 0.12, tone: 0.9 },
      points: [
        [0.34, 0.32],
        [0.66, 0.32],
        [0.66, 0.7],
        [0.34, 0.7],
      ],
    },
    {
      ...{ kind: 'LINE', width: 0.004, closed: false, fill: null, tone: 0.5 },
      points: [
        [0.34, 0.32],
        [0.66, 0.7],
      ],
    },
    {
      ...{ kind: 'LINE', width: 0.004, closed: false, fill: null, tone: 0.5 },
      points: [
        [0.66, 0.32],
        [0.34, 0.7],
      ],
    },
    { kind: 'TEXT', at: [0.5, 0.75], text: name.slice(0, 60), size: 0.05, align: 'CENTER' },
  ];
}

/** The camera's way: the frame it ends or begins with, or an arrow along the edge. */
function cameraMove(move: string | null | undefined): SketchItem[] {
  const m = move ? MOVES[move] : undefined;
  if (!m) return [];
  const arrow = (from: [number, number], to: [number, number]): SketchItem => ({
    ...{ kind: 'ARROW', from, to, width: 0.012 },
  });
  if (m[0] === 'ACROSS') {
    const x = m[1] > 0 ? [0.36, 0.64] : [0.64, 0.36];
    return [arrow([x[0], 0.06], [x[1], 0.06])];
  }
  if (m[0] === 'DOWN') {
    const y = m[1] > 0 ? [0.32, 0.62] : [0.62, 0.32];
    return [arrow([0.955, y[0]], [0.955, y[1]])];
  }
  const [out, inner] = [0.03, 0.13];
  return [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([x, y]) => {
    const at = (d: number): [number, number] => [x ? 1 - d : d, y ? 1 - d : d];
    return m[0] === 'IN' ? arrow(at(out), at(inner)) : arrow(at(inner), at(out));
  });
}

/** An image of the document by id or name. */
export function imageBy(doc: SceneDoc, ref: string): string | null {
  if (doc.getImage(ref)) return ref;
  const named = doc.listImages().filter((i) => i.name === ref);
  return named.length === 1 ? named[0].id : null;
}
