import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/store';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Checkbox, EnumButtons, Panel, Row, SelectField } from '../../ui/fields/fields';
import type { PanelProps } from '../../ui/panels';
import { run, runLong, runResult } from '../act';
import { HandSlider, slide } from '../hands/parts';
import { Colours, Swatches } from './PaintBar';
import { drawMark, type MarkKind } from './marks';
import { axesOf, paintStateOf, paintedMesh, type PaintState } from './paint-state';
import '../stage.css';

/*
 * The Paint panel (docs/film-interface.md, "Texture Paint"): the brush in full, the colours of the project,
 * and what is laid on without a brush: masks and bakes, each one operator call.
 */

interface Mark {
  kind: MarkKind;
  label: string;
  title: string;
  /** A promise: it takes long and runs in the background. */
  run: (s: ProjectSession, state: PaintState, object: string) => unknown;
}

const fill = (
  label: string,
  kind: MarkKind,
  title: string,
  where: (h: number) => object,
  blend?: string,
): Mark => ({
  kind,
  label,
  title,
  run: (s, state, object) => {
    const r = runResult('texture.paint_fill', {
      object,
      color: state.colour.peek(),
      amount: state.strength.peek(),
      ...(blend ? { blend } : {}),
      where: where(heightOf(s)),
    });
    if (r?.ok) toast(`${label}: ${Math.round((r.result as { covered: number }).covered * 100)} % covered`);
  },
});

/** Height of the active object in metres. */
function heightOf(s: ProjectSession): number {
  const t = paintedMesh(s);
  if (!t) return 1;
  const w = s.doc.worldMatrix(t.object.id);
  let [low, high] = [Infinity, -Infinity];
  const P = t.mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    const z = w[2] * P[i] + w[6] * P[i + 1] + w[10] * P[i + 2];
    if (z < low) low = z;
    if (z > high) high = z;
  }
  return Math.max(high - low, 0.01);
}

const MASKS: Mark[] = [
  {
    kind: 'ALL',
    label: 'All',
    title: 'The whole mesh in the colour',
    run: (_s, state, object) =>
      runResult('texture.paint_fill', { object, color: state.colour.peek(), amount: state.strength.peek() }),
  },
  fill('Dust', 'DUST', 'On what looks up: dust, snow, bleaching', () => ({ facing: 'UP', noise: 0.4 })),
  fill('Lower Edge', 'DIRT', 'Ragged, along the lower edge: mud, damp', (h) => ({
    below: h * 0.22,
    noise: 0.5,
  })),
  fill('Hollows', 'HOLLOWS', 'In corners and folds: grime, moss', () => ({ hollows: 2, noise: 0.35 })),
  fill('Edges', 'EDGES', 'Along outer edges: bare wood, worn metal', () => ({ edges: 2, noise: 0.4 })),
  fill('Patches', 'PATCHES', 'In patches: rust, lichen, stains', () => ({ noise: 0.85 })),
  {
    kind: 'GRADIENT',
    label: 'Gradient',
    title: 'From the colour below to the previous colour above',
    run: (_s, state, object) =>
      runResult('texture.paint_gradient', {
        object,
        from: state.colour.peek(),
        to: state.other.peek(),
        amount: state.strength.peek(),
      }),
  },
];

const bake = (label: string, kind: MarkKind, what: string, title: string): Mark => ({
  kind,
  label,
  title,
  run: (s, _state, object) => runLong(s, 'texture.bake', { object, what }),
});

const BAKES: Mark[] = [
  bake(
    'Shade',
    'SHADE',
    'OCCLUSION',
    'Shade where little sky is seen: simple shapes look rich. Some seconds',
  ),
  bake('Grime', 'HOLLOWS', 'HOLLOWS', 'Dark in the narrow corners. Some seconds'),
  bake('Wear', 'EDGES', 'EDGES', 'Light along the outer edges. Some seconds'),
  bake('Light', 'LIGHT', 'LIGHT', 'The light of the scene, painted on. Up to a minute'),
];

