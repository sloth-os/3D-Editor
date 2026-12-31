import { z } from 'zod';
import type { ActionData, ObjectData } from '../../doc/types';
import { defaultBone, defaultPoseBone } from '../../doc/defaults';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { nameList } from '../../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { poseBoneOfPath } from '../../armature/edit';
import { storeAction, MAX_ACTION_KEYS } from '../action-operators';
import { findObject, frameNumber, freeName, objectRef, round3, Warnings } from '../lookup';
import { placeStrip } from '../place';
import { libraryClip } from '../library';
import { BvhError, looksLikeBvh, parseBvh, type Bvh } from './bvh';
import { FbxError, looksLikeFbx } from '../../io/fbx/container';
import { base64Decode } from '../../util/json';
import { utf8Encode } from '../../io/bytes';
import { armatureSource, clipSource, librarySource, retargetMotion, type MotionSource } from './retarget';
import { SLOTS } from './slots';
import { recordingOfFbx } from './fbx-take';
import { takeOfBvh } from './take';

/* Operators of motion capture (docs/film-animation.md, "Motion capture"). */

/** The bytes of an FBX file given as base64, or as its own text; null for anything else. */
function fbxBytes(data: string): Uint8Array | null {
  const head = data.slice(0, 400);
  if (/^\s*[A-Za-z\d+/=\s]+$/.test(head)) {
    let bytes: Uint8Array;
    try {
      bytes = base64Decode(data);
    } catch {
      return null;
    }
    return looksLikeFbx(bytes) ? bytes : null;
  }
  return looksLikeFbx(utf8Encode(head)) ? utf8Encode(data) : null;
}

/** Letters of a file one call takes. */
export const MAX_BVH_TEXT = 64 * 1024 * 1024;

const PARTS = SLOTS.filter((s) => !/\.\d\./.test(s));
const mapParam = (of: string) =>
  z
    .record(z.string(), z.string())
    .optional()
    .describe(
      `Which bone of ${of} is which, for names that are not recognised: {"thigh.L": "Bone_07", …}. Parts: ${PARTS.join(', ')}, fingers as index.1.L`,
    );

const degrees = (v: number) => Math.round((v * 180) / Math.PI);

function checkMap(map: Record<string, string> | undefined, param: string): void {
  const bad = Object.keys(map ?? {}).filter((k) => !SLOTS.includes(k));
  if (bad.length)
    throw new OperatorError(
      `'${param}' knows no part ${nameList(bad, 5)}. Parts are ${nameList(PARTS, 40)}`,
      'INVALID_PARAMS',
    );
}

/** The motion meant by a name: a clip of the project, an armature, or a clip of the library. */
function sourceOf(ctx: OperatorContext, ref: string, map?: Record<string, string>): MotionSource {
  const { doc } = ctx;
  const all = doc.listActions();
  const lower = ref.toLowerCase();
  const a =
    doc.getAction(ref) ?? all.find((x) => x.name === ref) ?? all.find((x) => x.name.toLowerCase() === lower);
  if (a) return clipSource(a, a.skeleton ?? skeletonFor(ctx, a), map);
  const o = doc.resolveObject(ref);
  if (o) return armatureSource(doc, o, map);
  const known = libraryClip(lower.trim().replace(/[\s-]+/g, '_'));
  const s = known ? librarySource(known.id, doc.getScene().fps) : null;
  if (s) return s;
  const takes = all.filter((x) => x.skeleton).map((x) => x.name);
  throw new OperatorError(
    `No clip, armature or library clip '${ref}'${takes.length ? `. Recordings here: ${nameList(takes)}` : ' (mocap.import brings a recording in)'}`,
    'NOT_FOUND',
  );
}

/** The skeleton of a clip that has none of its own: an armature of the scene with its bones. */
function skeletonFor(ctx: OperatorContext, a: ActionData) {
  const bones = new Set(a.channels.flatMap((c) => poseBoneOfPath(c.path) ?? []));
  if (bones.size)
    for (const o of ctx.doc.listObjects()) {
      const arm = o.type === 'ARMATURE' && o.data ? ctx.doc.getArmature(o.data) : null;
      if (!arm) continue;
      const names = new Set(arm.bones.map((b) => b.name));
      if ([...bones].every((b) => names.has(b)))
        return arm.bones.map((b) => ({ ...b, parent: b.parent ?? null }));
    }
  throw new OperatorError(
    `'${a.name}' does not say what skeleton it was made on, and no armature here has its bones${bones.size ? ` (${nameList([...bones], 8)})` : ''}`,
    'INVALID_PARAMS',
  );
}

