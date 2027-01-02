import { useMemo, useRef, useState } from 'preact/hooks';
import {
  PoseEdit,
  armatureOf,
  blendPoses,
  canBePinned,
  clipPose,
  computePose,
  identity4,
  knownPoses,
  poseAt,
  poseChanges,
  posesAround,
  rigSize,
  type ArmatureData,
  type ObjectData,
  type PoseChannels,
} from '@3d-editor/core';
import { toast } from '../app/store';
import { canRun, run } from '../editor/editor';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { Checkbox, EnumButtons, NumberField, Panel, Row, SelectField } from '../ui/fields/fields';
import { Icon } from '../ui/icons';
import {
  chosenPin,
  isSame,
  partOfBone,
  pinBars,
  removePin,
  retimePin,
  runPins,
  thingsNear,
  type PinBar,
} from '../ui/time/pins';
import '../ui/time/pins.css';
import type { PanelProps } from '../ui/panels';
import { followedBone, roleOf, sideOf } from './bone-shapes';
import { Figure, figureHeight, handLimbs, limbsOf, type Limb } from './figure';
import { Corrections } from './FixPanel';
import {
  chooseBones,
  clearPose,
  copyPose,
  fitPose,
  keyPose,
  mixPose,
  mixedPose,
  pastePose,
  posesOnTop,
  setPose,
  withLimbs,
} from './pose-actions';
import { plantedByDefault } from './pose-modal';
import { POSE_TAG, poseClipboard, poseStateOf } from './pose-state';
import './stage.css';

/*
 * The Pose panel (docs/film-interface.md, "Pose Mode"): the bones to choose as a figure, keys, copies, the
 * pose library, the slider between the neighbouring poses, and what the viewport shows of the motion.
 */

type Rig = { object: ObjectData; arm: ArmatureData };

/** The rig of what is active: a character's part leads to its armature. */
function activeRig(s: ProjectSession): Rig | null {
  const id = s.state.$activeId.value;
  const o = id ? s.doc.getObject(id) : null;
  const object = o ? armatureOf(s.doc, o) : null;
  const arm = object?.data ? s.doc.getArmature(object.data) : null;
  return object && arm ? { object, arm } : null;
}

const follows = (rig: Rig) => (bone: string) => !!followedBone(rig.object.id, rig.object.pose?.bones[bone]);

export function PosePanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  const rig = activeRig(s);
  const posing = s.state.$mode.value === 'POSE';
  if (!rig)
    return (
      <div class="stage-panel" data-testid="pose-panel">
        <p class="stage-empty">
          Click a character, then pose it here: its bones, a library of poses, and what comes between two
          poses.
        </p>
      </div>
    );
  return (
    <div class="stage-panel" data-testid="pose-panel">
      <div class="stage-title">
        <b>{rig.object.name}</b>
        <button
          type="button"
          class={`btn ${posing ? 'active' : 'primary'}`}
          aria-pressed={posing}
          data-testid="pose-mode"
          title="Pose Mode (Ctrl+Tab in the viewport)"
          onClick={() => {
            if (!posing) {
              s.state.selectedIds = [rig.object.id];
              s.state.activeId = rig.object.id;
            }
            run('object.mode_set', { mode: posing ? 'OBJECT' : 'POSE' });
          }}
        >
          <Icon name="armature" /> {posing ? 'Posing' : 'Pose'}
        </button>
      </div>
      {posing ? (
        <Posing s={s} rig={rig} />
      ) : (
        <p class="hint">Pose Mode shows the bones: drag a hand, a foot or the hips in the viewport.</p>
      )}
      <Seen s={s} rig={rig} />
    </div>
  );
}

