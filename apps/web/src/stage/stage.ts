import { effect, untracked } from '@preact/signals';
import {
  armatureOf,
  multiply4,
  type Mat4,
  type ObjectData,
  type PathPoint,
  type Vec3,
  type VertexGroupData,
  readSet,
} from '@3d-editor/core';
import { toast } from '../app/store';
import { lastOperator } from '../editor/runner';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import type { ViewportEngine } from '../viewport/engine';
import type { ModalKind, ModalTool } from '../viewport/modal-transform';
import {
  boneShapes,
  chosenShapeAt,
  followedBone,
  nearestMiddle,
  nearestShape,
  projectShapes,
  shapesInRect,
  type BoneShape,
  type ProjectedShape,
} from './bone-shapes';
import { Ghosts, ghostFrames } from './ghosts';
import type { ScreenPoint, StageTools } from './hooks';
import { paintBones, paintPaths } from './overlay-paint';
import { Paths } from './paths';
import { paintSpots } from './sets/paint-spots';
import { spotsShown } from './sets/places';
import { paintWind, windShown } from './effects/wind-arrows';
import { chooseBones, clearPose, copyPose, keyPose, pastePose, unkeyPose } from './pose-actions';
import { PinMarks, PinTransform, type PinMark } from './pin-marks';
import { chosenPin } from '../ui/time/pins';
import { PoseTransform, editPose, plantedByDefault } from './pose-modal';
import { FixBrush } from './fix-brush';
import { poseClipboard, poseStateOf } from './pose-state';
import { endTake } from './record/recorder';
import type { MenuItem } from '../editor/menus';
import './stage.css';

/*
 * The animation tools of the viewport: bones to take hold of, ghosts of the neighbouring poses, motion
 * paths. Bones and paths are drawn on a canvas over the picture, in the pixels of the screen: crisp at any
 * zoom, and what is drawn is exactly what a click is measured against.
 */

/** Pixels within which a bone's shape is hit: by a mouse, by a finger. */
const REACH = 7;
const TOUCH_REACH = 20;
/** Ghosts are made this long after the last change, so that they never slow a drag down. */
const GHOST_PAUSE_MS = 140;

export function createStage(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): StageTools {
  return new Stage(engine, session, host);
}

class Stage implements StageTools {
  private readonly canvas = document.createElement('canvas');
  private readonly ghosts: Ghosts;
  private readonly paths: Paths;
  private readonly disposers: (() => void)[] = [];
  private raf = 0;
  private ghostTimer: ReturnType<typeof setTimeout> | undefined;
  /** The shapes of the evaluated scene drawn last. */
  private shapes: { of: unknown; list: BoneShape[]; follows: Map<string, string> } | null = null;
  private pixels: ProjectedShape[] = [];
  private readonly pinMarks: PinMarks;
  /** The mark of a pin under the last press. */
  private held: PinMark | null = null;
  /** The bone under the last press. */
  private grabbed: string | null = null;
  /** The brush on the surface, in place of the bones. */
  pen: FixBrush | null = null;
  private readonly weights = new WeakMap<object, Float32Array>();

