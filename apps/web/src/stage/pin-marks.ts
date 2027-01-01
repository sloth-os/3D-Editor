import {
  FrameState,
  invert4,
  partWords,
  pinWeight,
  pinsOf,
  transformPoint3,
  type Mat4,
  type PosePin,
  type Vec3,
} from '@3d-editor/core';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import type { ViewportEngine } from '../viewport/engine';
import type { ModalResult } from '../viewport/modal-transform';
import { chosenPin, type PinRef } from '../ui/time/pins';
import type { Pixel } from './bone-shapes';
import { TransformGesture, type AxisIndex, type Turn } from './gesture';
import type { ScreenPoint } from './hooks';

/*
 * The places of contacts that last (anim.pin) in the viewport: a small mark where a hand or a foot is held, which
 * can be grabbed (docs/film-interface.md, "Pins").
 */

export interface PinMark extends PinRef {
  pin: PosePin;
  /** What its place is measured in, and where it is in the world. */
  space: Mat4;
  at: Vec3;
}

/** The marks of a figure's pins that hold at the current frame. */
export class PinMarks {
  private of = '';
  private list: PinMark[] = [];
  private places: { mark: PinMark; p: Pixel }[] = [];
  /** A mark that is being moved: shown here instead. */
  moving: { id: string; at: Vec3 } | null = null;

  constructor(private readonly session: ProjectSession) {}

  at(arm: string): readonly PinMark[] {
    const { doc, state } = this.session;
    const frame = state.$frame.peek();
    const of = `${arm}|${frame}|${sceneRevisionOf(this.session).peek()}`;
    if (of !== this.of) {
      this.of = of;
      const held = pinsOf(doc.getObject(arm)).filter((p) => pinWeight(p, frame) > 0);
      const fs = held.length ? new FrameState(doc, frame) : null;
      this.list = held.flatMap((pin) => {
        const space = pin.object && !doc.getObject(pin.object) ? null : fs!.pinTarget(pin);
        return space ? [{ arm, id: pin.id, pin, space, at: transformPoint3(space, pin.place) }] : [];
      });
    }
    return this.list;
  }

  clear(): void {
    this.places = [];
  }

  paint(g: CanvasRenderingContext2D, arm: string, project: (p: Vec3) => Pixel): void {
    const chosen = chosenPin(this.session).peek();
    this.places = this.at(arm).map((mark) => ({
      mark,
      p: project(this.moving?.id === mark.id ? this.moving.at : mark.at),
    }));
    for (const { mark, p } of this.places) {
      if (p.z <= -1 || p.z >= 1) continue;
      const on = chosen?.arm === arm && chosen.id === mark.id;
      const color = mark.pin.part.endsWith('.L')
        ? '#5ea7ff'
        : mark.pin.part.endsWith('.R')
          ? '#ff7a70'
          : '#ffd166';
      // a pin: a head over the place, its point on it
      const r = on ? 6 : 4.5;
      g.lineCap = 'round';
      for (const [style, width] of [
        ['#101010', 4],
        [on ? '#ffffff' : color, 1.8],
      ] as const) {
        g.strokeStyle = style;
        g.lineWidth = width;
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x, p.y - 11);
        g.stroke();
      }
      g.beginPath();
      g.arc(p.x, p.y - 11 - r / 2, r, 0, 7);
      g.fillStyle = color;
      g.fill();
      g.strokeStyle = on ? '#ffffff' : '#101010';
      g.lineWidth = on ? 2 : 1.4;
      g.stroke();
    }
  }

  /** The mark at a place of the screen: taken by its head. */
  hit(p: ScreenPoint, touch: boolean): PinMark | null {
    const reach = touch ? 20 : 8;
    let best: { mark: PinMark; far: number } | null = null;
    for (const { mark, p: q } of this.places) {
      if (q.z <= -1 || q.z >= 1) continue;
      const far = Math.hypot(p.x - q.x, p.y - (q.y - 13));
      if (far <= reach && (!best || far < best.far)) best = { mark, far };
    }
    return best?.mark ?? null;
  }

  /** Where the head of a mark is on the canvas (browser tests press there). */
  place(id: string | undefined): Pixel | null {
    const at = this.places.find((x) => x.mark.id === id)?.p;
    return at ? { ...at, y: at.y - 13 } : null;
  }
}

/** Moves the place of a pin: the limb goes along as it is dragged, and it is stored in one step. */
export class PinTransform extends TransformGesture {
  private by: Vec3 = [0, 0, 0];
  readonly isEmpty = false;
  private readonly pins: readonly PosePin[];

  constructor(
    engine: ViewportEngine,
    private readonly session: ProjectSession,
    private readonly marks: PinMarks,
    private readonly mark: PinMark,
    mouse: ScreenPoint,
  ) {
    super(engine, 'translate', mouse, false);
    this.pins = pinsOf(session.doc.getObject(mark.arm));
    this.about(mark.at);
  }

  private get place(): Vec3 {
    return transformPoint3(invert4(this.mark.space), this.mark.at.map((v, i) => v + this.by[i]) as Vec3);
  }

  protected ownAxis(i: AxisIndex): Vec3 {
    return [this.mark.space[i * 4], this.mark.space[i * 4 + 1], this.mark.space[i * 4 + 2]];
  }
  protected moved(d: Vec3): void {
    this.by = d;
  }
  protected turned(_t: Turn): void {}
  protected sized(_factors: Vec3): void {}

  protected show(): void {
    const { mark, place } = this;
    this.marks.moving = { id: mark.id, at: mark.at.map((v, i) => v + this.by[i]) as Vec3 };
    this.engine.setPreview({
      pins: new Map([[mark.arm, this.pins.map((p) => (p.id === mark.id ? { ...p, place } : p))]]),
    });
    this.session.view.hud.value = `${this.summary}  the place of the ${partWords(mark.pin.part)}${this.note()}`;
  }

  finish(confirm: boolean): ModalResult | null {
    this.marks.moving = null;
    this.engine.setPreview(null);
    this.session.view.hud.value = null;
    if (!confirm || Math.hypot(...this.by) < 1e-5) return null;
    return {
      operator: 'anim.pin_update',
      params: { actor: this.mark.arm, pins: [this.mark.id], point: this.place },
    };
  }
}