function Posing({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const { bones, onTop } = poseStateOf(s);
  const chosen = bones.value;
  const active = chosen[chosen.length - 1];
  const auto = s.state.$autoKeying.value;
  const top = posesOnTop(s, rig);
  const copied = poseClipboard.value;
  return (
    <>
      <Panel title="Bones" id="pose-bones">
        <BodyMap s={s} rig={rig} />
        <div class="stage-chosen" data-testid="pose-chosen" aria-live="polite">
          {chosen.length > 1
            ? `${active} and ${chosen.length - 1} more`
            : (active ?? 'No bone chosen: all of them')}
        </div>
        <div class="stage-buttons">
          <button
            type="button"
            class="btn"
            title="Choose the same bones of the other side (Shift+M)"
            onClick={() => chooseBones(s, 'MIRROR')}
            disabled={!chosen.length}
          >
            Other side
          </button>
          <button type="button" class="btn" title="All bones (A)" onClick={() => chooseBones(s, 'ALL')}>
            All
          </button>
          <button
            type="button"
            class="btn"
            title="No bones (Alt+A)"
            onClick={() => chooseBones(s, 'NONE')}
            disabled={!chosen.length}
          >
            None
          </button>
        </div>
      </Panel>
      <Panel title="Keys" id="pose-keys">
        <div class="stage-buttons">
          <button
            type="button"
            class="btn primary"
            data-testid="pose-key"
            title={
              top
                ? 'Sets the correction at this frame (I)'
                : 'Key the chosen bones, or all, at this frame (I)'
            }
            onClick={() => keyPose(s)}
          >
            <Icon name="key" /> {top ? 'Set here' : 'Key pose'}
          </button>
          <button
            type="button"
            class={`btn ${auto ? 'active' : ''}`}
            aria-pressed={auto}
            data-testid="pose-auto-key"
            title="Every change of the pose is keyed at the current frame"
            onClick={() => (s.state.autoKeying = !auto)}
          >
            Auto key
          </button>
          <button
            type="button"
            class={`btn ${top ? 'active' : ''}`}
            aria-pressed={top}
            data-testid="pose-on-top"
            title="A change of the pose lies on top of the motion, for some frames, and leaves the motion as it is: on by itself where a clip moves the chosen bones"
            onClick={() => (onTop.value = { arm: rig.object.id, on: !top })}
          >
            On top
          </button>
        </div>
        <div class="stage-buttons">
          <button
            type="button"
            class="btn"
            data-testid="pose-copy"
            title="Copy the pose (Ctrl+C)"
            onClick={() => copyPose(s)}
          >
            Copy
          </button>
          <button
            type="button"
            class="btn"
            data-testid="pose-paste"
            title="Paste (Ctrl+V)"
            disabled={!copied}
            onClick={() => pastePose(s)}
          >
            Paste
          </button>
          <button
            type="button"
            class="btn"
            data-testid="pose-paste-mirrored"
            title="Paste with left and right changed (Ctrl+Shift+V)"
            disabled={!copied}
            onClick={() => pastePose(s, true)}
          >
            Paste mirrored
          </button>
          <button
            type="button"
            class="btn"
            data-testid="pose-clear"
            title={top ? 'Takes back what the correction does to the chosen bones' : 'Back to the rest pose'}
            onClick={() => clearPose(s, 'all')}
          >
            {top ? 'Take back' : 'Rest'}
          </button>
        </div>
        {copied && <div class="hint">Copied: {copied.from}</div>}
      </Panel>
      <Corrections s={s} rig={rig} />
      <Between s={s} rig={rig} />
      <Library s={s} rig={rig} />
      <Planted s={s} rig={rig} />
    </>
  );
}

// ---------------------------------------------------------------- the figure to choose from

/** Widths of the strokes of the figure to choose from, in body heights: wide enough for a finger. */
const MAP_WIDTH: Record<string, number> = { trunk: 0.13, head: 0.085, limb: 0.062, end: 0.062, other: 0.05 };

interface MapBone {
  name: string;
  role: string;
  p: [number, number, number, number];
}

/** The rig at rest from the front (a four-legged one from its side), the character's right on the left. */
function bodyMap(rig: Rig): { bones: MapBone[]; box: [number, number, number, number]; size: number } {
  const posed = computePose(
    { ...rig.arm, pose_position: 'REST' },
    {},
    {
      frame: 1,
      armatureMatrix: identity4(),
      getWorldMatrix: () => null,
    },
  );
  const skip = follows(rig);
  const list = [...posed.bones.values()].filter(
    (b) => !skip(b.name) && !['root', 'digit'].includes(roleOf(b.name)),
  );
  const span = (i: number) =>
    Math.max(...list.map((b) => Math.max(b.head[i], b.tail[i]))) -
    Math.min(...list.map((b) => Math.min(b.head[i], b.tail[i])));
  const side = span(1) > span(0) * 1.3;
  const parents = new Map(rig.arm.bones.map((b) => [b.name, b.parent]));
  const l0 = Math.max(...list.map((b) => Math.max(b.head[2], b.tail[2])));
  const flat = (p: readonly number[]): [number, number] => [side ? p[1] : p[0], -p[2]];
  // arms and legs spread a little, so that each can be clicked
  const spread = new Map<string, (p: [number, number]) => [number, number]>();
  if (!side)
    for (const l of limbEdit(rig).limbs()) {
      const upper = posed.bones.get(l.upper)!;
      const o = flat(upper.head);
      const [dx, dy] = [flat(upper.tail)[0] - o[0], flat(upper.tail)[1] - o[1]];
      const out = Math.sign(o[0]) || 1;
      const want = out * (o[1] < -l0 * 0.65 ? 0.75 : 0.16);
      const by = want - Math.atan2(dx, dy);
      const [c, n] = [Math.cos(by), Math.sin(by)];
      const turned = (p: [number, number]): [number, number] => {
        const [x, y] = [p[0] - o[0], p[1] - o[1]];
        return [o[0] + x * c + y * n, o[1] + y * c - x * n];
      };
      const below = (b: string): boolean => {
        for (let at: string | undefined = b; at; at = parents.get(at) || undefined)
          if (at === l.upper) return true;
        return false;
      };
      for (const b of list) if (below(b.name)) spread.set(b.name, turned);
    }
  const bones = list.map((b) => {
    const move = spread.get(b.name) ?? ((p: [number, number]) => p);
    return {
      name: b.name,
      role: roleOf(b.name),
      p: [...move(flat(b.head)), ...move(flat(b.tail))] as MapBone['p'],
    };
  });
  const xs = bones.flatMap((b) => [b.p[0], b.p[2]]);
  const ys = bones.flatMap((b) => [b.p[1], b.p[3]]);
  const size = Math.max(0.1, Math.max(...ys) - Math.min(...ys));
  const pad = size * 0.07;
  const box: [number, number, number, number] = [
    Math.min(...xs) - pad,
    Math.min(...ys) - pad,
    Math.max(...xs) - Math.min(...xs) + 2 * pad,
    size + 2 * pad,
  ];
  return { bones, box, size };
}

function BodyMap({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const { bones, hover, pins } = poseStateOf(s);
  const map = useMemo(() => bodyMap(rig), [JSON.stringify(rig.arm.bones), rig.object.id]);
  const chosen = bones.value;
  const planted = usePins(s, rig);
  void pins.value;
  const digits = rig.arm.bones
    .filter((b) => roleOf(b.name) === 'digit' && !follows(rig)(b.name))
    .map((b) => b.name);
  const root = rig.arm.bones.find((b) => roleOf(b.name) === 'root')?.name;
  const choose = (names: string[], extend: boolean) => {
    const now = bones.peek();
    if (!extend) bones.value = names;
    else if (names.every((n) => now.includes(n))) bones.value = now.filter((b) => !names.includes(b));
    else bones.value = [...now.filter((b) => !names.includes(b)), ...names];
  };
  const chip = (label: string, names: string[]) =>
    names.length > 0 && (
      <button
        type="button"
        class={`btn ${names.every((n) => chosen.includes(n)) ? 'active' : ''}`}
        onClick={(e) => choose(names, e.shiftKey)}
      >
        {label}
      </button>
    );
  return (
    <div class="stage-body">
      {chip(
        'Right fingers',
        digits.filter((d) => sideOf(d) === 'R'),
      )}
      <svg
        viewBox={map.box.join(' ')}
        data-testid="pose-body"
        role="group"
        aria-label="Bones of the character"
      >
        {[...map.bones]
          .sort((a, b) => (MAP_WIDTH[b.role] ?? 0) - (MAP_WIDTH[a.role] ?? 0))
          .map((b) => {
            const on = chosen.includes(b.name);
            const side = sideOf(b.name);
            const w = (MAP_WIDTH[b.role] ?? 0.05) * map.size;
            // the parts of the trunk stand on each other; limbs and the head are round
            const cap = b.role === 'trunk' ? 0 : w / 2;
            const [dx, dy] = [b.p[2] - b.p[0], b.p[3] - b.p[1]];
            return (
              <rect
                key={b.name}
                x={-w / 2}
                y={-cap}
                width={w}
                height={Math.hypot(dx, dy) + 2 * cap}
                rx={cap || w / 5}
                transform={`translate(${b.p[0]} ${b.p[1]}) rotate(${(-Math.atan2(dx, dy) * 180) / Math.PI})`}
                stroke-width={map.size * 0.008}
                class={`${side ? `side-${side}` : ''} ${on ? 'on' : ''} ${hover.value === b.name ? 'hover' : ''}`}
                data-testid={`pose-bone-${b.name}`}
                role="button"
                aria-label={b.name}
                aria-pressed={on}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  choose([b.name], e.shiftKey);
                }}
                onClick={(e) => choose([b.name], e.shiftKey)}
                onPointerEnter={(e) => e.pointerType !== 'touch' && (hover.value = b.name)}
                onPointerLeave={() => (hover.value = null)}
              >
                <title>{b.name}</title>
              </rect>
            );
          })}
        {map.bones
          .filter((b) => planted.has(b.name))
          .map((b) => (
            <circle key={b.name} cx={b.p[0]} cy={b.p[1]} r={map.size * 0.014} class="pin" />
          ))}
      </svg>
      {chip(
        'Left fingers',
        digits.filter((d) => sideOf(d) === 'L'),
      )}
      {root && chip('Root', [root])}
    </div>
  );
}

