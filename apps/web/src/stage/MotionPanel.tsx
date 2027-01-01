import { useMemo, useState } from 'preact/hooks';
import { HUMAN_CLIPS, armatureOf, isActor, safeJsonSchema, slotsOf, type ObjectData } from '@3d-editor/core';
import { toast } from '../app/store';
import { registry, run } from '../editor/editor';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { EnumButtons, NumberField, Panel, Row } from '../ui/fields/fields';
import { Icon } from '../ui/icons';
import type { PanelProps } from '../ui/panels';
import { SchemaForm } from '../ui/SchemaForm';
import { ClipLibrary } from './clips/ClipLibrary';
import { clipOwners } from './clips/model';
import { currentTake, endTake, startTake, type TakeKind } from './record/recorder';
import './stage.css';

/*
 * The Motion panel (docs/film-interface.md): the clips of the project as moving pictures, recording by
 * hand, and the operators that change motion as a whole.
 */

export function MotionPanel({ s }: PanelProps) {
  return (
    <div class="stage-panel" data-testid="motion-panel">
      <Moves s={s} />
      <ClipLibrary s={s} />
      <Recording s={s} />
      <MotionTools s={s} />
    </div>
  );
}

/** What is active, or the character it belongs to. */
function moving(s: ProjectSession): ObjectData | null {
  void sceneRevisionOf(s).value;
  const id = s.state.$activeId.value;
  const ids = s.state.$selectedIds.value;
  const active = id && ids.includes(id) ? [id] : ids.slice(0, 1);
  return active.length ? (clipOwners(s.doc, active)[0] ?? null) : null;
}

const GROUPS = [...new Set(HUMAN_CLIPS.map((c) => c.group))];
const spoken = (id: string) => id[0].toUpperCase() + id.slice(1).replace(/_/g, ' ');

