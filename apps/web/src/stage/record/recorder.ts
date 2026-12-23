import { effect, signal } from '@preact/signals';
import { FrameState, cameraFovY, resampleTake, type Mat4, type ObjectData, type Vec3 } from '@3d-editor/core';
import * as THREE from 'three';
import { toast } from '../../app/store';
import { run, viewport } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import { ActorMover, CameraMover, ObjectMover, type HandInput, type Mover, type TakeSamples } from './movers';

/*
 * Recording (docs/film-interface.md): the film plays while a hand moves an object, carries a camera or
 * walks a character; what it did becomes keys in one step. The viewport shows the take while it is made
 * and the document changes only when it is stored.
 */

export type TakeKind = 'OBJECT' | 'CAMERA' | 'ACTOR';

export interface TakeSetup {
  kind: TakeKind;
  object: string;
  /** Of the film while recording: 0.5 is slow motion. */
  speed: number;
  /** Frames of smoothing. */
  smooth: number;
  /** An object is moved along the ground, or in the plane of the picture. */
  plane: 'GROUND' | 'VIEW';
}

export interface Take {
  /** READY waits for the hand, COUNT counts down. */
  phase: 'READY' | 'COUNT' | 'RUN';
  setup: TakeSetup;
  name: string;
  /** Seconds left of the count. */
  left: number;
}

export const currentTake = signal<Take | null>(null);

const COUNT = 3;
const KEYS: Record<string, [number, number, number]> = {
  KeyW: [0, 1, 0],
  ArrowUp: [0, 1, 0],
  KeyS: [0, -1, 0],
  ArrowDown: [0, -1, 0],
  KeyA: [-1, 0, 0],
  ArrowLeft: [-1, 0, 0],
  KeyD: [1, 0, 0],
  ArrowRight: [1, 0, 0],
  KeyE: [0, 0, 1],
  PageUp: [0, 0, 1],
  KeyQ: [0, 0, -1],
  PageDown: [0, 0, -1],
};
/** Pixels of a full push of the stick under a finger. */
const STICK = 60;

let recorder: Recorder | null = null;

/** Makes ready to record; it starts with the hand on the picture, or after a count. */
export function startTake(s: ProjectSession, setup: TakeSetup): void {
  endTake(false);
  const engine = viewport.engine;
  const o = s.doc.getObject(setup.object);
  const host = engine?.canvas.parentElement;
  if (!engine || !o || !host) return;
  recorder = new Recorder(s, engine, o, setup, host);
}

/** Ends the take: stored, or thrown away. */
export function endTake(store: boolean): void {
  const r = recorder;
  recorder = null;
  r?.end(store);
}

class Recorder {
  private readonly layer = document.createElement('div');
  private readonly text = document.createElement('span');
  private readonly mover: Mover;
  private readonly samples: TakeSamples[] = [];
  private readonly from: number;
  /** Where it stands in the world as the take starts. */
  private readonly start: Mat4;
  private readonly before: { frame: number; camera: boolean; follow: boolean };
  private readonly disposers: (() => void)[] = [];
  private readonly held = new Set<string>();
  private phase: Take['phase'] = 'READY';
  private raf = 0;
  /** Clock time of the start, or of the end of the count. */
  private t0 = 0;
  private last = 0;
  private fast = false;
  private look: [number, number] = [0, 0];
  private point: Vec3 | null = null;
  private grip: { plane: THREE.Plane; offset: THREE.Vector3 } | null = null;
  private readonly fingers = new Map<
    number,
    { x0: number; y0: number; x: number; y: number; stick: boolean }
  >();
  private done = false;
  /** What the view looked at before. */
  private readonly target: THREE.Vector3;