// ---------------------------------------------------------------- between two poses

/** A slider that shows what it would store while it is dragged, and stores it once on release. */
function MixSlider(p: {
  label: string;
  min: number;
  max: number;
  rest: number;
  testId: string;
  disabled?: boolean;
  marks: [string, string];
  show: (t: number | null) => void;
  store: (t: number) => void;
}) {
  const [value, setValue] = useState<number | null>(null);
  const typing = useRef(false);
  const store = () => {
    if (value === null) return;
    p.show(null);
    p.store(value);
    setValue(null);
    typing.current = false;
  };
  const v = value ?? p.rest;
  return (
    <div class="stage-mix">
      <div class="stage-mix-ends">
        <span>{p.marks[0]}</span>
        <output>{value === null ? '' : `${Math.round(v * 100)} %`}</output>
        <span>{p.marks[1]}</span>
      </div>
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={0.01}
        value={v}
        disabled={p.disabled}
        aria-label={p.label}
        data-testid={p.testId}
        onInput={(e) => {
          const t = Number((e.target as HTMLInputElement).value);
          setValue(t);
          p.show(t);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value !== null) {
            e.stopPropagation();
            p.show(null);
            setValue(null);
            typing.current = false;
          } else if (e.key === 'Enter') store();
          else typing.current = true;
        }}
        onChange={() => !typing.current && store()}
        // (a slider that keeps the focus would keep the viewport's shortcuts)
        onPointerUp={(e) => (e.target as HTMLElement).blur()}
        onBlur={store}
      />
    </div>
  );
}