/** The motion library for a skeleton made by hand: whatever has hips and legs can walk. */
function Moves({ s }: { s: ProjectSession }) {
  void sceneRevisionOf(s).value;
  const id = s.state.$activeId.value;
  const active = id ? s.doc.getObject(id) : null;
  const rig = active ? armatureOf(s.doc, active) : null;
  const arm = rig?.data ? s.doc.getArmature(rig.data) : null;
  const [move, setMove] = useState('walk');
  if (!rig || !arm || isActor(s.doc, rig.id) || !registry.has('mocap.retarget')) return null;
  const has = slotsOf(arm.bones);
  if (!['hips', 'thigh.L', 'thigh.R', 'shin.L', 'shin.R'].every((x) => has.has(x))) return null;
  return (
    <Panel title="Moves" id="moves">
      <Row label="Does" title="From the motion library, fitted to its size and build">
        <select
          class="select"
          value={move}
          data-testid="move-select"
          onChange={(e) => setMove(e.currentTarget.value)}
        >
          <optgroup label="Goes ahead">
            <option value="walk">Walk</option>
            <option value="run">Run</option>
          </optgroup>
          {GROUPS.map((g) => (
            <optgroup key={g} label={spoken(g)}>
              {HUMAN_CLIPS.filter((c) => c.group === g).map((c) => (
                <option key={c.id} value={c.id} title={c.about}>
                  {spoken(c.id)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Row>
      <button
        type="button"
        class="btn primary"
        data-testid="move-apply"
        title="Keys on the bones, from the current frame on"
        onClick={() => {
          if (run('mocap.retarget', { source: move, actor: rig.id }, 'ui'))
            toast(`${rig.name}: ${spoken(move).toLowerCase()}. Play to see it`);
        }}
      >
        Put it on {rig.name}
      </button>
    </Panel>
  );
}

const SPEEDS = [
  { value: '1', label: '100 %' },
  { value: '0.5', label: '50 %' },
  { value: '0.25', label: '25 %' },
];
const PLANES = [
  { value: 'GROUND', label: 'Along ground' },
  { value: 'VIEW', label: 'In picture' },
] as const;

function Recording({ s }: { s: ProjectSession }) {
  const o = moving(s);
  const take = currentTake.value;
  const [speed, setSpeed] = useState('1');
  const [smooth, setSmooth] = useState(3);
  const [plane, setPlane] = useState<'GROUND' | 'VIEW'>('GROUND');
  const kinds: { kind: TakeKind; label: string; title: string }[] = !o
    ? []
    : [
        ...(o.type === 'CAMERA'
          ? [
              {
                kind: 'CAMERA' as const,
                label: 'Carry the camera',
                title: 'Walk and turn it while the film plays',
              },
            ]
          : []),
        ...(isActor(s.doc, o.id)
          ? [{ kind: 'ACTOR' as const, label: 'Walk it', title: 'Steer it with keys, a stick or a finger' }]
          : []),
        {
          kind: 'OBJECT' as const,
          label: 'Move by hand',
          title: 'It follows the pointer while the film plays',
        },
      ];
  return (
    <Panel title="Record" id="record">
      {!o ? (
        <p class="hint">Select an object, a camera or a character to record its motion by hand.</p>
      ) : take ? (
        <div class="stage-buttons">
          <button type="button" class="btn primary" data-testid="record-done" onClick={() => endTake(true)}>
            Done
          </button>
          <button type="button" class="btn" onClick={() => endTake(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          <div class="stage-chosen">{o.name}</div>
          <div class="stage-buttons">
            {kinds.map((k) => (
              <button
                key={k.kind}
                type="button"
                class="btn record"
                title={k.title}
                data-testid={`record-${k.kind.toLowerCase()}`}
                onClick={() =>
                  startTake(s, { kind: k.kind, object: o.id, speed: Number(speed), smooth, plane })
                }
              >
                <i /> {k.label}
              </button>
            ))}
          </div>
          <Row label="Film speed" title="Slow motion while recording gives time for quick moves">
            <EnumButtons value={speed} options={SPEEDS} onChange={setSpeed} />
          </Row>
          <Row label="Moves" title="Where the object goes under the pointer">
            <EnumButtons value={plane} options={[...PLANES]} onChange={setPlane} />
          </Row>
          <Row label="Smoothing" title="Frames over which the tremble of the hand is taken out">
            <NumberField
              integer
              value={smooth}
              min={0}
              max={24}
              testId="record-smooth"
              onChange={setSmooth}
            />
          </Row>
        </>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ motion as a whole

interface Tool {
  op: string;
  label: string;
  hint: string;
  only: string[];
  labels?: Record<string, string>;
  /** Values the form starts with, and those it always sends. */
  start?: (s: ProjectSession, o: ObjectData | null) => Record<string, unknown>;
}

const RANGE = { from: 'From frame', to: 'To frame' };
const playRange = (s: ProjectSession) => {
  const { frame_start, frame_end } = s.doc.getScene();
  return { from: frame_start, to: frame_end };
};

/** The tools shown when the editor has their operator. */
const TOOLS: Tool[] = [
  {
    op: 'anim.noise',
    label: 'Shake, sway, tremble',
    hint: 'A hand-held camera, an engine, cold, a tree, a flame. Strength 0 takes it away.',
    only: ['preset', 'strength', 'speed', 'from', 'to', 'seed'],
    labels: { preset: 'Kind', seed: 'Variant', ...RANGE },
  },
  {
    op: 'anim.follow_through',
    label: 'Follow-through',
    hint: 'Hair, tails, ears and capes swing after the body.',
    only: ['stiffness', 'damping', 'gravity', 'from', 'to'],
    labels: RANGE,
    start: (s, o) => ({ ...playRange(s), object: o?.id }),
  },
  {
    op: 'anim.step',
    label: 'On twos',
    hint: 'Each pose held for two frames or more, as in drawn animation. 1 is every frame.',
    only: ['step'],
    labels: { step: 'Frames each' },
  },
  {
    op: 'anim.loop',
    label: 'Repeat',
    hint: 'A stretch of keys repeats for ever, its end led back into its start.',
    only: ['from', 'to', 'blend'],
    labels: { ...RANGE, blend: 'Blend over' },
  },
  {
    op: 'anim.keys_retime',
    label: 'Slower or faster',
    hint: 'Stretches keys and clips between two frames; what follows moves along.',
    only: ['from', 'to', 'scale', 'ripple'],
    labels: { ...RANGE, scale: 'Takes times', ripple: 'Move the rest' },
    start: (s) => ({ ...playRange(s), scale: 1.5, ripple: true }),
  },
  {
    op: 'anim.keys_copy',
    label: 'Copy to another time',
    hint: 'A stretch of keys again at the current frame, also mirrored or backwards.',
    only: ['from', 'to', 'mirror', 'reverse', 'times', 'offset'],
    labels: { ...RANGE, offset: 'Goes on from there' },
    start: (s, o) => ({ ...playRange(s), object: o?.id }),
  },
  {
    op: 'nla.bake',
    label: 'Everything to keys',
    hint: 'What keys, clips and drivers give together as plain keys.',
    only: ['from', 'to', 'tolerance'],
    labels: RANGE,
    start: (s, o) => ({ ...playRange(s), object: o?.id, into: 'KEYS' }),
  },
];

function MotionTools({ s }: { s: ProjectSession }) {
  const o = moving(s);
  const [open, setOpen] = useState<string | null>(null);
  const tools = useMemo(() => TOOLS.filter((t) => registry.has(t.op)), []);
  return (
    <Panel title="Change motion" id="motion-tools">
      {!o && <p class="hint">Select what the change is for.</p>}
      <div class="motion-tools">
        {tools.map((t) => (
          <div key={t.op}>
            <button
              type="button"
              class={`motion-tool ${open === t.op ? 'open' : ''}`}
              aria-expanded={open === t.op}
              data-testid={`motion-${t.op}`}
              onClick={() => setOpen(open === t.op ? null : t.op)}
            >
              <Icon name={open === t.op ? 'chevronDown' : 'chevronRight'} size={12} /> {t.label}
            </button>
            {open === t.op && <ToolForm key={o?.id} s={s} tool={t} object={o} />}
          </div>
        ))}
      </div>
    </Panel>
  );
}

function ToolForm({ s, tool, object }: { s: ProjectSession; tool: Tool; object: ObjectData | null }) {
  const schema = useMemo(() => safeJsonSchema(registry.get(tool.op)!.schema), [tool.op]);
  const [values, setValues] = useState<Record<string, unknown>>(() => tool.start?.(s, object) ?? {});
  const apply = () => {
    const chosen = s.state.selectedIds;
    const params: Record<string, unknown> = { ...values };
    if (tool.op === 'anim.keys_copy') params.frame = Math.round(s.state.frame);
    // a part of a character stands for it
    if (!('object' in params) && object) params.objects = clipOwners(s.doc, chosen).map((x) => x.id);
    if (run(tool.op, params, 'ui')) toast(`${tool.label}: done. Play to see it`);
  };
  return (
    <div class="motion-form">
      <p class="hint">{tool.hint}</p>
      <SchemaForm
        schema={schema}
        values={values}
        only={tool.only}
        labels={tool.labels}
        testIdPrefix={`motion-${tool.op}`}
        onChange={(key, value) => setValues((v) => ({ ...v, [key]: value }))}
      />
      <button
        type="button"
        class="btn primary"
        disabled={!object}
        data-testid={`motion-apply-${tool.op}`}
        onClick={apply}
      >
        Apply
      </button>
    </div>
  );
}