export function registerMocapOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'mocap.import',
      label: 'Import Motion Capture',
      description:
        'Read a recorded motion (a BVH or FBX file) into a clip of the project: upright, in metres, at the ' +
        "project's frame rate, with the skeleton it was recorded on. The clip fits no figure of the film by " +
        'itself: mocap.retarget puts it on one. Returns {clip, frames, seconds, height_m, travels_m, bones, ' +
        'recognised, missing, notes}.',
      category: 'Animation',
      schema: z.object({
        data: z
          .string()
          .min(1)
          .max(MAX_BVH_TEXT)
          .describe(
            'The text of the .bvh file, or an .fbx file in base64 (of its skeletons only the motion is taken)',
          ),
        name: z.string().min(1).max(200).default('Take').describe('Name of the clip'),
        start: z
          .number()
          .min(0)
          .optional()
          .describe('First second of the take that is wanted (its beginning)'),
        end: z.number().positive().optional().describe('Last second that is wanted (its end)'),
        take: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'Which take of an FBX file with several: its name, or its number from 1 (the first that moves)',
          ),
        person: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Which person, in a file with several (the first)'),
        height_m: z
          .number()
          .min(0.2)
          .max(20)
          .optional()
          .describe("Height of the person in metres (the file's own, where it can be one, else 1.75)"),
        up: z.enum(['Y', 'Z']).optional().describe('Which way is up in the file (seen from the skeleton)'),
        rest: z
          .enum(['SKELETON', 'FIRST_FRAME'])
          .optional()
          .describe(
            'The pose turns are measured from: that of the skeleton, or the first frame, when a person stands straight only there (by default what stands upright)',
          ),
        armature: z
          .boolean()
          .default(false)
          .describe('Also add the skeleton itself as an armature that plays the take, to look at it'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const w = new Warnings(ctx);
        if (p.end !== undefined && p.end <= (p.start ?? 0))
          throw new OperatorError(
            `'end' (${p.end}) must lie after 'start' (${p.start ?? 0})`,
            'INVALID_PARAMS',
          );
        const bytes = looksLikeBvh(p.data) ? null : fbxBytes(p.data);
        if (!bytes && !looksLikeBvh(p.data))
          throw new OperatorError(
            'This is no BVH or FBX file: a BVH file begins with the word HIERARCHY',
            'INVALID_PARAMS',
          );
        let fbx: { take: string; takes: string[] } | null = null;
        let take: ReturnType<typeof takeOfBvh>;
        try {
          let bvh: Bvh;
          if (bytes) {
            const r = recordingOfFbx(bytes, doc.getScene().fps, p.take);
            bvh = r.bvh;
            fbx = { take: r.take, takes: r.takes };
            if (r.takes.length > 1 && p.take === undefined)
              w.add(
                `The file has ${r.takes.length} takes, this is '${r.take}' (take: ${nameList(r.takes, 12)})`,
              );
          } else bvh = parseBvh(p.data);
          take = takeOfBvh(bvh, {
            fps: doc.getScene().fps,
            ...(p.start === undefined ? {} : { start: p.start }),
            ...(p.end === undefined ? {} : { end: p.end }),
            ...(p.person === undefined ? {} : { person: p.person }),
            ...(p.height_m === undefined ? {} : { height: p.height_m }),
            // (an FBX file says which way is up)
            ...(p.up === undefined ? (bytes ? { up: 'Z' as const } : {}) : { up: p.up }),
            ...(p.rest === undefined ? {} : { rest: p.rest }),
          });
        } catch (err) {
          if (err instanceof BvhError) throw new OperatorError(err.message, 'INVALID_PARAMS');
          if (err instanceof FbxError)
            throw new OperatorError(
              `${err.message.replace(/\.$/, '')} (the same take as a BVH file works too)`,
              'INVALID_PARAMS',
            );
          throw err;
        }
        const samples = take.channels.reduce((n, c) => n + (c.samples ? take.frames + 1 : 1), 0);
        if (samples > MAX_ACTION_KEYS) {
          const s = Math.floor(((MAX_ACTION_KEYS / samples) * take.frames) / doc.getScene().fps);
          throw new OperatorError(
            `The take is too long for one clip (${round3(take.frames / doc.getScene().fps)} s with ${take.bones.length} joints): bring in at most ${s} s at a time with 'start' and 'end'`,
            'INVALID_PARAMS',
          );
        }
        take.notes.forEach((n) => w.add(n[0].toUpperCase() + n.slice(1)));
        if (take.missing.length)
          w.add(
            `Not recognised in the skeleton: ${nameList(take.missing)}. Say which bone is which in 'source_map' of mocap.retarget`,
          );
        const hips = take.bones.find((b) => b.name === take.slots.get('hips'));
        const a = storeAction(ctx, {
          name: freeName(new Set(doc.listActions().map((x) => x.name)), p.name),
          channels: take.channels,
          frame_start: 1,
          frame_end: take.frames + 1,
          use_cyclic: false,
          rig: take.missing.length ? '' : 'mocap',
          ...(hips ? { rig_size: hips.head[2] } : {}),
          skeleton: take.bones,
          tags: ['mocap'],
          description: `Motion capture, ${round3(take.frames / doc.getScene().fps)} s`,
        });
        let armature: string | undefined;
        if (p.armature) {
          const bones = take.bones.map((b) => ({
            ...defaultBone(b.name, b.head, b.tail),
            parent: b.parent,
            head_radius: 0.03 * take.height,
            tail_radius: 0.02 * take.height,
          }));
          const data = doc.addArmature({ name: a.name, bones });
          const id = doc.addObject({
            type: 'ARMATURE',
            name: `${a.name} skeleton`,
            data,
            pose: { bones: Object.fromEntries(bones.map((b) => [b.name, defaultPoseBone()])) },
          });
          placeStrip(doc, doc.getObject(id)!, a, { frame: doc.getScene().frame_start });
          armature = doc.getObject(id)!.name;
        }
        return {
          clip: a.name,
          clip_id: a.id,
          frame_start: 1,
          frame_end: a.frame_end,
          seconds: round3(take.frames / doc.getScene().fps),
          file: {
            frames: take.file.frames,
            fps: round3(take.file.fps),
            seconds: round3(take.file.seconds),
            ...(take.file.people > 1 ? { people: take.file.people } : {}),
            ...(fbx
              ? { take: fbx.take, ...(fbx.takes.length > 1 ? { takes: fbx.takes.slice(0, 100) } : {}) }
              : {}),
          },
          height_m: round3(take.height),
          travels_m: round3(take.travel),
          bones: take.bones.length,
          recognised: Object.fromEntries([...take.slots].filter(([s]) => !/\.\d\./.test(s))),
          fingers: [...take.slots.keys()].filter((s) => /\.\d\./.test(s)).length,
          ...(take.missing.length ? { missing: take.missing } : {}),
          ...(armature ? { armature } : {}),
          ...w.result,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'mocap.retarget',
      label: 'Put Motion on a Figure',
      description:
        'Has a figure do what was recorded, or what another figure does: carries the motion of a clip of motion ' +
        'capture, of an armature, or of the motion library over to an actor, a character or any armature with a ' +
        'human skeleton, whatever its size and build. Begins where the figure stands, the way it faces, and takes ' +
        'it along; feet that stand are held still on the ground. Returns the frames, where the figure ends, ' +
        'its steps, and what of the body the source had no motion for.',
      category: 'Animation',
      schema: z.object({
        source: z
          .string()
          .min(1)
          .describe(
            "A clip (mocap.import), an armature or actor of the scene, or a clip of the library ('wave')",
          ),
        actor: objectRef.describe('Who does it: actor, character, or armature with a human skeleton'),
        frame: frameNumber.int().optional().describe('Frame it begins (default: the current one)'),
        from: frameNumber
          .optional()
          .describe('First frame wanted, of the clip (from 1), or of the scene for an armature'),
        to: frameNumber.optional().describe('Last frame wanted'),
        layer: z
          .enum(['full', 'upper'])
          .default('full')
          .describe("'upper': only back, head and arms, over what hips and legs do"),
        mirror: z.boolean().default(false).describe('Left and right exchanged'),
        speed: z.number().min(0.1).max(10).default(1).describe('2: twice as fast'),
        in_place: z
          .boolean()
          .default(false)
          .describe('Stay on the spot: walks and runs go on the place, for a strip under a moving figure'),
        loop: z
          .boolean()
          .default(false)
          .describe(
            'Repeat: the stretch of the source that repeats best, or from … to when both are given, made seamless',
          ),
        repeat: z.number().min(0.1).max(500).optional().describe('Loops: how many rounds (keys 2, strip 1)'),
        until: frameNumber.int().optional().describe('Loops: up to this frame'),
        as: z
          .enum(['keys', 'strip'])
          .default('keys')
          .describe(
            "'keys' on the figure, few and editable; 'strip': a clip on its tracks that can be moved and mixed",
          ),
        smooth: z
          .number()
          .min(0)
          .max(12)
          .default(0)
          .describe('Frames on both sides over which trembling is evened out: 1 to 3 for a shaky recording'),
        hold_feet: z.boolean().default(true).describe('Hold standing feet still and set them on the ground'),
        blend_in: z
          .number()
          .int()
          .min(0)
          .max(240)
          .optional()
          .describe('Frames to come in from the pose before (a quarter second)'),
        blend_out: z
          .number()
          .int()
          .min(0)
          .max(240)
          .optional()
          .describe('Frames to go back at the end (0; upper: a quarter second)'),
        source_map: mapParam('the source'),
        map: mapParam('the figure'),
      }),
      execute(ctx, p) {
        checkMap(p.source_map, 'source_map');
        checkMap(p.map, 'map');
        const target: ObjectData = findObject(ctx, p.actor);
        if (target.type !== 'ARMATURE')
          throw new OperatorError(
            `'${target.name}' is no figure: name an actor, a character or an armature`,
            'INVALID_PARAMS',
          );
        const source = sourceOf(ctx, p.source, p.source_map);
        if (
          source.kind === 'armature' &&
          ctx.doc.resolveObject(p.source)?.id === target.id &&
          !p.mirror &&
          !p.loop
        )
          throw new OperatorError(
            `'${target.name}' is the source itself: name another figure, or 'mirror' or 'loop'`,
            'INVALID_PARAMS',
          );
        const w = new Warnings(ctx);
        const frame = p.frame ?? Math.round(ctx.state.frame);
        const r = retargetMotion(ctx.doc, source, target, {
          frame,
          ...(p.from === undefined ? {} : { from: p.from }),
          ...(p.to === undefined ? {} : { to: p.to }),
          layer: p.layer,
          mirror: p.mirror,
          speed: p.speed,
          in_place: p.in_place,
          loop: p.loop,
          ...(p.repeat === undefined ? {} : { repeat: p.repeat }),
          ...(p.until === undefined ? {} : { until: p.until }),
          as: p.as,
          smooth: p.smooth,
          feet: p.hold_feet,
          ...(p.blend_in === undefined ? {} : { blend_in: p.blend_in }),
          ...(p.blend_out === undefined ? {} : { blend_out: p.blend_out }),
          ...(p.map ? { map: p.map } : {}),
        });
        r.warnings.forEach((x) => w.add(x));
        if (r.loop && r.loop.gap > 6)
          w.add(
            'No stretch of the source really repeats: the seam was spread over the whole round, look at it',
          );
        const still = [
          ...r.still.filter((s) => !/\.\d\./.test(s)),
          ...(r.still.some((s) => /\.\d\./.test(s)) ? ['fingers'] : []),
        ];
        const steps = r.feet
          ? (['L', 'R'] as const)
              .flatMap((S) =>
                r.feet!.stands[S].map(([a]) => ({ frame: frame + a, foot: S === 'L' ? 'left' : 'right' })),
              )
              .filter((s) => s.frame > frame)
              .sort((a, b) => a.frame - b.frame)
          : [];
        return {
          actor: target.name,
          source: source.name,
          frame_start: r.frames[0],
          frame_end: r.frames[1],
          as: p.as,
          ...(r.strip ? { strip: r.strip } : {}),
          keys: r.keys,
          moved: r.moved.filter((s) => !/\.\d\./.test(s)),
          ...(still.length ? { no_motion_for: still } : {}),
          stands_at: r.at.map(round3),
          travelled_m: round3(r.travelled),
          turned_deg: degrees(r.turned),
          ...(r.loop ? { loop: { from: r.loop.from, to: r.loop.to, frames: r.loop.to - r.loop.from } } : {}),
          ...(r.feet
            ? {
                steps: steps.slice(0, 200),
                feet: {
                  slid_m: round3(r.feet.slid),
                  sunk_m: round3(r.feet.sunk),
                  lifted_m: round3(r.feet.lifted),
                },
              }
            : {}),
          ...w.result,
        };
      },
    }),
  );
}
