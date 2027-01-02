import type { MeshPaint } from '../paint/mesh-paint';
import type { Mat4 } from '../math/types';
import { compose4, identity4, invert4, multiply4, translation4 } from '../math/mat4';
import type {
  AnimTargetType,
  ArmatureData,
  CurveData,
  FCurve,
  LightData,
  MaterialData,
  NlaTrackData,
  ObjectData,
  PoseBone,
  PoseFix,
  PosePin,
  VertexGroupData,
} from '../doc/types';
import { lightAt, materialAt } from '../doc/moving';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { evaluateFCurve, sortedKeyframes } from '../anim/fcurve';
import { applyNla, dataAnimType } from '../anim/nla';
import { readChannel, writeChannel } from '../anim/properties';
import { evaluateDriver } from '../anim/drivers';
import { createPoseEvaluation, type PoseEvaluation } from '../armature/pose';
import { pinPlace, pinWeight, solvePins, type PinGoal } from '../armature/pins';
import { offsetsAt, withOffsets } from '../armature/fixes';
import type { BoneOffset } from '../armature/offset';
import type { ArmaturePose } from '../armature/types';
import { solveConstraints } from '../constraints/solve';
import { constraintContextFor, constraintObjectInfo } from '../constraints/context';
import { floating, type FloatScene } from '../fx/water/float';
import { dependencyGraph, inParentLoop } from '../constraints/depgraph';
import type { ConstraintContext, ConstraintError } from '../constraints/types';
import { buildCurvePath, type CurvePath } from '../curve/path';
import { frameInput, type FrameInput, type NlaInput } from './frame-input';
import { hangsOn } from './reads';
import { liesAt, lyingThings, type LyingThings } from './still';

export interface EvalError {
  /** What failed, e.g. `driver:object:<id>:location:0`, `pose:<objectId>`. */
  source: string;
  message: string;
}

/** An object's location, rotation and scale. */
type Channels = Pick<ObjectData, 'location' | 'rotation_euler' | 'scale'>;

/**
 * What an editor shows before it is stored: values in place of those the document gives. Drivers,
 * parents and constraints act on them as they will on the stored ones.
 */
export interface FramePreview {
  /** Objects by id: their location, rotation and scale. */
  channels?: ReadonlyMap<string, Channels>;
  /** Armature objects by id: the channels of some bones by name, as they are to be seen: no correction lies on them. */
  poses?: ReadonlyMap<string, Readonly<Record<string, Channels>>>;
  /** Armature objects by id: the contacts that last (anim.pin) shown in place of the stored ones. */
  pins?: ReadonlyMap<string, readonly PosePin[]>;
  /** Armature objects by id: the corrections on top of their motion (anim.fix) shown in place of the stored ones. */
  fixes?: ReadonlyMap<string, readonly PoseFix[]>;
  /** F-curves by key (fcurveKey): they take the place of the stored ones, or are added; null leaves one out. */
  curves?: ReadonlyMap<string, FCurve | null>;
  /** Objects by id: the tracks of clips they (and their data) play. */
  tracks?: ReadonlyMap<string, readonly NlaTrackData[]>;
  /** Mesh datablocks by id: paintings shown in place of the stored ones, or of meshes that have none yet. */
  paints?: ReadonlyMap<string, MeshPaint>;
  /** Armature objects by id that are shown at rest, whatever pose they have: their skeleton is edited. */
  rest?: ReadonlySet<string>;
}

/** Shows armatures without the corrections on top of their motion: for what is keyed under them. */
export const withoutFixes = (...armatures: string[]): FramePreview => ({
  fixes: new Map(armatures.map((id) => [id, []])),
});

