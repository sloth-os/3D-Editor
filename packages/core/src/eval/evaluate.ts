import type { Mat4, Vec2 } from '../math/types';
import { identity4 } from '../math/mat4';
import type { MeshData } from '../mesh/types';
import { applyShapeKeys } from '../mesh/shape-keys';
import type {
  ArmatureData,
  CameraData,
  CurveData,
  LightData,
  LightPattern,
  MaterialData,
  ObjectData,
  ObjectType,
  RenderSettings,
  SceneSettings,
  ShapeKeyData,
  WorldSettings,
} from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import {
  evaluateModifierStack,
  isModifierEnabled,
  isModifierTimeDependent,
  modifierDependencies,
  modifierHistory,
  registerBuiltinModifiers,
  type ModifierContext,
} from '../modifiers';
import { curveMemoryRefusal, geometryMemoryRefusals } from './memory';
import { isMeshMemoryError } from '../mesh/memory';
import { stableStringify, storedKey } from '../util/json';
import { paintAfter, sameFaces, withPaint, type MeshPaint } from '../paint/mesh-paint';
import { cornerCount } from '../paint/surface';
import type { ArmaturePose } from '../armature/types';
import type { SurfaceShare } from '../armature/surfaces';
import type { ConstraintError } from '../constraints/types';
import { curveToMesh, type CurveMeshResult } from '../curve/to-mesh';
import { evaluateCurveSplines } from '../curve/spline';
import { expandInstances } from '../instancing/expand';
import type { EvaluatedInstance } from '../instancing/types';
import type { SpriteBatch } from '../fx/types';
import { crowdOf } from '../fx/crowd/data';
import { evaluateCrowds } from '../fx/crowd/evaluate';
import { evaluateEffects, hasEmitters } from '../fx/evaluate';
import { RigidBodySimulator } from '../physics/rigid-body';
import { groundedWorld } from './ground';
import { FrameState, type EvalError, type FramePreview } from './frame-state';
import { wornWith } from '../character/worn';
import { SceneHistory } from './history';
import { copiedInShot } from './copied';
import { sceneHides, shotScene } from './shot-scene';
import { surfaced, surfacesOf } from './surfaces';
import { trimmedFor } from './trimmed';

export type { EvalError, FramePreview } from './frame-state';

export interface EvaluatedObject {
  id: string;
  name: string;
  type: ObjectType;
  /** Object properties with animation and drivers applied. */
  data: ObjectData;
  localMatrix: Mat4;
  /** Final world matrix (parenting, constraints and rigid body simulation applied). */
  worldMatrix: Mat4;
  /** Visible in the viewport (object + collection visibility). */
  visible: boolean;
  /** Visible in final renders. */
  renderVisible: boolean;
  /**
   * Evaluated geometry (after shape keys and modifiers) of meshes, and of curves/text with a
   * surface (bevel, extrude, fill, text). Treat as immutable.
   */
  mesh?: MeshData;
  /** Base (pre-modifier) geometry. Treat as immutable. */
  baseMesh?: MeshData;
  /** Changes whenever the evaluated mesh changes (for GPU buffer caching). */
  meshKey?: string;
  modifierErrors: { modifierId: string; message: string }[];
  /** Wire display geometry (flat xyz segment pairs, object space), e.g. curve splines. */
  lines?: Float32Array;
  /** Changes whenever `lines` changes. */
  linesKey?: string;
  /** Animated curve/text data (CURVE and FONT objects). */
  curve?: CurveData;
  /** Armature data and evaluated pose (ARMATURE objects). */
  armature?: ArmatureData;
  pose?: ArmaturePose;
  constraintErrors: ConstraintError[];
  /** True when the rigid body simulation drives the transform at this frame. */
  simulated: boolean;
  light?: LightData;
  camera?: CameraData;
  materials: (MaterialData | null)[];
}

