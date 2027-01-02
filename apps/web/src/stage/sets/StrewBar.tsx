import { STREW_KINDS } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { SelectField } from '../../ui/fields/fields';
import { HandBar, HandSlider, HandTool, slide } from '../hands/parts';
import { strewStateOf } from './strew-state';

/** What is strewn, as lists name it; '' stands for the things chosen in the Sets panel. */
export const kindOptions = (things: number): { value: string; label: string }[] => [
  ...Object.entries(STREW_KINDS).map(([value, k]) => ({ value, label: k.label })),
  { value: '', label: things ? `Your choice (${things})` : 'Your choice' },
];

/** A width as one reads it: 40 cm, 1.5 m. */
export const metres = (v: number): string =>
  v < 1 ? `${Math.round(v * 100)} cm` : `${Math.round(v * 10) / 10} m`;

/** The bar of the brush that strews, over the viewport. */
export function StrewBar({ s }: { s: ProjectSession }) {
  const state = strewStateOf(s);
  const erase = state.erase.value;
  return (
    <HandBar
      testId="strew-bar"
      tools={
        <>
          <HandTool
            icon="brush"
            title="Strew (Ctrl takes away)"
            on={!erase}
            testId="strew-brush"
            onClick={() => (state.erase.value = false)}
          />
          <HandTool
            icon="eraser"
            title="Take away what was strewn (E)"
            on={erase}
            testId="strew-erase"
            onClick={() => (state.erase.value = true)}
          />
          <div class="sep" />
          <HandTool
            icon="check"
            title="Done (Escape)"
            testId="strew-done"
            onClick={() => (s.view.strewing.value = false)}
          />
        </>
      }
    >
      <span class="hand-pick">
        <SelectField
          value={state.kind.value}
          testId="strew-kind"
          title="What is strewn; your own models are chosen in the Sets panel"
          options={kindOptions(state.things.value.length)}
          onChange={(v) => (state.kind.value = v)}
        />
      </span>
      <HandSlider
        label="Width"
        title="Of the brush, in the scene ([ and ])"
        testId="strew-width"
        min={0.05}
        max={10}
        root
        show={metres}
        {...slide(state.width)}
      />
      <HandSlider
        label="How many"
        testId="strew-density"
        min={0.1}
        max={4}
        root
        show={(v) => `× ${v.toFixed(1)}`}
        {...slide(state.density)}
      />
    </HandBar>
  );
}