  constructor(
    private readonly s: ProjectSession,
    private readonly engine: ViewportEngine,
    private readonly o: ObjectData,
    private readonly setup: TakeSetup,
    host: HTMLElement,
  ) {
    const scene = s.doc.getScene();
    const v = s.view;
    const at = Math.round(s.state.frame);
    this.from = at >= scene.frame_end ? scene.frame_start : at;
    this.before = { frame: s.state.frame, camera: v.cameraView.value, follow: v.followShots.value };
    v.playing.value = false;
    if (setup.kind === 'CAMERA') {
      // it is looked through while it is carried; a cut must not take the view away from it
      v.followShots.value = false;
      if (scene.camera !== o.id) {
        s.state.activeId = o.id;
        run('view3d.object_as_camera', {}, 'ui');
      }
      v.cameraView.value = true;
    }
    s.state.frame = this.from;
    // it starts from where its keys, clips and drivers have it at that frame
    const state = new FrameState(s.doc, this.from);
    this.start = state.world(o.id) ?? state.local(o.id);
    this.target = engine.pose.target.clone();
    const own = state.byId.get(o.id) ?? o;
    if (setup.kind === 'CAMERA') {
      const cam = o.data ? s.doc.getCamera(o.data) : null;
      const r = s.doc.getRender();
      this.mover = new CameraMover(own, cam ? cameraFovY(cam, r.resolution_x / r.resolution_y) : 0.8);
    } else if (setup.kind === 'ACTOR')
      this.mover = new ActorMover(s.doc, own, this.from, () => this.heading(), this.height());
    else this.mover = new ObjectMover(own, state.parent(o.id), this.reach() * 0.3);

    const { layer } = this;
    layer.className = 'take-layer';
    layer.dataset.testid = 'take-layer';
    const bar = document.createElement('div');
    bar.className = 'take-bar';
    bar.setAttribute('role', 'status');
    const dot = document.createElement('i');
    const button = (label: string, testId: string, on: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = label;
      b.dataset.testid = testId;
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', on);
      return b;
    };
    bar.append(
      dot,
      this.text,
      button('Done', 'take-done', () => endTake(true)),
      button('Cancel', 'take-cancel', () => endTake(false)),
    );
    layer.append(bar);
    host.append(layer);
    const listen = <K extends keyof HTMLElementEventMap>(type: K, f: (e: HTMLElementEventMap[K]) => void) =>
      layer.addEventListener(type, f as EventListener);
    listen('pointerdown', this.onDown);
    listen('pointermove', this.onMove);
    listen('pointerup', this.onUp);
    listen('pointercancel', this.onUp);
    listen('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
    this.disposers.push(
      // the film stopped by its button ends the take; a closed or changed object too
      effect(() => {
        if (!v.playing.value && this.phase === 'RUN' && !this.done) queueMicrotask(() => endTake(true));
      }),
    );
    this.show();
    if (setup.kind !== 'OBJECT') this.count();
  }

  // ------------------------------------------------------------------ where things are

  /** The direction the view looks along the floor, as an angle from +Y. */
  private heading(): number {
    const d = this.engine.camera.getWorldDirection(new THREE.Vector3());
    if (Math.hypot(d.x, d.y) < 0.2) {
      // from straight above: what is up in the picture is forward
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.engine.camera.quaternion);
      return Math.atan2(-up.x, up.y);
    }
    return Math.atan2(-d.x, d.y);
  }

  private height(): number {
    const arm = this.o.data ? this.s.doc.getArmature(this.o.data) : null;
    return arm ? arm.bones.reduce((h, b) => Math.max(h, b.head[2], b.tail[2]), 0.3) : 1.75;
  }

  /** Metres the picture is high where the object stands. */
  private reach(): number {
    const m = this.start;
    const d = this.engine.camera.position.distanceTo(new THREE.Vector3(m[12], m[13], m[14]));
    return Math.max(0.05, d * 0.8);
  }

  // ------------------------------------------------------------------ the hand

  private at(e: PointerEvent): { x: number; y: number } {
    const r = this.layer.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown = (e: PointerEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    this.layer.setPointerCapture?.(e.pointerId);
    const p = this.at(e);
    const touch = e.pointerType === 'touch';
    // under fingers the left half of the picture walks, the right half looks
    const stick = touch && (this.setup.kind === 'ACTOR' || p.x < this.layer.clientWidth / 2);
    this.fingers.set(e.pointerId, { x0: p.x, y0: p.y, x: p.x, y: p.y, stick });
    if (this.setup.kind !== 'OBJECT' || this.fingers.size > 1) return;
    const m = this.start;
    const origin = new THREE.Vector3(m[12], m[13], m[14]);
    const ray = this.engine.rayAt(p.x, p.y).ray;
    const n = this.engine.camera.getWorldDirection(new THREE.Vector3());
    // along the ground, unless it is looked at from its own height
    if (this.setup.plane === 'GROUND' && Math.abs(n.z) > 0.12) n.set(0, 0, 1);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, origin);
    const hit = ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return;
    this.grip = { plane, offset: origin.sub(hit) };
    if (this.phase === 'READY') this.begin(performance.now());
  };

