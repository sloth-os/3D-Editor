import { effect, untracked } from '@preact/signals';
import { transformPoint3, type Mat4, type Vec3 } from '@3d-editor/core';
import { toast, workspace } from '../../app/store';
import { viewport } from '../../editor/editor';
import type { MenuItem } from '../../editor/menus';
import { lastOperator } from '../../editor/runner';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { showSide } from '../../ui/panels';
import { activeBones, entryOf } from '../../ui/properties/DataTab';
import { activePropertiesTab } from '../../ui/properties/active-tab';
import type { ViewportEngine } from '../../viewport/engine';
import type { ModalKind, ModalTool } from '../../viewport/modal-transform';
import { run } from '../act';
import type { ChoiceTools, ModeTools, ScreenPoint } from '../hooks';
import { BoneBar } from './BoneBar';
import {
  addBone,
  chooseMany,
  parentToActive,
  removeBones,
  rollToView,
  setParent,
  setRoll,
  subdivide,
  symmetrize,
} from './bone-actions';
import { BoneTransform, type Make } from './bone-modal';
import { boneAt, flatten, jointAt, paintSkeleton, seen, type FlatSkeleton } from './bone-paint';
import {
  boneEditStateOf,
  bonesIn,
  endKey,
  endsIn,
  endsOfBones,
  meantBones,
  mirrors,
  rigOfActive,
  wholeJoints,
  type BoneEditState,
} from './bone-state';

/*
 * Armature Edit Mode: the skeleton at rest, its joints to take hold of. The skeleton is drawn on a canvas
 * over the picture; the figure is shown at rest as long as the mode lasts, its pose stays as it is.
 */

const REACH = 9;
const TOUCH_REACH = 22;

export function createTools(engine: ViewportEngine, session: ProjectSession, host: HTMLElement): ModeTools {
  const edit = new BoneEditor(engine, session, host);
  return {
    choice: edit,
    ownTools: true,
    Bar: () => <BoneBar s={session} />,
    menu: () => edit.menu(),
    key: (k) => edit.key(k),
    sphere: () => edit.sphere(),
    dispose: () => edit.dispose(),
  };
}

type Hit = { ends: Set<string>; active: string } | null;

class BoneEditor implements ChoiceTools {
  private readonly canvas = document.createElement('canvas');
  private readonly state: BoneEditState;
  private readonly disposers: (() => void)[] = [];
  private flat: FlatSkeleton = { bones: [], joints: [] };
  private raf = 0;
  private over: string | null = null;
  private grabbed: Hit = null;
  /** The next gesture draws new bones out of the chosen ends. */
  private growing = false;

  constructor(
    private readonly engine: ViewportEngine,
    private readonly session: ProjectSession,
    host: HTMLElement,
  ) {
    const { canvas } = this;
    canvas.className = 'stage-overlay';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.testid = 'bones-overlay';
    host.append(canvas);
    const state = (this.state = boneEditStateOf(session));
    lastOperator.value = null;
    // names, parents and all numbers are in the Data tab
    showSide(workspace.peek(), 'properties');
    activePropertiesTab.value = 'data';
    engine.onAfterRender.add(this.paint);
    this.disposers.push(
      () => engine.onAfterRender.delete(this.paint),
      effect(() => {
        const id = session.state.$activeId.value;
        void sceneRevisionOf(session).value;
        untracked(() => {
          const rig = rigOfActive(session);
          if (!rig) {
            if (session.state.mode === 'EDIT_ARMATURE') session.state.mode = 'OBJECT';
            return;
          }
          engine.setPreview({ rest: new Set([id!]) });
          // bones that are gone are no longer chosen
          const names = new Set(rig.arm.bones.map((b) => b.name));
          const kept = [...state.ends.peek()].filter((k) => names.has(k.slice(5)));
          const whole = wholeJoints(rig.arm.bones, kept);
          if (whole.size !== state.ends.peek().size) state.ends.value = whole;
          const active = state.active.peek();
          if (active !== null && !names.has(active)) state.active.value = null;
        });
        this.schedule();
      }),
      // the Data tab is about the same bone
      effect(() => {
        const name = state.active.value;
        untracked(() => {
          const rig = rigOfActive(session);
          if (!rig || name === null) return;
          const all = rig.arm.bones.map((b) => b.name);
          if (all.includes(name) && activeBones.peek()[rig.object.id]?.name !== name)
            activeBones.value = { ...activeBones.peek(), [rig.object.id]: entryOf(all, name) };
        });
      }),
      effect(() => {
        const listed = activeBones.value;
        untracked(() => {
          const rig = rigOfActive(session);
          const name = rig && listed[rig.object.id]?.name;
          if (!rig || !name || name === state.active.peek()) return;
          if (!rig.arm.bones.some((b) => b.name === name)) return;
          state.active.value = name;
          state.ends.value = endsOfBones(rig.arm.bones, [name]);
        });
      }),
      effect(() => {
        void state.ends.value;
        void state.active.value;
        void state.names.value;
        void state.axes.value;
        void state.live.value;
        this.schedule();
      }),
    );
  }