  constructor(
    private readonly engine: ViewportEngine,
    private readonly session: ProjectSession,
    host: HTMLElement,
  ) {
    const { canvas } = this;
    canvas.className = 'stage-overlay';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.testid = 'stage-overlay';
    host.append(canvas);
    this.ghosts = new Ghosts(session.doc);
    this.paths = new Paths(session.doc);
    this.pinMarks = new PinMarks(session);
    engine.overlay.add(this.ghosts.group);
    engine.onAfterRender.add(this.paint);

    const s = session;
    const pose = poseStateOf(s);
    this.disposers.push(
      () => engine.onAfterRender.delete(this.paint),
      // a pin that was dragged, or a correction, needs no panel over the character either
      effect(() => {
        if (s.state.$mode.value === 'POSE' && /^anim\.(?:pin|fix)/.test(lastOperator.value?.id ?? ''))
          lastOperator.value = null;
      }),
      // Pose Mode is for the active armature: another object made active ends it, a part of a character
      // makes that character's rig the one that is posed
      effect(() => {
        const mode = s.state.$mode.value;
        const id = s.state.$activeId.value;
        if (mode !== 'POSE') return;
        // the panel of an operator that ran before would lie over the character
        lastOperator.value = null;
        untracked(() => {
          const o = id ? s.doc.getObject(id) : null;
          if (o?.type === 'ARMATURE') return;
          const rig = o && armatureOf(s.doc, o);
          if (rig) this.choose(rig, []);
          else s.state.mode = 'OBJECT';
        });
      }),
      // a brush on the surface is for the figure it was chosen for
      effect(() => {
        const on = s.state.$mode.value === 'POSE' && pose.brush.value !== null;
        if (!on) pose.brush.value = null;
        untracked(() => {
          if (on) this.pen ??= new FixBrush(engine, s, host);
          else {
            this.pen?.dispose();
            this.pen = null;
          }
          engine.requestRender();
          this.schedule();
        });
      }),
      effect(() => {
        void s.state.$activeId.value;
        untracked(() => (pose.brush.value = null));
      }),
      // bones of the armature that was active before are no longer chosen
      effect(() => {
        const id = s.state.$activeId.value;
        void sceneRevisionOf(s).value;
        untracked(() => {
          const o = id ? s.doc.getObject(id) : null;
          const arm = o?.type === 'ARMATURE' && o.data ? s.doc.getArmature(o.data) : null;
          const names = new Set(arm?.bones.map((b) => b.name));
          const now = pose.bones.peek();
          if (now.some((b) => !names.has(b))) pose.bones.value = now.filter((b) => names.has(b));
        });
      }),
      effect(() => {
        void pose.bones.value;
        void pose.hover.value;
        void pose.pins.value;
        void chosenPin(s).value;
        void pose.show.value;
        void s.state.$mode.value;
        void s.state.$autoKeying.value;
        this.schedule();
      }),
      effect(() => {
        const mixing = pose.mixing.value;
        const trying = pose.trying.value;
        untracked(() =>
          engine.setPreview(
            mixing
              ? { poses: new Map([[mixing.object, mixing.pose]]) }
              : trying && { fixes: new Map([[trying.object, trying.fixes]]) },
          ),
        );
      }),
      effect(() => {
        void s.state.$mode.value;
        void s.state.$activeId.value;
        void s.state.$frame.value;
        void sceneRevisionOf(s).value;
        void s.view.playing.value;
        void s.view.overlays.value;
        void pose.ghosts.value;
        this.ghostsLater();
      }),
      effect(() => {
        void s.state.$mode.value;
        void s.state.$selectedIds.value;
        void s.state.$activeId.value;
        void sceneRevisionOf(s).value;
        void pose.bones.value;
        void pose.paths.value;
        void spotsShown(s.view).value;
        void windShown(s.view).value;
        void s.view.playing.value;
        this.schedule();
      }),
    );
  }

  dispose(): void {
    endTake(false);
    for (const d of this.disposers) d();
    this.pen?.dispose();
    cancelAnimationFrame(this.raf);
    clearTimeout(this.ghostTimer);
    this.engine.overlay.remove(this.ghosts.group);
    this.ghosts.dispose();
    this.canvas.remove();
  }

  // ---------------------------------------------------------------- what is there

  private get posing(): boolean {
    return this.session.state.$mode.peek() === 'POSE';
  }

  private rig(): ObjectData | null {
    const id = this.session.state.$activeId.peek();
    const o = id ? this.session.doc.getObject(id) : null;
    return o?.type === 'ARMATURE' ? o : null;
  }

  /** The bones drawn, in world space, of the scene the canvas shows. */
  private bones(): BoneShape[] {
    const rig = this.rig();
    const show = poseStateOf(this.session).show.peek();
    const ev = rig ? this.engine.ev?.byId.get(rig.id) : null;
    if (!rig || !ev?.pose || !this.posing) return [];
    const of = `${show}`;
    if (this.shapes?.of !== ev || this.shapes === null) {
      const follows = new Map<string, string>();
      for (const [name, b] of Object.entries(rig.pose?.bones ?? {})) {
        const other = followedBone(rig.id, b);
        if (other) follows.set(name, other);
      }
      this.shapes = {
        of: ev,
        list: boneShapes(ev.worldMatrix as Mat4, ev.pose, (n) => of !== 'ALL' && follows.has(n)),
        follows,
      };
    }
    return this.shapes.list;
  }

