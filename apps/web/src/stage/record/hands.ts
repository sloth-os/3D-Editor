import type { HandInput } from './movers';

/*
 * What hands do on a layer over the viewport, as numbers for a mover: keys, the mouse, fingers (the left half
 * of the picture walks, the right half looks) and gamepads. The mouse looks while a button is held, or freely
 * where the browser gives it away (`lock`).
 */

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
/** A mouse that is free of the pointer looks further than one that drags the picture. */
const FREE_LOOK = 1.8;

interface Finger {
  x0: number;
  y0: number;
  x: number;
  y: number;
  stick: boolean;
}

export class Hands {
  readonly held = new Set<string>();
  readonly fingers = new Map<number, Finger>();
  private fast = false;
  private slow = false;
  private look: [number, number] = [0, 0];
  /** Buttons on the picture that lift (1) or lower (-1) while they are pressed. */
  lift = 0;

  constructor(
    private readonly layer: HTMLElement,
    /** Every finger is a stick: nothing is looked at. */
    private readonly sticksOnly: boolean,
  ) {}

  at(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.layer.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  down(e: PointerEvent): { x: number; y: number } {
    const p = this.at(e);
    const touch = e.pointerType === 'touch';
    const stick = touch && (this.sticksOnly || p.x < this.layer.clientWidth / 2);
    this.fingers.set(e.pointerId, { x0: p.x, y0: p.y, x: p.x, y: p.y, stick });
    return p;
  }

  /** Where the pointer is now; null when it does not press. */
  move(e: PointerEvent): { x: number; y: number } | null {
    const f = this.fingers.get(e.pointerId);
    if (!f) return null;
    const p = this.at(e);
    if (!f.stick) this.turn(p.x - f.x, p.y - f.y, e.pointerType === 'touch' ? FREE_LOOK : 1);
    f.x = p.x;
    f.y = p.y;
    return p;
  }

  up(e: PointerEvent): boolean {
    return this.fingers.delete(e.pointerId);
  }

  /** The view was turned by so many pixels. */
  turn(dx: number, dy: number, by = FREE_LOOK): void {
    const h = this.layer.clientHeight || 1;
    this.look[0] += (dx / h) * by;
    this.look[1] += (dy / h) * by;
  }

  /** The mouse moved while it is held here: a jump as wide as the picture comes from the pointer being put back. */
  turnHeld(e: MouseEvent): void {
    if (Math.hypot(e.movementX, e.movementY) > (this.layer.clientHeight || Infinity) / 2) return;
    this.turn(e.movementX, e.movementY);
  }

  /** Whether a key is one that moves; it is then held until `keyUp`. */
  keyDown(e: KeyboardEvent): boolean {
    this.modifiers(e);
    if (!KEYS[e.code]) return e.key === 'Shift' || e.key === 'Alt';
    this.held.add(e.code);
    return true;
  }
  keyUp(e: KeyboardEvent): void {
    this.modifiers(e);
    this.held.delete(e.code);
  }
  private modifiers(e: KeyboardEvent): void {
    this.fast = e.shiftKey;
    this.slow = e.altKey;
  }

  release(): void {
    this.held.clear();
    this.fast = this.slow = false;
  }

  /** Forgets how far it was looked round so far. */
  still(): void {
    this.look = [0, 0];
  }

  /** What was done since the last call. */
  read(): Omit<HandInput, 'point'> {
    let [x, y, lift] = [0, 0, this.lift];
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
    let { fast } = this;
    const look: [number, number] = [...this.look];
    this.still();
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
    return { move: [x / l, y / l], lift: Math.max(-1, Math.min(1, lift)), look, fast, slow: this.slow };
  }
}

/** The mouse is given to `host`, which must outlive the layers over it. */
export const takeMouse = (host: HTMLElement): void => {
  try {
    void Promise.resolve(host.requestPointerLock?.()).catch(() => undefined);
  } catch {
    // (a browser without it: the mouse looks while it moves over the picture)
  }
};
export const mouseTaken = (host: HTMLElement): boolean => document.pointerLockElement === host;
export const giveMouseBack = (host: HTMLElement): void => {
  if (mouseTaken(host)) document.exitPointerLock();
};

/** A button on a layer over the picture; pressing it does not reach what lies under it. */
export function layerButton(label: string, testId: string, on: () => void, title = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn';
  b.textContent = label;
  b.dataset.testid = testId;
  if (title) b.title = title;
  b.addEventListener('pointerdown', (e) => e.stopPropagation());
  b.addEventListener('click', on);
  return b;
}