  dispose(): void {
    for (const d of this.disposers) d();
    cancelAnimationFrame(this.raf);
    this.state.live.value = null;
    this.state.grow.value = false;
    this.engine.setPreview(null);
    this.canvas.remove();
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
    const { engine, session, canvas, state } = this;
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
    const rig = rigOfActive(session);
    if (!rig) return;
    const bones = state.live.peek() ?? rig.arm.bones;
    const world = [...session.doc.worldMatrix(rig.object.id)] as unknown as Mat4;
    this.flat = flatten(bones, world, (p) => engine.project(p));
    paintSkeleton(g, this.flat, bones, {
      ends: state.ends.peek(),
      active: state.active.peek(),
      hover: this.over,
      names: state.names.peek(),
      axes: state.axes.peek(),
    });
    // where joints are (browser tests take hold of them there)
    canvas.dataset.joints = JSON.stringify(
      this.flat.joints
        .filter((j) => seen(j.at))
        .map((j) => [`${j.ends[0].bone} ${j.ends[0].end}`, Math.round(j.at.x), Math.round(j.at.y)]),
    );
  };

  // ---------------------------------------------------------------- choosing

  private hitAt(p: ScreenPoint, touch: boolean): Hit {
    const reach = touch ? TOUCH_REACH : REACH;
    const bones = rigOfActive(this.session)?.arm.bones ?? [];
    const joint = jointAt(this.flat, p.x, p.y, reach, this.state.ends.peek());
    // (a finger on the middle of a short bone means the bone, not one of its ends)
    const name = boneAt(this.flat, p.x, p.y, touch ? 8 : 3);
    const inside = name !== null && this.towardsMiddle(name, p);
    if (joint && !(inside && touch)) {
      const { active } = this.state;
      const own = joint.ends.map((e) => e.bone);
      return {
        ends: new Set(joint.ends.map((e) => endKey(e.bone, e.end))),
        active: own.includes(active.peek() ?? '') ? active.peek()! : own[0],
      };
    }
    return name ? { ends: endsOfBones(bones, [name]), active: name } : null;
  }

  private towardsMiddle(name: string, p: ScreenPoint): boolean {
    const b = this.flat.bones.find((x) => x.name === name)!;
    const l = Math.hypot(b.tail.x - b.head.x, b.tail.y - b.head.y);
    const near = (q: ScreenPoint) => Math.hypot(q.x - p.x, q.y - p.y);
    return l > 16 && Math.min(near(b.head), near(b.tail)) > l * 0.3;
  }

  grabs(p: ScreenPoint, touch: boolean): boolean {
    const { state } = this;
    this.grabbed = null;
    this.growing = false;
    if (state.grow.peek()) {
      const joint = jointAt(this.flat, p.x, p.y, touch ? TOUCH_REACH * 1.4 : REACH * 1.6, state.ends.peek());
      if (!joint) return false;
      this.growing = true;
      // the bone that ends here goes on; a head by itself begins another beside its bone
      const from = joint.ends.find((e) => e.end === 'TAIL') ?? joint.ends[0];
      this.grabbed = { ends: new Set(joint.ends.map((e) => endKey(e.bone, e.end))), active: from.bone };
      return true;
    }
    const hit = this.hitAt(p, touch);
    if (!hit) return false;
    const chosen = [...hit.ends].every((k) => state.ends.peek().has(k));
    // a finger drags a joint at once, a bone when it is chosen (else it turns the view)
    if (touch && !chosen && hit.ends.size > 0 && bonesIn(this.bones(), hit.ends).length) return false;
    this.grabbed = hit;
    return true;
  }

  private bones() {
    return rigOfActive(this.session)?.arm.bones ?? [];
  }

  click(p: ScreenPoint, extend: boolean, touch: boolean): void {
    this.grabbed = null;
    this.growing = false;
    const { state } = this;
    const hit = this.hitAt(p, touch);
    if (!hit) {
      if (!extend) state.ends.value = new Set();
      return;
    }
    const now = state.ends.peek();
    if (!extend) state.ends.value = hit.ends;
    else if ([...hit.ends].every((k) => now.has(k)) && state.active.peek() === hit.active)
      state.ends.value = new Set([...now].filter((k) => !hit.ends.has(k)));
    else state.ends.value = new Set([...now, ...hit.ends]);
    state.active.value = hit.active;
  }