  // ---------------------------------------------------------------- drawing

  private schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  private readonly paint = (): void => {
    const { engine, session: s, canvas } = this;
    const { width, height } = engine;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(width * dpr), Math.round(height * dpr)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    this.pixels = [];
    if (!s.view.overlays.peek()) return;
    const project = (p: Vec3) => engine.project(p);
    const pose = poseStateOf(s);
    const frame = s.state.$frame.peek();
    const playing = s.view.playing.peek();

    if (pose.paths.peek()) {
      if (!playing) this.paths.want(this.pathPoints(), frame, String(sceneRevisionOf(s).peek()));
      if (this.paths.step() || this.paths.busy) this.schedule();
      paintPaths(g, this.paths.shown, project, frame);
    } else this.paths.clear();

    if (this.posing && !playing && !this.pen && pose.show.peek() !== 'NONE') {
      const shapes = this.bones();
      this.pixels = projectShapes(shapes, project);
      paintBones(g, shapes, this.pixels, {
        chosen: pose.bones.peek(),
        hover: pose.hover.peek(),
        pinned: this.pins(),
      });
    }
    const rig = this.posing && !playing && !this.pen ? this.rig() : null;
    if (rig) this.pinMarks.paint(g, rig.id, project);
    else this.pinMarks.clear();
    const spots = spotsShown(s.view).peek();
    const filming = s.view.filmPicture.peek() !== null || s.view.finder.peek();
    const set = spots && !playing && !filming ? readSet(s.doc, spots.set) : null;
    canvas.dataset.spots = String(set ? paintSpots(g, set, spots!.hover, project, engine) : 0);
    const { pose: view } = engine;
    canvas.dataset.wind = String(
      windShown(s.view).peek() && !filming
        ? paintWind(g, s.doc, frame, [view.target.x, view.target.y, view.target.z], view.distance, project)
        : 0,
    );
    canvas.dataset.bones = String(this.pixels.length);
    // where the active bone is taken hold of (browser tests press there)
    const active = this.pixels.find((p) => p.name === pose.bones.peek().at(-1));
    const at = active && (/^(hand|foot|hips)/i.test(active.name) ? active.head : active.tail);
    if (at) canvas.dataset.active = `${Math.round(at.x)},${Math.round(at.y)}`;
    else delete canvas.dataset.active;
    const pin = this.pinMarks.place(chosenPin(s).peek()?.id);
    if (pin) canvas.dataset.pin = `${Math.round(pin.x)},${Math.round(pin.y)}`;
    else delete canvas.dataset.pin;
  };

  /** What the paths follow: hands and feet at the wrist and ankle, other bones at their tip, objects. */
  private pathPoints(): PathPoint[] {
    const { state } = this.session;
    const rig = this.rig();
    if (this.posing && rig)
      return poseStateOf(this.session)
        .bones.peek()
        .slice(-6)
        .map((bone) => ({
          object: rig.id,
          bone,
          end: /^(hand|foot|hips|root|paw)/i.test(bone) ? 'head' : 'tail',
        }));
    return state.$selectedIds
      .peek()
      .filter((id) => this.session.doc.getObject(id))
      .slice(-6)
      .map((object) => ({ object }));
  }

  private ghostsLater(): void {
    clearTimeout(this.ghostTimer);
    const s = this.session;
    const set = poseStateOf(s).ghosts.peek();
    const rig = this.rig();
    if (!set.on || !rig || s.view.playing.peek() || !s.view.overlays.peek()) {
      if (this.ghosts.any) {
        this.ghosts.clear();
        this.engine.requestRender();
      }
      return;
    }
    this.ghostTimer = setTimeout(() => {
      const frame = s.state.$frame.peek();
      const frames = ghostFrames(s.doc, rig.id, frame, set);
      if (this.ghosts.show(rig.id, frames, String(sceneRevisionOf(s).peek()))) this.engine.requestRender();
    }, GHOST_PAUSE_MS);
  }

  // ---------------------------------------------------------------- choosing

  private choose(rig: ObjectData, bones: readonly string[]): void {
    const { state } = this.session;
    state.selectedIds = [rig.id];
    state.activeId = rig.id;
    poseStateOf(this.session).bones.value = bones;
  }

