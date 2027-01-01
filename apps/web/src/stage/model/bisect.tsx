import * as THREE from 'three';
import type { Vec3 } from '@3d-editor/core';
import type { GuideHost, GuideKeys, ScreenPoint } from '../hooks';
import { GuideBar, Switch } from './GuideBar';
import { Guided, INK, SNAPPED, byTouch, distance, dot, stroke } from './guided';

/*
 * Bisect: a line dragged across the view is the edge of a plane that looks away from the eye. What it
 * cuts, and with the switches what goes and what is closed, is shown at once; the ends stay in reach.
 */

type Clear = 'NONE' | 'BEHIND' | 'FRONT';
const CLEAR: Record<Clear, Clear> = { NONE: 'BEHIND', BEHIND: 'FRONT', FRONT: 'NONE' };

export class Bisect extends Guided {
  /** The ends of the line, as places of the world: they stay on the plane when the view is turned. */
  private ends: [Vec3, Vec3] | null = null;
  private held: { what: 'A' | 'B' | 'BOTH'; last: ScreenPoint } | null = null;
  private plane: { co: Vec3; no: Vec3 } | null = null;
  private made = false;
  private touch = byTouch();
  fill = false;
  clearing: Clear = 'NONE';

  constructor(host: GuideHost) {
    super(host);
  }

  private get a(): ScreenPoint | null {
    return this.ends && this.engine.project(this.ends[0]);
  }
  private get b(): ScreenPoint | null {
    return this.ends && this.engine.project(this.ends[1]);
  }

  private middle(): THREE.Vector3 {
    const { cage } = this.engine.edit;
    const s = cage.geometry.boundingSphere;
    return (s?.center.clone() ?? new THREE.Vector3()).applyMatrix4(cage.matrixWorld);
  }

  private set(a: ScreenPoint, b: ScreenPoint): void {
    const mid = this.middle();
    const at = (p: ScreenPoint) => this.engine.viewPlanePoint(p.x, p.y, mid)?.toArray() ?? null;
    const [A, B] = [at(a), at(b)];
    if (A && B) this.ends = [A, B];
  }