/** Options of a {@link FrameState}. */
export interface FrameStateOptions {
  /** Poses and curves shown in place of the stored ones (its `channels` are the option `channels`). */
  preview?: Omit<FramePreview, 'channels'> | null;
  /**
   * A frame state of the same document whose reading of the document this one shares (the
   * document must not have changed since). Every frame state of an unchanged document shares its
   * reading anyway (eval/frame-input.ts); `base` matters for `affected`.
   */
  base?: FrameState;
  /**
   * Objects whose location, rotation and scale are replaced at this frame: they show these values,
   * whatever their stored values and keys give (their drivers still apply on top). What the scene
   * evaluates once these channels are stored and keyed at the frame, as while a transform is
   * previewed.
   */
  channels?: ReadonlyMap<string, Channels>;
  /**
   * With `base` (at the same frame, with the same simulated matrices): the only objects this frame
   * state evaluates anew. It must hold every object whose evaluation `channels` can change: the
   * objects in `channels` and every object reading one of them, directly or through others
   * (parenting, constraints, drivers, armature poses). Everything else (the other objects' values,
   * matrices and poses, datablocks without drivers, the dependency cycles found) is read from
   * `base`, so replacing the channels of a few objects costs what evaluating those objects costs,
   * not what the scene does. These objects are evaluated as they are asked for: ask for them
   * dependencies first, so long chains do not recurse deeply. Without it (or without `base`) every
   * object is evaluated anew.
   */
  affected?: ReadonlySet<string>;
  /**
   * With `affected`: the datablocks other than objects (`<type>:<id>`, e.g. `curve:<id>`) this
   * frame state evaluates anew, those whose drivers read what `channels` changes, directly or
   * through others; the others are read from `base`. Without it every datablock with a driver is
   * evaluated anew.
   */
  affectedData?: ReadonlySet<string>;
  /**
   * Objects whose simulated matrices (the `simulated` of the constructor) this frame state leaves
   * out: they are evaluated from their channels, as Blender evaluates a rigid body while a
   * transform moves it (BKE_rigidbody_sync_transforms leaves the simulation out for the selected
   * objects while G.moving is set). With `affected` they must be among it.
   */
  unsimulated?: ReadonlySet<string>;
  /** Things that lie where this says (still.ts); absent: those of the document as it is now. */
  lying?: LyingThings | null;
  /**
   * The only objects there are for this frame state: what it is asked about, and everything that is read from
   * (eval/reads.ts `readBy`). For whoever follows one figure through many frames of a large scene.
   */
  within?: ReadonlySet<string>;
}

/** The frame whose pose an object holds at `frame` when it is animated every `step` frames. */
export function heldFrame(frame: number, step: unknown): number {
  return typeof step === 'number' && step > 1 ? Math.floor(frame / step + 1e-6) * step : frame;
}

/** A frame state that evaluates only some objects anew (FrameStateOptions.affected). */
interface Overlay {
  base: FrameState;
  affected: ReadonlySet<string>;
}

type Block = Record<string, unknown>;

/** A pose with the channels of some bones replaced; their constraints and settings stay. */
function withPose(
  pose: ObjectData['pose'],
  bones: Readonly<Record<string, Channels>>,
): NonNullable<ObjectData['pose']> {
  const out: Record<string, PoseBone> = { ...pose?.bones };
  for (const [name, c] of Object.entries(bones))
    out[name] = {
      ...(Object.hasOwn(out, name) ? out[name] : { constraints: [] }),
      location: c.location,
      rotation_euler: c.rotation_euler,
      scale: c.scale,
    };
  return { ...pose, bones: out };
}

/**
 * Lazily animated datablocks of one frame: the clips of the NLA first, then F-curves, then drivers.
 * A driver reading a datablock that is still being resolved (e.g. its own object) sees the values
 * before drivers. Objects are copies of the shared input's (eval/frame-input.ts): a caller changing
 * an object it gets changes this frame state's copy only.
 */
class AnimatedStore {
  private readonly animated = new Map<string, Block | null>();
  private readonly final = new Map<string, Block | null>();
  private readonly resolving = new Set<string>();

  constructor(
    private readonly doc: SceneDoc,
    private readonly frame: number,
    private readonly input: FrameInput,
    private readonly errors: EvalError[],
    /** Objects' channels replacing what their F-curves and stored values give (before drivers). */
    private readonly channels: ReadonlyMap<string, Channels> | null = null,
    /**
     * The store of the base frame state of an overlay (see FrameStateOptions.affected): objects not
     * evaluated anew, and the other datablocks not in `data` (without it: those without drivers),
     * are read from it.
     */
    private readonly fallback: {
      store: AnimatedStore;
      affected: ReadonlySet<string>;
      data: ReadonlySet<string> | null;
    } | null = null,
    private readonly preview: FrameStateOptions['preview'] = null,
  ) {
    for (const [key, curve] of preview?.curves ?? []) {
      const at = curve ? `${curve.target_type}:${curve.target_id}` : key.split(':', 2).join(':');
      this.previewed.set(at, (this.previewed.get(at) ?? new Map<string, FCurve | null>()).set(key, curve));
    }
  }