  /** The bone at a place of the screen: its shape, or the part of a body that follows it. */
  private at(p: ScreenPoint, touch: boolean): { rig: ObjectData; bone: string } | null {
    const rig = this.rig();
    const reach = touch ? TOUCH_REACH : REACH;
    const chosen = chosenShapeAt(this.pixels, poseStateOf(this.session).bones.peek(), p.x, p.y, reach);
    if (rig && chosen) return { rig, bone: chosen };
    const near = nearestShape(this.pixels, p.x, p.y, reach);
    if (rig && near && near.distance <= (touch ? 10 : 4)) return { rig, bone: near.name };
    const body = this.bodyAt(p);
    if (body) return body;
    const bone = near?.name ?? nearestMiddle(this.pixels, p.x, p.y, reach);
    return rig && bone ? { rig, bone } : null;
  }

  private bodyAt(p: ScreenPoint): { rig: ObjectData; bone: string } | null {
    const { engine } = this;
    const { doc } = this.session;
    for (const hit of engine.rayAt(p.x, p.y).intersectObjects(engine.objects.pickables(), false)) {
      if (hit.object.userData.pickProxy) continue;
      let at: typeof hit.object | null = hit.object;
      while (at && !at.userData.objectId) at = at.parent;
      const o = at ? doc.getObject(at.userData.objectId as string) : null;
      const rig = o && armatureOf(doc, o);
      if (!o || !rig) return null;
      const face =
        hit.faceIndex == null ? undefined : engine.objects.views.get(o.id)?.triFace?.[hit.faceIndex];
      const bone = this.boneOfPart(o, rig, face);
      return bone ? { rig, bone } : null;
    }
    return null;
  }