function Between({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const { bones, mixing } = poseStateOf(s);
  const frame = s.state.$frame.value;
  const only = bones.value.length ? new Set(withLimbs(rig.arm, bones.value)) : undefined;
  // (a hand moved by its arm has no keys of its own: then the keys of the whole body count)
  const own = posesAround(s.doc, rig.object.id, frame, only);
  const { before, after } =
    own.before !== null && own.after !== null ? own : posesAround(s.doc, rig.object.id, frame);
  const ready = before !== null && after !== null;
  // against the pose that shows, so that only what differs from it is stored
  const at = (t: number) =>
    blendPoses(poseAt(s.doc, rig.object.id, before!), poseAt(s.doc, rig.object.id, after!), t, only);
  return (
    <Panel title="Between poses" id="pose-between">
      {ready ? (
        <MixSlider
          key={`${rig.object.id} ${frame}`}
          label="Between the pose before and the pose after"
          min={-0.3}
          max={1.3}
          rest={0.5}
          testId="pose-between"
          marks={[`Frame ${before}`, `Frame ${after}`]}
          show={(t) => (mixing.value = t === null ? null : { object: rig.object.id, pose: at(t) })}
          store={(t) => {
            const shown = poseAt(s.doc, rig.object.id, frame);
            const goal = at(t);
            // a pose between two poses is a key: without one it would change the whole stretch
            const changed = poseChanges(shown, goal);
            const all = Object.fromEntries(
              Object.entries(goal)
                .filter(([b]) => changed[b])
                .map(([b, c]) => [b, { rotation_euler: c.rotation_euler, ...changed[b] }]),
            );
            setPose(s, rig.object.id, all, true);
          }}
        />
      ) : (
        <p class="hint">
          Stand between two keyed poses: the slider keys one that leans to either, or goes beyond (a
          breakdown).
        </p>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- library

interface LibraryPose {
  id: string;
  name: string;
  part: 'BODY' | 'HANDS' | 'SAVED';
  pose: PoseChannels;
  limbs: Limb[];
}

const title = (name: string) => {
  const t = name.replace(/_/g, ' ');
  return t[0].toUpperCase() + t.slice(1);
};

function useLibrary(s: ProjectSession, rig: Rig): LibraryPose[] {
  const saved = s.doc
    .listActions()
    .filter((a) => a.tags?.includes(POSE_TAG))
    .map((a) => ({ a, key: `${a.id}:${JSON.stringify(a.channels.length)}:${a.name}` }));
  return useMemo(() => {
    const skip = follows(rig);
    const names = new Set(rig.arm.bones.map((b) => b.name));
    const known = knownPoses(s.doc, rig.object.id).map((k) => ({
      id: `${k.part}:${k.name}`,
      name: title(k.name),
      part: k.part,
      pose: k.pose,
    }));
    const own = saved
      .map(({ a }) => ({
        id: a.id,
        name: a.name,
        part: 'SAVED' as const,
        pose: fitPose(clipPose(a), a.rig_size, rigSize(rig.arm)),
      }))
      .filter((p) => Object.keys(p.pose).some((b) => names.has(b)));
    return [...own, ...known].map((p) => {
      const limbs =
        p.part === 'HANDS' ? handLimbs(rig.arm, p.pose, skip, 'L') : limbsOf(rig.arm, p.pose, skip);
      return { ...p, limbs };
    });
  }, [rig.object.id, JSON.stringify(rig.arm.bones), rig.object.custom_props, saved.map((x) => x.key).join()]);
}

/** Pixels a card is dragged for the whole pose. */
const DRAG_FULL = 160;

function Library({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const all = useLibrary(s, rig);
  const saved = all.filter((p) => p.part === 'SAVED');
  const [part, setPart] = useState<LibraryPose['part']>('BODY');
  const shown = all.filter((p) => p.part === part);
  const parts = (['BODY', 'HANDS', 'SAVED'] as const).filter(
    (p) => p === 'SAVED' || all.some((x) => x.part === p),
  );
  const height = Math.max(
    0.1,
    ...all
      .filter((p) => p.part !== 'HANDS')
      .slice(0, 1)
      .map((p) => figureHeight(p.limbs)),
  );
  const [name, setName] = useState('');
  const save = () => {
    const called = name.trim() || `Pose ${saved.length + 1}`;
    const frame = s.state.$frame.peek();
    const chosen = poseStateOf(s).bones.peek();
    const what = {
      name: called,
      tags: [POSE_TAG],
      ...(chosen.length ? { channels: withLimbs(rig.arm, chosen) } : {}),
    };
    if (run('action.create_from', { object: rig.object.id, from: frame, to: frame, bake: true, ...what })) {
      setName('');
      setPart('SAVED');
      toast(`Saved '${called}' to the pose library`);
    }
  };
  return (
    <Panel title="Pose library" id="pose-library">
      <EnumButtons
        value={part}
        testId="pose-part"
        options={parts.map((p) => ({ value: p, label: { BODY: 'Body', HANDS: 'Hands', SAVED: 'Saved' }[p] }))}
        onChange={setPart}
      />
      <p class="hint">Click for the whole pose; drag sideways for a part of it. Chosen bones only, if any.</p>
      <div class="stage-cards" data-testid="pose-library">
        {shown.map((p) => (
          <PoseCard key={p.id} s={s} rig={rig} p={p} height={height} />
        ))}
        {!shown.length && <p class="hint">Nothing saved yet: pose the character and save it below.</p>}
      </div>
      <form
        class="stage-save"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input
          class="textfield"
          placeholder="Name of this pose"
          aria-label="Name of this pose"
          value={name}
          maxLength={80}
          data-testid="pose-save-name"
          onInput={(e) => setName((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="btn" data-testid="pose-save">
          Save pose
        </button>
      </form>
    </Panel>
  );
}

function PoseCard({ s, rig, p, height }: { s: ProjectSession; rig: Rig; p: LibraryPose; height: number }) {
  const { mixing } = poseStateOf(s);
  const drag = useRef<{ x: number; t: number; moved: boolean } | null>(null);
  const [share, setShare] = useState<number | null>(null);
  const end = (store: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    mixing.value = null;
    setShare(null);
    if (store) mixPose(s, rig.object.id, p.pose, d.moved ? d.t : 1);
  };
  return (
    <div class="stage-card">
      <button
        type="button"
        data-testid={`pose-card-${p.id}`}
        title={`${p.name}: click, or drag sideways to mix it in`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          drag.current = { x: e.clientX, t: 0, moved: false };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          if (!d.moved && Math.abs(dx) < 5) return;
          d.moved = true;
          d.t = Math.max(-0.5, Math.min(1.5, dx / DRAG_FULL));
          setShare(d.t);
          mixing.value = { object: rig.object.id, pose: mixedPose(s, rig.object.id, p.pose, d.t) };
        }}
        onPointerUp={() => end(true)}
        onPointerCancel={() => end(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') end(false);
          if (e.key !== 'Enter') return;
          e.preventDefault();
          mixPose(s, rig.object.id, p.pose, 1);
        }}
      >
        <Figure limbs={p.limbs} height={height} digits={p.part === 'HANDS'} />
        <span>{share === null ? p.name : `${Math.round(share * 100)} %`}</span>
      </button>
      {p.part === 'SAVED' && (
        <button
          type="button"
          class="stage-card-remove"
          title={`Remove '${p.name}' from the library`}
          aria-label={`Remove ${p.name}`}
          onClick={() => run('action.remove', { actions: [p.id] }, 'ui')}
        >
          <Icon name="close" size={10} />
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- planted, seen

function usePins(s: ProjectSession, rig: Rig): ReadonlySet<string> {
  const own = poseStateOf(s).pins.value;
  const base = useMemo(() => new Set(plantedByDefault(limbEdit(rig))), [JSON.stringify(rig.arm.bones)]);
  return own ?? base;
}

/** The limbs of a rig, whatever its pose. */
function limbEdit(rig: Rig): PoseEdit {
  return new PoseEdit(
    rig.arm.bones,
    computePose(rig.arm, {}, { frame: 1, armatureMatrix: identity4(), getWorldMatrix: () => null }),
    {},
  );
}

function Planted({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const { pins } = poseStateOf(s);
  const now = usePins(s, rig);
  const limbs = useMemo(() => limbEdit(rig).limbs(), [JSON.stringify(rig.arm.bones)]);
  if (!limbs.length) return null;
  return (
    <Panel title="Stays in place" id="pose-pins">
      <p class="hint">While you pose: what keeps its place when the hips, the root or the spine move.</p>
      <div class="stage-checks">
        {limbs.map((l) => (
          <Checkbox
            key={l.end}
            label={title(l.end)}
            value={now.has(l.end)}
            testId={`pose-pin-${l.end}`}
            onChange={(on) => {
              const next = new Set(now);
              if (on) next.add(l.end);
              else next.delete(l.end);
              pins.value = next;
            }}
          />
        ))}
      </div>
      {canBePinned(s.doc, rig.object.id) && <Pinned s={s} rig={rig} />}
    </Panel>
  );
}

/** The contacts that last: pinned here, until there, changed in numbers, taken out. */
function Pinned({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const { bones } = poseStateOf(s);
  const arm = rig.object.id;
  const frame = Math.round(s.state.$frame.value);
  const parts = [...new Set(bones.value.flatMap((b) => partOfBone(b) ?? []))];
  const revision = sceneRevisionOf(s).value;
  const bars = useMemo(() => pinBars(s.doc, [arm]), [s, revision, arm]);
  const chosen = chosenPin(s);
  const [to, setTo] = useState('');
  const playing = s.view.playing.value;
  const last = parts.at(-1) ?? null;
  const things = useMemo(
    () => (playing || !last ? [] : thingsNear(s.doc, arm, last, frame)),
    [s, revision, arm, last, playing ? 0 : frame],
  );
  const on = things.some((t) => t.id === to) ? to : '';
  const begun = (list: readonly PinBar[]) => list.filter((b) => b.pin.from <= frame);
  const picked = bars.find((b) => isSame(b, chosen.value));
  // the chosen pin, else for each chosen part the one that began last
  const ends = picked
    ? begun([picked])
    : parts.flatMap((part) => begun(bars.filter((b) => b.pin.part === part)).slice(-1));
  return (
    <div class="pin-list" data-testid="pins">
      <p class="hint">
        Through the shot: a hand, a foot or the seat that stays in place from a frame to another.
      </p>
      <Row label="Held to">
        <SelectField
          value={on}
          testId="pin-to"
          options={[
            { value: '', label: 'The place it is at' },
            ...things.map((t) => ({ value: t.id, label: t.name })),
          ]}
          onChange={setTo}
        />
      </Row>
      <div class="stage-buttons">
        <button
          type="button"
          class="btn primary"
          data-testid="pin-here"
          disabled={!parts.length}
          title={
            parts.length
              ? 'Holds it where it is now, from this frame to the end of the shot, or for two seconds'
              : 'Choose a hand, a foot or the hips first'
          }
          onClick={() => {
            const r = runPins('anim.pin', { actor: arm, parts, from: frame, ...(on ? { object: on } : {}) });
            const id = r?.ok ? (r.result as { pins: { id: string }[] }).pins.at(-1)?.id : undefined;
            if (id) chosen.value = { arm, id };
          }}
        >
          Pin it here
        </button>
        <button
          type="button"
          class="btn"
          data-testid="pin-until"
          disabled={!ends.length}
          title="The pin ends at the current frame; what comes after is free"
          onClick={() =>
            runPins('anim.pin_update', { actor: arm, pins: ends.map((b) => b.id), until: frame })
          }
        >
          Until {frame}
        </button>
      </div>
      {bars.map((b) => (
        <div
          key={b.id}
          class={`pin-item ${isSame(b, chosen.value) ? 'on' : ''}`}
          data-testid={`pin-item-${b.id}`}
        >
          <button
            type="button"
            class="pin-pick"
            title={`${b.words}: go to it`}
            onClick={() => {
              chosen.value = { arm, id: b.id };
              if (frame < b.pin.from || frame > b.pin.until) s.state.frame = b.pin.from;
            }}
          >
            {b.words}
          </button>
          <NumberField
            value={b.pin.from}
            integer
            max={b.pin.until}
            testId={`pin-from-${b.id}`}
            title="From this frame"
            onChange={(v, done) => done && retimePin(b, b.pin, { from: v, until: b.pin.until })}
          />
          <NumberField
            value={b.pin.until}
            integer
            min={b.pin.from}
            testId={`pin-to-${b.id}`}
            title="To this frame"
            onChange={(v, done) => done && retimePin(b, b.pin, { from: b.pin.from, until: v })}
          />
          <button
            type="button"
            class="btn flat icon"
            aria-label={`Let go: ${b.words}`}
            title="Let go: take it out"
            data-testid={`pin-drop-${b.id}`}
            onClick={() => removePin(s, b)}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

function Seen({ s, rig }: { s: ProjectSession; rig: Rig }) {
  const { ghosts, paths, show } = poseStateOf(s);
  const g = ghosts.value;
  const step = rig.object.anim_step ?? 1;
  return (
    <Panel title="Motion" id="pose-motion">
      <Checkbox
        label="Ghosts of the poses beside"
        value={g.on}
        testId="pose-ghosts"
        onChange={(on) => (ghosts.value = { ...g, on })}
      />
      {g.on && (
        <>
          <Row label="Show">
            <SelectField
              value={g.by}
              options={[
                { value: 'KEYS', label: 'Keyed poses' },
                { value: 'FRAMES', label: 'Every few frames' },
              ]}
              onChange={(by) => (ghosts.value = { ...g, by })}
            />
          </Row>
          <Row label="Before, after">
            <div class="stage-pair">
              <NumberField
                value={g.before}
                integer
                min={0}
                max={5}
                onChange={(v) => (ghosts.value = { ...g, before: v })}
              />
              <NumberField
                value={g.after}
                integer
                min={0}
                max={5}
                onChange={(v) => (ghosts.value = { ...g, after: v })}
              />
            </div>
          </Row>
          {g.by === 'FRAMES' && (
            <Row label="Frames apart">
              <NumberField
                value={g.step}
                integer
                min={1}
                max={48}
                onChange={(v) => (ghosts.value = { ...g, step: v })}
              />
            </Row>
          )}
        </>
      )}
      <Checkbox
        label="Paths of what is chosen"
        value={paths.value}
        testId="pose-paths"
        onChange={(on) => (paths.value = on)}
      />
      <Row label="Bones">
        <SelectField
          value={show.value}
          options={[
            { value: 'CONTROLS', label: 'To pose with' },
            { value: 'ALL', label: 'All, helpers too' },
            { value: 'NONE', label: 'Hidden' },
          ]}
          onChange={(v) => (show.value = v)}
        />
      </Row>
      {canRun('anim.step') && (
        <Row label="Drawn on" title="How long each pose is held: on twos is the look of drawn animation">
          <EnumButtons
            compact
            testId="pose-step"
            value={String(step)}
            options={[
              { value: '1', label: 'Ones' },
              { value: '2', label: 'Twos' },
              { value: '3', label: 'Threes' },
            ]}
            onChange={(v) => run('anim.step', { objects: [rig.object.id], step: Number(v) })}
          />
        </Row>
      )}
    </Panel>
  );
}