  /** The preview's curves by the datablock they animate. */
  private readonly previewed = new Map<string, Map<string, FCurve | null>>();

  /** The curves of a datablock, with those of the preview in place of the stored ones. */
  private curvesOf(k: string): readonly FCurve[] | undefined {
    const stored = this.input.curves.get(k);
    const own = this.previewed.get(k);
    if (!own) return stored;
    const kept = (stored ?? []).filter((c) => !own.has(fcurveKey(c)));
    return [...kept, ...[...own.values()].filter((c) => c && !c.mute && c.keyframes.length > 0)] as FCurve[];
  }

  /** The tracks playing on a datablock, with those of the preview in place of the stored ones. */
  private tracksOf(k: string): NlaInput | undefined {
    const own = this.preview?.tracks;
    if (!own?.size) return this.input.nla.get(k);
    for (const [id, tracks] of own) {
      if (k === `object:${id}`) return { tracks, target: 'OBJECT' };
      const o = this.input.rawById.get(id);
      const type = o?.data ? dataAnimType(o.type) : null;
      if (o && type && k === `${type}:${o.data}`) return { tracks, target: 'DATA' };
    }
    return this.input.nla.get(k);
  }

  private raw(type: AnimTargetType, id: string): Block | null {
    const d = this.doc;
    switch (type) {
      case 'object':
        return (this.input.rawById.get(id) as unknown as Block | undefined) ?? null;
      case 'material':
        return d.getMaterial(id) as unknown as Block | null;
      case 'light':
        return d.getLight(id) as unknown as Block | null;
      case 'camera':
        return d.getCamera(id) as unknown as Block | null;
      case 'world':
        return d.getWorld() as unknown as Block;
      case 'scene':
        return d.getScene() as unknown as Block;
      case 'mesh':
        return d.getMeshBlock(id) ? { shape_keys: this.input.shapeKeys(id) } : null;
      case 'curve':
        return d.getCurve(id) as unknown as Block | null;
    }
  }

  private animatedOnly(type: AnimTargetType, id: string): Block | null {
    const k = `${type}:${id}`;
    if (this.animated.has(k)) return this.animated.get(k)!;
    const raw = this.raw(type, id);
    const curves = raw ? this.curvesOf(k) : undefined;
    const nla = raw ? this.tracksOf(k) : undefined;
    // an object is the shared input's: this frame state's is a copy (writeChannel replaces the
    // fields it writes, copying nested values along their paths, so the input is never written)
    let out = raw && (curves || nla || type === 'object') ? { ...raw } : raw;
    const frame = type === 'object' ? heldFrame(this.frame, raw?.anim_step) : this.frame;
    const own = new Set<object>();
    if (out && nla) applyNla(out, nla.tracks, frame, nla.target, this.input.action, own);
    if (out && curves)
      for (const fc of curves) {
        const shown = this.previewed.size > 0 && this.previewed.get(k)?.get(fcurveKey(fc)) === fc;
        const v = evaluateFCurve(fc, frame, shown ? sortedKeyframes(fc) : this.input.keys(fc));
        if (v !== undefined) writeChannel(out, fc.path, fc.index, v, own);
      }
    const c = raw && type === 'object' ? this.channels?.get(id) : undefined;
    if (out && c) out = { ...out, location: c.location, rotation_euler: c.rotation_euler, scale: c.scale };
    const posed = raw && type === 'object' ? this.preview?.poses?.get(id) : undefined;
    if (out && posed) out = { ...out, pose: withPose(out.pose as ObjectData['pose'], posed) };
    const pins = raw && type === 'object' ? this.preview?.pins?.get(id) : undefined;
    const pose = out?.pose as ObjectData['pose'];
    const fixes = raw && type === 'object' ? this.preview?.fixes?.get(id) : undefined;
    if (out && (pins || fixes) && pose)
      out = {
        ...out,
        pose: { ...pose, ...(pins ? { pins: [...pins] } : {}), ...(fixes ? { fixes: [...fixes] } : {}) },
      };
    this.animated.set(k, out);
    return out;
  }