function Marks({ s, marks, testId }: { s: ProjectSession; marks: Mark[]; testId: string }) {
  const state = paintStateOf(s);
  const [busy, setBusy] = useState<string | null>(null);
  const t = paintedMesh(s);
  return (
    <div class="hand-marks" data-testid={testId}>
      {marks.map((m) => (
        <button
          type="button"
          key={m.label}
          title={m.title}
          disabled={!t || busy !== null}
          data-testid={`${testId}-${m.kind.toLowerCase()}`}
          onClick={() => {
            setBusy(m.label);
            // (what takes seconds says so before it begins)
            setTimeout(
              () => void Promise.resolve(m.run(s, state, t!.object.id)).then(() => setBusy(null)),
              60,
            );
          }}
        >
          <Thumb kind={m.kind} colour={state.colour.value} second={state.other.value} />
          {busy === m.label ? 'Working …' : m.label}
        </button>
      ))}
    </div>
  );
}

function Thumb(p: { kind: MarkKind; colour: string; second: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) drawMark(ref.current, p.kind, p.colour, p.second);
  }, [p.kind, p.colour, p.second]);
  return <canvas ref={ref} aria-hidden="true" />;
}

export function PaintPanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  void s.state.$activeId.value;
  const state = paintStateOf(s);
  const t = paintedMesh(s);
  const on = s.state.$mode.value === 'TEXTURE_PAINT';
  if (!t)
    return (
      <div class="stage-panel" data-testid="paint-panel">
        <p class="stage-empty">
          Click a mesh, then paint on it here: with a brush, by masks, or with a bake.
        </p>
      </div>
    );
  const paint = s.doc.getMeshPaint(t.id);
  const size = paint?.size;
  const metres = Math.cbrt(axesOf(s.doc.worldMatrix(t.object.id)).reduce((a, b) => a * b, 1));
  return (
    <div class="stage-panel" data-testid="paint-panel">
      <div class="stage-title">
        <b>{t.object.name}</b>
        <button
          type="button"
          class={`btn ${on ? 'active' : 'primary'}`}
          aria-pressed={on}
          data-testid="paint-mode"
          title="Texture Paint: a brush in the viewport"
          onClick={() => run('object.mode_set', { mode: on ? 'OBJECT' : 'TEXTURE_PAINT' })}
        >
          {on ? 'Painting' : 'Paint'}
        </button>
      </div>
      <Panel title="Colour" id="paint-colour">
        <Row label="In use">
          <Colours state={state} />
        </Row>
        <Swatches s={s} most={28} />
      </Panel>
      <Panel title="Brush" id="paint-brush">
        <Row label="Blend">
          <EnumButtons
            testId="paint-blend"
            value={state.blend.value}
            options={[
              { value: 'MIX', label: 'Mix' },
              { value: 'MULTIPLY', label: 'Darken' },
              { value: 'LIGHTEN', label: 'Lighten' },
            ]}
            onChange={(v) => (state.blend.value = v)}
          />
        </Row>
        <HandSlider
          label="Grain"
          title="Uneven like chalk or a dry brush"
          testId="paint-grain"
          {...slide(state.grain)}
        />
        <Row label="Pen pressure">
          <span class="stage-checks">
            <Checkbox
              label="Size"
              value={state.pressSize.value}
              onChange={(v) => (state.pressSize.value = v)}
            />
            <Checkbox
              label="Strength"
              value={state.pressStrength.value}
              onChange={(v) => (state.pressStrength.value = v)}
            />
          </span>
        </Row>
        <Row label="Fill takes">
          <SelectField
            testId="paint-fill-reach"
            value={state.fill.value}
            options={[
              { value: 'PIECE', label: 'What hangs together' },
              { value: 'MATERIAL', label: 'The same material' },
              { value: 'ALL', label: 'The whole mesh' },
            ]}
            onChange={(v) => (state.fill.value = v)}
          />
        </Row>
      </Panel>
      <Panel title="Lay on" id="paint-masks">
        <p class="hint">In the colour, as strong as the brush.</p>
        <Marks s={s} marks={MASKS} testId="paint-mask" />
      </Panel>
      <Panel title="Bake" id="paint-bakes">
        <Marks s={s} marks={BAKES} testId="paint-bake" />
      </Panel>
      <Panel title="Painting" id="paint-picture">
        <p class="hint" data-testid="paint-info">
          {paint
            ? `${size} × ${size} pixels, ${Math.round(1 / (paint.atlas().texel / metres))} a metre, ${paint.strokes.length} strokes kept`
            : 'Nothing is painted yet.'}
        </p>
        <div class="stage-buttons">
          <button
            type="button"
            class="btn"
            disabled={!paint}
            data-testid="paint-clear"
            onClick={() => run('texture.paint_clear', { object: t.object.id })}
          >
            Clear Paint
          </button>
        </div>
      </Panel>
    </div>
  );
}