  box(r: { x0: number; y0: number; x1: number; y1: number }, extend: boolean, subtract: boolean): void {
    const inside = this.flat.joints
      .filter(({ at }) => seen(at) && at.x >= r.x0 && at.x <= r.x1 && at.y >= r.y0 && at.y <= r.y1)
      .flatMap((j) => j.ends.map((e) => endKey(e.bone, e.end)));
    const { ends, active } = this.state;
    const now = ends.peek();
    if (subtract) ends.value = new Set([...now].filter((k) => !inside.includes(k)));
    else ends.value = new Set(extend ? [...now, ...inside] : inside);
    const whole = bonesIn(this.bones(), ends.peek());
    if (whole.length && !whole.includes(active.peek() ?? '')) active.value = whole[whole.length - 1];
  }

  hover(p: ScreenPoint | null): void {
    const hit = p && this.hitAt(p, false);
    const name = hit ? (hit.ends.size && bonesIn(this.bones(), hit.ends).length ? hit.active : null) : null;
    if (name === this.over) return;
    this.over = name;
    this.schedule();
  }

  // ---------------------------------------------------------------- moving

  transform(kind: ModalKind, mouse: ScreenPoint): ModalTool | null {
    const { state } = this;
    if (this.grabbed && (this.growing || ![...this.grabbed.ends].every((k) => state.ends.peek().has(k))))
      state.ends.value = this.grabbed.ends;
    if (this.grabbed) state.active.value = this.grabbed.active;
    const make: Make = this.growing ? 'GROWN' : null;
    this.grabbed = null;
    this.growing = false;
    return this.tool(kind, mouse, make);
  }

  private tool(kind: ModalKind, mouse: ScreenPoint, make: Make = null, roll = false): ModalTool | null {
    const rig = rigOfActive(this.session);
    const ends = endsIn(this.state.ends.peek());
    if (!rig || !ends.length) return null;
    return new BoneTransform(
      this.engine,
      this.session,
      rig,
      ends,
      make === 'GROWN' ? 'translate' : kind,
      mouse,
      make,
      roll,
    );
  }

  /** Starts a gesture that a key or the menu asks for. */
  private begin(make: Make, roll = false): void {
    const it = viewport.interaction;
    if (!it) return;
    const bones = this.bones();
    if ((roll || make === 'COPIES') && !bonesIn(bones, this.state.ends.peek()).length) {
      const meant = meantBones(this.state, bones);
      if (!meant.length) return void toast('Click a bone first');
      this.state.ends.value = endsOfBones(bones, meant);
    }
    const { width, height } = this.engine;
    const { x, y, inside } = it.mouse;
    const tool = this.tool(
      roll ? 'rotate' : 'translate',
      inside ? { x, y } : { x: width / 2, y: height / 2 },
      make,
      roll,
    );
    if (tool) it.startTool(tool);
    else toast('Click a joint or a bone first');
  }

  gizmo() {
    const rig = rigOfActive(this.session);
    const ends = this.state.ends.peek();
    if (!rig || !ends.size) return null;
    const at: Vec3[] = [];
    for (const b of this.state.live.peek() ?? rig.arm.bones) {
      if (ends.has(endKey(b.name, 'TAIL'))) at.push(b.tail);
      if (ends.has(endKey(b.name, 'HEAD')) && !b.use_connect) at.push(b.head);
    }
    if (!at.length) return null;
    const mid = [0, 1, 2].map((k) => at.reduce((n, p) => n + p[k], 0) / at.length) as unknown as Vec3;
    const world = [...this.session.doc.worldMatrix(rig.object.id)] as unknown as Mat4;
    const quaternion: [number, number, number, number] = [0, 0, 0, 1];
    return { position: transformPoint3(world, mid), quaternion };
  }

  sphere() {
    const rig = rigOfActive(this.session);
    if (!rig) return null;
    const ends = this.state.ends.peek();
    const world = [...this.session.doc.worldMatrix(rig.object.id)] as unknown as Mat4;
    const pick = (all: boolean) =>
      rig.arm.bones.flatMap((b) => [
        ...(all || ends.has(endKey(b.name, 'HEAD')) ? [b.head] : []),
        ...(all || ends.has(endKey(b.name, 'TAIL')) ? [b.tail] : []),
      ]);
    const list = pick(!ends.size).map((p) => transformPoint3(world, p));
    if (!list.length) return null;
    const mid = (k: number) => (Math.min(...list.map((p) => p[k])) + Math.max(...list.map((p) => p[k]))) / 2;
    const center: Vec3 = [mid(0), mid(1), mid(2)];
    const far = Math.max(...list.map((p) => Math.hypot(...p.map((v, k) => v - center[k]))));
    return { center, radius: Math.max(0.05, far * (ends.size ? 1.6 : 1.1)) };
  }