  get<T = Block>(type: AnimTargetType, id: string): T | null {
    const k = `${type}:${id}`;
    if (this.final.has(k)) return this.final.get(k) as T | null;
    const fb = this.fallback;
    const drivers = this.input.drivers;
    if (fb && (type === 'object' ? !fb.affected.has(id) : fb.data ? !fb.data.has(k) : !drivers.has(k)))
      return fb.store.get<T>(type, id);
    const base = this.animatedOnly(type, id);
    const ds = base ? drivers.get(k) : undefined;
    if (!base || !ds) {
      const out = base && this.moving(type, base);
      this.final.set(k, out);
      return out as T | null;
    }
    this.resolving.add(k);
    const out: Block = { ...base };
    for (const d of ds) {
      try {
        const v = evaluateDriver(d, this.frame, this.read);
        if (Number.isFinite(v)) writeChannel(out, d.path, d.index, v);
        else throw new Error(`driver returned ${v}`);
      } catch (e) {
        this.errors.push({ source: `driver:${fcurveKey(d)}`, message: (e as Error).message });
      }
    }
    this.resolving.delete(k);
    const shown = this.moving(type, out);
    this.final.set(k, shown);
    return shown as T;
  }

  /** With the pictures its moving ones show at this frame (doc/moving.ts). */
  private moving(type: AnimTargetType, block: Block): Block {
    const fps = () => this.doc.getScene().fps;
    if (type === 'material')
      return materialAt(this.doc, block as unknown as MaterialData, this.frame, fps) as unknown as Block;
    if (type === 'light')
      return lightAt(this.doc, block as unknown as LightData, this.frame, fps) as unknown as Block;
    return block;
  }

  readonly read = (type: AnimTargetType, id: string, path: string, index: number): number | undefined => {
    const k = `${type}:${id}`;
    const src = this.resolving.has(k) ? this.animatedOnly(type, id) : this.get(type, id);
    return src ? readChannel(src, path, index) : undefined;
  };
}

/**
 * Transform state of the scene at one frame: animated + driven datablocks, parenting (object and
 * bone), armature poses, constraints and rigid body overrides. Everything is computed lazily and
 * memoised; dependency cycles resolve to null (callers fall back to identity). `options.channels`
 * replaces the channels of some objects, and `options.affected` limits what is evaluated anew to
 * the objects they change (see {@link FrameStateOptions}).
 */
export class FrameState {
  private objectList: ObjectData[] | null = null;
  private objectMap: Map<string, ObjectData> | null = null;
  private readonly over: Overlay | null;
  readonly errors: EvalError[] = [];
  readonly constraintErrors = new Map<string, ConstraintError[]>();
  private readonly store: AnimatedStore;
  private readonly input: FrameInput;
  private readonly localM = new Map<string, Mat4>();
  private readonly parentM = new Map<string, Mat4>();
  private readonly worldM = new Map<string, Mat4>();
  private readonly computing = new Set<string>();
  private readonly poses = new Map<string, ArmaturePose | null>();
  /** An armature's data as stored (shared by every frame: not to be changed). */
  readonly armature = (id: string): ArmatureData | null => this.input.armature(id);
  /** A mesh's vertex groups as stored (shared by every frame: not to be changed). */
  readonly vertexGroups = (meshId: string): readonly VertexGroupData[] => this.input.vertexGroups(meshId);
  /** Incremental pose evaluations (bones are evaluated on demand, see `boneMatrix`). */
  private readonly poseEvals = new Map<string, PoseEvaluation | null>();
  /** Pinned poses (armature/pins.ts): the channels solved so far, and the pins that wait for what they are pinned to. */
  private readonly pinned = new Map<string, { bones: Record<string, PoseBone>; waiting: PosePin[] }>();
  private readonly pinning = new Set<string>();
  /** Poses with corrections on top (armature/fixes.ts): their channels, and what lies over constraints. */
  private readonly fixed = new Map<
    string,
    { bones: Record<string, PoseBone>; over: ReadonlyMap<string, BoneOffset> | null }
  >();
  private readonly paths = new Map<string, CurvePath | null>();
  /**
   * Simulated world matrices replacing the computed ones (rigid body world), without those of
   * FrameStateOptions.unsimulated.
   */
  readonly simulated: ReadonlyMap<string, Mat4> | null;
  private readonly lying: LyingThings | null;

  /** Armatures shown at rest (FramePreview.rest), and poses shown in place of the stored ones. */
  private readonly atRest: ReadonlySet<string> | null;
  private readonly posing: FramePreview['poses'] | null;
  /** The only objects there are (FrameStateOptions.within). */
  private readonly within: ReadonlySet<string> | null;

