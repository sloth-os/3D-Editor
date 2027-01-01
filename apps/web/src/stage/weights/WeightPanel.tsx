import { useState } from 'preact/hooks';
import { runTogether } from '../../film/edit/actions';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Checkbox, Panel, Row } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { run } from '../act';
import { HandSlider, slide } from '../hands/parts';
import { boneOf, skinOfActive, weightStateOf, type Skin } from './weight-state';
import '../stage.css';
import '../hands/hands.css';

/* The Weights panel (docs/film-interface.md, "Weight Paint"): the bones of a skin and what is done to all of it. */

export function WeightPanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  void s.state.$activeId.value;
  const state = weightStateOf(s);
  const skin = skinOfActive(s);
  const on = s.state.$mode.value === 'WEIGHT_PAINT';
  if (!skin)
    return (
      <div class="stage-panel" data-testid="weight-panel">
        <p class="stage-empty">Click a mesh that follows a skeleton: its bones and weights are here.</p>
      </div>
    );
  const o = { object: skin.object.id };
  const some = skin.share.length > 0;
  const all = (label: string, testId: string, title: string, id: string, params: object = {}) => (
    <button
      type="button"
      class="btn"
      title={title}
      disabled={!some}
      data-testid={testId}
      onClick={() => run(id, { ...o, ...params })}
    >
      {label}
    </button>
  );
  return (
    <div class="stage-panel" data-testid="weight-panel">
      <div class="stage-title">
        <b>{skin.object.name}</b>
        <button
          type="button"
          class={`btn ${on ? 'active' : 'primary'}`}
          aria-pressed={on}
          disabled={!skin.rig && !some}
          data-testid="weight-mode"
          title="Weight Paint: which bones the skin follows, with a brush"
          onClick={() => run('object.mode_set', { mode: on ? 'OBJECT' : 'WEIGHT_PAINT' })}
        >
          {on ? 'Painting' : 'Paint'}
        </button>
      </div>
      {!some && <Bind s={s} skin={skin} />}
      {skin.bones.length > 0 && (
        <Panel title="Bones" id="weight-bones">
          <Bones s={s} skin={skin} />
        </Panel>
      )}
      <Panel title="Brush" id="weight-brush">
        <HandSlider label="Hardness" testId="weight-hardness" {...slide(state.hardness)} />
        <Row label="While painting">
          <span class="stage-checks">
            <Checkbox
              label="Sum 1"
              testId="weight-share"
              value={state.share.value}
              onChange={(v) => (state.share.value = v)}
            />
            <Checkbox
              label="Mirror X"
              value={state.mirror.value}
              onChange={(v) => (state.mirror.value = v)}
            />
          </span>
        </Row>
      </Panel>
      <Panel title="The whole skin" id="weight-all">
        <div class="stage-buttons">
          {all('Smooth', 'weight-all-smooth', 'Evens out every bone', 'object.vertex_group_smooth')}
          {all(
            'Left to Right',
            'weight-all-left',
            'The right side gets the weights of the left',
            'object.vertex_group_mirror',
            {
              from: 'LEFT',
            },
          )}
          {all(
            'Right to Left',
            'weight-all-right',
            'The left side gets the weights of the right',
            'object.vertex_group_mirror',
            {
              from: 'RIGHT',
            },
          )}
          {all(
            'Four a Vertex',
            'weight-all-limit',
            'Keeps the four strongest bones of each vertex',
            'object.vertex_group_limit',
          )}
          {all(
            'Sums 1',
            'weight-all-sum',
            'The weights of each vertex add up to 1',
            'object.vertex_group_normalize_all',
            {
              group_select_mode: skin.rig ? 'BONE_DEFORM' : 'ALL',
            },
          )}
        </div>
      </Panel>
    </div>
  );
}

function Bones({ s, skin }: { s: ProjectSession; skin: Skin }) {
  const state = weightStateOf(s);
  const bone = boneOf(state, skin);
  const locked = state.locked.value;
  return (
    <ul class="weight-bones" data-testid="weight-bones">
      {skin.bones.map((name) => {
        const i = skin.names.indexOf(name);
        const held = i < 0 ? 0 : skin.groups[i].reduce((n, w) => n + (w > 0 ? 1 : 0), 0);
        const shut = locked.has(name);
        return (
          <li key={name} class={name === bone ? 'on' : ''}>
            <button
              type="button"
              class="name"
              aria-pressed={name === bone}
              data-testid={`weight-bone-${name}`}
              onClick={() => (state.bone.value = name)}
            >
              <span>{name}</span>
              <i>{held || '–'}</i>
            </button>
            <button
              type="button"
              class="lock"
              aria-pressed={shut}
              aria-label={`Lock ${name}`}
              title={shut ? 'Locked: other bones do not change it' : 'Lock its weights'}
              data-testid={`weight-lock-${name}`}
              onClick={() => {
                const next = new Set(locked);
                if (!next.delete(name)) next.add(name);
                state.locked.value = next;
              }}
            >
              <Icon name={shut ? 'locked' : 'unlocked'} size={13} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A mesh without weights gets them from a skeleton: every vertex from the bones near it. */
function Bind({ s, skin }: { s: ProjectSession; skin: Skin }) {
  const rigs = s.doc.listObjects().filter((o) => o.type === 'ARMATURE');
  const [chosen, choose] = useState<string | null>(null);
  const rig = rigs.find((r) => r.id === chosen) ?? skin.rig ?? rigs[0];
  if (!rig)
    return <p class="hint">There is no skeleton yet: Add, Armature, then place its bones in Edit Mode.</p>;
  return (
    <div class="stage-buttons">
      <select
        class="select"
        aria-label="Skeleton"
        value={rig.id}
        onChange={(e) => choose(e.currentTarget.value)}
      >
        {rigs.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        class="btn primary"
        data-testid="weight-bind"
        title="Every vertex follows the bones near it; then paint what is not right"
        onClick={() => {
          const mesh = skin.object.id;
          runTogether(s, [
            ['object.mode_set', { mode: 'OBJECT' }],
            ['object.select', { objects: [mesh, rig.id], active: rig.id }],
            ['object.parent_set', { type: 'ARMATURE_AUTO' }],
            ['object.select', { objects: [mesh], active: mesh }],
          ]);
        }}
      >
        Bind to the Skeleton
      </button>
    </div>
  );
}
