import {
  actorPosition,
  invert4,
  knownPoses,
  mirroredPose,
  blendPoses,
  transformPoint3,
  type FramePreview,
  type Mat4,
  type ObjectData,
  type PoseChannels,
  type SceneDoc,
  type Vec3,
} from '@3d-editor/core';

/*
 * What moves while a take is recorded (docs/film-interface.md, "Recording"): each takes what the hand
 * does since the last moment, says what the viewport shows, and which operator stores the take. Nothing
 * here knows the browser: hands, keys and sticks come in as numbers.
 */

/** What the hand does at a moment. */
export interface HandInput {
  /** To the right and forward, -1 to 1 each: keys or a stick. */
  move: readonly [number, number];
  /** Up (1) and down (-1). */
  lift: number;
  /** How far the view was turned since the last moment, in pictures' heights. */
  look: readonly [number, number];
  fast: boolean;
  slow?: boolean;
  /** Where the pointer holds the object, in world space. */
  point: Vec3 | null;
}

export const RESTING: HandInput = { move: [0, 0], lift: 0, look: [0, 0], fast: false, point: null };

export interface TakeSamples {
  frame: number;
  values: readonly number[];
}

export interface Mover {
  /** Goes on by `dt` seconds of the film. */
  step(dt: number, input: HandInput): void;
  values(): number[];
  preview(): FramePreview;
  /** The operator that stores the take, given one row of values a frame. */
  store(from: number, rows: readonly (readonly number[])[], smooth: number): { id: string; params: object };
}

type Placed = Pick<ObjectData, 'id' | 'location' | 'rotation_euler' | 'scale'>;

const channelsOf = (o: Placed, location: Vec3, rotation: Vec3): FramePreview => ({
  channels: new Map([[o.id, { location, rotation_euler: rotation, scale: o.scale }]]),
});
/** How much of the way a value goes in `dt` when it takes `time` seconds for most of it. */
const eased = (dt: number, time: number) => 1 - Math.exp(-dt / time);

/** An object that follows the pointer. */
export class ObjectMover implements Mover {
  private at: Vec3;
  private readonly toParent: Mat4;

  constructor(
    private readonly o: Placed,
    /** The space its location is in. */
    parent: Mat4,
    private readonly metresPerSecond: number,
  ) {
    this.at = [...o.location];
    this.toParent = invert4(parent);
  }

  private lifted = 0;

  step(dt: number, input: HandInput): void {
    this.lifted += input.lift * dt * this.metresPerSecond;
    if (!input.point) return;
    const [x, y, z] = input.point;
    this.at = transformPoint3(this.toParent, [x, y, z + this.lifted]);
  }
  values(): number[] {
    return [...this.at];
  }
  preview(): FramePreview {
    return channelsOf(this.o, [...this.at], this.o.rotation_euler);
  }
  store(from: number, rows: readonly (readonly number[])[], smooth: number) {
    return {
      id: 'anim.record',
      params: { object: this.o.id, from, smooth, channels: [{ path: 'location', samples: rows }] },
    };
  }
}

const FAST = 2.5;
const SLOW = 0.3;
const PITCH = Math.PI * 0.98;
/** Metres from the floor to the eyes of who stands. */
export const EYES = 1.65;
/** Metres a second, at the ends of the wheel. */
const PACES = [0.05, 100] as const;

/** How a camera is carried, beside what the hand does. */
export interface Carrying {
  /** Metres a second. */
  pace: number;
  /** The way ahead is where it looks, also up and down; else along the floor. */
  free: boolean;
  /** Height of the floor under a place; it is then carried at the height of the eyes. */
  floor: ((at: Vec3) => number | null) | null;
}

/** The next pace of a turn of the wheel. */
export const nextPace = (pace: number, up: boolean): number =>
  Math.max(PACES[0], Math.min(PACES[1], Math.round(pace * (up ? 1.2 : 1 / 1.2) * 100) / 100));

/** A camera carried by somebody: it is walked and turned, with the weight of what is carried. */
export class CameraMover implements Mover {
  private readonly at: Vec3;
  private readonly turn: Vec3;
  private readonly goal: [number, number];
  private readonly speed: Vec3 = [0, 0, 0];

  constructor(
    private readonly o: Placed,
    /** The height of its picture as an angle. */
    private readonly fov: number,
    readonly carrying: Carrying = { pace: 1.4, free: false, floor: null },
  ) {
    this.at = [...o.location];
    this.turn = [...o.rotation_euler];
    this.goal = [this.turn[0], this.turn[2]];
  }