  constructor(
    readonly doc: SceneDoc,
    readonly frame: number,
    /** Simulated world matrices replacing the computed ones (rigid body world). */
    simulated: ReadonlyMap<string, Mat4> | null = null,
    options: FrameStateOptions = {},
  ) {
    this.atRest = options.preview?.rest ?? null;
    this.posing = options.preview?.poses ?? null;
    this.within = options.within ?? null;
    const released = options.unsimulated;
    this.lying = options.lying === undefined ? lyingThings(doc) : options.lying;
    this.simulated =
      simulated && released && [...released].some((id) => simulated.has(id))
        ? new Map([...simulated].filter(([id]) => !released.has(id)))
        : simulated;
    // what the document holds, read once per document state for all frame states (frame-input.ts)
    const input = options.base?.input ?? frameInput(doc);
    this.input = input;
    const { base, affected } = options;
    this.over =
      base && affected && base.frame === frame && base.simulated === simulated ? { base, affected } : null;
    const fallback = this.over && {
      store: this.over.base.store,
      affected: this.over.affected,
      data: options.affectedData ?? null,
    };
    this.store = new AnimatedStore(
      doc,
      frame,
      input,
      this.errors,
      options.channels,
      fallback,
      options.preview,
    );
    // an overlay lists the scene's objects only when asked for them
    if (!this.over) void this.byId;
  }

  /** The scene's objects, animated and driven. */
  get objects(): ObjectData[] {
    const { within } = this;
    return (this.objectList ??= (
      within ? [...within].flatMap((id) => this.input.rawById.get(id) ?? []) : this.input.raw
    ).map((o) => this.store.get<ObjectData>('object', o.id)!));
  }

  /** The scene's objects by id, animated and driven. */
  get byId(): Map<string, ObjectData> {
    return (this.objectMap ??= new Map(this.objects.map((o) => [o.id, o])));
  }

  /** Animated object `id` (undefined when missing), found without listing the scene's objects. */
  private object(id: string): ObjectData | undefined {
    return this.store.get<ObjectData>('object', id) ?? undefined;
  }

  /** The base frame state when object `id` is read from it (FrameStateOptions.affected), else null. */
  private fromBase(id: string): FrameState | null {
    const over = this.over;
    return over && !over.affected.has(id) ? over.base : null;
  }

  /** Animated + driven datablock (null when missing). */
  get<T>(type: AnimTargetType, id: string): T | null {
    return this.store.get<T>(type, id);
  }

  curve(id: string): CurveData | null {
    return this.store.get<CurveData>('curve', id);
  }

  local(id: string): Mat4 {
    const base = this.fromBase(id);
    if (base) return base.local(id);
    if (!this.localM.has(id)) this.world(id);
    return this.localM.get(id) ?? identity4();
  }

  /** World matrix of the object's parent (bone tail for bone parenting), identity if none. */
  parent(id: string): Mat4 {
    const base = this.fromBase(id);
    if (base) return base.parent(id);
    if (!this.parentM.has(id)) this.world(id);
    return this.parentM.get(id) ?? identity4();
  }

  /** Final world matrix (null if the object is missing or part of a dependency cycle). */
  world(id: string): Mat4 | null {
    const cached = this.worldM.get(id);
    if (cached) return cached;
    const base = this.fromBase(id);
    if (base) return base.world(id);
    const o = this.object(id);
    if (!o || this.computing.has(id)) return null;
    // the object's dependencies not handed out yet are evaluated first (dependency order), so long
    // parent / constraint chains never recurse deeply, also when a pose bone reads an object while
    // another object is being evaluated (an overlay evaluates them as they are asked for, see
    // FrameStateOptions.affected)
    if (!this.over) for (const dep of dependencyGraph(this).evaluationOrder(id)) this.world(dep);
    // a dependency may have evaluated this object already, through a relation inside an armature
    // pose (a cycle the object graph cannot see): keep that result, so every object is solved once
    // and its constraint errors match its matrix whatever the evaluation order
    const done = this.worldM.get(id);
    if (done) return done;
    this.computing.add(id);
    try {
      const local = compose4(o.location, o.rotation_euler, o.scale);
      this.localM.set(id, local);
      let parent = identity4();
      if (o.parent && o.parent !== id && this.object(o.parent)) {
        const pw = this.world(o.parent);
        const boneParent = o.parent_type === 'BONE' && !!o.parent_bone;
        // The parent (or the pose of the parent armature) is being evaluated and depends on this
        // object: a dependency cycle through parenting. Report this object as cyclic (null, not
        // cached) instead of caching it without its parent; only loops of parent links (corrupt
        // data) fall back to an identity parent (parent links are not animated: the stored ones).
        if (
          pw ? boneParent && this.boneCycle(o.parent, o.parent_bone) : !inParentLoop(this.input.rawById, id)
        )
          return null;
        if (pw) {
          parent = pw;
          if (boneParent) {
            const b = this.boneMatrix(o.parent, o.parent_bone);
            // Blender: bone children are placed relative to the bone's tail
            if (b) parent = multiply4(b.matrix, translation4([0, b.length, 0]));
          }
        }
      }
      this.parentM.set(id, parent);
      const lies = this.lying ? liesAt(this.lying, id, this.frame) : undefined;
      if (lies) {
        this.worldM.set(id, lies);
        return lies;
      }
      let m = multiply4(parent, local);
      const sim = this.simulated?.get(id);
      if (sim) m = sim;
      else if (o.constraints?.length) {
        const res = solveConstraints(o.constraints, m, this.constraintContext(id, parent));
        m = res.matrix;
        if (res.errors.length) this.constraintErrors.set(id, res.errors);
      }
      if (!sim && o.float) m = floating(this.floatScene, m, o.float);
      this.worldM.set(id, m);
      return m;
    } finally {
      this.computing.delete(id);
    }
  }