export interface EvaluatedScene {
  frame: number;
  objects: EvaluatedObject[];
  byId: Map<string, EvaluatedObject>;
  scene: SceneSettings;
  render: RenderSettings;
  world: WorldSettings;
  activeCamera: EvaluatedObject | null;
  /** Instances from collection instances and particle systems (see `renderItems`). */
  instances: EvaluatedInstance[];
  /** Soft particles of effects (smoke, fire, rain …), drawn over the solid surfaces. */
  sprites: SpriteBatch[];
  /** Non-fatal evaluation problems (drivers, poses, curves, instancing, physics). */
  errors: EvalError[];
}

export interface EvaluateOptions {
  forRender?: boolean;
  /** Object currently in edit mode (modifiers honour `show_in_editmode`, shape keys are off). */
  editObjectId?: string | null;
  /** Live mesh override for an object (e.g. during an interactive edit-mode transform). */
  meshOverrides?: Map<string, MeshData>;
  /** Skip the rigid body simulation (transforms as animated). */
  noPhysics?: boolean;
  /**
   * The shot (id) the scene is evaluated for: only the sets it plays in are visible, with its own
   * world and lights (ShotFilmData, eval/shot-scene.ts), without the plants before its lens
   * (eval/trimmed.ts). Without it the scene is seen as it is.
   */
  shot?: string | null;
  /** What an editor shows before it is stored (a pose or a curve being dragged, a take being recorded). */
  preview?: FramePreview | null;
  /** Only these objects, without copies, particles and simulations: ghosts of other frames, small pictures. */
  only?: ReadonlySet<string>;
}

interface MeshCacheEntry {
  key: string;
  mesh: MeshData;
  errors: EvaluatedObject['modifierErrors'];
  /** Where the painting lies on its faces. */
  spots?: Float32Array;
}

interface CurveCacheEntry {
  key: string;
  token: number;
  result: CurveMeshResult;
}

const fmtMatrix = (m: Mat4 | null | undefined): string => (m ? m.map((x) => x.toFixed(5)).join(',') : 'none');

/**
 * Whether the scene simulates rigid bodies: its world is enabled and an object has an enabled body.
 * The stored objects (Y.Maps of their fields, SceneDoc.createBlock) are read in place, not the frame
 * states' input (eval/frame-input.ts): a document that has no cached input (no live Y.Doc) is then
 * read once per evaluation, by its frame state.
 */
function hasRigidBodies(doc: SceneDoc): boolean {
  if (!doc.getScene().rigidbody_world?.enabled) return false;
  for (const y of doc.map('objects').values()) {
    const body = (y as { get(key: string): unknown }).get('rigid_body') as
      ObjectData['rigid_body'] | undefined;
    if (body?.enabled) return true;
  }
  return false;
}

/**
 * Evaluates the scene at a frame: animation, drivers, parenting, armature poses, constraints,
 * rigid bodies, shape keys, curves/text, modifier stacks and instancing. Keeps caches of
 * evaluated geometry (and the rigid body simulation) so repeated evaluations only recompute what
 * changed.
 */
export class SceneEvaluator {
  private meshCache = new Map<string, MeshCacheEntry>();
  /** Where the painting of an object lies on its faces after the modifiers, while those stay the same. */
  private spotsCache = new Map<string, { by: string; of: MeshData; spots: Float32Array }>();
  private curveCache = new Map<string, CurveCacheEntry>();
  private curveCounter = 0;
  private overrideTokens = new WeakMap<object, number>();
  private overrideCounter = 0;
  /** Wire display of modified wire curves, keyed by the evaluated mesh key. */
  private wireLineCache = new Map<string, { key: string; token: number; lines: Float32Array | null }>();
  readonly rigidBodies = new RigidBodySimulator();
  /** The scene at earlier frames, for cloth, wakes and the like. */
  private readonly history: SceneHistory;

  constructor(private readonly doc: SceneDoc) {
    registerBuiltinModifiers();
    this.history = historyOf(doc);
  }

  clearCache(): void {
    this.meshCache.clear();
    this.spotsCache.clear();
    this.curveCache.clear();
    this.wireLineCache.clear();
    this.rigidBodies.reset();
    this.history.clear();
  }

