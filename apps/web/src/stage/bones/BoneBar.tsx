import { useState } from 'preact/hooks';
import { otherSide, type BoneData } from '@3d-editor/core';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import type { IconName } from '../../ui/icons';
import { TextField } from '../../ui/fields/fields';
import { HandBar, HandSlider, HandTool } from '../hands/parts';
import { removeBones, rename, setParent, setRoll, subdivide, symmetrize } from './bone-actions';
import { boneEditStateOf, bonesIn, mirrors, rigOfActive } from './bone-state';

const TOOLS: { id: string; icon: IconName; title: string }[] = [
  { id: 'select', icon: 'select', title: 'Choose and drag joints and bones (G moves, R turns, S scales)' },
  { id: 'move', icon: 'move', title: 'Move with arrows' },
  { id: 'rotate', icon: 'rotate', title: 'Turn with rings' },
  { id: 'scale', icon: 'scale', title: 'Scale with handles' },
];

const deg = (rad: number) => Math.round((Math.atan2(Math.sin(rad), Math.cos(rad)) * 180) / Math.PI);

export function BoneBar({ s }: { s: ProjectSession }) {
  void sceneRevisionOf(s).value;
  void s.state.$activeId.value;
  const state = boneEditStateOf(s);
  const rig = rigOfActive(s);
  const bones = rig?.arm.bones ?? [];
  const active = bones.find((b) => b.name === state.active.value) ?? null;
  const ends = state.ends.value;
  const whole = bonesIn(bones, ends).length;
  const tool = s.view.tool.value;
  const grow = state.grow.value;
  const some = ends.size > 0;
  return (
    <HandBar
      testId="bone-bar"
      tools={
        <>
          {TOOLS.map((t) => (
            <HandTool
              key={t.id}
              icon={t.icon}
              title={t.title}
              on={!grow && tool === t.id}
              testId={`bone-tool-${t.id}`}
              onClick={() => {
                state.grow.value = false;
                s.view.tool.value = t.id as typeof tool;
              }}
            />
          ))}
          <HandTool
            icon="grow"
            title="Draw a new bone out of a joint (E)"
            on={grow}
            testId="bone-grow"
            onClick={() => (state.grow.value = !grow)}
          />
          <div class="sep" />
          <HandTool
            icon="mirror"
            title="Mirror X: the other side goes along (M)"
            on={mirrors(state, bones)}
            testId="bone-mirror"
            onClick={() => (state.mirror.value = !mirrors(state, bones))}
          />
          <HandTool
            icon="letters"
            title="Names of all bones (N)"
            on={state.names.value}
            testId="bone-names"
            onClick={() => (state.names.value = !state.names.peek())}
          />
          <div class="sep" />
          <HandTool
            icon="divide"
            title="Divide the bone in two"
            disabled={!some}
            testId="bone-divide"
            onClick={() => subdivide(s)}
          />
          <HandTool
            icon="trash"
            title="Delete the bone (X)"
            disabled={!some}
            testId="bone-delete"
            onClick={() => removeBones(s, 'DELETE')}
          />
        </>
      }
    >
      {active && some ? (
        <ActiveBone key={active.name} s={s} bone={active} bones={bones} many={whole > 1 ? whole : 0} />
      ) : (
        <span class="hand-note" data-testid="bone-hint">
          {grow ? 'Drag out of a joint: a new bone grows' : 'Drag a joint, or tap a bone to name it'}
        </span>
      )}
      {!some && bones.some((b) => b.name !== otherSide(b.name)) && (
        <button
          type="button"
          class="btn"
          title="The right side becomes the mirror image of the left"
          data-testid="bone-symmetrize"
          onClick={() => symmetrize(s, 'LEFT')}
        >
          Left to Right
        </button>
      )}
    </HandBar>
  );
}

function ActiveBone({
  s,
  bone,
  bones,
  many,
}: {
  s: ProjectSession;
  bone: BoneData;
  bones: readonly BoneData[];
  many: number;
}) {
  const state = boneEditStateOf(s);
  // the roll while the slider is held; the skeleton shows it
  const [held, hold] = useState<number | null>(null);
  const under = new Set([bone.name]);
  for (const b of bones) if (b.parent !== null && under.has(b.parent)) under.add(b.name);
  const show = (roll: number) => {
    const twin = mirrors(state, bones) ? otherSide(bone.name) : null;
    state.live.value = bones.map((b) =>
      b.name === bone.name ? { ...b, roll } : b.name === twin ? { ...b, roll: -roll } : b,
    );
  };
  return (
    <>
      <div class="hand-name">
        <TextField
          value={bone.name}
          testId="bone-bar-name"
          ariaLabel="Name of the bone"
          onChange={(v) => rename(s, bone.name, v)}
        />
      </div>
      <label class="hand-pick" title="The bone it hangs on">
        <span>Parent</span>
        <select
          class="select"
          data-testid="bone-bar-parent"
          value={bone.parent ?? ''}
          onChange={(e) => setParent(s, [bone.name], e.currentTarget.value)}
        >
          <option value="">none</option>
          {bones
            .filter((b) => !under.has(b.name))
            .map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
        </select>
      </label>
      {bone.parent !== null && (
        <button
          type="button"
          class={`btn ${bone.use_connect ? 'active' : ''}`}
          aria-pressed={bone.use_connect}
          title="Its head sits on the tip of its parent"
          data-testid="bone-bar-joined"
          onClick={() => setParent(s, [bone.name], bone.parent!, !bone.use_connect)}
        >
          Joined
        </button>
      )}
      <HandSlider
        label="Roll"
        title="Turns it about its own length: red X is the axis an elbow or a knee bends about (Ctrl+R)"
        testId="bone-bar-roll"
        min={-180}
        max={180}
        step={1}
        value={deg(held ?? bone.roll)}
        show={(v) => `${Math.round(v)}°`}
        onChange={(v, final) => {
          const roll = (v * Math.PI) / 180;
          if (!final) {
            hold(roll);
            show(roll);
            return;
          }
          hold(null);
          state.live.value = null;
          setRoll(s, { roll });
        }}
      />
      {many > 0 && <span class="hand-note">{many} bones</span>}
    </>
  );
}
