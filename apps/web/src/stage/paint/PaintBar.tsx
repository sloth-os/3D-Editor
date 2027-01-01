import { hexLinear, linearHex } from '@3d-editor/core';
import { useEffect, useState } from 'preact/hooks';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { ColorField } from '../../ui/fields/fields';
import type { IconName } from '../../ui/icons';
import { HandBar, HandSlider, HandTool, slide } from '../hands/parts';
import { paintStateOf, projectColours, takeColour, type PaintState, type PaintTool } from './paint-state';

export const PAINT_TOOLS: { id: PaintTool; icon: IconName; title: string }[] = [
  { id: 'DRAW', icon: 'brush', title: 'Draw (B; Ctrl erases, Shift softens)' },
  { id: 'SOFTEN', icon: 'soften', title: 'Soften: evens colours out (Shift with any brush)' },
  { id: 'SMEAR', icon: 'smear', title: 'Smear: drags colours along' },
  { id: 'ERASE', icon: 'eraser', title: 'Erase the paint (E, or Ctrl)' },
  { id: 'FILL', icon: 'bucket', title: 'Fill a piece, a material or everything (K)' },
  { id: 'PICK', icon: 'pipette', title: 'Pick a colour from the surface (S)' },
];

/** The colour in use, the one before, and the way to change them. */
export function Colours({ state }: { state: PaintState }) {
  const { colour, other } = state;
  const [r, g, b] = hexLinear(colour.value);
  const [from, setFrom] = useState<string | null>(null);
  return (
    <span class="hand-colours">
      <ColorField
        testId="paint-colour"
        value={[r, g, b]}
        onChange={(c, final) => {
          // (the colour before is the one from before the picker was opened)
          const start = from ?? colour.peek();
          if (from === null) setFrom(start);
          colour.value = linearHex(c as [number, number, number]);
          if (!final) return;
          setFrom(null);
          if (start !== colour.peek()) other.value = start;
        }}
      />
      <button
        type="button"
        class="hand-key"
        title={`Previous colour ${other.value} (X)`}
        aria-label="Previous colour"
        data-testid="paint-swap"
        onClick={() => takeColour(state, other.peek())}
      >
        <span
          style={{
            background: other.value,
            width: '18px',
            height: '18px',
            borderRadius: '50%',
            border: '1px solid #111',
          }}
        />
      </button>
    </span>
  );
}

export function Swatches({ s, most }: { s: ProjectSession; most: number }) {
  void sceneRevisionOf(s).value;
  const state = paintStateOf(s);
  const active = s.state.$activeId.value;
  return (
    <div class="hand-swatches" data-testid="paint-palette">
      {projectColours(s.doc, active, most).map((c) => (
        <button
          type="button"
          key={c}
          title={c}
          aria-label={`Colour ${c}`}
          aria-pressed={c === state.colour.value}
          style={{ background: c }}
          onClick={() => takeColour(state, c)}
        />
      ))}
    </div>
  );
}

export function PaintBar({ s }: { s: ProjectSession }) {
  const state = paintStateOf(s);
  const tool = state.tool.value;
  const ready = state.ready.value;
  const [palette, setPalette] = useState(false);
  useEffect(() => setPalette(false), [state.colour.value]);
  return (
    <HandBar
      testId="paint-bar"
      tools={
        <>
          {PAINT_TOOLS.map((t) => (
            <HandTool
              key={t.id}
              icon={t.icon}
              title={t.title}
              on={tool === t.id}
              testId={`paint-${t.id.toLowerCase()}`}
              onClick={() => (state.tool.value = t.id)}
            />
          ))}
          <div class="sep" />
          <HandTool
            icon="mirror"
            title="Mirror X: paints both sides at once (M)"
            on={state.mirror.value}
            testId="paint-mirror"
            onClick={() => (state.mirror.value = !state.mirror.peek())}
          />
        </>
      }
    >
      {ready === 'READY' ? (
        <>
          <Colours state={state} />
          <button
            type="button"
            class={`btn ${palette ? 'active' : ''}`}
            data-testid="paint-palette-open"
            title="Colours used in this project"
            onClick={() => setPalette(!palette)}
          >
            Colours
          </button>
          {palette && (
            <div class="hand-pop">
              <Swatches s={s} most={24} />
            </div>
          )}
          <HandSlider
            label="Size"
            testId="paint-size"
            min={2}
            max={300}
            root
            show={(v) => `${Math.round(v)} px`}
            {...slide(state.size)}
          />
          <HandSlider label="Strength" testId="paint-strength" min={0.02} {...slide(state.strength)} />
          <HandSlider label="Hardness" testId="paint-hardness" {...slide(state.hardness)} />
        </>
      ) : (
        <span class="hand-note" data-testid="paint-wait">
          {ready === 'WAIT'
            ? 'Unwrapping the surface for its first painting …'
            : ready === 'FAILED'
              ? 'This surface could not be unwrapped'
              : 'Click a mesh to paint it'}
        </span>
      )}
    </HandBar>
  );
}
