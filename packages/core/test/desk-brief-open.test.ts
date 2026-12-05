import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SceneDoc, fcurveKey } from '../src/doc/scene-doc';
import { evaluateFCurve } from '../src/anim/fcurve';
import { parseBriefBlocking, stageBrief, type BriefBlockingInput, type SceneBrief } from '../src/desk/brief';
import {
  OPEN_ASKED_DEG,
  OPEN_DEG,
  acrossTheSet,
  headingTo,
  openPairs,
  openedHeading,
} from '../src/desk/brief/open';
import { hostShots } from '../src/desk/brief/stage';
import { OPEN_LOOK_DEG, OPENED_FACE_DEG } from '../src/desk/brief/beats';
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