  private seaScene: FloatScene | null = null;
  /** What a floating object reads of the scene: its water and what stands in that. */
  private get floatScene(): FloatScene {
    return (this.seaScene ??= {
      frame: this.frame,
      fps: this.doc.getScene().fps || 24,
      object: (id) => this.object(id),
      world: (id) => this.world(id),
      mesh: (o) => (o.data ? this.doc.getMesh(o.data) : null),
    });
  }

  /**
   * The context solving the constraints of object `id`. An overlay finds the constraints on
   * dependency cycles in its base's dependency graph (replaced channels change no relation) and
   * reads other objects' info without listing the scene.
   */
  private constraintContext(id: string, parent: Mat4): ConstraintContext {
    const ctx = constraintContextFor(this, id, parent);
    const over = this.over;
    if (!over) return ctx;
    return {
      ...ctx,
      dependencyCycle: (c) => dependencyGraph(over.base).cycle(id, c),
      getObjectInfo: (t) => {
        const info = constraintObjectInfo(over.base, t);
        if (!info || !over.affected.has(t)) return info;
        return { ...info, parentMatrix: info.parentMatrix && this.parent(t), basisMatrix: this.local(t) };
      },
    };
  }

  /**
   * Incremental pose evaluation of an armature object (null if not an armature, or while the
   * armature object's own transform is being computed).
   */
  private poseEvaluation(id: string): PoseEvaluation | null {
    const base = this.fromBase(id);
    if (base) return base.poseEvaluation(id);
    const known = this.poseEvals.get(id);
    if (known !== undefined) {
      if (!this.pinned.get(id)?.waiting.length || this.pinning.has(id) || known?.busy) return known;
      this.solveWaiting(id);
      return this.poseEvals.get(id)!;
    }
    const o = this.object(id);
    const stored = o?.type === 'ARMATURE' && o.data ? this.armature(o.data) : null;
    if (!o || !stored) {
      this.poseEvals.set(id, null);
      return null;
    }
    const armatureMatrix = this.world(id);
    if (!armatureMatrix) return null;
    const ev = this.poseEvals.get(id);
    if (ev) return ev;
    const offsets = this.atRest?.has(id)
      ? null
      : offsetsAt(o.pose?.fixes, this.frame, heldFrame(this.frame, o.anim_step));
    if (offsets) for (const bone of Object.keys(this.posing?.get(id) ?? {})) offsets.delete(bone);
    if (offsets?.size) this.fixed.set(id, withOffsets(stored, o.pose?.bones ?? {}, offsets));
    const bones = this.fixed.get(id)?.bones ?? o.pose?.bones ?? {};
    this.evaluatePose(id, bones);
    const pins = o.pose?.pins;
    if (pins?.length && !this.atRest?.has(id)) {
      const held = pins
        .filter((p) => pinWeight(p, this.frame) > 0 && (p.object === null || this.object(p.object)))
        .sort((a, b) => a.from - b.from || (a.id < b.id ? -1 : 1));
      if (held.length) this.solvePinned(id, bones, held);
    }
    return this.poseEvals.get(id)!;
  }