  private onMove = (e: PointerEvent): void => {
    const f = this.fingers.get(e.pointerId);
    if (!f) return;
    const p = this.at(e);
    if (!f.stick) {
      const h = this.layer.clientHeight || 1;
      this.look[0] += (p.x - f.x) / h;
      this.look[1] += (p.y - f.y) / h;
    }
    f.x = p.x;
    f.y = p.y;
    if (this.grip && this.fingers.keys().next().value === e.pointerId) {
      const hit = this.engine.rayAt(p.x, p.y).ray.intersectPlane(this.grip.plane, new THREE.Vector3());
      const far = this.engine.camera.position;
      if (hit && hit.distanceTo(far) < 200 * this.reach())
        this.point = hit.add(this.grip.offset).toArray() as Vec3;
    }
    // hands move more often than the screen is drawn: every place counts
    if (this.phase === 'RUN') this.sample(performance.now());
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.fingers.delete(e.pointerId)) return;
    if (this.setup.kind === 'OBJECT' && !this.fingers.size && this.phase === 'RUN') endTake(true);
  };

  private onKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement | null)?.closest?.('button') && (e.key === 'Enter' || e.key === ' ')) return;
    this.fast = e.shiftKey;
    if (e.key === 'Escape') endTake(false);
    else if (e.key === 'Enter' || e.key === ' ') {
      if (this.phase === 'RUN') endTake(true);
      else if (this.phase === 'COUNT') this.begin(performance.now());
      else return;
    } else if (KEYS[e.code]) this.held.add(e.code);
    else if (e.key !== 'Shift') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  private onKeyUp = (e: KeyboardEvent): void => {
    this.fast = e.shiftKey;
    this.held.delete(e.code);
  };
  private onBlur = (): void => this.held.clear();

  private input(): HandInput {
    let [x, y, lift] = [0, 0, 0];
    for (const k of this.held) {
      const [a, b, c] = KEYS[k];
      x += a;
      y += b;
      lift += c;
    }
    for (const f of this.fingers.values())
      if (f.stick) {
        x += (f.x - f.x0) / STICK;
        y -= (f.y - f.y0) / STICK;
      }
    let fast = this.fast;
    const look: [number, number] = [...this.look];
    this.look = [0, 0];
    for (const pad of navigator.getGamepads?.() ?? []) {
      if (!pad?.connected || pad.axes.length < 2) continue;
      const dead = (v = 0) => (Math.abs(v) < 0.14 ? 0 : v);
      x += dead(pad.axes[0]);
      y -= dead(pad.axes[1]);
      look[0] += dead(pad.axes[2]) * 0.03;
      look[1] += dead(pad.axes[3]) * 0.03;
      lift += (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0);
      fast ||= !!pad.buttons[0]?.pressed;
    }
    const l = Math.max(1, Math.hypot(x, y));
    return { move: [x / l, y / l], lift, look, fast, point: this.point };
  }

  // ------------------------------------------------------------------ the take

  private count(): void {
    this.phase = 'COUNT';
    this.t0 = performance.now() + COUNT * 1000;
    this.show();
    this.raf = requestAnimationFrame(this.tick);
  }

  private begin(now: number): void {
    cancelAnimationFrame(this.raf);
    this.phase = 'RUN';
    this.t0 = now;
    this.last = now;
    this.look = [0, 0];
    this.s.view.recording.value = true;
    this.s.view.playing.value = true;
    this.samples.push({ frame: this.from, values: this.mover.values() });
    this.show();
    this.raf = requestAnimationFrame(this.tick);
  }

  private get fps(): number {
    return Math.max(1, this.s.doc.getScene().fps || 24);
  }

  private tick = (now: number): void => {
    if (this.done) return;
    this.raf = requestAnimationFrame(this.tick);
    if (this.phase === 'COUNT') {
      if (now >= this.t0) this.begin(now);
      else this.show(Math.ceil((this.t0 - now) / 1000));
      return;
    }
    if (this.phase === 'RUN') this.sample(now);
  };

  private sample(now: number): void {
    const { s } = this;
    if (now <= this.last || this.done) return;
    // (after a hitch it goes on from where it was, it does not leap)
    const passed = (now - this.last) / 1000;
    this.last = now;
    const input = this.input();
    const dt = passed * this.setup.speed;
    for (let left = Math.min(dt, 0.5); left > 1e-6; left -= 0.02)
      this.mover.step(Math.min(left, 0.02), left === Math.min(dt, 0.5) ? input : { ...input, look: [0, 0] });
    const frame = this.from + ((now - this.t0) / 1000) * this.fps * this.setup.speed;
    this.samples.push({ frame, values: this.mover.values() });
    if (this.setup.kind === 'ACTOR') this.keepInView();
    this.engine.setPreview(this.mover.preview());
    const end = s.doc.getScene().frame_end;
    if (frame >= end) {
      s.state.frame = end;
      endTake(true);
      return;
    }
    const shown = Math.floor(frame);
    if (s.state.frame !== shown) {
      s.state.frame = shown;
      this.show();
    }
  }

  /** The view goes along with who is walked, or it would soon be steered unseen. */
  private keepInView(): void {
    if (this.s.view.cameraView.peek()) return;
    const [x, y] = this.mover.values();
    this.engine.pose.target.copy(this.target);
    this.engine.pose.target.x += x - this.start[12];
    this.engine.pose.target.y += y - this.start[13];
  }

  private show(left = COUNT): void {
    const { kind } = this.setup;
    const seconds = Math.max(0, (this.s.state.frame - this.from) / this.fps).toFixed(1);
    const how =
      kind === 'OBJECT'
        ? 'Drag in the picture: it follows while you hold, letting go ends the take'
        : kind === 'CAMERA'
          ? 'Drag to look, W A S D to walk, Q E down and up, Shift faster'
          : 'W A S D or the arrows walk it, Shift runs';
    const text =
      this.phase === 'READY' ? how : this.phase === 'COUNT' ? `${left}   ${how}` : `Recording  ${seconds} s`;
    if (this.text.textContent !== text) this.text.textContent = text;
    this.layer.dataset.phase = this.phase;
    const now = currentTake.peek();
    if (now?.phase !== this.phase || now.left !== left)
      currentTake.value = { phase: this.phase, setup: this.setup, name: this.o.name, left };
  }

  end(store: boolean): void {
    if (this.done) return;
    this.done = true;
    const { s, from, samples } = this;
    cancelAnimationFrame(this.raf);
    for (const f of this.disposers) f();
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onBlur);
    this.layer.remove();
    const v = s.view;
    v.playing.value = false;
    v.recording.value = false;
    currentTake.value = null;
    this.engine.setPreview(null);
    const last = samples[samples.length - 1]?.frame ?? from;
    const to = Math.min(Math.round(last), s.doc.getScene().frame_end);
    let stored = false;
    if (store && to - from >= 2 && s.doc.getObject(this.o.id)) {
      const columns = resampleTake(samples, from, to);
      const rows = Array.from(columns[0], (_, i) => columns.map((c) => Math.round(c[i] * 1e6) / 1e6));
      const { id, params } = this.mover.store(from, rows, this.setup.smooth);
      stored = run(id, params, 'ui');
      if (stored)
        toast(`Recorded ${((to - from) / this.fps).toFixed(1)} s of ${this.o.name}. Play to see it`);
    } else if (store) toast('Too short to record');
    if (this.setup.kind === 'CAMERA') {
      v.followShots.value = this.before.follow;
      if (!stored) v.cameraView.value = this.before.camera;
    }
    if (this.setup.kind === 'ACTOR') this.engine.pose.target.copy(this.target);
    // back at the start, to be looked at
    s.state.frame = stored ? from : this.before.frame;
  }
}
