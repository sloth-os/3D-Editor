import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import type { ObjectData } from '../src/doc/types';
import { FrameState } from '../src/eval/frame-state';
import { parseBriefBlocking, stageBrief, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import { eyelinesKept } from '../src/desk/brief/eyes';
import { hostShots } from '../src/desk/brief/stage';
import { DeskScene } from '../src/desk/layout';
import { DESK_PROPS } from '../src/desk/props';

/*
 * A look a host's shot's words aim at another of its cast that its blocking leaves ahead (eyes.ts): looking at that one
 * instead (the hiking film's round 45, C3·S3: "eyeline off-screen left to Sammy", blocked looking ahead, the face then
 * opened to the lens, "Rosie never turns back to Sammy; eyeline goes to the lens").
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);
const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
/** Shot A: 3 s, Mira and Pip; shot B: 2.5 s, Mira alone. */
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';
const WORDS = 'She turns to frame left, eyeline off-screen left to Pip.';

const turning: BriefBlockingInput = {
  shots: {
    [SHOT_A]: {
      [MIRA]: { x: -1, z: 0, facingDeg: 90, beats: [{ atSec: 1, lookAt: null }] },
      [PIP]: { x: 1, z: 0, facingDeg: 270 },
    },
    [SHOT_B]: {
      [MIRA]: {
        x: -1,
        z: 0,
        facingDeg: 90,
        beats: [
          { atSec: 0, lookAt: null },
          { atSec: 1, pose: 'stand' },
          { atSec: 1.5, facingDeg: 270, lookAt: null },
        ],
      },
    },
  },
};

describe('a look its words aim at another of the cast', () => {
  it('looks at that one where its blocking looks ahead, or from the first moment where it looks nowhere', () => {
    const brief = openScene();
    brief.shots[1]!.action = WORDS;
    const b = eyelinesKept(parseBriefBlocking(turning, brief), brief);
    expect(b.shots[SHOT_B]![MIRA]!.beats).toEqual([
      { atSec: 0, lookAt: PIP },
      { atSec: 1, pose: 'stand' },
      { atSec: 1.5, facingDeg: 270, lookAt: PIP },
    ]);
    // a shot whose words aim no eyes: as blocked
    expect(b.shots[SHOT_A]![MIRA]!.beats).toEqual([{ atSec: 1, lookAt: null }]);
    // one that looks nowhere: at Pip from the first moment
    const none = eyelinesKept(
      parseBriefBlocking(
        {
          shots: {
            [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 1, pose: 'stand' }] } },
          },
        },
        brief,
      ),
      brief,
    );
    expect(none.shots[SHOT_B]![MIRA]!.beats).toEqual([
      { atSec: 0, lookAt: PIP },
      { atSec: 1, pose: 'stand' },
    ]);
    // one that looks at something of its own already, as blocked
    const looking = parseBriefBlocking(
      { shots: { [SHOT_B]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 1, lookAt: PIP }] } } } },
      brief,
    );
    expect(eyelinesKept(looking, brief)).toBe(looking);
  });

  it('is staged looking at that one where it was last seen, though the shot does not cast it', () => {
    const tracks = (action: string) => {
      const brief = openScene();
      brief.shots[1]!.action = action;
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, { blocking: turning });
      const b = hostShots(doc, brief.id).get(SHOT_B)!;
      const actor = (cid: string) =>
        doc
          .listObjects()
          .find(
            (o) =>
              o.custom_props?.[DESK_PROPS.characterId] === cid &&
              o.custom_props?.[DESK_PROPS.role] === 'actor',
          )!.id;
      const pip = actor(PIP);
      const head = new FrameState(doc, b.frame_end - 1).get<ObjectData>('object', actor(MIRA))!.pose.bones
        .head!;
      // the influence of her head's looks at Pip (a look point of his, or his own head)
      return (head.constraints ?? [])
        .filter((c) => c.type === 'DAMPED_TRACK' && c.target)
        .filter((c) => {
          const of = String(doc.getObject(c.target!)?.custom_props?.desk_look_of ?? c.target);
          return of === pip || of.startsWith(`${pip}@`) || of.includes(`~${pip}`) || of.includes(pip);
        })
        .reduce((n, c) => n + (c.influence ?? 0), 0);
    };
    expect(tracks(WORDS)).toBeGreaterThan(0.9);
    expect(tracks('She turns to frame left.')).toBeLessThan(0.1);
  });

  it('looks off the side of the frame its words give, at one the shot does not cast last seen on the other side', () => {
    // the hiking film's round 48, C1·S6: Rosie, "eyes off frame right after Sammy", looking at where Sammy's walk ended,
    // on her left in her shot's frame: "Rosie turns the wrong way in S6"
    const across = (action: string) => {
      const brief = openScene();
      brief.shots[1]!.action = action;
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, { blocking: turning });
      const b = hostShots(doc, brief.id).get(SHOT_B)!;
      const mira = doc
        .listObjects()
        .find(
          (o) =>
            o.custom_props?.[DESK_PROPS.characterId] === MIRA &&
            o.custom_props?.[DESK_PROPS.role] === 'actor',
        )!.id;
      const f = b.frame_end - 1;
      const fs = new FrameState(doc, f);
      // where her head's strongest look points across her shot's frame from her head (its camera's right)
      const look = (fs.get<ObjectData>('object', mira)!.pose.bones.head!.constraints ?? [])
        .filter((c) => c.type === 'DAMPED_TRACK' && c.target)
        .reduce(
          (a, c) => ((c.influence ?? 0) > (a?.influence ?? 0) ? c : a),
          null as null | { target?: string | null; influence?: number },
        );
      const t = fs.world(look!.target!)!;
      const head = fs.boneMatrix(mira, 'head')!.matrix;
      const right = new DeskScene(doc).camera(b.camera!, f)!.right;
      return (t[12]! - head[12]!) * right[0] + (t[13]! - head[13]!) * right[1];
    };
    expect(across('She turns to frame left, eyes off frame right after Pip.')).toBeGreaterThan(0.05);
    expect(across('She turns to frame left, eyes off frame left after Pip.')).toBeLessThan(-0.05);
  });
});