  /** Starts the evaluation of an armature's pose from these channels; it is the pose there is from now on. */
  private evaluatePose(id: string, bones: Record<string, PoseBone>): void {
    const stored = this.armature(this.object(id)!.data!)!;
    const arm = this.atRest?.has(id) ? { ...stored, pose_position: 'REST' as const } : stored;
    this.poseEvals.set(
      id,
      createPoseEvaluation(arm, bones, {
        frame: this.frame,
        armatureMatrix: this.world(id)!,
        armatureId: id,
        getWorldMatrix: (t) => this.world(t),
        getBoneMatrix: (a, b) => this.boneMatrix(a, b),
        getCycleTarget: (t, closing) => this.cycleTarget(id, t, closing),
        over: this.fixed.get(id)?.over,
      }),
    );
  }

  /**
   * Brings parts of a body to where its pins have them. Those pinned to something that hangs from this body (a broom
   * in the other hand, the other hand itself) come after the rest, when it has its place; while that place is being
   * worked out they wait.
   */
  private solvePinned(id: string, bones: Record<string, PoseBone>, pins: readonly PosePin[]): void {
    this.pinning.add(id);
    try {
      const own = (p: PosePin) => p.object !== null && hangsOn(this.doc, p.object, id);
      const goals: PinGoal[] = [];
      const waiting: PosePin[] = [];
      for (const p of pins) {
        const g = own(p) ? null : this.pinGoal(id, p);
        if (g) goals.push(g);
        else waiting.push(p);
      }
      let now = bones;
      if (goals.length) {
        now = solvePins(this.armature(this.object(id)!.data!)!, bones, this.poseEvals.get(id)!, goals, false);
        this.evaluatePose(id, now);
      }
      this.pinned.set(id, { bones: now, waiting });
    } finally {
      this.pinning.delete(id);
    }
    if (this.pinned.get(id)!.waiting.length) this.solveWaiting(id);
  }

  /** The pins that waited, once what they are pinned to has its place. */
  private solveWaiting(id: string): void {
    const state = this.pinned.get(id)!;
    this.pinning.add(id);
    try {
      const goals = state.waiting.map((p) => this.pinGoal(id, p));
      if (goals.some((g) => !g)) return;
      // (hips and back stay: what is held in the other hand hangs from them)
      const bones = solvePins(
        this.armature(this.object(id)!.data!)!,
        state.bones,
        this.poseEvals.get(id)!,
        goals as PinGoal[],
        true,
      );
      this.evaluatePose(id, bones);
      this.pinned.set(id, { bones, waiting: [] });
    } finally {
      this.pinning.delete(id);
    }
  }

  /** Where a pin has its part at this frame, in the armature's space; null: what it is pinned to has no place yet. */
  private pinGoal(id: string, pin: PosePin): PinGoal | null {
    const at = this.pinTarget(pin);
    const own = at && this.world(id);
    return own && { pin, weight: pinWeight(pin, this.frame), ...pinPlace(pin, multiply4(invert4(own), at)) };
  }

  /** The space a pin's place is in, in the world; null: it is missing, or its place is being worked out. */
  pinTarget(pin: Pick<PosePin, 'object' | 'bone'>): Mat4 | null {
    if (pin.object === null) return identity4();
    if (pin.bone === null) return this.world(pin.object);
    return this.boneMatrix(pin.object, pin.bone)?.matrix ?? null;
  }

  /**
   * The bones of an armature as they are posed at this frame: the channels keys and clips give with the corrections on
   * top of them, and where pins hold a part those that bring it there. What is copied from a pose is taken from here;
   * what goes back under the corrections is read from `get('object', id)`, or with a preview of no `fixes`.
   */
  posedBones(id: string): Record<string, PoseBone> {
    const base = this.fromBase(id);
    if (base) return base.posedBones(id);
    const o = this.object(id);
    if (o?.pose?.pins?.length || o?.pose?.fixes?.length) this.pose(id);
    return this.pinned.get(id)?.bones ?? this.fixed.get(id)?.bones ?? o?.pose?.bones ?? {};
  }