  /** Segment pairs of the loose edges of an evaluated wire (cached per object and mesh key). */
  private wireLines(id: string, key: string, mesh: MeshData): { lines: Float32Array; token: number } | null {
    let e = this.wireLineCache.get(id);
    if (!e || e.key !== key) {
      const p = mesh.positions;
      const segs = new Float32Array(mesh.looseEdges.length * 3);
      mesh.looseEdges.forEach((v, i) => segs.set([p[v * 3], p[v * 3 + 1], p[v * 3 + 2]], i * 3));
      e = { key, token: ++this.curveCounter, lines: segs.length ? segs : null };
      this.wireLineCache.set(id, e);
    }
    return e.lines ? { lines: e.lines, token: e.token } : null;
  }

  /** Unsimulated world matrices of every object at a frame (no geometry evaluation). */
  transformsAt(frame: number): Map<string, Mat4> {
    return new FrameState(this.doc, frame).allWorldMatrices();
  }

  evaluate(frame: number, opts: EvaluateOptions = {}): EvaluatedScene {
    const doc = this.doc;
    const forRender = !!opts.forRender;
    let simulated: Map<string, Mat4> | null = null;
    const physicsErrors: EvalError[] = [];
    const simulate = (at: number) =>
      this.rigidBodies.evaluate(doc, at, {
        transformsAt: (f) => this.transformsAt(f),
        meshOf: (id) => {
          const o = doc.getObject(id);
          return o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
        },
      });
    if (!opts.noPhysics && !opts.only && hasRigidBodies(doc)) {
      try {
        simulated = simulate(frame);
        // per-object problems (bodies left out, shape fallbacks) do not stop the simulation
        for (const i of this.rigidBodies.issues)
          physicsErrors.push({ source: `rigidbody:${i.objectId}`, message: `${i.level}: ${i.message}` });
      } catch (e) {
        physicsErrors.push({ source: 'rigidbody', message: (e as Error).message });
      }
    }
    const { preview, only } = opts;
    const fs = new FrameState(
      doc,
      frame,
      simulated,
      preview ? { channels: preview.channels, preview } : undefined,
    );
    fs.errors.push(...physicsErrors);
    const shown = only ? fs.objects.filter((o) => only.has(o.id)) : fs.objects;
    for (const o of shown) fs.world(o.id);

    const view = shotScene(doc, opts.shot);
    const materialCache = new Map<string, MaterialData | null>();
    const material = (id: string | null): MaterialData | null => {
      if (!id) return null;
      if (!materialCache.has(id)) {
        const m = fs.get<MaterialData>('material', id);
        materialCache.set(id, m && view ? view.material(m) : m);
      }
      return materialCache.get(id)!;
    };

    // --- curves / text → geometry (cached on the animated curve data)
    const curveResults = new Map<string, CurveCacheEntry | null>();
    const bevelProfile = (cid: string): Vec2[][] | null => {
      const co = fs.byId.get(cid);
      const c = co?.type === 'CURVE' && co.data ? fs.curve(co.data) : null;
      return c
        ? evaluateCurveSplines(c, forRender).map((s) => s.points.map((p): Vec2 => [p[0], p[1]]))
        : null;
    };
    // exact profiles (open vs cyclic splines), scaled by the bevel object's X/Y scale like Blender
    const bevelCurveOf = (cid: string): CurveData | null => {
      const co = fs.byId.get(cid);
      return co?.type === 'CURVE' && co.data ? fs.curve(co.data) : null;
    };
    const bevelScaleOf = (cid: string): Vec2 | null => {
      const s = fs.byId.get(cid)?.scale;
      return s ? [s[0], s[1]] : null;
    };
    const evalCurve = (o: ObjectData): CurveCacheEntry | null => {
      if (curveResults.has(o.id)) return curveResults.get(o.id)!;
      const curve = o.data ? fs.curve(o.data) : null;
      let entry: CurveCacheEntry | null = null;
      if (curve) {
        const bevelObj =
          curve.bevel_mode === 'OBJECT' && curve.bevel_object ? fs.byId.get(curve.bevel_object) : undefined;
        const bevelCurve = bevelObj?.type === 'CURVE' && bevelObj.data ? fs.curve(bevelObj.data) : null;
        const key = [
          o.type,
          forRender ? 'R' : 'V',
          stableStringify(curve),
          bevelCurve ? stableStringify(bevelCurve) : '',
          bevelObj ? `${bevelObj.scale[0]},${bevelObj.scale[1]}` : '',
        ].join('#');
        const cached = this.curveCache.get(o.id);
        // a host's memory check (memory.ts) may refuse the surface of a dense curve or a long text:
        // none is built, nor its wire
        const refused = cached?.key === key ? null : curveMemoryRefusal(o, curve, { forRender, bevelCurve });
        if (refused) fs.errors.push({ source: `curve:${o.id}`, message: refused });
        else if (cached && cached.key === key) entry = cached;
        else {
          const result = curveToMesh(curve, {
            forRender,
            isText: o.type === 'FONT',
            getBevelProfile: bevelProfile,
            getBevelCurve: bevelCurveOf,
            getBevelScale: bevelScaleOf,
          });
          entry = { key, token: ++this.curveCounter, result };
          this.curveCache.set(o.id, entry);
        }
        // curve problems (missing bevel object, surface too dense, …) are reported every evaluation
        for (const message of entry?.result.errors ?? [])
          fs.errors.push({ source: `curve:${o.id}`, message });
      }
      curveResults.set(o.id, entry);
      return entry;
    };

    // --- geometry with shape keys + modifier stacks (dependency aware)
    type MeshResult = {
      mesh: MeshData;
      key: string;
      errors: EvaluatedObject['modifierErrors'];
      base: MeshData;
    };
    const evaluated = new Map<string, MeshResult | null>();
    const inProgress = new Set<string>();

    /**
     * Signature of everything a dependent modifier may read from object `d`, its type included
     * (which disables some modifiers: ModifierContext.getObjectType).
     */
    const depSignature = (d: string): string => {
      const o = fs.byId.get(d);
      if (o?.type !== 'ARMATURE') return depKey(d, o);
      // (every part of a character asks for the same pose)
      let key = armatureKeys.get(d);
      if (key === undefined) armatureKeys.set(d, (key = depKey(d, o)));
      return key;
    };
    const armatureKeys = new Map<string, string>();
    const depKey = (d: string, o: ObjectData | undefined): string => {
      if (!o) return `${d}:missing`;
      const parts = [d, o.type, fmtMatrix(fs.world(d))];
      const r = evalMesh(d);
      parts.push(r ? r.key : 'nomesh');
      if (o.type === 'ARMATURE') {
        const pose = fs.pose(d);
        if (pose) for (const n of pose.order) parts.push(fmtMatrix(pose.bones.get(n)!.matrix));
        // bone data the Armature modifier reads besides the posed matrices (names, rest, deform, envelopes)
        const arm = o.data ? fs.armature(o.data) : null;
        parts.push(arm ? storedKey(arm.bones) : 'noarm');
      } else if (o.type === 'CURVE' && o.data) {
        const c = fs.curve(o.data);
        parts.push(c ? stableStringify(c) : 'nocurve');
      }
      return parts.join(':');
    };

    /** The result with what is painted on the mesh, where that lies on its faces. */
    const paintedResult = (r: MeshResult, paint: MeshPaint | null, spots?: Float32Array): MeshResult =>
      paint && spots ? { ...r, mesh: withPaint(r.mesh, spots, paint), key: `${r.key}|${paint.key}` } : r;

    const evalMesh = (id: string): MeshResult | null => {
      if (evaluated.has(id)) return evaluated.get(id)!;
      const o = fs.byId.get(id);
      if (!o || !o.data || inProgress.has(id)) return null; // missing, no data or dependency cycle
      if (o.type !== 'MESH' && o.type !== 'CURVE' && o.type !== 'FONT') return null;
      inProgress.add(id);
      try {
        const editMode = opts.editObjectId === id;
        let base: MeshData | null = null;
        let baseToken: string;
        let shapeKeys: ShapeKeyData[] = [];
        // what corrections of the armature that moves it do to its surface
        let surfaces: SurfaceShare[] = [];
        if (o.type === 'MESH') {
          const override = opts.meshOverrides?.get(id);
          try {
            base = override ?? doc.getMesh(o.data);
          } catch (e) {
            // a host's memory check refused to decode the stored mesh (mesh/memory.ts): the object
            // has no geometry in this evaluation, and says why
            if (!isMeshMemoryError(e)) throw e;
            fs.errors.push({ source: `mesh:${o.id}`, message: e.message });
            evaluated.set(id, null);
            return null;
          }
          if (override) {
            let t = this.overrideTokens.get(override);
            if (t === undefined) this.overrideTokens.set(override, (t = ++this.overrideCounter));
            baseToken = `o${t}`;
          } else baseToken = `v${doc.meshVersion(o.data)}`;
          if (!editMode) {
            shapeKeys = fs.get<{ shape_keys: ShapeKeyData[] }>('mesh', o.data)?.shape_keys ?? [];
            if (shapeKeys.length) {
              baseToken += `|k${doc.meshAttrVersion(o.data, 'shape_keys')}:${shapeKeys
                .map((k) => `${k.value}${k.mute ? 'm' : ''}${k.relative_key}${k.slider_min}/${k.slider_max}`)
                .join(',')}`;
            }
          }
          if (!editMode) surfaces = surfacesOf(fs, o, frame);
          for (const s of surfaces) baseToken += `|s${s.id}:${s.share.toFixed(5)}`;
          baseToken += `|g${doc.meshAttrVersion(o.data, 'vertex_groups')}`;
        } else {
          const c = evalCurve(o);
          base = c?.result.mesh ?? null;
          baseToken = `c${c?.token ?? 0}`;
          // Blender converts a curve without a surface to its wire (vertices + loose edges) for the
          // modifier stack: SCREW revolves a profile curve, ARRAY repeats it, …
          if (
            !base &&
            c?.result.wire &&
            o.modifiers.some((m) => isModifierEnabled(m, { forRender, editMode }))
          ) {
            base = c.result.wire;
            baseToken += 'w';
          }
        }
        if (!base) {
          evaluated.set(id, null);
          return null;
        }
        // what is painted on the mesh lies over it, whatever the modifiers make of its faces
        const drawnOn = o.type === 'MESH' ? (preview?.paints?.get(o.data) ?? doc.getMeshPaint(o.data)) : null;
        const paint = drawnOn && drawnOn.uvs.length === cornerCount(base.faces) * 2 ? drawnOn : null;
        let paintMap = '';
        if (paint) {
          let t = this.overrideTokens.get(paint.record.uvs);
          if (t === undefined) this.overrideTokens.set(paint.record.uvs, (t = ++this.overrideCounter));
          paintMap = `p${t}`;
        }
        const ctxFlags = { forRender, editMode };
        const active = o.modifiers.filter((m) => isModifierEnabled(m, ctxFlags));
        const hasKeys = shapeKeys.some((k) => !k.mute && k.value !== 0);
        if (active.length === 0 && !hasKeys && !surfaces.length) {
          const r = paintedResult({ mesh: base, key: baseToken, errors: [], base }, paint, paint?.uvs);
          evaluated.set(id, r);
          return r;
        }
        const deps: string[] = [];
        let timeDep = false;
        for (const m of active) {
          deps.push(...modifierDependencies(m));
          if (isModifierTimeDependent(m)) timeDep = true;
        }
        const key: string = [
          baseToken,
          ...(paint ? [paintMap] : []),
          active.map(storedKey).join(),
          timeDep ? `f${frame}` : '',
          deps.map(depSignature).join('|'),
          deps.length ? fmtMatrix(fs.world(id)) : '',
          forRender ? 'R' : 'V',
          editMode ? 'E' : '',
          opts.noPhysics && active.some(modifierHistory) ? 'still' : '',
          // (what a simulation or a trail reads of other frames)
          ...active.flatMap((m) => (modifierHistory(m) ? [this.history.of(id, m, forRender)!.key] : [])),
        ].join('#');
        const cached = this.meshCache.get(id);
        if (cached && cached.key === key) {
          const r = paintedResult(
            { mesh: cached.mesh, key, errors: cached.errors, base },
            paint,
            cached.spots,
          );
          evaluated.set(id, r);
          return r;
        }
        const errors: EvaluatedObject['modifierErrors'] = [];
        let input = base;
        if (hasKeys) {
          const sk = applyShapeKeys(base, shapeKeys);
          input = sk.mesh;
          for (const message of sk.errors) errors.push({ modifierId: 'shape_keys', message });
        }
        // (found by the places the mesh is stored with, whatever is being tried out on it)
        if (surfaces.length) input = surfaced(input, doc.getMesh(o.data)?.positions, o, surfaces);
        const refusals = geometryMemoryRefusals();
        const context: ModifierContext = {
          frame,
          objectMatrix: fs.world(id) ?? identity4(),
          forRender,
          editMode,
          fps: doc.getScene().fps || 24,
          getObjectMesh: (dep) => {
            const r: MeshResult | null = evalMesh(dep);
            return r ? { mesh: r.mesh, matrix: fs.world(dep) ?? identity4() } : null;
          },
          getObjectMatrix: (dep) => fs.world(dep),
          getArmature: (dep) => {
            const pose = fs.pose(dep);
            const matrix = fs.world(dep);
            return pose && matrix ? { pose, matrix } : null;
          },
          getCurvePath: (dep) => {
            const r = fs.curvePath(dep);
            return r ? { path: r.path, matrix: r.matrix } : null;
          },
          // Blender's is_disabled reads the types of the objects a modifier names: a Boolean whose
          // object is a text, a Curve modifier whose curve became a mesh, … are left out
          getObjectType: (dep) => fs.byId.get(dep)?.type ?? null,
          vertexGroups: o.type === 'MESH' ? fs.vertexGroups(o.data) : undefined,
        };
        const past = (i: number) => (opts.noPhysics ? undefined : this.history.of(id, active[i], forRender));
        const res = evaluateModifierStack(input, active, context, past);
        errors.push(...res.errors);
        let spots: Float32Array | undefined;
        if (paint) {
          const run = (mesh: MeshData) => evaluateModifierStack(mesh, active, context, past).mesh;
          const known = this.spotsCache.get(id);
          const by = `${paintMap}#${active.map(storedKey).join()}`;
          if (known?.by === by && sameFaces(known.of, res.mesh)) spots = known.spots;
          else spots = paintAfter(paint, input, res.mesh, run);
          if (spots) this.spotsCache.set(id, { by, of: res.mesh, spots });
          else this.spotsCache.delete(id);
        }
        // a modifier the host's memory check skipped (memory.ts) may fit later, when memory was
        // freed elsewhere: such a result is not kept
        if (geometryMemoryRefusals() !== refusals) this.meshCache.delete(id);
        else this.meshCache.set(id, { key, mesh: res.mesh, errors, spots });
        const r = paintedResult({ mesh: res.mesh, key, errors, base }, paint, spots);
        evaluated.set(id, r);
        return r;
      } finally {
        inProgress.delete(id);
      }
    };

    // what the shot leaves out needs no geometry, but for what something still seen draws copies of
    const copied = view?.hidesAny && !only ? copiedInShot(doc, opts.shot!, view) : null;
    const unseen = new Set<string>();
    const out: EvaluatedObject[] = [];
    const visibleCollections = new Map<string, boolean>();
    const collectionVisible = (cid: string) => {
      if (!visibleCollections.has(cid)) visibleCollections.set(cid, doc.isCollectionVisible(cid));
      return visibleCollections.get(cid)!;
    };
    const inScene = opts.shot ? null : sceneHides(doc);
    for (const o of shown) {
      const away = view ? view.hidden(o) : (inScene?.(o) ?? o);
      const ev: EvaluatedObject = {
        id: o.id,
        name: o.name,
        type: o.type,
        data: o,
        localMatrix: fs.local(o.id),
        worldMatrix: fs.world(o.id) ?? identity4(),
        visible: !away.hide_viewport && collectionVisible(o.collection),
        renderVisible: !away.hide_render && collectionVisible(o.collection),
        modifierErrors: [],
        constraintErrors: fs.constraintErrors.get(o.id) ?? [],
        simulated: !!simulated?.has(o.id),
        materials: (view ? view.slots(o) : o.material_slots).map((s) => material(s)),
      };
      // (clothes that are off need no shape: nobody sees them, and nothing else is made from them)
      const off =
        !ev.visible && !ev.renderVisible && o.id !== opts.editObjectId && wornWith(o.custom_props) !== null;
      if (off || view?.hides(o)) {
        ev.visible = ev.renderVisible = false;
        unseen.add(o.id);
        if (!copied?.has(o.id)) {
          out.push(ev);
          continue;
        }
      }
      if (o.type === 'MESH' || o.type === 'CURVE' || o.type === 'FONT') {
        const r = evalMesh(o.id);
        const c = o.type !== 'MESH' && o.data ? evalCurve(o) : null;
        if (r && c && r.base === c.result.wire && r.mesh.faces.length === 0) {
          // a modified wire curve that is still a wire (ARRAY, MIRROR, deform modifiers …) keeps the
          // wire display, now of the modified edges
          const w = this.wireLines(o.id, r.key, r.mesh);
          if (w) {
            ev.lines = w.lines;
            ev.linesKey = `w${w.token}`;
          }
          ev.modifierErrors = r.errors;
        } else if (r) {
          ev.mesh = r.mesh;
          ev.baseMesh = r.base;
          ev.meshKey = r.key;
          ev.modifierErrors = r.errors;
        }
        if (o.type !== 'MESH' && o.data) {
          ev.curve = fs.curve(o.data) ?? undefined;
          if (c?.result.lines && !ev.mesh && !ev.lines) {
            ev.lines = c.result.lines;
            ev.linesKey = `c${c.token}`;
          }
        }
      } else if (o.type === 'LIGHT' && o.data) {
        const light = fs.get<LightData>('light', o.data) ?? undefined;
        const lit = light && view ? view.light(o.id, light) : light;
        ev.light = lit ?? light;
        const moved = movingPattern(ev.light?.pattern, doc.getScene(), frame);
        if (moved) ev.light = { ...ev.light!, pattern: moved };
        if (light && !lit) ev.visible = ev.renderVisible = false;
      } else if (o.type === 'CAMERA' && o.data) {
        const cam = fs.get<CameraData>('camera', o.data);
        ev.camera = cam ? withFocusObject(cam, ev.worldMatrix, fs, o.id) : undefined;
      } else if (o.type === 'ARMATURE' && o.data) {
        ev.armature = fs.armature(o.data) ?? undefined;
        ev.pose = fs.pose(o.id) ?? undefined;
      }
      out.push(ev);
    }
    // prune cache entries of deleted objects
    for (const id of this.meshCache.keys()) if (!fs.byId.has(id)) this.meshCache.delete(id);
    for (const id of this.spotsCache.keys()) if (!fs.byId.has(id)) this.spotsCache.delete(id);
    for (const id of this.curveCache.keys()) if (!fs.byId.has(id)) this.curveCache.delete(id);
    for (const id of this.wireLineCache.keys()) if (!fs.byId.has(id)) this.wireLineCache.delete(id);

    const byId = new Map(out.map((o) => [o.id, o]));
    let instances: EvaluatedInstance[] = [];
    if (!only && fs.objects.some((o) => o.instance_type === 'COLLECTION' || o.particle_systems?.length)) {
      try {
        const res = expandInstances({ doc, frame, forRender, objects: out, byId, unseen });
        instances = opts.shot ? trimmedFor(doc, opts.shot, res.instances, byId) : res.instances;
        for (const e of res.errors) fs.errors.push({ source: `instances:${e.objectId}`, message: e.message });
      } catch (e) {
        fs.errors.push({ source: 'instances', message: (e as Error).message });
      }
    }
    if (!only && fs.objects.some((o) => crowdOf(o))) {
      try {
        // the members' meshes are found by id like those of objects, but are none of the scene's objects
        const res = evaluateCrowds({ doc, frame, objects: out, byId });
        instances = [...instances, ...res.instances];
        for (const v of res.variants) byId.set(v.id, v);
      } catch (e) {
        fs.errors.push({ source: 'crowd', message: (e as Error).message });
      }
    }
    let sprites: SpriteBatch[] = [];
    if (!only && hasEmitters(fs.objects)) {
      try {
        const simulatedAt = (f: number) => (simulated && f !== frame ? simulate(f) : simulated);
        const res = evaluateEffects({ doc, frame, forRender, fs, objects: out, byId, simulatedAt });
        sprites = res.sprites;
        if (res.instances.length) instances = [...instances, ...res.instances];
        fs.errors.push(...res.errors);
      } catch (e) {
        fs.errors.push({ source: 'fx', message: (e as Error).message });
      }
    }
    const scene = doc.getScene();
    const sceneWorld = fs.get<WorldSettings>('world', 'world') ?? doc.getWorld();
    const world = groundedWorld(
      doc,
      movingWorld(view ? view.world(sceneWorld) : sceneWorld, scene, frame),
      frame,
      opts.shot,
      view,
    );
    const activeCamera = scene.camera ? (byId.get(scene.camera) ?? null) : null;
    return {
      frame,
      objects: out,
      byId,
      scene,
      render: doc.getRender(),
      world,
      activeCamera,
      instances,
      sprites,
      errors: fs.errors,
    };
  }
}

