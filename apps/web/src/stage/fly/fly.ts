import { signal } from '@preact/signals';
import * as THREE from 'three';
import { cameraFovY, type Mat4 } from '@3d-editor/core';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import type { ViewportEngine } from '../../viewport/engine';
import { clonePose, poseBasis, posePosition, type ViewPose } from '../../viewport/navigation';
import { run } from '../act';
import { Hands, giveMouseBack, layerButton, mouseTaken, takeMouse } from '../record/hands';
import { CameraMover, nextPace, type Carrying } from '../record/movers';
import { currentTake, startTake } from '../record/recorder';
import '../stage.css';
import { floorOf } from './ground';

/*
 * Flying through the scene (docs/film-interface.md): the view, or the camera it looks through, is carried with
 * keys, the mouse, two thumbs or a gamepad. Nothing is stored until it stays where it is.
 */

export interface Flight {
  /** Metres a second. */
  pace: number;
  ground: boolean;
  /** The camera that is carried; null: the view. */
  camera: string | null;
}

/** The flight that is going on. */
export const currentFlight = signal<Flight | null>(null);

/** The pace of the last flight, for the next one. */
let lastPace = 3;
let flying: Flyer | null = null;

export function startFlight(engine: ViewportEngine, s: ProjectSession): void {
  if (flying || currentTake.peek() || !engine.canvas.parentElement) return;
  if (s.view.filmPicture.peek()) return void toast('Show the scene first: Film is on in the header');
  flying = new Flyer(engine, s, engine.canvas.parentElement);
}

/** Ends the flight: one stays where one is, or is back where one was. */
export function endFlight(stay: boolean): void {
  flying?.end(stay);
}

/** Metres ahead at which the view turns about something after a flight that looks at nothing. */
const AHEAD = 5;

class Flyer {
  private readonly layer = document.createElement('div');
  private readonly text = document.createElement('span');
  private readonly how = document.createElement('small');
  private readonly stick = document.createElement('div');
  private readonly groundButton: HTMLButtonElement;
  private readonly hands: Hands;
  private readonly mover: CameraMover;
  private readonly carrying: Carrying;
  private readonly before: { pose: ViewPose; follow: boolean };
  private readonly camera: string | null;
  private raf = 0;
  private last = performance.now();
  private done = false;
  /** Where the mouse was, while the browser keeps it. */
  private mouse: { x: number; y: number } | null = null;
  private moved = false;

  constructor(
    private readonly engine: ViewportEngine,
    private readonly s: ProjectSession,
    private readonly host: HTMLElement,
  ) {
    const v = s.view;
    v.playing.value = false;
    const through = v.cameraView.peek() ? engine.viewCamera() : null;
    this.camera = through?.id ?? null;
    this.before = { pose: clonePose(engine.pose), follow: v.followShots.peek() };
    let fov = engine.pose.fovY;
    let at: [number, number, number];
    let turn: [number, number, number];
    if (through) {
      const m = through.worldMatrix;
      const q = new THREE.Quaternion();
      const p = new THREE.Vector3();
      new THREE.Matrix4().fromArray(m).decompose(p, q, new THREE.Vector3());
      at = p.toArray();
      // (upright: a flight has no roll)
      const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
      if (Math.hypot(ahead.x, ahead.y) < 1e-3) {
        // straight down or up: what is up in the picture says where it faces
        const { z } = ahead;
        ahead
          .set(0, 1e-3 * -Math.sign(z), 0)
          .applyQuaternion(q)
          .setZ(z);
      }
      turn = [Math.PI / 2 + Math.asin(Math.max(-1, Math.min(1, ahead.z))), 0, Math.atan2(-ahead.x, ahead.y)];
      const r = s.doc.getRender();
      if (through.camera) fov = cameraFovY(through.camera, r.resolution_x / r.resolution_y);
    } else {
      const { pose } = engine;
      at = posePosition(pose).toArray();
      turn = [Math.PI / 2 - pose.pitch, 0, pose.yaw];
      // flown in perspective, whatever it was before
      if (pose.ortho) engine.setPose({ ...clonePose(pose), ortho: false }, false);
    }
    this.carrying = { pace: lastPace, free: true, floor: null };
    this.mover = new CameraMover(
      { id: '', location: at, rotation_euler: turn, scale: [1, 1, 1] },
      fov,
      this.carrying,
    );

    const { layer } = this;
    this.hands = new Hands(layer, false);
    layer.className = 'fly-layer';
    layer.dataset.testid = 'fly-layer';
    this.stick.className = 'fly-stick';
    this.stick.hidden = true;
    this.stick.append(document.createElement('i'));
    const bar = document.createElement('div');
    bar.className = 'take-bar fly-bar';
    bar.setAttribute('role', 'status');
    const button = layerButton;
    this.groundButton = button(
      'Ground',
      'fly-ground',
      () => this.toggleGround(),
      'At the height of the eyes (G)',
    );
    const say = document.createElement('div');
    say.className = 'fly-say';
    this.text.dataset.testid = 'fly-pace';
    say.append(this.text, this.how);
    bar.append(
      say,
      button('−', 'fly-slower', () => this.wheel(false), 'Slower (the wheel)'),
      button('+', 'fly-faster', () => this.wheel(true), 'Faster (the wheel)'),
      this.lifting('↓', 'fly-down', -1),
      this.lifting('↑', 'fly-up', 1),
      this.groundButton,
      ...(this.camera
        ? [button('Record', 'fly-record', () => this.record(), 'Lays the way down as keys (R)')]
        : []),
      button('Stay', 'fly-stay', () => this.end(true), 'Enter'),
      button('Back', 'fly-back', () => this.end(false), 'Escape'),
    );
    layer.append(this.stick, bar);
    host.append(layer);
    layer.addEventListener('pointerdown', this.onDown);
    layer.addEventListener('pointermove', this.onMove);
    layer.addEventListener('pointerup', this.onUp);
    layer.addEventListener('pointercancel', this.onUp);
    layer.addEventListener('wheel', this.onWheel, { passive: false });
    layer.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerdown', this.onLockedDown, true);
    window.addEventListener('wheel', this.onLockedWheel, { capture: true, passive: false });
    document.addEventListener('mousemove', this.onLockedMove);
    document.addEventListener('pointerlockchange', this.onLock);
    if (!window.matchMedia?.('(pointer: coarse)').matches) takeMouse(host);
    this.show();
    this.raf = requestAnimationFrame(this.tick);
  }

