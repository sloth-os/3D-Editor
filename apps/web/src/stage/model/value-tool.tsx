import * as THREE from 'three';
import {
  edgeKey,
  fattenDirections,
  normalMatrix4,
  parseEdgeKey,
  selectedVertexSet,
  selectionPivot,
  transformDirection3,
  transformPoint3,
  type Mat4,
  type Vec3,
} from '@3d-editor/core';
import { NumberField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { nearestEdge } from '../../viewport/picking';
import type { GuideHost, GuideKeys, ScreenPoint } from '../hooks';
import { GuideBar, Switch } from './GuideBar';
import { Guided, INK, SNAPPED, byTouch, distance, dot, roundStep, stroke, type Edited } from './guided';
import type { SwitchParam, ValueParam, ValueSpec } from './value-table';

/*
 * A tool of Edit Mode with a value under the hand: with a mouse it follows the pointer until a click or
 * Enter keeps it, a finger drags it and lets it go as often as it likes. What is shown is the operator's
 * own result, and one call of the operator stores it.
 */

/** The way a vertex goes, in the picture: from where it is to value 1 and to value −1. */
interface Rail {
  at: ScreenPoint;
  plus: ScreenPoint;
  minus: ScreenPoint;
}

/** How many hidden edges under the hand are passed over in search of one that is seen. */
const BEHIND = 8;
const MATRIX = new THREE.Matrix4();

/** A rail shorter than this in the picture gives no direction. */
const SHORT = 4;

export class ValueTool extends Guided {
  protected readonly params: Record<string, unknown>;
  private readonly values = new Map<string, number>();
  /** What the hand has reached, before steps are taken from it. */
  private reached = 0;
  /** Typed in place of the hand's value. */
  private typed = '';
  private active: ValueParam;
  protected last: ScreenPoint | null = null;
  protected keys: GuideKeys = { shift: false, ctrl: false, touch: byTouch() };
  private pivot: Vec3;
  /** The value the hand's way is added to (`FAR`). */
  private began = 0;
  /** The sum of the hand's way (`FREE`, `EDGE`, `FAR`). */
  private way: ScreenPoint = { x: 0, y: 0 };
  private free: Vec3 = [0, 0, 0];
  private direction: Vec3 | null = null;
  private rails: Rail[] = [];
  private rail: Rail | null = null;
  private railsOf: unknown[] = [];

  constructor(
    host: GuideHost,
    protected readonly spec: ValueSpec,
    params: Record<string, unknown>,
  ) {
    super(host);
    this.params = { ...params };
    if (spec.line) this.chooseEdges();
    for (const s of spec.switches ?? [])
      if (s.param in this.params === false && s.initial !== undefined) this.params[s.param] = s.initial;
    this.active = spec.value;
    for (const v of [spec.value, spec.second]) {
      if (!v) continue;
      const given = params[v.param];
      this.values.set(v.param, typeof given === 'number' ? given : (v.from ?? 0));
    }
    this.reached = this.began = this.values.get(spec.value.param)!;
    this.pivot = selectionPivot(this.session.doc, this.session.state, 'MEDIAN_POINT');
  }

  // ---- what it starts from

  /** How many units of the object a metre of the world is. */
  private unit(v: ValueParam, e: Edited): number {
    if (v.unit !== 'OBJECT') return 1;
    return 1 / (Math.cbrt(Math.abs(new THREE.Matrix4().fromArray(e.world).determinant())) || 1);
  }

  /** The way the chosen faces look, in the world; null when they look all round. */
  private facing(e: Edited): Vec3 | null {
    const sel = this.session.state.meshSelection;
    if (this.looks?.mesh !== e.mesh || this.looks.sel !== sel)
      this.looks = { mesh: e.mesh, sel, way: this.findFacing(e) };
    return this.looks.way;
  }
  private looks: { mesh: unknown; sel: unknown; way: Vec3 | null } | null = null;

  private findFacing(e: Edited): Vec3 | null {
    const dirs = fattenDirections(e.mesh, this.session.state.meshSelection, false);
    const n = normalMatrix4(e.world);
    const sum = new THREE.Vector3();
    const verts = selectedVertexSet(e.mesh, this.session.state.meshSelection);
    for (const v of verts) {
      const d = transformDirection3(n as unknown as Mat4, [dirs[v * 3], dirs[v * 3 + 1], dirs[v * 3 + 2]]);
      sum.add(new THREE.Vector3(...d).normalize());
    }
    return sum.length() > 0.5 * verts.size ? sum.normalize().toArray() : null;
  }

  /** Where the vertices go: the operator run to both ends of the way. */
  private findRails(e: Edited): void {
    const cam = this.engine.camera.matrixWorld.elements.join();
    const key = [e.mesh, e.world.join(), cam, this.session.state.meshSelection, JSON.stringify(this.params)];
    if (this.railsOf.every((v, i) => v === key[i]) && this.railsOf.length) return;
    this.railsOf = key;
    this.rails = [];
    const param = this.spec.value.param;
    const at = (value: number) =>
      this.dryRun(this.spec.operator, { ...this.operatorParams(), [param]: value });
    const [here, plus, minus] = [at(0), at(1), at(-1)];
    if (!here || !plus || !minus) return;
    const P = (r: typeof here, v: number): ScreenPoint =>
      this.engine.project(
        transformPoint3(e.world, [
          r.mesh.positions[v * 3],
          r.mesh.positions[v * 3 + 1],
          r.mesh.positions[v * 3 + 2],
        ]),
      );
    for (const v of selectedVertexSet(here.mesh, here.selection)) {
      const rail = { at: P(here, v), plus: P(plus, v), minus: P(minus, v) };
      if (distance(rail.plus, rail.minus) > SHORT) this.rails.push(rail);
      if (this.rails.length >= 400) break;
    }
  }

  // ---- the hand

  /** The hand went from `a` to `b`. */
  private goes(a: ScreenPoint, b: ScreenPoint, keys: GuideKeys): void {
    const e = this.edited();
    if (!e) return;
    this.typed = '';
    const fine = keys.shift ? 0.1 : 1;
    const d = { x: (b.x - a.x) * fine, y: (b.y - a.y) * fine };
    const v = this.active;
    if (v.map === 'FREE' || v.map === 'EDGE') {
      this.way = { x: this.way.x + d.x, y: this.way.y + d.y };
      return;
    }
    if (v.map === 'FAR') {
      const metres = this.metresPerPixel(this.pivot) * this.unit(v, e);
      if (keys.touch) this.reached += (d.x - d.y) * metres;
      else {
        this.way = { x: this.way.x + d.x, y: this.way.y + d.y };
        this.reached = this.began + Math.hypot(this.way.x, this.way.y) * metres;
      }
    } else if (v.map === 'ACROSS') this.reached += d.x / (v.span ?? 200);
    else if (v.map === 'WAY') {
      this.findRails(e);
      this.rail ??= this.nearestRail(b);
      if (this.rail) this.reached += this.alongRail(this.rail, d);
      else this.reached += d.x / 200;
    } else {
      const metres = this.metresPerPixel(this.pivot) * this.unit(v, e);
      const mid = this.engine.project(this.pivot);
      const facing = v.map === 'ALONG' ? this.facing(e) : null;
      const tip = facing && this.engine.project(this.pivot.map((p, k) => p + facing[k] * 0.01) as Vec3);
      const long = tip ? distance(tip, mid) : 0;
      // (a normal that points at the eye has no direction in the picture: up is out)
      const seen = long * this.metresPerPixel(this.pivot) > 0.0015;
      if (facing && tip) {
        const n = seen ? { x: (tip.x - mid.x) / long, y: (tip.y - mid.y) / long } : { x: 0, y: -1 };
        // a hand that goes along with the surface: a slanted normal is longer than it looks
        const slant = seen ? 0.01 / (long * this.metresPerPixel(this.pivot)) : 1;
        this.reached += (d.x * n.x + d.y * n.y) * metres * Math.min(4, slant);
      } else {
        const out = (distance(b, mid) - distance(a, mid)) * fine;
        this.reached += out * metres;
      }
    }
    this.reached = this.within(v, this.reached);
  }

  private nearestRail(p: ScreenPoint): Rail | null {
    let best: { far: number; rail: Rail } | null = null;
    for (const rail of this.rails) {
      const far = distance(rail.at, p);
      if (!best || far < best.far) best = { far, rail };
    }
    return best?.rail ?? null;
  }

  /** What a way in the picture is worth along a rail, whose two halves can be of different length. */
  private alongRail(r: Rail, d: ScreenPoint): number {
    const way = (to: ScreenPoint) => ({ x: to.x - r.at.x, y: to.y - r.at.y });
    const [p, m] = [way(r.plus), way(r.minus)];
    const whole = { x: p.x - m.x, y: p.y - m.y };
    const forward = d.x * whole.x + d.y * whole.y > 0;
    const on = this.reached === 0 ? forward : this.reached > 0;
    const side = on ? p : { x: -m.x, y: -m.y };
    const l2 = side.x * side.x + side.y * side.y;
    const use = l2 > SHORT * SHORT ? side : { x: whole.x / 2, y: whole.y / 2 };
    return (d.x * use.x + d.y * use.y) / (use.x * use.x + use.y * use.y);
  }

  private within(v: ValueParam, x: number): number {
    const limit = v.map === 'WAY' || v.map === 'EDGE' ? (this.params.use_clamp === false ? 10 : 1) : Infinity;
    return Math.max(v.min ?? -Infinity, -limit, Math.min(v.max ?? Infinity, limit, x));
  }

  override hover(p: ScreenPoint | null, keys: GuideKeys): void {
    this.keys = keys;
    if (!p) {
      // (the hand is over the bar, or beside the view: it goes on from where it comes back)
      this.last = null;
      return;
    }
    if (this.last) this.goes(this.last, p, keys);
    this.last = p;
    this.schedule();
  }

  override press(p: ScreenPoint, keys: GuideKeys): boolean {
    this.keys = keys;
    if (keys.touch) {
      this.last = p;
      this.rail = null;
    } else this.keep();
    return true;
  }

  override move(p: ScreenPoint, keys: GuideKeys): void {
    if (keys.touch) this.hover(p, keys);
  }

  override release(_cancel: boolean): void {
    this.last = null;
  }

  override wheel(up: boolean): boolean {
    return this.step(up ? 1 : -1);
  }

  protected step(by: number): boolean {
    const { count, operator } = this.spec;
    const { state } = this.session;
    if (!count && state.proportionalEditing && operator.startsWith('transform.')) {
      // how far around the selection takes part, as in G, R and S
      state.proportionalSize = Math.max(0.001, state.proportionalSize * 1.1 ** by);
      this.schedule();
      return true;
    }
    if (!count) return false;
    const now = Number(this.params[count.param] ?? count.min);
    this.params[count.param] = Math.max(count.min, Math.min(count.max, now + by));
    this.schedule();
    return true;
  }

  private flip(s: SwitchParam): void {
    const [off, on] = s.values ?? [false, true];
    this.params[s.param] = this.params[s.param] === on ? off : on;
    this.schedule();
  }

  private isOn(s: SwitchParam): boolean {
    return this.params[s.param] === (s.values?.[1] ?? true);
  }

  /** The hand changes the second value instead of the first, or the first again. */
  private other(): void {
    const { spec } = this;
    if (!spec.second) return;
    this.active = this.active === spec.value ? spec.second : spec.value;
    this.from(this.values.get(this.active.param)!);
    this.schedule();
  }

  /** The hand goes on from a value. */
  private from(x: number): void {
    this.typed = '';
    this.reached = this.began = x;
    this.way = { x: 0, y: 0 };
  }

  /** A value typed into the bar. */
  private put(x: number): void {
    this.from(this.within(this.active, x));
    if (this.active.map === 'EDGE') this.typed = String(x);
    this.keys = { ...this.keys, ctrl: false };
    this.schedule();
  }

  key(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const k = e.key;
    const up = k.toUpperCase();
    if (k === 'Escape') this.cancel();
    else if (k === 'Enter' || k === ' ') this.keep();
    else if (/^[0-9.]$/.test(k)) this.typed += k;
    else if (k === '-') this.typed = this.typed.startsWith('-') ? this.typed.slice(1) : `-${this.typed}`;
    else if (k === 'Backspace') this.typed = this.typed.slice(0, -1);
    else if (up === this.spec.second?.key) this.other();
    else if (k === '+' || k === 'PageUp') return this.step(1);
    else if (k === 'PageDown') return this.step(-1);
    else {
      const s = this.spec.switches?.find((x) => x.key === up);
      if (!s) return false;
      this.flip(s);
    }
    this.schedule();
    return true;
  }

  // ---- what it makes

  private number(): number | null {
    const x = this.typed && this.typed !== '-' && this.typed !== '.' ? Number(this.typed) : NaN;
    return Number.isFinite(x) ? x : null;
  }

  /** The value with the steps of Ctrl. */
  private stepped(v: ValueParam, x: number): number {
    if (!this.keys.ctrl) return x;
    const step = v.unit === 'SHARE' ? 0.1 : roundStep(this.metresPerPixel(this.pivot) * 20);
    return this.within(v, Math.round(x / step) * step);
  }

  /** The values that are not under the hand now, the switches, and what was given. */
  protected operatorParams(): Record<string, unknown> {
    const out: Record<string, unknown> = { ...this.params };
    for (const [param, x] of this.values) out[param] = x;
    if (this.direction) out.direction = this.direction;
    if (this.spec.value.map === 'FREE') out[this.spec.value.param] = this.free;
    return out;
  }

  /** The edge of a vertex the hand goes towards, and how far along it is. */
  private towards(e: Edited): void {
    const typed = this.number();
    const { way } = this;
    const long = Math.hypot(way.x, way.y);
    if (long > 3) {
      const verts = selectedVertexSet(e.mesh, this.session.state.meshSelection);
      const world = (v: number): Vec3 =>
        transformPoint3(e.world, [
          e.mesh.positions[v * 3],
          e.mesh.positions[v * 3 + 1],
          e.mesh.positions[v * 3 + 2],
        ]);
      const [first] = verts;
      if (this.lead === null || !verts.has(this.lead)) {
        const from = this.last;
        this.lead = first ?? null;
        if (from)
          for (const v of verts)
            if (
              distance(this.engine.project(world(v)), from) <
              distance(this.engine.project(world(this.lead!)), from)
            )
              this.lead = v;
      }
      const lead = this.lead;
      let best: { fit: number; value: number; dir: Vec3 } | null = null;
      if (lead !== null)
        for (const [a, b] of this.edgesOf(e.mesh)) {
          if (a !== lead && b !== lead) continue;
          const to = a === lead ? b : a;
          const [A, B] = [world(lead), world(to)];
          const [p, q] = [this.engine.project(A), this.engine.project(B)];
          const d = { x: q.x - p.x, y: q.y - p.y };
          const l = Math.hypot(d.x, d.y);
          if (l < SHORT) continue;
          const fit = (d.x * way.x + d.y * way.y) / (l * long);
          if (!best || fit > best.fit)
            best = {
              fit,
              value: (d.x * way.x + d.y * way.y) / (l * l),
              dir: B.map((x, k) => x - A[k]) as Vec3,
            };
        }
      if (best) {
        this.direction = best.dir;
        this.reached = this.within(this.spec.value, Math.max(0, best.value));
      }
    }
    this.values.set(this.spec.value.param, typed ?? this.stepped(this.spec.value, this.reached));
  }
  private lead: number | null = null;

  protected update(): void {
    const e = this.edited()!;
    const v = this.active;
    if (v.map === 'EDGE') this.towards(e);
    else if (v.map === 'FREE') {
      const mid = this.engine.project(this.pivot);
      const o = new THREE.Vector3(...this.pivot);
      const [p, q] = [
        this.engine.viewPlanePoint(mid.x, mid.y, o),
        this.engine.viewPlanePoint(mid.x + this.way.x, mid.y + this.way.y, o),
      ];
      const typed = this.number();
      if (p && q) {
        const d = q.sub(p);
        const long = typed ?? (this.keys.ctrl ? this.stepped(v, d.length()) : d.length());
        this.free = d.length() > 1e-9 ? d.setLength(long).toArray() : [0, 0, 0];
      }
    } else {
      const typed = this.number();
      this.values.set(v.param, typed !== null ? this.within(v, typed) : this.stepped(v, this.reached));
    }
    if (this.spec.value.map === 'WAY' && this.slides()) this.findRails(e);
    const r = this.dryRun(this.spec.operator, this.operatorParams());
    this.showMesh(this.nothing() ? null : r);
    this.canvas.dataset.value = String(this.shown());
    this.say(this.words(r?.warnings[0]));
  }

  /** Whether the hand moves the value already. */
  protected slides(): boolean {
    return true;
  }

  /** Whether the value is where it changes nothing. */
  protected nothing(): boolean {
    const { value, second } = this.spec;
    if (value.map === 'FREE') return Math.hypot(...this.free) < 1e-9;
    const at = (v?: ValueParam) =>
      v ? Math.abs(this.values.get(v.param)! - (v === value ? 0 : (v.from ?? 0))) : 0;
    return at(value) < 1e-9 && (second?.unit !== 'OBJECT' || at(second) < 1e-9) && value.from === undefined;
  }

  private shown(): number {
    if (this.active.map === 'FREE') return Math.hypot(...this.free);
    return this.values.get(this.active.param) ?? 0;
  }

  /** Whether the number under the hand is in metres of the world. */
  private metric(): boolean {
    const e = this.edited();
    const { unit } = this.active;
    return unit === 'WORLD' || (unit === 'OBJECT' && !!e && Math.abs(this.unit(this.active, e) - 1) < 1e-6);
  }

  protected words(warning?: string): string {
    if (this.problem) return `${this.spec.name}: ${this.problem}`;
    const unit = this.metric() ? ' m' : '';
    const { count } = this.spec;
    const n = count ? `  ${count.label} ${Number(this.params[count.param] ?? count.min)}` : '';
    const typed = this.typed ? `  [${this.typed}]` : '';
    const label = this.spec.name.includes(this.active.label) ? '' : ` ${this.active.label}`;
    return `${this.spec.name} ${label} ${this.shown().toFixed(3)}${unit}${n}${typed}${warning ? `  · ${warning}` : ''}`;
  }

  protected keep(): void {
    this.settle();
    if (!this.edited()) return;
    if (this.nothing()) return this.cancel();
    this.commit(this.spec.operator, this.operatorParams());
  }

  // ---- the picture

  protected paint(g: CanvasRenderingContext2D): void {
    if (this.spec.value.map !== 'WAY') return;
    for (const r of this.rails.length > 120 ? [] : this.rails)
      if (r !== this.rail) stroke(g, [r.minus, r.at, r.plus], 'rgba(127, 227, 255, 0.4)', 1, [], false);
    const r = this.rail ?? this.rails[0];
    if (!r) return;
    stroke(g, [r.minus, r.at, r.plus], INK, 2);
    const x = this.values.get(this.spec.value.param)!;
    const to = x < 0 ? r.minus : r.plus;
    const t = Math.min(1, Math.abs(x));
    dot(g, { x: r.at.x + (to.x - r.at.x) * t, y: r.at.y + (to.y - r.at.y) * t }, 5, SNAPPED);
  }

  readonly Bar = () => {
    void this.changed.value;
    const { spec, active } = this;
    const { count } = spec;
    const metres = active.unit !== 'SHARE';
    return (
      <GuideBar
        tool={this}
        name={spec.name}
        confirm="Keep"
        ready={() => !this.problem && !this.nothing()}
        onConfirm={() => this.keep()}
      >
        <div class="guide-value">
          <NumberField
            label={active.label}
            value={this.shown()}
            min={active.min}
            max={active.max}
            step={metres ? 0.01 : 0.05}
            unit={this.metric() ? ' m' : ''}
            testId="guide-value"
            onChange={(x: number) => this.put(x)}
          />
        </div>
        {count && (
          <div class="guide-count">
            <span>{count.label}</span>
            <button
              type="button"
              class="btn icon"
              title={`Fewer (wheel)`}
              data-testid="guide-fewer"
              onClick={() => this.step(-1)}
            >
              <Icon name="minus" />
            </button>
            <b data-testid="guide-count">{Number(this.params[count.param] ?? count.min)}</b>
            <button
              type="button"
              class="btn icon"
              title={`More (wheel)`}
              data-testid="guide-more"
              onClick={() => this.step(1)}
            >
              <Icon name="plus" />
            </button>
          </div>
        )}
        {spec.second && (
          <Switch
            on={() => this.active === spec.second}
            label={spec.second.label}
            keys={spec.second.key}
            title={spec.second.title}
            id="second"
            onClick={() => this.other()}
          />
        )}
        {spec.switches?.map((s) => (
          <Switch
            key={s.param}
            on={() => this.isOn(s)}
            label={s.label}
            keys={s.key}
            title={s.title}
            id={s.param}
            onClick={() => this.flip(s)}
          />
        ))}
      </GuideBar>
    );
  };
}

/** Loop Cut: first the edge the loops go through, shown under the hand; then it is a slide. */
export class LoopCutTool extends ValueTool {
  private picked = false;
  private at: ScreenPoint | null = null;
  private reach = 30;

  private pick(p: ScreenPoint): boolean {
    const e = this.edited();
    if (!e) return false;
    const flat = this.flatVerts(e);
    let edges = this.edgesOf(e.mesh);
    let k = nearestEdge(flat, edges, p.x, p.y, this.reach);
    // an edge of the far side is passed over, also where one of its ends is seen at the outline
    for (let i = 0; k && !this.inSight(e, k, p); i++) {
      if (i >= BEHIND) return false;
      const hidden = k;
      edges = edges.filter(([a, b]) => edgeKey(a, b) !== hidden);
      k = nearestEdge(flat, edges, p.x, p.y, this.reach);
    }
    if (!k) return false;
    const [a, b] = parseEdgeKey(k);
    const now = this.params.edge as number[] | undefined;
    if (!now || edgeKey(now[0], now[1]) !== k) this.params.edge = [a, b];
    return true;
  }

  /** Whether nothing of the mesh lies before an edge where it is nearest to `p`. */
  private inSight(e: Edited, key: string, p: ScreenPoint): boolean {
    if (this.session.view.xray.value) return true;
    const [a, b] = parseEdgeKey(key).map((v) =>
      new THREE.Vector3().fromArray(e.mesh.positions, v * 3).applyMatrix4(MATRIX.fromArray(e.world)),
    );
    const on = new THREE.Vector3();
    this.engine.rayAt(p.x, p.y).ray.distanceSqToSegment(a, b, undefined, on);
    const s = this.engine.project(on.toArray());
    const rays = this.engine.rayAt(s.x, s.y);
    const { cage } = this.engine.edit;
    const hit = rays.intersectObject(cage, false)[0];
    const size = (cage.geometry.boundingSphere?.radius ?? 1) * cage.matrixWorld.getMaxScaleOnAxis();
    return !hit || hit.distance > rays.ray.origin.distanceTo(on) - size * 0.02;
  }

  override hover(p: ScreenPoint | null, keys: GuideKeys): void {
    if (this.picked) return super.hover(p, keys);
    this.at = p;
    const shown = this.params.edge;
    if (!p || !this.pick(p)) delete this.params.edge;
    // (the loop through an edge is the same wherever the hand is on it)
    if (this.params.edge !== shown) this.schedule();
  }

  override press(p: ScreenPoint, keys: GuideKeys): boolean {
    if (this.picked) return super.press(p, keys);
    if (keys.touch) return false;
    this.take(p);
    return true;
  }

  override tap(p: ScreenPoint, _keys: GuideKeys): void {
    this.reach = 44;
    if (!this.picked) this.take(p);
  }

  private take(p: ScreenPoint): void {
    this.picked = this.pick(p);
    this.last = this.reach > 30 ? null : p;
    this.schedule();
  }

  protected override nothing(): boolean {
    return !this.params.edge;
  }

  protected override slides(): boolean {
    return this.picked;
  }

  protected override words(warning?: string): string {
    if (this.picked) return super.words(warning);
    if (this.params.edge && !this.problem)
      return `Loop Cut: ${Number(this.params.number_cuts ?? 1)} · wheel: how many · click, then slide`;
    if (this.problem && this.params.edge) return `Loop Cut: ${this.problem}`;
    return this.keys.touch ? 'Loop Cut: tap an edge, then drag' : 'Loop Cut: point at an edge';
  }

  protected override update(): void {
    if (this.params.edge) super.update();
    else {
      this.problem = null;
      this.showMesh(null);
      this.say(this.words());
    }
  }
}