  /** The bone a part hangs on, or that pulls most at a face of it. */
  private boneOfPart(o: ObjectData, rig: ObjectData, face: number | undefined): string | null {
    const { doc } = this.session;
    const mesh = this.engine.ev?.byId.get(o.id)?.mesh;
    const corners = face === undefined ? undefined : mesh?.faces[face];
    const sums = new Map<string, number>();
    if (corners && o.data)
      for (const group of doc.getVertexGroups(o.data)) {
        const w = this.weightsOf(group);
        let sum = 0;
        for (const v of corners) sum += w[v] ?? 0;
        if (sum <= 0) continue;
        // a helper's share belongs to the bone it follows
        const name = followedBone(rig.id, rig.pose?.bones[group.name]) ?? group.name;
        sums.set(name, (sums.get(name) ?? 0) + sum);
      }
    const best = [...sums].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best && rig.pose?.bones[best]) return best;
    for (let at: ObjectData | null = o; at; at = at.parent ? doc.getObject(at.parent) : null)
      if (at.parent === rig.id) return at.parent_type === 'BONE' && at.parent_bone ? at.parent_bone : null;
    return null;
  }

  private weightsOf(g: VertexGroupData): Float32Array {
    let w = this.weights.get(g.weights);
    if (!w) this.weights.set(g.weights, (w = new Float32Array(g.weights.slice().buffer)));
    return w;
  }

  grabs(p: ScreenPoint, touch: boolean): boolean {
    this.grabbed = null;
    if (this.pen) return false;
    this.held = this.pinMarks.hit(p, touch);
    if (this.held) {
      // a finger takes hold of the chosen one only: else it turns the view
      const chosen = chosenPin(this.session).peek();
      return !touch || (chosen?.arm === this.held.arm && chosen.id === this.held.id);
    }
    const hit = this.at(p, touch);
    if (!hit) return false;
    const mine = hit.rig.id === this.session.state.$activeId.peek();
    const chosen = mine && poseStateOf(this.session).bones.peek().includes(hit.bone);
    if (touch ? !chosen : !mine) return false;
    this.grabbed = hit.bone;
    return true;
  }

  click(p: ScreenPoint, extend: boolean, touch: boolean): void {
    this.grabbed = null;
    this.held = null;
    if (this.pen) return;
    const mark = this.pinMarks.hit(p, touch);
    chosenPin(this.session).value = mark && { arm: mark.arm, id: mark.id };
    if (mark) return;
    const hit = this.at(p, touch);
    const state = poseStateOf(this.session);
    if (!hit) {
      if (!extend) state.bones.value = [];
      return;
    }
    const mine = hit.rig.id === this.session.state.$activeId.peek();
    if (!mine) return this.choose(hit.rig, [hit.bone]);
    const now = state.bones.peek();
    if (!extend) state.bones.value = [hit.bone];
    // Shift takes the active bone out, makes a chosen one active, adds another
    else if (now[now.length - 1] === hit.bone) state.bones.value = now.slice(0, -1);
    else state.bones.value = [...now.filter((b) => b !== hit.bone), hit.bone];
  }

  box(r: { x0: number; y0: number; x1: number; y1: number }, extend: boolean, subtract: boolean): void {
    const inside = shapesInRect(this.pixels, r);
    const { bones } = poseStateOf(this.session);
    const now = bones.peek();
    if (subtract) bones.value = now.filter((b) => !inside.includes(b));
    else bones.value = extend ? [...now.filter((b) => !inside.includes(b)), ...inside] : inside;
  }

  hover(p: ScreenPoint | null): void {
    const hit = p && !this.pen && this.at(p, false);
    const name = hit && hit.rig.id === this.session.state.$activeId.peek() ? hit.bone : null;
    const { hover } = poseStateOf(this.session);
    if (hover.peek() !== name) hover.value = name;
  }

  // ---------------------------------------------------------------- posing

  /** Hands and feet that stay where they are. */
  private pins(): string[] {
    const own = poseStateOf(this.session).pins.peek();
    if (own) return [...own];
    const rig = this.rig();
    const base = rig && this.defaultPins.get(rig.data ?? '');
    if (base) return base;
    const edit = rig && editPose(this.session, rig.id, this.session.state.$frame.peek())?.edit;
    const list = edit ? plantedByDefault(edit) : [];
    if (rig?.data && edit) this.defaultPins.set(rig.data, list);
    return list;
  }
  private readonly defaultPins = new Map<string, string[]>();

  transform(kind: ModalKind, mouse: ScreenPoint): ModalTool | null {
    const rig = this.rig();
    const { bones, mixing } = poseStateOf(this.session);
    mixing.value = null;
    const { held } = this;
    this.held = null;
    if (held) {
      chosenPin(this.session).value = { arm: held.arm, id: held.id };
      return new PinTransform(this.engine, this.session, this.pinMarks, held, mouse);
    }
    if (this.grabbed && !bones.peek().includes(this.grabbed)) bones.value = [this.grabbed];
    // the bone under the pointer leads: its place is the pivot
    else if (this.grabbed) bones.value = [...bones.peek().filter((b) => b !== this.grabbed), this.grabbed];
    this.grabbed = null;
    if (!rig || !bones.peek().length) return null;
    const tool = new PoseTransform(this.engine, this.session, rig.id, bones.peek(), kind, mouse, this.pins());
    return tool.isEmpty ? null : tool;
  }

  gizmo(kind: ModalKind) {
    if (this.pen) return null;
    const rig = this.rig();
    const ev = rig ? this.engine.ev?.byId.get(rig.id) : null;
    const name = poseStateOf(this.session).bones.peek().at(-1);
    const bone = name ? ev?.pose?.bones.get(name) : undefined;
    if (!ev || !bone) return null;
    const world = multiply4(ev.worldMatrix, bone.matrix);
    const tip = kind === 'translate' && !/^(hand|foot|paw|hoof|root|hips|pelvis)/i.test(bone.name);
    const y = tip ? bone.length : 0;
    const position: [number, number, number] = [
      world[12] + world[4] * y,
      world[13] + world[5] * y,
      world[14] + world[6] * y,
    ];
    // turning and sizing go by the bone's own axes, moving by the world's
    const quaternion: [number, number, number, number] =
      kind === 'translate' ? [0, 0, 0, 1] : PoseTransform.frameOf(ev.worldMatrix, bone.matrix);
    return { position, quaternion };
  }

  menu(): MenuItem[] {
    const s = this.session;
    const state = poseStateOf(s);
    const some = () => state.bones.peek().length > 0;
    const copied = () => poseClipboard.peek() !== null;
    const sep: MenuItem = { sep: true };
    return [
      { label: 'Key Pose', shortcut: 'I', action: () => keyPose(s) },
      { label: 'Delete Keys at This Frame', shortcut: 'Alt+I', action: () => unkeyPose(s) },
      sep,
      { label: 'Copy Pose', shortcut: 'Ctrl+C', action: () => copyPose(s) },
      { label: 'Paste Pose', shortcut: 'Ctrl+V', enabled: copied, action: () => pastePose(s) },
      {
        label: 'Paste Mirrored',
        shortcut: 'Ctrl+Shift+V',
        enabled: copied,
        action: () => pastePose(s, true),
      },
      sep,
      { label: 'Clear Location', shortcut: 'Alt+G', action: () => clearPose(s, 'location') },
      { label: 'Clear Rotation', shortcut: 'Alt+R', action: () => clearPose(s, 'rotation_euler') },
      { label: 'Clear Scale', shortcut: 'Alt+S', action: () => clearPose(s, 'scale') },
      { label: 'Back to Rest', action: () => clearPose(s, 'all') },
      sep,
      { label: 'Select All', shortcut: 'A', action: () => chooseBones(s, 'ALL') },
      { label: 'Select None', shortcut: 'Alt+A', enabled: some, action: () => chooseBones(s, 'NONE') },
      {
        label: 'Select Other Side',
        shortcut: 'Shift+M',
        enabled: some,
        action: () => chooseBones(s, 'MIRROR'),
      },
      { label: 'Select Parent', shortcut: '[', enabled: some, action: () => chooseBones(s, 'PARENT') },
      { label: 'Select Child', shortcut: ']', enabled: some, action: () => chooseBones(s, 'CHILD') },
      sep,
      {
        label: 'Ghosts',
        checked: () => state.ghosts.peek().on,
        action: () => (state.ghosts.value = { ...state.ghosts.peek(), on: !state.ghosts.peek().on }),
      },
      {
        label: 'Motion Paths',
        checked: () => state.paths.peek(),
        action: () => (state.paths.value = !state.paths.peek()),
      },
    ];
  }

  sphere() {
    const { bones } = poseStateOf(this.session);
    const all = this.bones();
    const chosen = all.filter((b) => bones.peek().includes(b.name));
    const at = (chosen.length ? chosen : all).flatMap((b) => [b.head, b.tail]);
    if (!at.length) return null;
    const mid = (i: number) => (Math.min(...at.map((p) => p[i])) + Math.max(...at.map((p) => p[i]))) / 2;
    const center: Vec3 = [mid(0), mid(1), mid(2)];
    const far = Math.max(...at.map((p) => Math.hypot(...p.map((v, i) => v - center[i]))));
    return { center, radius: Math.max(0.05, far * (chosen.length ? 1.8 : 1.1)) };
  }

  key(combo: string): boolean {
    const s = this.session;
    if (this.pen?.key(combo)) return true;
    const act = KEYS[combo];
    if (act) {
      act(s);
      return true;
    }
    // keys of Object Mode that would act on the whole character do nothing here
    if (OBJECT_ONLY.has(combo)) {
      toast('That works on objects: leave Pose Mode first (Tab)');
      return true;
    }
    return false;
  }
}

const KEYS: Record<string, (s: ProjectSession) => unknown> = {
  A: (s) => chooseBones(s, 'ALL'),
  'Alt+A': (s) => chooseBones(s, 'NONE'),
  'Ctrl+I': (s) => chooseBones(s, 'INVERT'),
  'Shift+M': (s) => chooseBones(s, 'MIRROR'),
  '[': (s) => chooseBones(s, 'PARENT'),
  ']': (s) => chooseBones(s, 'CHILD'),
  I: keyPose,
  'Alt+I': unkeyPose,
  'Alt+G': (s) => clearPose(s, 'location'),
  'Alt+R': (s) => clearPose(s, 'rotation_euler'),
  'Alt+S': (s) => clearPose(s, 'scale'),
  'Ctrl+C': copyPose,
  'Ctrl+V': (s) => pastePose(s),
  'Ctrl+Shift+V': (s) => pastePose(s, true),
};

const OBJECT_ONLY = new Set(['X', 'Delete', 'Shift+D', 'Alt+D', 'Shift+A', 'Ctrl+J', 'Ctrl+A']);