  /**
   * Evaluated pose of an armature object (null if not an armature, or cyclic). Pose problems are
   * reported in `errors` (source `pose:<id>`).
   */
  pose(id: string): ArmaturePose | null {
    const base = this.fromBase(id);
    if (base) return base.pose(id);
    if (this.poses.has(id)) return this.poses.get(id)!;
    const ev = this.poseEvaluation(id);
    // asked for while one of its bones is being evaluated: a dependency cycle
    if (!ev || ev.busy) return null;
    let pose: ArmaturePose | null = null;
    try {
      pose = ev.result();
      for (const message of pose.errors ?? []) this.errors.push({ source: `pose:${id}`, message });
    } catch (e) {
      this.errors.push({ source: `pose:${id}`, message: (e as Error).message });
    }
    this.poses.set(id, pose);
    return pose;
  }

  /**
   * World-space posed bone matrix (origin at the head, +Y along the bone). Only the bone and
   * what it depends on are evaluated, so this works while other bones of the pose are evaluated.
   */
  boneMatrix(armatureId: string, bone: string): { matrix: Mat4; length: number } | null {
    const b = this.poseEvaluation(armatureId)?.bone(bone);
    const am = b ? this.world(armatureId) : null;
    return b && am ? { matrix: multiply4(am, b.matrix), length: b.length } : null;
  }

  /** Whether a bone is being evaluated or depends on one that is (a cycle through bone parenting). */
  private boneCycle(armatureId: string, bone: string): boolean {
    return !!this.poseEvaluation(armatureId)?.bone(bone)?.cyclic;
  }

  /**
   * A constraint target `id` of a bone of armature `armatureId` that has no world matrix because
   * evaluating it reads the pose (PoseContext.getCycleTarget): the message naming the dependency
   * cycle, the relations from the target to the armature worded as the dependency graph words them
   * (`closing`: the relation by which the pose reads the target), and the matrix the target has so
   * far ({@link cycleWorld}). Null for a missing target.
   */
  private cycleTarget(
    armatureId: string,
    id: string,
    closing: string,
  ): { message: string; matrix: Mat4 | null } | null {
    const o = this.object(id);
    if (!o) return null;
    const arm = this.object(armatureId)?.name ?? armatureId;
    const path = dependencyGraph(this.over ? this.over.base : this).relationPath(id, armatureId);
    return {
      message:
        `target '${o.name}' is part of a dependency cycle` +
        (path ? `: ${arm} [${closing}] → ${path}` : ` through the pose of '${arm}'`),
      matrix: this.cycleWorld(id, new Set()),
    };
  }

  /**
   * Where object `id` is as far as this frame state has evaluated the scene, for a target read
   * while its own evaluation waits for the pose that reads it (Blender evaluates one relation of a
   * dependency cycle with what the target holds then): its world matrix once evaluated, else its
   * parent's (a parent bone as the pose has it so far: without its own constraints until it is
   * evaluated, under its parent bones as evaluated so far, PoseEvaluation.peek) times its own
   * transform, its constraints left out. Null for a missing object or a parent loop.
   */
  private cycleWorld(id: string, seen: Set<string>): Mat4 | null {
    const base = this.fromBase(id);
    if (base) return base.world(id) ?? base.cycleWorld(id, seen);
    const done = this.worldM.get(id);
    if (done) return done;
    const o = this.object(id);
    if (!o || seen.has(id)) return null;
    seen.add(id);
    const local = compose4(o.location, o.rotation_euler, o.scale);
    if (!o.parent || o.parent === id || !this.object(o.parent)) return local;
    const pw = this.cycleWorld(o.parent, seen);
    if (!pw) return null;
    const b =
      o.parent_type === 'BONE' && o.parent_bone ? this.poseEvaluation(o.parent)?.peek(o.parent_bone) : null;
    const parent = b ? multiply4(pw, multiply4(b.matrix, translation4([0, b.length, 0]))) : pw;
    return multiply4(parent, local);
  }

  /** Path along the first spline of a CURVE object, with its world matrix. */
  curvePath(id: string): { path: CurvePath; matrix: Mat4; curve: CurveData } | null {
    const base = this.fromBase(id);
    if (base) return base.curvePath(id);
    const o = this.object(id);
    if (!o || o.type !== 'CURVE' || !o.data) return null;
    const curve = this.curve(o.data);
    if (!curve) return null;
    if (!this.paths.has(id)) this.paths.set(id, buildCurvePath(curve));
    const path = this.paths.get(id);
    const matrix = this.world(id);
    return path && matrix ? { path, matrix, curve } : null;
  }

  /** World matrices of every object. */
  allWorldMatrices(): Map<string, Mat4> {
    const out = new Map<string, Mat4>();
    for (const o of this.objects) out.set(o.id, this.world(o.id) ?? identity4());
    return out;
  }
}
