import { describe, expect, it } from 'vitest';
import {
  filmBreakdown,
  getShots,
  performScene,
  sceneTimes,
  type Act,
  type PerformedScene,
  type SceneTimes,
  type Vec3,
} from '../src';
import { apart, yardFilm, type Yard } from './film-yard-fixture';

/*
 * What the people of a scene do and when, planned from the script (film/perform-plan.ts and its layers): nothing is
 * written here. Two men called Anna and Ben, a yard with a bench, a gate, a tower and a ball.
 */

const BENCH: Vec3 = [0, 3, 0.225];
const BALL: Vec3 = [1.5, -1, 0.12];

interface Acted extends PerformedScene {
  y: Yard;
  /** The acts of one type by somebody. */
  of: <T extends Act['type']>(who: string, type: T) => Extract<Act, { type: T }>[];
  times: SceneTimes;
}

function act(
  action: string,
  o: { only?: string[]; at?: Record<string, Vec3>; more?: (y: Yard) => void } = {},
): Acted {
  const y = yardFilm(`EXT. YARD - DAY\n\n${action}\n`);
  y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
  y.box('Tower', [-9, 9, 4], [2, 2, 8]);
  y.box('Bench', BENCH, [2, 0.5, 0.45]);
  y.box('Ball', BALL, [0.24, 0.24, 0.24]);
  y.mark('Gate', [6, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  o.more?.(y);
  for (const name of o.only ?? ['Anna', 'Ben']) y.actor(name);
  for (const [name, at] of Object.entries(o.at ?? {}))
    y.ok('film.stage', { scene: '1', places: [{ who: name, at }] });
  y.ok('film.shots_from_script', { scene: '1' });
  const [scene] = filmBreakdown(y.doc).scenes;
  const r = performScene(y.doc, scene, { replace: true, apply: false })!;
  return {
    ...r,
    y,
    of: (who, type) => r.acts.filter((a) => a.who === who.toUpperCase() && a.type === type) as never,
    times: sceneTimes(y.doc, scene)!,
  };
}

const end = (w: { points: Vec3[] }): Vec3 => w.points[w.points.length - 1];

describe('where people go', () => {
  it('walks to what the script names, at a walk, and runs when it says so', () => {
    const s = act('ANNA walks to the gate.\n\nBEN runs to the bench.');
    const [walk] = s.of('Anna', 'WALK');
    expect(apart(end(walk), [6, 3.8, 0])).toBeLessThan(0.3);
    expect(walk.gait).toBe('walk');
    const [run] = s.of('Ben', 'WALK');
    expect(run.gait).toBe('run');
    expect(apart(end(run), BENCH)).toBeLessThan(1.7);
    const speed = (w: typeof walk) => (w.length / (w.to - w.from)) * 24;
    expect(speed(run)).toBeGreaterThan(1.5 * speed(walk));
    expect(s.not).toEqual([]);
  });

  it('takes the time to turn round before a way that goes back', () => {
    const way = (x: number) => {
      const s = act('ANNA stands in the yard.\n\nAnna picks up the ball and walks to the post.', {
        only: ['Anna'],
        at: { Anna: [0, -1, 0] },
        more: (y) => y.box('Post', [x, -1, 0.6], [0.2, 0.2, 1.2]),
      });
      const walk = s.of('Anna', 'WALK').at(-1)!;
      expect(walk.from).toBeGreaterThan(s.of('Anna', 'HOLD')[0].from);
      return { seconds: (walk.to - walk.from) / 24, length: walk.length };
    };
    const [on, back] = [way(4), way(-1)];
    // as long as a turn of half a circle takes, over what the way takes
    const speed = on.length / (on.seconds - 0.55);
    expect(back.seconds - back.length / speed - 0.55).toBeGreaterThan(0.6);
  });

  it('goes up to somebody, and stops before them', () => {
    const s = act('ANNA stands by the gate. BEN waits by the bench.\n\nBen walks over to Anna.');
    const [walk] = s.of('Ben', 'WALK');
    const off = apart(end(walk), [6, 3.8, 0]);
    expect(off).toBeGreaterThan(0.5);
    expect(off).toBeLessThan(1.8);
  });

  it('sits down on a seat: turned from it, the hips on it, and gets up before the next way', () => {
    const s = act(
      'ANNA stands by the gate.\n\nAnna walks to the bench and sits down.\n\nAnna gets up and walks to the gate.',
    );
    const [sits, rises] = s.of('Anna', 'STANCE');
    expect(sits).toMatchObject({ stance: 'sit', was: 'stand' });
    expect(Math.abs(sits.at[0])).toBeLessThan(1);
    expect(Math.abs(sits.at[1] - 3)).toBeLessThan(0.25);
    expect(sits.at[2]).toBeCloseTo(0.45, 2);
    expect(rises).toMatchObject({ stance: 'stand', was: 'sit' });
    const [there, back] = s.of('Anna', 'WALK');
    expect(there.to).toBeLessThanOrEqual(sits.from);
    expect(back.from).toBeGreaterThanOrEqual(rises.to);
  });

  it('jumps up from the seat, when that is the first the script tells', () => {
    const more = (y: Yard) => y.mark('Seat Bench', [0, 3, 0.45]);
    const s = act('ANNA jumps up. She runs to the gate.', { only: ['Anna'], more });
    expect(s.y.doc.getFilm().scenes['1'].staging!.places[0]).toMatchObject({ pose: 'sit' });
    const [up] = s.of('Anna', 'STANCE');
    expect(up).toMatchObject({ stance: 'stand', was: 'sit', sudden: true });
    expect(s.of('Anna', 'WALK')[0].from).toBeGreaterThanOrEqual(up.to);
    // and calmly by other words
    const calm = act('ANNA gets up. She walks to the gate.', { only: ['Anna'], more });
    expect(calm.of('Anna', 'STANCE')[0]).toMatchObject({ was: 'sit', sudden: false });
  });

  it('leaves the picture to go, and is not there any more', () => {
    const s = act('ANNA and BEN stand by the gate.\n\nBen walks away.\n\nAnna sits down on the ground.');
    const [gone] = s.of('Ben', 'CUT');
    expect(gone.shown).toBe(false);
    expect(s.acts.filter((a) => a.who === 'BEN' && a.from > gone.from)).toEqual([]);
    // the one who stays looks after them, and is looked at by nobody
    expect(s.of('Anna', 'LOOK').some((a) => a.target.type === 'WHO' && a.target.who === 'BEN')).toBe(true);
    expect(s.of('Anna', 'STANCE')[0].stance).toBe('ground');
  });

  it('comes in when the script has them come, and looks at whom they come to', () => {
    const s = act(
      'ANNA stands by the bench.\n\nANNA\nBen? Where are you?\n\nBEN comes in from the left.\n\nBEN\nHere I am.',
    );
    const [walk] = s.of('Ben', 'WALK');
    const line = s.times.lines[0];
    expect(walk.from).toBeGreaterThanOrEqual(line.to);
    // nobody looks at him before that
    for (const a of s.of('Anna', 'LOOK'))
      if (a.target.type === 'WHO') expect(a.from).toBeGreaterThanOrEqual(walk.from);
    expect(s.of('Ben', 'LOOK')[0].target).toEqual({ type: 'WHO', who: 'ANNA' });
  });

  it('comes in by the door from it, and goes up to who is there', () => {
    const s = act(
      'ANNA stands by the bench.\n\nANNA\nWho is there?\n\nBEN runs in through the gate.\n\nBEN\nThe lamp is out!',
    );
    const [walk] = s.of('Ben', 'WALK');
    const gate: Vec3 = [6, 3.8, 0];
    expect(apart(walk.start, gate)).toBeLessThan(0.8);
    expect(apart(end(walk), gate)).toBeGreaterThan(1.5);
    expect(s.of('Ben', 'LOOK')[0].target).toEqual({ type: 'WHO', who: 'ANNA' });
  });

  it('crosses a place from one side to the other, begun there when nobody saw them come', () => {
    const square = (y: Yard) => y.mark('Square', [0, -8, 0]);
    const s = act('The yard lies still.\n\nANNA walks across the square.', { only: ['Anna'], more: square });
    const [walk] = s.of('Anna', 'WALK');
    const middle: Vec3 = [0, -8, 0];
    for (const at of [walk.start, end(walk)]) expect(apart(at, middle)).toBeGreaterThan(1.2);
    // over its middle: both ends are as far apart as the way is long
    expect(apart(walk.start, end(walk))).toBeGreaterThan(0.95 * walk.length);
    expect(walk.length).toBeGreaterThan(3.5);
    // who stands on one side of it goes to the other
    const t = act('ANNA stands by the gate.\n\nAnna crosses the middle.', { only: ['Anna'] });
    const [over] = t.of('Anna', 'WALK');
    expect(over.start[0]).toBeGreaterThan(1.2);
    expect(end(over)[0]).toBeLessThan(0);
    expect(apart(end(over), [0, 0, 0])).toBeGreaterThan(1.2);
  });

  it('steps back with the face to what is left', () => {
    const s = act('ANNA stands by the bench.\n\nAnna steps back.', { only: ['Anna'] });
    const [walk] = s.of('Anna', 'WALK');
    expect(walk.backwards).toBe(true);
    expect(walk.length).toBeLessThan(2);
    expect(apart(end(walk), BENCH)).toBeGreaterThan(apart(walk.start, BENCH));
  });

  it('says what there is nowhere to go to', () => {
    const s = act('ANNA stands by the bench.\n\nAnna walks to the lighthouse.', { only: ['Anna'] });
    expect(s.not.map((n) => n.why)).toEqual(["there is no 'the lighthouse' in the set to go to"]);
    expect(s.of('Anna', 'WALK')).toEqual([]);
  });
});

describe('what people look at', () => {
  it('looks at whoever speaks, and turns when they are behind', () => {
    const s = act('ANNA and BEN stand by the gate.\n\nBen turns away.\n\nANNA\nBen! Look at me, Ben.');
    const [away, back] = s.of('Ben', 'TURN');
    const { from } = s.times.lines[0];
    expect(away.to).toBeLessThanOrEqual(from);
    expect(back.from - from).toBeLessThan(20);
    expect(Math.cos(back.yaw - away.yaw)).toBeLessThan(0);
    const look = s.of('Ben', 'LOOK').find((a) => a.from >= from)!;
    expect(look.target).toEqual({ type: 'WHO', who: 'ANNA' });
  });

  it('turns towards who does something out of sight', () => {
    const s = act(
      'ANNA stands by the bench. BEN stands by the gate.\n\nAnna looks at the tower.\n\nBen walks over to the ball.',
    );
    const [walk] = s.of('Ben', 'WALK');
    const turn = s.of('Anna', 'TURN').find((a) => a.from >= walk.from)!;
    expect(turn.from).toBeLessThan(walk.to);
    expect(s.of('Anna', 'LOOK').at(-1)!.target).toEqual({ type: 'WHO', who: 'BEN' });
  });

  it('looks out of a window at which they are, and to the nearest side of what is all round them', () => {
    const at = (s: Acted, words: string): Vec3 => {
      const t = s.of('Anna', 'LOOK').find((a) => a.text.includes(words))!.target;
      if (t.type === 'WHO') throw new Error('looks at somebody');
      return t.at;
    };
    const out = act('ANNA stands at the window.\n\nAnna looks at the window.', {
      only: ['Anna'],
      // its frame begins beside her: the middle of the thing is no way to look
      more: (y) => {
        y.box('Window', [-7, -4, 1.5], [0.2, 6, 1.6]);
        y.mark('Window', [-6.4, -5.5, 0], -90);
      },
    });
    const [x, py, z] = at(out, 'looks at the window');
    const p = out.of('Anna', 'LOOK')[0] && out.y.doc.getFilm().scenes['1'].staging!.places[0].at!;
    expect(x - p[0]).toBeCloseTo(-3, 1);
    expect(py - p[1]).toBeCloseTo(0, 1);
    expect(z).toBeGreaterThan(1.2);
    // a round room whose glass is one thing: its middle is behind her
    const round = act('ANNA stands in the middle.\n\nAnna looks at the glass.', {
      only: ['Anna'],
      at: { Anna: [2, 0, 0] },
      more: (y) => {
        const before = new Set(y.doc.listObjects().map((o) => o.id));
        y.ok('mesh.primitive_cylinder_add', { radius: 3.4, depth: 2, end_fill_type: 'NOTHING' });
        const glass = y.doc.listObjects().find((o) => !before.has(o.id))!.id;
        y.doc.updateObject(glass, { name: 'Glass', location: [0, 0, 1.4], collection: y.yard });
      },
    });
    expect(at(round, 'looks at the glass')[0]).toBeGreaterThan(4);
  });

  it('looks at one thing after the other where the sentence goes on to it', () => {
    const seen = (text: string) => {
      const s = act(`ANNA stands by the bench. BEN stands by the gate.\n\n${text}`);
      const looks = s.of('Anna', 'LOOK').filter((a) => a.text === text);
      const names = looks.map(({ target: t }) => (t.type === 'WHO' ? t.who : t.what));
      return { s, looks, names };
    };
    const { s, looks, names } = seen('Anna looks up at the tower, then at Ben.');
    expect(names).toEqual(['the tower', 'BEN']);
    const { from, to } = s.times.beats.at(-1)!;
    expect(looks[1].from).toBeGreaterThan(from + 0.4 * (to - from));
    expect(looks[1].from).toBeLessThan(from + 0.6 * (to - from));
    expect(seen('Anna looks from the gate to the ball.').names).toEqual(['the gate', 'the ball']);
    // what follows only says where it is, or where the eyes were
    expect(seen('Anna looks at the ball at the gate.').names).toEqual(['the ball']);
    expect(seen('Anna looks up from the ball.').names).toEqual(['up']);
  });

  it('has turned to whom it speaks to with the first word', () => {
    const s = act(
      'ANNA stands by the bench. BEN stands by the gate.\n\nAnna looks at the ball.\n\nANNA\nIs it yours, Ben?',
      { at: { Anna: [0, 0, 0], Ben: [3, -1, 0] } },
    );
    const [line] = s.times.lines;
    const look = s.of('Anna', 'LOOK').at(-1)!;
    expect(look.target).toEqual({ type: 'WHO', who: 'BEN' });
    expect(line.from - look.from).toBeGreaterThan(5);
    expect(line.from - look.from).toBeLessThan(16);
  });

  it('looks out of the window it goes to with something in the hand, not at that', () => {
    const s = act('ANNA stands in the yard.\n\nAnna picks up the lantern and goes to the window.', {
      only: ['Anna'],
      more: (y) => {
        y.box('Lantern', [2, -1, 0.15], [0.2, 0.2, 0.3]);
        y.box('Window', [-4, 0, 1.5], [0.2, 2, 1.6]);
        y.mark('Window', [-3.4, 0, 0], -90);
      },
    });
    const { target } = s.of('Anna', 'LOOK').at(-1)!;
    expect(target.type).toBe('POINT');
    expect(target.type === 'POINT' && target.at[0]).toBeLessThan(-6);
  });

  it('looks at a thing the script names, and says when it is not there', () => {
    const s = act('ANNA stands by the bench.\n\nAnna looks at the tower.\n\nAnna looks at the dragon.', {
      only: ['Anna'],
    });
    const target = s.of('Anna', 'LOOK').find((a) => a.text.includes('tower'))!.target;
    expect(target.type === 'WHO' ? [] : target.at.map(Math.round)).toEqual([-9, 9, 4]);
    expect(s.not).toEqual([expect.objectContaining({ why: "there is no 'the dragon' to look at" })]);
  });
});

describe('what the hands do', () => {
  it('goes to a thing and picks it up, bending before it', () => {
    const s = act(
      'ANNA stands by the gate. A BALL lies on the ground.\n\nAnna walks to the ball and picks it up.',
      { only: ['Anna'] },
    );
    const [hold] = s.of('Anna', 'HOLD');
    expect(hold).toMatchObject({ what: 'Ball', let_go: null });
    const [clip] = s.of('Anna', 'CLIP');
    expect(clip.clip).toBe('pick_up');
    expect(hold.from).toBeGreaterThan(clip.from);
    expect(hold.from).toBeLessThan(clip.to);
    const [walk] = s.of('Anna', 'WALK');
    // an arm's length before it, not on it
    const off = apart(end(walk), BALL);
    expect(off).toBeGreaterThan(0.25);
    expect(off).toBeLessThan(0.75);
  });

  it('lifts a thing off the ground and then up high, and what is in the hand by calling it ‘it’', () => {
    const more = (y: Yard) => y.box('Lantern', [-2, -1, 0.15], [0.2, 0.2, 0.3]);
    const clips = (text: string, lifts: string) => {
      const s = act(`ANNA stands in the yard.\n\n${text}`, { only: ['Anna'], more });
      expect(s.not).toEqual([]);
      expect(s.of('Anna', 'HOLD').map((h) => h.what)).toEqual(['Lantern']);
      const [held] = s.of('Anna', 'HOLD');
      const did = s.of('Anna', 'CLIP').filter((c) => /pick_up|_lamp/.test(c.clip));
      expect(did.map((c) => c.clip)).toEqual(['pick_up', lifts]);
      expect(did[1].from).toBeGreaterThan(held.from);
      // the hands go to the lantern, and to nothing any more once it is in them
      expect(did.map((c) => c.at)).toEqual([{ what: 'Lantern', object: held.thing, back: true }, undefined]);
    };
    clips('Anna lifts the lantern.', 'lift_lamp');
    clips('Anna picks up the lantern. She walks to the gate and lifts it high.', 'signal_lamp');
  });

  it('looks ahead over a wheel it turns, and at a lever it shakes', () => {
    const looks = (thing: string, does: string) => {
      const s = act(`ANNA stands in the yard.\n\nShe ${does} the ${thing}.`, {
        only: ['Anna'],
        more: (y) => y.box(thing, [0, -1.4, 0.9], [0.5, 0.08, 0.5]),
      });
      const [clip] = s.of('Anna', 'CLIP').filter((c) => c.at);
      expect(clip.at).toMatchObject({ what: thing });
      return s
        .of('Anna', 'LOOK')
        .flatMap(({ from, target }) => (from >= clip.from - 6 && target.type !== 'WHO' ? [target.what] : []));
    };
    expect(looks('wheel', 'turns')).toEqual(['ahead']);
    expect(looks('lever', 'shakes')[0]).toBe('lever');
  });

  it('keeps up what it lifts until what comes next is over, and looks past it', () => {
    const more = (y: Yard) => y.box('Lantern', [-2, -1, 0.15], [0.2, 0.2, 0.3]);
    const lifted = (after: string) => {
      const s = act(
        `ANNA stands in the yard.\n\nAnna picks up the lantern.\n\nShe lifts it high.\n\n${after}`,
        {
          only: ['Anna'],
          more,
        },
      );
      const clips = s.of('Anna', 'CLIP');
      return { s, up: clips.find((c) => c.clip === 'signal_lamp')!, next: clips.at(-1)! };
    };
    const { s, up } = lifted('The gate opens.\n\nAnna waits.');
    const [, , gate] = s.times.beats.slice(-4);
    expect(up.to).toBe(gate.to);
    expect(up.hold).toBeGreaterThan(0);
    // she looks past it, then at the gate as long as it opens, and away from it again
    const looks = s.of('Anna', 'LOOK').filter((l) => l.from > up.from);
    expect(looks.map((l) => (l.target.type === 'POINT' ? l.target.what : l.target.type))).toEqual([
      'ahead',
      'The gate',
      'ahead',
    ]);
    expect(looks[1].from).toBeLessThan(up.to);
    expect(looks[1].to).toBeGreaterThan(gate.to);
    // the hands go over to what they do next
    const waves = lifted('Anna waves.');
    expect(waves.next.clip).toBe('wave');
    expect(waves.up.to).toBeLessThanOrEqual(waves.next.from);
    // and do not talk along
    const calls = lifted('ANNA\nI am here, up here at the very top of the tower, can you see my light?');
    expect(calls.next.clip).toBe('signal_lamp');
    expect(calls.up.to).toBe(calls.s.times.lines[0].to);
  });

  it('throws to somebody who catches it: from hand to hand', () => {
    const s = act(
      'ANNA and BEN stand in the yard. A BALL lies on the ground.\n\nAnna picks up the ball and throws it to Ben.\n\nBen catches the ball.',
    );
    const [hers] = s.of('Anna', 'HOLD');
    const [flight] = s.of('Anna', 'FLY');
    const [his] = s.of('Ben', 'HOLD');
    expect(hers.let_go).toBe(flight.from);
    expect(his.from).toBe(flight.to);
    expect(flight.arc).toBe(true);
    // caught once
    expect(s.of('Ben', 'HOLD')).toHaveLength(1);
    expect(s.of('Ben', 'CLIP').filter((c) => c.clip === 'catch')).toHaveLength(1);
    expect(s.not).toEqual([]);
  });

  it('looks at and goes to the whole thing where the script names a part of it nobody made', () => {
    const more = (y: Yard) => {
      y.box('Great Lamp with Lens', [4, 0, 1], [1, 1, 2]);
      y.box('Hand Lamp', [0.6, 0.6, 0.9], [0.2, 0.2, 0.3]);
    };
    const s = act('The great lamp is dark.\n\nANNA taps the glass of the great lamp.', {
      only: ['Anna'],
      more,
    });
    const [walk] = s.of('Anna', 'WALK');
    expect(apart(end(walk), [4, 0, 0])).toBeGreaterThan(0.5);
    expect(apart(end(walk), [4, 0, 0])).toBeLessThan(1.3);
    for (const l of s.of('Anna', 'LOOK'))
      if (l.target.type !== 'WHO') expect(apart(l.target.at, [4, 0, 0])).toBeLessThan(0.1);
  });

  it('works on a thing from where the hands reach it, round what stands before it', () => {
    const lever = [3, 0, 0.5] as Vec3;
    const s = act('ANNA stands in the yard.\n\nAnna shakes the lever.', {
      only: ['Anna'],
      at: { Anna: [0, 0, 0] },
      more: (y) => {
        y.box('Lever', lever, [0.1, 0.1, 1]);
        // one could stand no nearer than a metre on the side she comes from
        y.box('Chest', [2.4, 0, 0.3], [0.7, 0.9, 0.6]);
      },
    });
    const [walk] = s.of('Anna', 'WALK');
    expect(apart(end(walk), lever)).toBeGreaterThan(0.3);
    expect(apart(end(walk), lever)).toBeLessThan(0.75);
    expect(s.of('Anna', 'CLIP').map((c) => c.clip)).toContain('shake_lever');
  });

  it('takes the thing all the words of the script fit, not the nearest of its kind', () => {
    const lamps = (y: Yard) => {
      y.box('Ceiling Lamp', [0.6, 0, 1.2], [0.2, 0.2, 0.3]);
      y.box('Hand Lamp', [3, 0.4, 0.9], [0.2, 0.2, 0.3]);
    };
    const id = (s: Acted, name: string) => s.y.doc.listObjects().find((o) => o.name === name)!.id;
    const o = { only: ['Anna'], at: { Anna: [0, -0.6, 0] as Vec3 }, more: lamps };
    const s = act('ANNA stands in the yard.\n\nAnna picks up a hand lamp.', o);
    expect(s.of('Anna', 'HOLD').map((a) => a.thing)).toEqual([id(s, 'Hand Lamp')]);
    // with nothing said of it the nearest will do
    const near = act('ANNA stands in the yard.\n\nAnna picks up a lamp.', o);
    expect(near.of('Anna', 'HOLD').map((a) => a.thing)).toEqual([id(near, 'Ceiling Lamp')]);
  });

  it('misses what the script says is missed: it comes down on the ground', () => {
    const s = act(
      'ANNA and BEN stand in the yard. Anna holds a BALL.\n\nAnna throws the ball to Ben.\n\nBen misses it.',
    );
    expect(s.of('Ben', 'HOLD')).toEqual([]);
    expect(s.of('Anna', 'FLY')[0].at[2]).toBeCloseTo(0.1, 1);
  });

  it('has with them what they go about with, and nothing where it is no thing', () => {
    const s = act('ANNA walks to the gate with the BALL. BEN walks to the bench with a limp.');
    expect(s.of('Anna', 'HOLD')).toHaveLength(1);
    expect(s.of('Anna', 'WALK')).toHaveLength(1);
    expect(s.of('Ben', 'HOLD')).toEqual([]);
    expect(s.not).toEqual([]);
  });

  it('goes some steps through what is all about, and to no place that is not there', () => {
    const s = act('ANNA walks through the deep snow. BEN walks to the fountain.');
    expect(s.of('Anna', 'WALK')).toHaveLength(1);
    expect(s.not.map((n) => n.why)).toEqual([expect.stringContaining('the fountain')]);
  });

  it('holds from the start what somebody holds when the script first tells of it, without a gesture', () => {
    const s = act('ANNA and BEN stand in the yard. Ben holds a BALL.\n\nBEN\nMine.');
    expect(s.of('Ben', 'HOLD')[0].from).toBe(s.start);
    expect(s.of('Ben', 'CLIP').filter((c) => c.text.includes('holds'))).toEqual([]);
    // and does not look for it elsewhere
    expect(s.of('Ben', 'TURN').filter((t) => t.text.includes('holds'))).toEqual([]);
  });

  it('gives a thing to somebody, near enough for both hands', () => {
    const s = act('ANNA and BEN stand in the yard. Ben holds a BALL.\n\nBen gives Anna the ball.');
    const [his] = s.of('Ben', 'HOLD');
    const [hers] = s.of('Anna', 'HOLD');
    expect(his.let_go).toBeLessThanOrEqual(hers.from);
    expect(hers.from - his.let_go!).toBeLessThan(12);
    const places = s.y.doc.getFilm().scenes['1'].staging!.places;
    expect(apart(places[0].at, places[1].at)).toBeLessThan(1.6);
  });

  it('has the other one come for what somebody who sits gives', () => {
    const s = act(
      'ANNA sits on the bench and holds a BALL. BEN stands by the gate.\n\nAnna gives Ben the ball.',
    );
    const [walk] = s.of('Ben', 'WALK');
    const [hers] = s.of('Anna', 'HOLD');
    const [his] = s.of('Ben', 'HOLD');
    expect(apart(end(walk), [0, 3, 0])).toBeLessThan(1.2);
    expect(hers.let_go).toBeGreaterThanOrEqual(walk.to);
    expect(his.from).toBeGreaterThan(walk.to);
    expect(s.of('Anna', 'WALK')).toEqual([]);
  });

  it('puts a thing on the ground where they are, wherever what is called so has its middle', () => {
    const s = act('ANNA stands by the gate. Anna holds a BALL.\n\nAnna puts the ball on the ground.', {
      only: ['Anna'],
      more: (y) => y.box('Meadow Ground', [-20, -20, -0.1], [3, 3, 0.2]),
    });
    const [puts] = s.of('Anna', 'FLY');
    const stands = s.y.doc.getFilm().scenes['1'].staging!.places[0].at;
    expect(apart(puts.at, stands)).toBeLessThan(1.2);
    expect(s.of('Anna', 'WALK')).toEqual([]);
  });

  it('puts a thing down where the script says, turned to it', () => {
    const s = act('ANNA stands by the gate. Anna holds a BALL.\n\nAnna puts the ball on the bench.', {
      only: ['Anna'],
    });
    const [puts] = s.of('Anna', 'FLY');
    expect(puts.arc).toBe(false);
    expect(Math.abs(puts.at[0])).toBeLessThan(1);
    expect(Math.abs(puts.at[1] - 3)).toBeLessThan(0.25);
    // on its top: the middle of the ball half its height over it
    expect(puts.at[2]).toBeCloseTo(0.45 + 0.12, 2);
    expect(s.of('Anna', 'HOLD')[0].let_go).toBe(puts.from);
  });

  it('has who stops stand still, which needs no movement', () => {
    const s = act('ANNA walks to the gate. She stops and looks up at the sky.', { only: ['Anna'] });
    expect(s.not).toEqual([]);
    const [walk] = s.of('Anna', 'WALK');
    const up = s.of('Anna', 'LOOK').find((a) => a.target.type === 'POINT' && a.target.at[2] > 3)!;
    expect(up.from).toBeGreaterThanOrEqual(walk.to - 12);
  });

  it('says what no movement of the library is', () => {
    const s = act('ANNA stands by the bench.\n\nAnna juggles.', { only: ['Anna'] });
    expect(s.not.map((n) => n.why)).toEqual([expect.stringContaining('juggle')]);
  });
});

describe('the time things take', () => {
  it('has shots last until people are done, and nobody late', () => {
    const s = act(
      'ANNA and BEN stand in the yard. A BALL lies on the ground.\n\nAnna picks up the ball and throws it to Ben.\n\nBen laughs.',
    );
    expect(s.late).toEqual([]);
    const throwing = s.of('Anna', 'CLIP').find((c) => c.clip === 'throw')!;
    const laughs = s.of('Ben', 'CLIP').find((c) => c.clip === 'laugh')!;
    // the cut to the laugh is after the throw
    expect(laughs.from).toBeGreaterThanOrEqual(s.of('Anna', 'FLY')[0].to);
    const shot = getShots(s.y.doc).find(
      (x) => throwing.from >= x.frame_start && throwing.from <= x.frame_end,
    )!;
    expect(shot.frame_end).toBeGreaterThanOrEqual(throwing.to - 12);
  });

  it('tells what comes late when a shot is too short for what is before', () => {
    const y = yardFilm(
      'EXT. YARD - DAY\n\nANNA stands in the yard.\n\nAnna walks to the gate.\n\nAnna walks to the bench.\n',
    );
    y.box('Bench', BENCH, [2, 0.5, 0.45]);
    y.mark('Gate', [12, 12, 0]);
    y.mark('Middle', [-12, -12, 0]);
    y.actor('Anna');
    y.ok('film.stage', { scene: '1', places: [{ who: 'ANNA', at: [-12, -12, 0] }] });
    y.ok('film.shots_from_script', { scene: '1', cameras: 'NONE' });
    const [scene] = filmBreakdown(y.doc).scenes;
    // a 34 m way in a shot of a second
    const shots = getShots(y.doc);
    const fits = performScene(y.doc, scene, { replace: true, apply: false })!;
    expect(fits.acts.some((a) => a.type === 'WALK' && a.length > 5)).toBe(true);
    for (const l of fits.late) {
      expect(shots.map((s) => s.id)).toContain(l.shot);
      expect(l.seconds).toBeGreaterThanOrEqual(1);
    }
  });

  it('leaves the acts in the order of time, inside the scene', () => {
    const s = act(
      'ANNA and BEN stand in the yard.\n\nANNA\nLook!\n\nBen looks at the tower.\n\nAnna walks to the bench and sits down.',
    );
    expect(s.acts.map((a) => a.from)).toEqual([...s.acts.map((a) => a.from)].sort((a, b) => a - b));
    for (const a of s.acts) {
      expect(a.from).toBeGreaterThanOrEqual(s.start);
      expect(a.to).toBeGreaterThanOrEqual(a.from);
    }
    // nobody does two things with the whole body at once
    for (const who of ['Anna', 'Ben']) {
      const body = s.acts.filter(
        (a) => a.who === who.toUpperCase() && ['WALK', 'STANCE', 'TURN'].includes(a.type),
      );
      body.slice(1).forEach((a, i) => expect(a.from).toBeGreaterThanOrEqual(body[i].to - 1));
    }
  });
});