  override press(p: ScreenPoint, keys: GuideKeys): boolean {
    this.touch = keys.touch;
    const reach = keys.touch ? 28 : 12;
    const { a, b } = this;
    if (a && b && this.made) {
      if (distance(a, p) < reach) this.held = { what: 'A', last: p };
      else if (distance(b, p) < reach) this.held = { what: 'B', last: p };
      else if (distance({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, p) < reach)
        this.held = { what: 'BOTH', last: p };
    }
    if (!this.held) {
      this.set(p, p);
      this.held = { what: 'B', last: p };
    }
    this.schedule();
    return true;
  }

  override move(p: ScreenPoint, keys: GuideKeys): void {
    const { held, a, b } = this;
    if (!held || !a || !b) return;
    if (held.what === 'BOTH') {
      const d = { x: p.x - held.last.x, y: p.y - held.last.y };
      this.set({ x: a.x + d.x, y: a.y + d.y }, { x: b.x + d.x, y: b.y + d.y });
    } else {
      const fixed = held.what === 'A' ? b : a;
      let to = p;
      if (keys.ctrl) {
        const step = Math.PI / 12;
        const turn = Math.round(Math.atan2(p.y - fixed.y, p.x - fixed.x) / step) * step;
        const far = distance(p, fixed);
        to = { x: fixed.x + Math.cos(turn) * far, y: fixed.y + Math.sin(turn) * far };
      }
      if (held.what === 'A') this.set(to, b);
      else this.set(a, to);
    }
    held.last = p;
    this.schedule();
  }

  override release(cancel: boolean): void {
    this.held = null;
    if (cancel && !this.made) this.ends = null;
    this.schedule();
  }

  toggle(what: 'fill' | 'clear'): void {
    if (what === 'fill') this.fill = !this.fill;
    else this.clearing = CLEAR[this.clearing];
    this.schedule();
  }

  key(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const k = e.key.toUpperCase();
    if (k === 'ESCAPE') this.cancel();
    else if (k === 'ENTER' || k === ' ') this.cut();
    else if (k === 'F') this.toggle('fill');
    else if (k === 'X') this.toggle('clear');
    else return false;
    return true;
  }

  /** The plane through the line, away from the eye; its normal points to the left of the line. */
  private planeOf(a: ScreenPoint, b: ScreenPoint): { co: Vec3; no: Vec3 } | null {
    const [ra, rb] = [this.engine.rayAt(a.x, a.y).ray, this.engine.rayAt(b.x, b.y).ray];
    const along = rb.at(1, new THREE.Vector3()).sub(ra.at(1, new THREE.Vector3()));
    const no = new THREE.Vector3().crossVectors(along, ra.direction);
    if (no.lengthSq() < 1e-16) return null;
    no.normalize();
    const mid = this.middle();
    // (a place of the plane beside the mesh: numbers a person can read)
    const co = mid.clone().addScaledVector(no, -no.dot(mid.clone().sub(ra.origin)));
    return { co: co.toArray(), no: no.toArray() };
  }

  private params(): Record<string, unknown> | null {
    return (
      this.plane && {
        plane_co: this.plane.co,
        plane_no: this.plane.no,
        use_fill: this.fill,
        clear_inner: this.clearing === 'BEHIND',
        clear_outer: this.clearing === 'FRONT',
      }
    );
  }

  protected update(): void {
    const { a, b } = this;
    // (the plane belongs to the view its line was drawn in: turning the view leaves it where it is)
    if (this.held && a && b) this.plane = distance(a, b) > 8 ? this.planeOf(a, b) : null;
    const params = this.params();
    const r = params && this.dryRun('mesh.bisect', params);
    this.made = !!this.plane;
    this.showMesh(r);
    this.canvas.dataset.cut = String(r?.selection.edges.size ?? 0);
    const some = this.session.state.meshSelection.faces.size;
    const only = some ? ' · only the selected faces' : '';
    this.say(
      this.problem
        ? `Bisect: ${this.problem}`
        : r
          ? `Bisect: ${r.warnings[0] ?? (this.touch ? 'drag an end to change it' : 'Enter cuts · drag an end to change it')}${only}`
          : `Bisect: drag a line across the mesh${only}`,
    );
  }

  cut(): void {
    const params = this.params();
    // (a filled opening is a face, and chosen as one)
    if (params && !this.fill && !this.session.state.meshSelection.faces.size) this.chooseEdges();
    if (params) this.commit('mesh.bisect', params);
    else this.cancel();
  }

  protected paint(g: CanvasRenderingContext2D): void {
    const { a, b } = this;
    if (!a || !b || distance(a, b) < 2) return;
    stroke(g, [a, b], INK, 2);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const r = this.touch ? 8 : 5;
    for (const p of [a, b]) dot(g, p, r, INK);
    dot(g, mid, r - 1, '#ffffff');
    if (this.clearing === 'NONE') return;
    // an arrow to the side that stays
    const l = distance(a, b);
    const side = this.clearing === 'BEHIND' ? 1 : -1;
    const n = { x: ((b.y - a.y) / l) * side, y: (-(b.x - a.x) / l) * side };
    const tip = { x: mid.x + n.x * 34, y: mid.y + n.y * 34 };
    stroke(g, [{ x: mid.x + n.x * 10, y: mid.y + n.y * 10 }, tip], SNAPPED, 2);
    for (const s of [1, -1])
      stroke(g, [tip, { x: tip.x - n.x * 8 + n.y * 6 * s, y: tip.y - n.y * 8 - n.x * 6 * s }], SNAPPED, 2);
  }

  readonly Bar = () => {
    void this.changed.value;
    return (
      <GuideBar
        tool={this}
        name="Bisect"
        confirm="Cut"
        ready={() => !!this.plane && !this.problem}
        onConfirm={() => this.cut()}
      >
        <Switch
          on={() => this.fill}
          label="Fill"
          keys="F"
          title="Close the opening with faces"
          id="fill"
          onClick={() => this.toggle('fill')}
        />
        <Switch
          on={() => this.clearing !== 'NONE'}
          label={this.clearing === 'NONE' ? 'Keep both sides' : 'Remove a side'}
          keys="X"
          title="Remove one side, the other, or none"
          id="clear"
          onClick={() => this.toggle('clear')}
        />
      </GuideBar>
    );
  };
}
