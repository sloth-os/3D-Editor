import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc, fcurveKey } from '../src/doc/scene-doc';
import { evaluateFCurve } from '../src/anim/fcurve';
import { parseBriefBlocking, stageBrief, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import {
  OPEN_ASKED_DEG,
  OPEN_DEG,
  THREE_QUARTER_DEG,
  acrossTheSet,
  headingTo,
  openPairs,
  openedHeading,
  seatedOverShoulder,
  threeQuarterBeats,
} from '../src/desk/brief/open';
import { hostShots } from '../src/desk/brief/stage';
import { OPEN_LOOK_DEG, OPENED_FACE_DEG } from '../src/desk/brief/beats';
import { handWorld } from '../src/desk/brief/reach';
import { DeskScene } from '../src/desk/layout';
import { DESK_PROPS } from '../src/desk/props';

/*
 * A host's two who face each other open to the audience (open.ts): the stage's cheat, so a two-shot from the
 * audience's side reads both faces, not two profiles nose to nose (the hiking film's round 22).
 */

const FIXTURES = new URL('./fixtures/desk-embed/', import.meta.url);
const openScene = (): SceneBrief =>
  structuredClone(JSON.parse(readFileSync(new URL('open.json', FIXTURES), 'utf8')).scene);
const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
/** Shot A: 3 s, Mira and Pip (a wide); shot B: 2.5 s, Mira alone. */
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';

/** The headings openPairs gives shot A's marks of `input`, by cast id. */
const opened = (input: BriefBlockingInput, brief = openScene()) => {
  const b = openPairs(parseBriefBlocking(input, brief), brief);
  return Object.fromEntries(Object.entries(b.shots[SHOT_A] ?? {}).map(([id, m]) => [id, m.facingDeg]));
};

describe("a host's two who face each other", () => {
  it('turn toward the audience no further than it, by their side', () => {
    expect(openedHeading(90)).toBe(90 - OPEN_DEG);
    expect(openedHeading(270)).toBe(270 + OPEN_DEG);
    expect(openedHeading(-90)).toBe(270 + OPEN_DEG);
    expect(openedHeading(10)).toBe(0);
    expect(openedHeading(350)).toBe(0);
    expect(openedHeading(0)).toBe(0);
    expect(openedHeading(180)).toBe(180);
    expect(headingTo(0, 0, 1, 0)).toBeCloseTo(90, 9);
    expect(headingTo(0, 0, 0, 1)).toBeCloseTo(0, 9);
    expect(acrossTheSet(0, 0, 2, 0.5)).toBe(true);
    expect(acrossTheSet(0, 0, 0.5, 2)).toBe(false);
  });

  it('open in a two-shot; not when one walks, sits, stands behind the other, or the shot is over a shoulder', () => {
    // face to face across the set: both opened
    expect(
      opened({
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
        },
      }),
    ).toEqual({ [MIRA]: 90 - OPEN_DEG, [PIP]: 270 + OPEN_DEG });
    // nearly face to face (20° off): opened from where they face
    expect(
      opened({
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 110 }, [PIP]: { x: 1, z: 0, facingDeg: 250 } },
        },
      }),
    ).toEqual({ [MIRA]: 110 - OPEN_DEG, [PIP]: 250 + OPEN_DEG });
    // one walking, one seated, one facing away: left as they are
    for (const pip of [
      { x: 1, z: 0, facingDeg: 270, pose: 'walk' as const, toX: 2, toZ: 0 },
      { x: 1, z: 0, facingDeg: 270, pose: 'sit' as const },
      { x: 1, z: 0, facingDeg: 90 },
    ])
      expect(
        opened({ shots: { [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: pip } } })[PIP],
      ).toBe(pip.facingDeg);
    // one behind the other as the audience sees them: left as they are
    expect(
      opened({
        shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 1, facingDeg: 180 }, [PIP]: { x: 0, z: -1, facingDeg: 0 } } },
      }),
    ).toEqual({ [MIRA]: 180, [PIP]: 0 });
    // an over-the-shoulder: left as they are
    const ots = openScene();
    Object.assign(ots.shots[0]!, { framing: 'over_shoulder' });
    expect(
      opened(
        {
          shots: {
            [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
          },
        },
        ots,
      ),
    ).toEqual({ [MIRA]: 90, [PIP]: 270 });
  });

  it("open further where their shot's words open the faces to the camera", () => {
    // the hiking film's round 30, C3·S8: "his face three-quarter OPEN TO CAMERA", opened 25°: "two profiles"
    const pair = {
      shots: {
        [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: 1, z: 0, facingDeg: 270 } },
      },
    };
    const asked = openScene();
    asked.shots[0]!.description = 'Two-shot, Mira frame left, her face three-quarter OPEN TO CAMERA.';
    expect(OPEN_ASKED_DEG).toBeGreaterThan(OPEN_DEG);
    expect(opened(pair, asked)).toEqual({ [MIRA]: 90 - OPEN_ASKED_DEG, [PIP]: 270 + OPEN_ASKED_DEG });
    // a side of the lens is not the lens
    const side = openScene();
    side.shots[0]!.description = 'Two-shot, Mira three-quarters toward lens-LEFT.';
    expect(opened(pair, side)).toEqual({ [MIRA]: 90 - OPEN_DEG, [PIP]: 270 + OPEN_DEG });
    // one who turns to the other by a beat turns as far
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, asked, {
      blocking: {
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -1, z: 0, facingDeg: 90 },
            [PIP]: { x: 1, z: 0, facingDeg: 0, beats: [{ atSec: 1, faceTo: MIRA }] },
          },
        },
      },
    });
    const a = hostShots(doc, asked.id).get(SHOT_A)!;
    const pip = doc
      .listObjects()
      .find(
        (o) =>
          o.custom_props?.[DESK_PROPS.characterId] === PIP && o.custom_props?.[DESK_PROPS.role] === 'actor',
      )!;
    const fc = doc.getFCurve(
      fcurveKey({ target_type: 'object', target_id: pip.id, path: 'rotation_euler', index: 2 }),
    )!;
    const deg = ((((evaluateFCurve(fc, a.frame_end)! * 180) / Math.PI) % 360) + 360) % 360;
    expect(deg).toBeCloseTo(270 + OPEN_ASKED_DEG, 0);
  });

  it('are staged opened, and one who turns to the other by a beat turns opened', () => {
    const brief = openScene();
    // Pip a child, a person (the fixture's Pip is a dog)
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        shots: {
          [SHOT_A]: {
            // Pip faces the audience, then turns to Mira at 1 s
            [MIRA]: { x: -1, z: 0, facingDeg: 90 },
            [PIP]: { x: 1, z: 0, facingDeg: 0, beats: [{ atSec: 1, faceTo: MIRA }] },
          },
        },
      },
    });
    const a = hostShots(doc, brief.id).get(SHOT_A)!;
    const actor = (cid: string) =>
      doc
        .listObjects()
        .find(
          (o) =>
            o.custom_props?.[DESK_PROPS.characterId] === cid && o.custom_props?.[DESK_PROPS.role] === 'actor',
        )!;
    const heading = (id: string, frame: number) => {
      const fc = doc.getFCurve(
        fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 }),
      );
      const yaw = (fc ? evaluateFCurve(fc, frame) : undefined) ?? doc.getObject(id)!.rotation_euler[2];
      return ((((yaw * 180) / Math.PI) % 360) + 360) % 360;
    };
    // Mira faces Pip at the start (Pip faces the audience): not a pair, as she is
    expect(heading(actor(MIRA).id, a.frame_start)).toBeCloseTo(90, 0);
    // Pip, turned to her: 25° short of her, toward the audience
    expect(heading(actor(PIP).id, a.frame_end)).toBeCloseTo(270 + OPEN_DEG, 0);
  });

  it('look at each other opened too: their faces three-quarters to the audience, not back to profiles', () => {
    // round 24, C3·S8: the bodies opened, the heads on each other: "both figures are near-profile facing each other"
    const faces = (pip: Record<string, unknown>) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, {
        blocking: {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.5, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: { x: 0.5, z: 0, facingDeg: 270, beats: [{ atSec: 0, lookAt: MIRA }], ...pip },
            },
          },
        },
      });
      const a = hostShots(doc, brief.id).get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const id = (cid: string) =>
        doc
          .listObjects()
          .find(
            (o) =>
              o.custom_props?.[DESK_PROPS.characterId] === cid &&
              o.custom_props?.[DESK_PROPS.role] === 'actor',
          )!.id;
      // degrees each face turns from the line between them toward the audience (the editor's −Y)
      const toward = (cid: string) => {
        const f = scene.subject(id(cid), a.frame_end - 2)!.face!;
        return (Math.atan2(-f[1], Math.abs(f[0])) * 180) / Math.PI;
      };
      return { mira: toward(MIRA), pip: toward(PIP) };
    };
    const opened = faces({});
    expect(Math.abs(opened.mira - OPEN_LOOK_DEG)).toBeLessThan(6);
    expect(Math.abs(opened.pip - OPEN_LOOK_DEG)).toBeLessThan(6);
    // Pip walking toward her: no pair opens, and their looks stay on each other
    const plain = faces({ pose: 'walk', toX: 0.2, toZ: 0 });
    expect(Math.abs(plain.mira)).toBeLessThan(8);
  });

  it("open their faces further toward the lens where their shot's words open them to the camera", () => {
    // rounds 32 and 33, C3·S8: opened 40°, the faces 45° to 50° off a lens square to the pair, "both heads are in
    // profile (eye bands pointing at each other), not three-quarter open to camera"
    const offLens = (description: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[0]!, { framing: 'medium', move: null, lensMm: 50, layout: [], description });
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, {
        blocking: {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -0.5, z: 0, facingDeg: 90, beats: [{ atSec: 0, lookAt: PIP }] },
              [PIP]: { x: 0.5, z: 0, facingDeg: 270, beats: [{ atSec: 0, lookAt: MIRA }] },
            },
          },
        },
      });
      const a = hostShots(doc, brief.id).get(SHOT_A)!;
      const scene = new DeskScene(doc);
      const f = a.frame_end - 2;
      const cam = scene.camera(a.camera!, f)!;
      // degrees off the lens each body and face is
      const off = (cid: string, face: boolean) => {
        const id = doc
          .listObjects()
          .find(
            (o) =>
              o.custom_props?.[DESK_PROPS.characterId] === cid &&
              o.custom_props?.[DESK_PROPS.role] === 'actor',
          )!.id;
        const sub = scene.subject(id, f)!;
        const d = face ? sub.face! : sub.facing;
        const to = [cam.position[0] - sub.eyes[0], cam.position[1] - sub.eyes[1]];
        const cos = (d[0] * to[0]! + d[1] * to[1]!) / Math.hypot(d[0], d[1]) / Math.hypot(to[0]!, to[1]!);
        return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
      };
      return { faces: [off(MIRA, true), off(PIP, true)], bodies: [off(MIRA, false), off(PIP, false)] };
    };
    const asked = offLens('Two-shot of the pair, both faces three-quarter OPEN TO CAMERA.');
    for (const x of asked.faces) expect(Math.abs(x - OPENED_FACE_DEG)).toBeLessThan(5);
    // the bodies where the opening turned them, on their sides for the plan
    for (const x of asked.bodies) expect(x).toBeGreaterThan(35);
    // words that do not ask keep the faces where the pair's opening turned them
    const plain = offLens('Two-shot of the pair.');
    for (const x of plain.faces) expect(x).toBeGreaterThan(OPENED_FACE_DEG + 5);
  });
});

