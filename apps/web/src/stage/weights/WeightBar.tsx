import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import type { IconName } from '../../ui/icons';
import { HandBar, HandSlider, HandTool, slide } from '../hands/parts';
import { boneOf, skinOfActive, weightStateOf, type WeightTool } from './weight-state';

const TOOLS: { id: WeightTool; icon: IconName; title: string }[] = [
  { id: 'MIX', icon: 'brush', title: 'Paint towards the weight (B; Ctrl takes away, Shift smooths)' },
  { id: 'ADD', icon: 'plus', title: 'Add weight (A)' },
  { id: 'SUBTRACT', icon: 'minus', title: 'Take weight away (D)' },
  { id: 'SMOOTH', icon: 'soften', title: 'Smooth: evens the weights out (O)' },
  { id: 'BONE', icon: 'bone', title: 'Take the bone that is clicked (S takes the one under the pointer)' },
];

/** The bones of the skin, as a list to choose from. */
export function BoneSelect({ s, testId }: { s: ProjectSession; testId: string }) {
  void sceneRevisionOf(s).value;
  void s.state.$activeId.value;
  const state = weightStateOf(s);
  const skin = skinOfActive(s);
  if (!skin) return null;
  return (
    <select
      class="select"
      aria-label="Bone"
      title="The bone whose weights are shown and painted"
      data-testid={testId}
      value={boneOf(state, skin) ?? ''}
      onChange={(e) => (state.bone.value = e.currentTarget.value)}
    >
      {skin.bones.map((b) => (
        <option key={b} value={b}>
          {b}
        </option>
      ))}
    </select>
  );
}

export function WeightBar({ s }: { s: ProjectSession }) {
  const state = weightStateOf(s);
  void sceneRevisionOf(s).value;
  void s.state.$activeId.value;
  const skin = skinOfActive(s);
  const tool = state.tool.value;
  const toggle = (x: typeof state.mirror) => () => (x.value = !x.peek());
  return (
    <HandBar
      testId="weight-bar"
      tools={
        <>
          {TOOLS.map((t) => (
            <HandTool
              key={t.id}
              icon={t.icon}
              title={t.title}
              on={tool === t.id}
              testId={`weight-${t.id.toLowerCase()}`}
              onClick={() => (state.tool.value = t.id)}
            />
          ))}
          <div class="sep" />
          <HandTool
            icon="mirror"
            title="Mirror X: paints the bone of the other side too (M)"
            on={state.mirror.value}
            testId="weight-mirror"
            onClick={toggle(state.mirror)}
          />
          <HandTool
            icon="through"
            title="Through the limb: also what lies behind (T)"
            on={state.through.value}
            testId="weight-through"
            onClick={toggle(state.through)}
          />
        </>
      }
    >
      {skin?.bones.length ? (
        <>
          <BoneSelect s={s} testId="weight-bone-list" />
          <HandSlider
            label="Weight"
            testId="weight-value"
            show={(v) => v.toFixed(2)}
            {...slide(state.weight)}
          />
          <HandSlider
            label="Size"
            testId="weight-size"
            min={2}
            max={300}
            root
            show={(v) => `${Math.round(v)} px`}
            {...slide(state.size)}
          />
          <HandSlider label="Strength" testId="weight-strength" min={0.02} {...slide(state.strength)} />
          {skin.rig && (
            <>
              <HandSlider
                label={`Bend ${'XYZ'[state.axis.value]}`}
                title="Turns the bone for a look; its pose stays as it is"
                testId="weight-bend"
                min={-120}
                max={120}
                step={1}
                show={(v) => `${Math.round(v)}°`}
                {...slide(state.bend)}
              />
              <button
                type="button"
                class="btn"
                title="About which axis of the bone it bends"
                data-testid="weight-axis"
                onClick={() => (state.axis.value = ((state.axis.peek() + 1) % 3) as 0 | 1 | 2)}
              >
                {'XYZ'[state.axis.value]}
              </button>
              <button
                type="button"
                class="btn"
                disabled={!state.bend.value}
                title="Puts the bone back (Alt+R)"
                data-testid="weight-straight"
                onClick={() => (state.bend.value = 0)}
              >
                Straight
              </button>
            </>
          )}
        </>
      ) : (
        <span class="hand-note" data-testid="weight-none">
          Click a mesh that follows a skeleton to paint its weights
        </span>
      )}
    </HandBar>
  );
}