  // ---------------------------------------------------------------- keys and menu

  key(k: string): boolean {
    const act = this.keys[k];
    if (act) {
      act();
      return true;
    }
    if (OBJECT_ONLY.has(k)) {
      toast('That works on objects: leave the skeleton first (Tab)');
      return true;
    }
    return false;
  }

  private readonly keys: Record<string, () => unknown> = {
    E: () => this.begin('GROWN'),
    'Shift+D': () => this.begin('COPIES'),
    'Ctrl+R': () => this.begin(null, true),
    X: () => removeBones(this.session, 'DELETE'),
    Delete: () => removeBones(this.session, 'DELETE'),
    'Ctrl+X': () => removeBones(this.session, 'DISSOLVE'),
    A: () => chooseMany(this.session, 'ALL'),
    'Alt+A': () => chooseMany(this.session, 'NONE'),
    L: () => chooseMany(this.session, 'CHAIN'),
    'Shift+M': () => chooseMany(this.session, 'MIRROR'),
    '[': () => chooseMany(this.session, 'PARENT'),
    ']': () => chooseMany(this.session, 'CHILD'),
    M: () => (this.state.mirror.value = !mirrors(this.state, this.bones())),
    N: () => (this.state.names.value = !this.state.names.peek()),
    'Ctrl+P': () => parentToActive(this.session, false),
    'Alt+P': () => setParent(this.session, meantBones(this.state, this.bones()), ''),
    'Shift+A': () => addBone(this.session),
  };

  menu(): MenuItem[] {
    const { session: s, state } = this;
    const some = () => state.ends.peek().size > 0;
    const sep: MenuItem = { sep: true };
    const item = (label: string, action: () => unknown, shortcut?: string, always = false): MenuItem => ({
      label,
      ...(shortcut ? { shortcut } : {}),
      ...(always ? {} : { enabled: some }),
      action: () => void action(),
    });
    return [
      item('Grow a Bone', this.keys.E, 'E'),
      item('New Bone at the 3D Cursor', this.keys['Shift+A'], 'Shift+A', true),
      item('Duplicate', this.keys['Shift+D'], 'Shift+D'),
      item('Divide in Two', () => subdivide(s)),
      item('Dissolve', this.keys['Ctrl+X'], 'Ctrl+X'),
      item('Delete', this.keys.X, 'X'),
      sep,
      item('Hang on the Active Bone', this.keys['Ctrl+P'], 'Ctrl+P'),
      item('Join to the Active Bone', () => parentToActive(s, true)),
      item('No Parent', this.keys['Alt+P'], 'Alt+P'),
      sep,
      item('Roll', this.keys['Ctrl+R'], 'Ctrl+R'),
      item('Roll: Z to the View', () => rollToView(s, this.engine)),
      item('Roll: Z to the Front', () => setRoll(s, { towards: [0, -1, 0] })),
      item('Roll: Z up', () => setRoll(s, { towards: [0, 0, 1] })),
      sep,
      item('Copy Left to Right', () => symmetrize(s, 'LEFT'), undefined, true),
      item('Copy Right to Left', () => symmetrize(s, 'RIGHT'), undefined, true),
      {
        label: 'Mirror X',
        shortcut: 'M',
        checked: () => mirrors(state, this.bones()),
        action: () => void this.keys.M(),
      },
      sep,
      item('Select All', this.keys.A, 'A', true),
      item('Select None', this.keys['Alt+A'], 'Alt+A'),
      item('Select the Chain', this.keys.L, 'L'),
      item('Select the Other Side', this.keys['Shift+M'], 'Shift+M'),
      sep,
      {
        label: 'Names',
        shortcut: 'N',
        checked: () => state.names.peek(),
        action: () => (state.names.value = !state.names.peek()),
      },
      {
        label: 'Axes',
        checked: () => state.axes.peek(),
        action: () => (state.axes.value = !state.axes.peek()),
      },
      sep,
      item('To Pose Mode', () => run('object.mode_set', { mode: 'POSE' }), 'Ctrl+Tab', true),
    ];
  }
}

const OBJECT_ONLY = new Set(['Alt+D', 'Ctrl+J', 'Ctrl+A', 'I', 'Alt+G', 'Alt+R', 'Alt+S']);