describe('a turn its words make three-quarters toward a side of the frame', () => {
  // the hiking film's round 35: C2·S6's pair, hands joined, turned to profiles up the trail ("the pair are still
  // square to each other"); C3·S3's Rosie, turned round to Sammy behind her 67° off the lens ("she ends facing out of
  // the scene")
  const TURN = 'On the last second both rotate three-quarters to face up-trail frame right, and hold.';
  const turning: BriefBlockingInput = {
    shots: {
      [SHOT_A]: {
        [MIRA]: { x: -0.5, z: 0, facingDeg: 90, beats: [{ atSec: 2, facingDeg: 90 }] },
        [PIP]: { x: 0.5, z: 0, facingDeg: 270, beats: [{ atSec: 2, facingDeg: 80, lookAt: MIRA }] },
      },
    },
  };
  const turned = (action: string, input = turning) => {
    const brief = openScene();
    brief.shots[0]!.action = action;
    const b = threeQuarterBeats(parseBriefBlocking(input, brief), brief);
    return Object.fromEntries(
      Object.entries(b.shots[SHOT_A]!).map(([id, m]) => [id, m.beats.at(-1)!.facingDeg]),
    );
  };

  it('opens its beat from a profile to that side toward the audience, half way round', () => {
    expect(turned(TURN)).toEqual({ [MIRA]: 90 - THREE_QUARTER_DEG, [PIP]: 80 - THREE_QUARTER_DEG });
    // to the other side, or not near a profile to it, as blocked
    expect(turned(TURN.replace('frame right', 'frame left'))).toEqual({ [MIRA]: 90, [PIP]: 80 });
    expect(
      turned(TURN, {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -0.5, z: 0, facingDeg: 90, beats: [{ atSec: 2, facingDeg: 20 }] } },
        },
      }),
    ).toEqual({ [MIRA]: 20 });
    // words that turn nobody three-quarters leave the blocking as it is
    const brief = openScene();
    const plain = parseBriefBlocking(turning, brief);
    expect(threeQuarterBeats(plain, brief)).toBe(plain);
  });

  it('gives the turn to one its blocking turns nowhere: at its last beat, or as its walk arrives', () => {
    // the hiking film's round 39, C3·S3: "She then pivots her whole body to three-quarter facing frame LEFT", blocked
    // with no turn, "the pivot to three-quarter frame left never happens"
    const PIVOT = 'Mira takes one step, then pivots her whole body to three-quarter facing frame LEFT.';
    const after = (input: BriefBlockingInput, action = PIVOT) => {
      const brief = openScene();
      brief.shots[0]!.action = action;
      return threeQuarterBeats(parseBriefBlocking(input, brief), brief).shots[SHOT_A]![MIRA]!;
    };
    const left = 270 + THREE_QUARTER_DEG;
    // standing: at its last beat, its pose and look kept
    const still = after({
      shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 1.5, pose: 'stand' }] } } },
    });
    expect(still.beats).toEqual([{ atSec: 1.5, pose: 'stand', facingDeg: left }]);
    // walking: as it arrives, after a beat before that
    const walk = {
      x: 0,
      z: 0,
      facingDeg: 90,
      pose: 'walk' as const,
      toX: 0.4,
      toZ: 0,
      arriveSec: 1.2,
      beats: [{ atSec: 0.5, pose: 'walk' as const }],
    };
    const walking = after({ shots: { [SHOT_A]: { [MIRA]: walk } } });
    expect(walking.beats).toEqual([
      { atSec: 0.5, pose: 'walk' },
      { atSec: 1.2, facingDeg: left },
    ]);
    // one a look turns already (round 35's C3·S3, a look back at Pip behind her) as blocked: its camera turns it on
    const looking = { ...walk, beats: [{ atSec: 1.5, pose: 'stand' as const, lookAt: PIP }] };
    expect(after({ shots: { [SHOT_A]: { [MIRA]: looking } } }).beats).toEqual(looking.beats);
    // no later than its room before the shot's end (3 s); none when its walk already faces so, or its words turn none
    const late = after({
      shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 90, beats: [{ atSec: 2.9, pose: 'stand' }] } } },
    });
    expect(late.beats.map((x) => x.atSec)).toEqual([2.6, 2.9]);
    expect(late.beats[0]!.facingDeg).toBe(left);
    const facing: BriefBlockingInput = {
      shots: { [SHOT_A]: { [MIRA]: { x: 0, z: 0, facingDeg: 300, beats: [{ atSec: 1, pose: 'stand' }] } } },
    };
    expect(after(facing).beats).toEqual([{ atSec: 1, pose: 'stand' }]);
    expect(after(facing, 'Mira takes one step.').beats).toEqual([{ atSec: 1, pose: 'stand' }]);
  });

  it('turns one turned round to another behind to a three-quarter through its camera', () => {
    const offLens = (action: string) => {
      const brief = openScene();
      Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
      Object.assign(brief.shots[1]!, { framing: 'full', move: null, layout: [], action });
      const doc = SceneDoc.create({ empty: true });
      stageBrief(doc, brief, {
        blocking: {
          shots: {
            [SHOT_A]: {
              [MIRA]: { x: -1, z: 0, facingDeg: 90 },
              [PIP]: { x: -2.5, z: -1.5, facingDeg: 90 },
            },
            // alone, walks right, and on arriving looks back at Pip behind her, out of the shot: she turns round
            // to where he was last seen, opened (round 35's C3·S3: Rosie on the far bank, Sammy at the bridge's
            // other end)
            [SHOT_B]: {
              [MIRA]: {
                x: -1,
                z: 0,
                facingDeg: 90,
                pose: 'walk',
                toX: 0.5,
                toZ: 0,
                arriveSec: 1.2,
                beats: [{ atSec: 1.5, pose: 'stand', lookAt: PIP }],
              },
            },
          },
        },
      });
      const a = hostShots(doc, brief.id).get(SHOT_B)!;
      const scene = new DeskScene(doc);
      const f = a.frame_end - 1;
      const cam = scene.camera(a.camera!, f)!;
      const id = doc
        .listObjects()
        .find(
          (o) =>
            o.custom_props?.[DESK_PROPS.characterId] === MIRA &&
            o.custom_props?.[DESK_PROPS.role] === 'actor',
        )!.id;
      const sub = scene.subject(id, f)!;
      const to = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
      const n = Math.hypot(to[0]!, to[1]!);
      const cos = (sub.facing[0] * to[0]! + sub.facing[1] * to[1]!) / n;
      // degrees off the lens, and toward the frame's left (the camera's right is (−to.y, to.x)); the face's too
      const face = sub.face ?? sub.facing;
      const faceCos = (face[0] * to[0]! + face[1] * to[1]!) / n / Math.hypot(face[0], face[1]);
      return {
        off: (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI,
        left: sub.facing[0] * to[1]! - sub.facing[1] * to[0]! > 0,
        face: (Math.acos(Math.min(1, Math.max(-1, faceCos))) * 180) / Math.PI,
      };
    };
    const asked = offLens(
      'Mira walks right, then rotates her whole body to three-quarter facing frame LEFT to Pip.',
    );
    expect(Math.abs(asked.off - THREE_QUARTER_DEG)).toBeLessThan(5);
    expect(asked.left).toBe(true);
    // her face, which the words open to the camera, opened with her body however far round Pip is (round 36's
    // C3·S3: Rosie's look back at Sammy 128° off the lens, her body turned 45° off it, "still facing frame right ...
    // her back three-quarter to the lens")
    const open = offLens(
      'Mira walks right, then rotates her whole body to three-quarter facing frame LEFT to Pip, face open to camera.',
    );
    expect(open.face).toBeLessThan(50);
    // words that open no face leave it on Pip, back over her shoulder
    expect(asked.face).toBeGreaterThan(90);
    // words that turn her no way three-quarters leave her where the opening turned her, near a profile
    const plain = offLens('Mira walks right, then looks back at Pip.');
    expect(plain.off).toBeGreaterThan(55);
    expect(plain.left).toBe(true);
  });
});