  step(dt: number, input: HandInput): void {
    const { goal, turn, at, speed } = this;
    goal[0] = Math.max(0.02, Math.min(PITCH, goal[0] - input.look[1] * this.fov));
    goal[1] -= input.look[0] * this.fov;
    const follow = eased(dt, 0.09);
    turn[0] += (goal[0] - turn[0]) * follow;
    turn[2] += (goal[1] - turn[2]) * follow;
    // forward along the floor, however far down it looks, unless it flies
    const { pace, free, floor } = this.carrying;
    const [sin, cos] = [Math.sin(turn[2]), Math.cos(turn[2])];
    const v = pace * (input.fast ? FAST : 1) * (input.slow ? SLOW : 1);
    const [right, ahead] = input.move;
    const [flat, up] = free && !floor ? [Math.sin(turn[0]), -Math.cos(turn[0])] : [1, 0];
    const want = [
      (cos * right - sin * ahead * flat) * v,
      (sin * right + cos * ahead * flat) * v,
      floor ? 0 : (input.lift * (free ? 1 : 0.6) + ahead * up) * v,
    ];
    const gain = eased(dt, free ? 0.12 : 0.22);
    for (let i = 0; i < 3; i++) {
      speed[i] += (want[i] - speed[i]) * gain;
      at[i] += speed[i] * dt;
    }
    const ground = floor?.([...at]);
    if (ground !== null && ground !== undefined) at[2] += (ground + EYES - at[2]) * eased(dt, 0.12);
  }
  values(): number[] {
    return [...this.at, ...this.turn];
  }
  preview(): FramePreview {
    return channelsOf(this.o, [...this.at], [...this.turn]);
  }
  store(from: number, rows: readonly (readonly number[])[], smooth: number) {
    return {
      id: 'anim.record',
      params: {
        object: this.o.id,
        from,
        smooth,
        channels: [
          { path: 'location', samples: rows.map((r) => r.slice(0, 3)) },
          { path: 'rotation_euler', samples: rows.map((r) => r.slice(3, 6)) },
        ],
      },
    };
  }
}

const WALK = 1.35;
const RUN = 3.4;

/** A character that is walked: the way counts, its steps are made when the take is stored. */
export class ActorMover implements Mover {
  private readonly at: Vec3;
  private yaw: number;
  private readonly speed: [number, number] = [0, 0];
  private phase = 0;
  private walked = 0;
  private readonly step1: PoseChannels | null;
  private readonly step2: PoseChannels | null;

  constructor(
    doc: SceneDoc,
    private readonly o: Placed,
    frame: number,
    /** Which way is forward, in the view: its angle about z. */
    private readonly forward: () => number,
    private readonly height: number,
  ) {
    this.at = [...actorPosition(doc, o.id, frame)];
    this.yaw = o.rotation_euler[2];
    this.step1 = knownPoses(doc, o.id).find((p) => p.name === 'walk')?.pose ?? null;
    this.step2 = this.step1 && mirroredPose(this.step1);
  }

  step(dt: number, input: HandInput): void {
    const size = this.height / 1.75;
    const [right, ahead] = input.move;
    const push = Math.min(1, Math.hypot(right, ahead));
    const v = push * (input.fast ? RUN : WALK) * size;
    const a = this.forward();
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    const l = Math.hypot(right, ahead) || 1;
    const want = [((cos * right - sin * ahead) / l) * v, ((sin * right + cos * ahead) / l) * v];
    const gain = eased(dt, 0.12);
    for (let i = 0; i < 2; i++) {
      this.speed[i] += (want[i] - this.speed[i]) * gain;
      this.at[i] += this.speed[i] * dt;
    }
    const now = Math.hypot(...this.speed);
    if (now > 0.15) {
      // it faces -Y at rest
      const goal = Math.atan2(this.speed[0], -this.speed[1]);
      const by = Math.atan2(Math.sin(goal - this.yaw), Math.cos(goal - this.yaw));
      this.yaw += by * eased(dt, 0.12);
    }
    this.phase += (now * dt * Math.PI) / (0.75 * size);
    this.walked += (Math.min(1, now / (WALK * size)) - this.walked) * eased(dt, 0.1);
  }
  values(): number[] {
    return [this.at[0], this.at[1]];
  }
  preview(): FramePreview {
    const shown = channelsOf(this.o, [...this.at], [0, 0, this.yaw]);
    const { step1, step2 } = this;
    if (!step1 || !step2) return shown;
    // a first idea of its steps: from one stride into the other
    const stride = blendPoses(step2, step1, 0.5 + 0.5 * Math.sin(this.phase));
    const standing = blendPoses(step2, step1, 0.5);
    return { ...shown, poses: new Map([[this.o.id, blendPoses(standing, stride, this.walked)]]) };
  }
  store(from: number, rows: readonly (readonly number[])[]) {
    return { id: 'anim.drive', params: { actor: this.o.id, from, path: rows.map((r) => [r[0], r[1]]) } };
  }
}