/** Seconds of the scene that have gone by at a frame. */
const secondsAt = (scene: SceneSettings, frame: number): number =>
  (frame - scene.frame_start) / (scene.fps || 24);

/** A pattern in the light as it has moved by a frame: leaves in the wind, water; null: it stands still. */
const movingPattern = (
  p: LightPattern | null | undefined,
  scene: SceneSettings,
  frame: number,
): LightPattern | null => (p?.speed ? { ...p, time: secondsAt(scene, frame) } : null);

/** The world with its clouds as far as the wind has carried them at a frame, and what its sun shines through. */
function movingWorld(world: WorldSettings, scene: SceneSettings, frame: number): WorldSettings {
  const c = world.clouds?.speed && world.environment === 'SKY' ? world.clouds : null;
  const pattern = movingPattern(world.sun_pattern, scene, frame);
  if (!c && !pattern) return world;
  return {
    ...world,
    ...(c && { clouds: { ...c, time: secondsAt(scene, frame) } }),
    ...(pattern && { sun_pattern: pattern }),
  };
}

/**
 * Depth of field with a focus object (Blender BKE_camera_object_dof_distance): the focus distance
 * becomes the depth of the object's origin along the camera's view axis at this frame.
 */
export function withFocusObject(
  cam: CameraData,
  camWorld: Mat4,
  fs: FrameState,
  cameraObjectId: string,
): CameraData {
  const focusId = cam.dof_focus_object;
  if (!focusId) return cam;
  const target = fs.byId.has(focusId) ? fs.world(focusId) : null;
  if (!target) {
    if (cam.dof_use)
      fs.errors.push({
        source: `camera:${cameraObjectId}`,
        message: `depth of field focus object '${focusId}' not found: using dof_focus_distance`,
      });
    return cam;
  }
  const [zx, zy, zz] = [camWorld[8], camWorld[9], camWorld[10]];
  const len = Math.hypot(zx, zy, zz) || 1;
  const depth =
    Math.abs(
      zx * (camWorld[12] - target[12]) + zy * (camWorld[13] - target[13]) + zz * (camWorld[14] - target[14]),
    ) / len;
  return { ...cam, dof_focus_distance: depth };
}

const histories = new WeakMap<object, SceneHistory>();
/** The earlier frames of a document, shared by its evaluators. */
function historyOf(doc: SceneDoc): SceneHistory {
  const at = doc.ydoc ?? doc;
  let h = histories.get(at);
  if (!h) histories.set(at, (h = new SceneHistory(doc)));
  return h;
}

/** One-shot evaluation helper (no caching across calls). */
export function evaluateScene(doc: SceneDoc, frame: number, opts?: EvaluateOptions): EvaluatedScene {
  return new SceneEvaluator(doc).evaluate(frame, opts);
}