  private lifting(label: string, testId: string, by: number): HTMLButtonElement {
    const b = layerButton(label, testId, () => undefined, by > 0 ? 'Up (E)' : 'Down (Q)');
    b.addEventListener('pointerdown', (e) => {
      b.setPointerCapture?.(e.pointerId);
      this.hands.lift = by;
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      b.addEventListener(type, () => (this.hands.lift = 0));
    return b;
  }

  // ------------------------------------------------------------------ the hands

  private onDown = (e: PointerEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (e.pointerType !== 'touch') return this.end(e.button === 0);
    this.layer.setPointerCapture?.(e.pointerId);
    const p = this.hands.down(e);
    if (this.hands.fingers.get(e.pointerId)?.stick) {
      this.stick.style.left = `${p.x}px`;
      this.stick.style.top = `${p.y}px`;
      this.stick.hidden = false;
      this.showStick();
    }
  };
  private onMove = (e: PointerEvent): void => {
    e.stopPropagation();
    if (e.pointerType === 'touch') {
      this.hands.move(e);
      this.showStick();
    } else if (!mouseTaken(this.host)) {
      const p = this.hands.at(e);
      if (this.mouse) this.hands.turn(p.x - this.mouse.x, p.y - this.mouse.y);
      this.mouse = p;
    }
  };
  private onUp = (e: PointerEvent): void => {
    e.stopPropagation();
    this.hands.up(e);
    this.stick.hidden = ![...this.hands.fingers.values()].some((f) => f.stick);
  };
  private showStick(): void {
    const f = [...this.hands.fingers.values()].find((x) => x.stick);
    if (!f) return;
    const [x, y] = [f.x - f.x0, f.y - f.y0];
    const l = Math.max(1, Math.hypot(x, y) / 44);
    (this.stick.firstElementChild as HTMLElement).style.translate = `${x / l}px ${y / l}px`;
  }

  private onLockedMove = (e: MouseEvent): void => {
    if (mouseTaken(this.host)) this.hands.turn(e.movementX, e.movementY);
  };
  private onLockedDown = (e: PointerEvent): void => {
    if (!mouseTaken(this.host)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.end(e.button === 0);
  };
  private onLockedWheel = (e: WheelEvent): void => {
    if (mouseTaken(this.host)) this.onWheel(e);
  };
  private onLock = (): void => {
    this.mouse = null;
    // Escape is the browser's while it holds the mouse: it gives it back and says nothing else
    if (!document.pointerLockElement && !this.done && this.locked && document.hasFocus()) this.end(false);
    this.locked = mouseTaken(this.host);
  };
  private locked = false;

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
    this.wheel(e.deltaY < 0);
  };
  private wheel(up: boolean): void {
    this.carrying.pace = lastPace = nextPace(this.carrying.pace, up);
    this.show();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (
      (e.target as HTMLElement | null)?.closest?.('.fly-bar button') &&
      (e.key === 'Enter' || e.key === ' ')
    )
      return;
    const command = (e.ctrlKey || e.metaKey) && !this.hands.held.size;
    if (command || /^F\d+$/.test(e.key)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.hands.keyDown(e) || e.repeat) return;
    if (e.key === 'Escape') this.end(false);
    else if (e.key === 'Enter' || e.key === ' ') this.end(true);
    else if (e.code === 'KeyG') this.toggleGround();
    else if (e.code === 'KeyR') this.record();
    else if (e.key === '+') this.wheel(true);
    else if (e.key === '-') this.wheel(false);
  };
  private onKeyUp = (e: KeyboardEvent): void => this.hands.keyUp(e);
  private onBlur = (): void => this.hands.release();

  private toggleGround(): void {
    this.carrying.floor = this.carrying.floor ? null : floorOf(this.engine);
    this.show();
  }

  // ------------------------------------------------------------------ the way

  private tick = (now: number): void => {
    if (this.done) return;
    // (the viewport is gone: another project, another workspace)
    if (!this.layer.isConnected) return this.end(false);
    this.raf = requestAnimationFrame(this.tick);
    const input = { ...this.hands.read(), point: null };
    const dt = Math.min(0.25, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const before = this.mover.values();
    for (let left = dt, first = true; left > 1e-6; left -= 0.02, first = false)
      this.mover.step(Math.min(left, 0.02), first ? input : { ...input, look: [0, 0] });
    if (this.mover.values().every((x, i) => Math.abs(x - before[i]) < 1e-6)) return;
    this.moved = true;
    if (this.camera) this.engine.setMatrixOverrides(new Map([[this.camera, this.world()]]));
    else this.engine.setPose(this.pose(this.engine.pose.distance), false);
  };

  /** Where it is as a view that looks at something `distance` ahead. */
  private pose(distance: number): ViewPose {
    const [x, y, z, pitch, , yaw] = this.mover.values();
    const p: ViewPose = {
      ...clonePose(this.engine.pose),
      yaw,
      pitch: Math.PI / 2 - pitch,
      distance,
      ortho: false,
    };
    p.target = new THREE.Vector3(x, y, z).addScaledVector(poseBasis(p).back, -distance);
    return p;
  }

  private world(): number[] {
    const [x, y, z, pitch, , yaw] = this.mover.values();
    return new THREE.Matrix4()
      .makeRotationFromEuler(new THREE.Euler(pitch, 0, yaw, 'ZYX'))
      .setPosition(x, y, z)
      .toArray();
  }

  /** What is in the middle of the picture: the view turns about it from then on. */
  private ahead(): number {
    const { engine } = this;
    const hit = engine
      .rayAt(engine.width / 2, engine.height / 2)
      .intersectObjects(engine.objects.pickables(), false)
      .find((h) => !h.object.userData.pickProxy);
    return Math.max(0.2, Math.min(200, hit?.distance ?? AHEAD));
  }

  private show(): void {
    const { pace, floor } = this.carrying;
    this.text.textContent = `${pace < 10 ? pace.toFixed(pace < 1 ? 2 : 1) : Math.round(pace)} m/s`;
    this.how.textContent = 'W A S D move, Q E down and up, Shift faster, Alt slower';
    this.groundButton.classList.toggle('active', !!floor);
    this.groundButton.setAttribute('aria-pressed', String(!!floor));
    currentFlight.value = { pace, ground: !!floor, camera: this.camera };
  }

  // ------------------------------------------------------------------ the end

  /** The take begins where the camera has been flown to, with the hands on the keys. */
  private record(): void {
    if (!this.camera) return void toast('Look through a camera first (Numpad 0): its way is recorded');
    const { camera, carrying } = this;
    const world = this.world();
    const held = [...this.hands.held];
    this.close();
    startTake(
      this.s,
      { kind: 'CAMERA', object: camera, speed: 1, smooth: 3, plane: 'GROUND' },
      { world: world as unknown as Mat4, pace: carrying.pace, ground: !!carrying.floor, held },
    );
    this.engine.setMatrixOverrides(null);
  }

  private close(): void {
    this.done = true;
    flying = null;
    currentFlight.value = null;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pointerdown', this.onLockedDown, true);
    window.removeEventListener('wheel', this.onLockedWheel, true);
    document.removeEventListener('mousemove', this.onLockedMove);
    document.removeEventListener('pointerlockchange', this.onLock);
    this.layer.remove();
  }

  end(stay: boolean): void {
    if (this.done) return;
    const { engine, s, before, camera } = this;
    this.close();
    giveMouseBack(this.host);
    if (!camera) {
      engine.setPose(stay ? this.pose(this.ahead()) : before.pose, false);
      return;
    }
    if (stay && this.moved) {
      // (the operator takes the view for the camera; the view itself stays where it was)
      engine.setPose(this.pose(AHEAD), false);
      run('view3d.camera_to_view', { camera });
      s.view.followShots.value = before.follow;
      engine.setPose(before.pose, false);
    }
    engine.setMatrixOverrides(null);
  }
}
