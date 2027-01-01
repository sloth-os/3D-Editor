import {
  LIGHT_PATTERNS,
  LIGHT_PATTERN_KINDS,
  PATTERN_AT,
  type LightPattern,
  type LightPatternKind,
} from '@3d-editor/core';
import { run } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { NumberField, Panel, RAD, Row, SelectField } from '../fields/fields';
import { dragEdit, type animState } from './prop-edit';

/*
 * What a light shines through (docs/film-sets.md, "Light through a pattern"): for a lamp in the Object Data
 * tab, for the sun of the sky in the World tab.
 */

const NAMES: Readonly<Record<LightPatternKind, string>> = {
  LEAVES: 'Leaves of a tree',
  BRANCHES: 'Bare branches',
  BLINDS: 'Blinds',
  BARS: 'Bars',
  GRID: 'Lattice',
  WINDOW: 'Window',
  GLASS: 'Church window',
  WATER: 'Moving water',
  CLOUDS: 'Clouds',
  STARS: 'Stars',
  SPOTS: 'Mirror ball',
  IMAGE: 'Picture',
};
/** Kinds that stand still, whatever their speed. */
const STILL: ReadonlySet<LightPatternKind> = new Set(['BLINDS', 'BARS', 'GRID', 'WINDOW', 'GLASS', 'IMAGE']);

export function PatternPanel(p: {
  s: ProjectSession;
  /** The stored pattern as it is now (nothing when the light is gone), and how a drag writes it live. */
  read: () => LightPattern | null | undefined;
  write: (pattern: LightPattern) => void;
  /** As it is at the frame that is shown, when something of it is keyed. */
  now: LightPattern | null | undefined;
  /** The light as `light.pattern_set` names it. */
  light: { object: string } | { sky_sun: true };
  sun: boolean;
  state?: (field: 'strength' | 'size' | 'turn') => ReturnType<typeof animState>;
}) {
  const stored = p.read();
  const now = { ...stored, ...p.now } as LightPattern;
  const images = p.s.doc.listImages();
  const set = (given: Record<string, unknown>) => run('light.pattern_set', { ...p.light, ...given }, 'ui');
  /** One value, written live while it is dragged; the operator sets it in the end. */
  const change = (
    field: 'size' | 'softness' | 'strength' | 'turn' | 'speed' | 'seed',
    value: number,
    final: boolean,
  ) => {
    const put = (v: number) => {
      const pattern = p.read();
      if (pattern) p.write({ ...pattern, [field]: v });
    };
    dragEdit(
      p.s,
      `light-pattern:${'object' in p.light ? p.light.object : 'sky'}:${field}`,
      final,
      () => put(value),
      () => {
        const before = p.read()?.[field];
        return () => before !== undefined && put(before);
      },
      () => set({ [field]: value }),
    );
  };
  const facts = stored && LIGHT_PATTERNS[stored.kind];
  return (
    <Panel title="Shines Through" id="light-pattern">
      <Row
        label="What"
        title="What stands in this light: its shadow falls on everything, and nothing has to be built"
      >
        <SelectField
          value={stored?.kind ?? ''}
          testId="light-pattern-kind"
          options={[
            { value: '', label: 'Nothing' },
            // (a picture is thrown once the project has one)
            ...LIGHT_PATTERN_KINDS.filter((k) => k !== 'IMAGE' || images.length || stored?.kind === k).map(
              (k) => ({ value: k, label: NAMES[k] }),
            ),
          ]}
          onChange={(v) =>
            set(v ? { kind: v, ...(v === 'IMAGE' && { image: images[0]?.id }) } : { remove: true })
          }
        />
      </Row>
      {stored && facts && (
        <>
          <div class="hint">{facts.says}.</div>
          {stored.kind === 'IMAGE' && (
            <Row label="Picture" title="What is see-through in it stays dark">
              <SelectField
                value={stored.image ?? ''}
                testId="light-pattern-image"
                options={images.map((i) => ({ value: i.id, label: i.name }))}
                onChange={(image) => set({ image })}
              />
            </Row>
          )}
          <Row
            label="Size"
            title={`How large ${facts.piece} falls${p.sun ? '' : `, ${PATTERN_AT} m away from the light: twice as large at ${2 * PATTERN_AT} m`}`}
          >
            <NumberField
              value={now.size}
              min={0.01}
              max={2000}
              step={stored.kind === 'CLOUDS' ? 1 : 0.01}
              unit=" m"
              state={p.state?.('size')}
              testId="light-pattern-size"
              onChange={(v, f) => change('size', v, f)}
            />
          </Row>
          <Row label="Softness" title="0 sharp edges, 1 hardly more than a change of light and shade">
            <NumberField
              value={now.softness}
              min={0}
              max={1}
              slider
              testId="light-pattern-softness"
              onChange={(v, f) => change('softness', v, f)}
            />
          </Row>
          <Row
            label="Strength"
            title="Share of the light it shapes; less leaves some light in its dark parts"
          >
            <NumberField
              value={now.strength}
              min={0}
              max={1}
              slider
              state={p.state?.('strength')}
              testId="light-pattern-strength"
              onChange={(v, f) => change('strength', v, f)}
            />
          </Row>
          <Row label="Turn" title="Turned about the way of the light">
            <NumberField
              value={now.turn}
              unit="°"
              step={1}
              {...RAD}
              state={p.state?.('turn')}
              testId="light-pattern-turn"
              onChange={(v, f) => change('turn', v, f)}
            />
          </Row>
          {!STILL.has(stored.kind) && (
            <Row label="Speed" title="0 stands still, 1 moves as in life, 3 in a storm">
              <NumberField
                value={now.speed}
                min={0}
                max={20}
                step={0.01}
                testId="light-pattern-speed"
                onChange={(v, f) => change('speed', v, f)}
              />
            </Row>
          )}
          {!['BLINDS', 'BARS', 'GRID', 'WINDOW', 'IMAGE'].includes(stored.kind) && (
            <Row label="Seed" title="Another number, other leaves, branches and colours">
              <NumberField
                value={now.seed}
                min={0}
                max={1_000_000}
                integer
                testId="light-pattern-seed"
                onChange={(v, f) => change('seed', v, f)}
              />
            </Row>
          )}
        </>
      )}
    </Panel>
  );
}