describe('a turn its words make three-quarters that ends square to its camera, or on its other side', () => {
  // the hiking film's round 45, C2·S6: "both rotate three-quarters to face up-trail frame RIGHT", opened toward a lens
  // square to the set, by a camera off to the other side ended 18° off it toward frame left: "The turn up-trail ends
  // front-on to the lens"
  const WORDS = 'On the last second they rotate three-quarters to face up-trail frame RIGHT.';
  /** Shot B (full, unplanned) staged with `marks`; how far off its lens (degrees) and on which side each ends. */
  const staged = (marks: NonNullable<BriefBlockingInput['shots']>[string], cast: string[]) => {
    const brief = openScene();
    Object.assign(brief.cast[1]!, { kind: 'child', heightM: 1.2, description: 'A boy of 7.' });
    Object.assign(brief.shots[1]!, { framing: 'full', move: null, layout: [], action: WORDS, castIds: cast });
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, brief, {
      blocking: {
        shots: {
          [SHOT_A]: { [MIRA]: { x: -1, z: 0, facingDeg: 90 }, [PIP]: { x: -2.5, z: -1.5, facingDeg: 90 } },
          [SHOT_B]: marks,
        },
      },
    });
    const b = hostShots(doc, brief.id).get(SHOT_B)!;
    const scene = new DeskScene(doc);
    const f = b.frame_end - 1;
    const cam = scene.camera(b.camera!, f)!;
    const actor = (cid: string) =>
      doc
        .listObjects()
        .find(
          (o) =>
            o.custom_props?.[DESK_PROPS.characterId] === cid && o.custom_props?.[DESK_PROPS.role] === 'actor',
        )!.id;
    const of = (cid: string) => {
      const sub = scene.subject(actor(cid), f)!;
      const to = [cam.position[0] - sub.feet[0], cam.position[1] - sub.feet[1]];
      const n = Math.hypot(to[0]!, to[1]!);
      const cos = (sub.facing[0] * to[0]! + sub.facing[1] * to[1]!) / n;
      return {
        off: (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI,
        // toward the frame's right (the camera's right is (−to.y, to.x)), and rideo's heading of the lens from it
        right: sub.facing[0] * to[1]! - sub.facing[1] * to[0]! < 0,
        lens: (Math.atan2(to[0]!, -to[1]!) * 180) / Math.PI,
      };
    };
    return { doc, b, of, actor };
  };
  const turnTo = (deg: number) => ({
    x: -1,
    z: 0,
    facingDeg: 270,
    beats: [{ atSec: 1.5, pose: 'stand' as const, facingDeg: ((deg % 360) + 360) % 360 }],
  });

  it('turns one ending square to the lens or on its other side three-quarters to the side its words ask', () => {
    const lens = staged({ [MIRA]: turnTo(90) }, [MIRA]).of(MIRA).lens;
    // 30° off the lens on its side faces the camera as the plan reads it (round 62's C2·S6: Sammy left 26° off it,
    // "Sammy ends facing the lens, not up-trail")
    for (const by of [0, -20, 20, 30]) {
      const end = staged({ [MIRA]: turnTo(lens + by) }, [MIRA]).of(MIRA);
      expect(Math.abs(end.off - THREE_QUARTER_DEG), `${by}`).toBeLessThan(5);
      expect(end.right, `${by}`).toBe(true);
    }
    // a three-quarter on its side already is left so
    const kept = staged({ [MIRA]: turnTo(lens + 40) }, [MIRA]).of(MIRA);
    expect(kept.right).toBe(true);
    expect(Math.abs(kept.off - 40)).toBeLessThan(5);
  });

  it('turns a pair holding hands so, the hands still joined', () => {
    // C2·S6: Sammy and Rosie risen holding hands, turned up the trail on the last second
    const pair = (deg: number) => ({
      [MIRA]: {
        x: -1,
        z: 0,
        facingDeg: 90,
        pose: 'offer_hand' as const,
        beats: [{ atSec: 1.5, pose: 'stand' as const, facingDeg: ((deg % 360) + 360) % 360 }],
      },
      [PIP]: {
        x: -0.45,
        z: 0,
        facingDeg: 270,
        pose: 'reach' as const,
        beats: [{ atSec: 1.5, pose: 'stand' as const, facingDeg: ((deg % 360) + 360) % 360 }],
      },
    });
    const first = staged(pair(90), [MIRA, PIP]);
    const lens = first.of(MIRA).lens;
    const { doc, b, of, actor } = staged(pair(lens), [MIRA, PIP]);
    for (const cid of [MIRA, PIP]) {
      expect(Math.abs(of(cid).off - THREE_QUARTER_DEG), cid).toBeLessThan(8);
      expect(of(cid).right, cid).toBe(true);
    }
    // the offered hand and the one it holds, together at the cut
    const hands = (cid: string) =>
      (['L', 'R'] as const)
        .map((side) => handWorld(doc, actor(cid), side, b.frame_end - 1))
        .filter((h): h is NonNullable<typeof h> => !!h);
    const gap = Math.min(
      ...hands(MIRA).flatMap((h) => hands(PIP).map((k) => Math.hypot(h[0] - k[0], h[1] - k[1], h[2] - k[2]))),
    );
    expect(gap).toBeLessThan(0.1);
  });
});

describe('the one an over-the-shoulder looks at, who sits there', () => {
  // the hiking film's round 37, C2·S4: Sammy, blocked facing Rosie and sitting down at 1.65 s, left square to the lens
  // (the turn through the solved camera turns no one seated), "Sammy faces the lens; spine not against the bark"
  const shoulder = (facing: 'left' | 'right', framing = 'over_shoulder') => {
    const brief = openScene();
    Object.assign(brief.shots[0]!, {
      framing,
      layout: [
        { castId: PIP, side: 'left', facing: 'away' },
        { castId: MIRA, side: 'right', facing },
      ],
    });
    return brief;
  };
  // Pip's shoulder toward the audience, Mira up the set facing him: the lens behind Pip looks up the set (its frame's
  // right, +x)
  type Mark = NonNullable<BriefBlockingInput['shots']>[string][string];
  const sitting = (mira: Partial<Mark> = {}): BriefBlockingInput => ({
    shots: {
      [SHOT_A]: {
        [PIP]: { x: 0, z: 2, facingDeg: 180 },
        [MIRA]: { x: 0, z: 0, facingDeg: 10, beats: [{ atSec: 1, pose: 'sit', lookAt: PIP }], ...mira },
      },
    },
  });
  const heading = (input: BriefBlockingInput, brief = shoulder('left')) =>
    seatedOverShoulder(parseBriefBlocking(input, brief), brief).shots[SHOT_A]![MIRA]!.facingDeg;

  it('turns three-quarters off the line to the near one, toward its planned side, before its seat is found', () => {
    expect(heading(sitting())).toBeCloseTo(360 - THREE_QUARTER_DEG, 6);
    expect(heading(sitting(), shoulder('right'))).toBeCloseTo(THREE_QUARTER_DEG, 6);
    // seated from the start too
    expect(heading(sitting({ pose: 'sit', beats: [] }))).toBeCloseTo(360 - THREE_QUARTER_DEG, 6);
  });

  it('leaves one standing (turned through its camera), walking, turned by a beat, or facing off the near one', () => {
    expect(heading(sitting({ beats: [{ atSec: 1, pose: 'talk' }] }))).toBe(10);
    expect(heading(sitting({ toX: 1, toZ: 0 }))).toBe(10);
    expect(heading(sitting({ beats: [{ atSec: 1, pose: 'sit', facingDeg: 30 }] }))).toBe(10);
    expect(heading(sitting({ facingDeg: 60 }))).toBe(60);
    // nor in a shot not over a shoulder
    const brief = shoulder('left', 'medium');
    const plain = parseBriefBlocking(sitting(), brief);
    expect(seatedOverShoulder(plain, brief)).toBe(plain);
  });
});
