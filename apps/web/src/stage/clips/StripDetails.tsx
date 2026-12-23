import type { NlaStripData, NlaTrackData, ObjectData } from '@3d-editor/core';
import { run } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { Checkbox, NumberField, Row, SelectField, TextField } from '../../ui/fields/fields';

const BLENDS = [
  { value: 'REPLACE', label: 'Takes over' },
  { value: 'ADD', label: 'Adds to those below' },
  { value: 'COMBINE', label: 'Combines with them' },
] as const;
const AFTER = [
  { value: 'HOLD', label: 'Holds both ends' },
  { value: 'HOLD_FORWARD', label: 'Holds its end' },
  { value: 'NOTHING', label: 'Does nothing' },
] as const;

/** The settings of the chosen strip beside the tracks: each change is one nla.strip_update. */
export function StripDetails(p: {
  s: ProjectSession;
  object: ObjectData;
  track: NlaTrackData;
  strip: NlaStripData;
  onSplit: () => void;
  onRemove: () => void;
}) {
  const { strip: x } = p;
  const set = (params: Record<string, unknown>) =>
    run('nla.strip_update', { object: p.object.id, strip: x.id, ...params }, 'ui');
  const clips = p.s.doc.listActions();
  const length = x.frame_end - x.frame_start;
  const number = (
    label: string,
    value: number,
    put: (v: number) => Record<string, unknown>,
    more: {
      min?: number;
      max?: number;
      step?: number;
      unit?: string;
      precision?: number;
      slider?: boolean;
    } = {},
    testId?: string,
  ) => (
    <Row label={label}>
      <NumberField
        value={value}
        precision={Number.isInteger(value) ? 0 : 2}
        step={1}
        testId={testId}
        {...more}
        onChange={(v, final) => final && set(put(v))}
      />
    </Row>
  );
  return (
    <div class="clip-details" data-testid="clip-details">
      <Row label="Name">
        <TextField
          value={x.name}
          ariaLabel="Name of the strip"
          onChange={(name) => name.trim() && set({ name })}
        />
      </Row>
      <Row label="Clip">
        <SelectField
          value={x.action}
          options={clips.map((a) => ({ value: a.id, label: a.name }))}
          onChange={(action) => set({ action })}
        />
      </Row>
      {number('Starts', x.frame_start, (frame) => ({ frame }), {}, 'clip-start')}
      {number(
        'Ends',
        x.frame_end,
        (until) => ({ until: Math.max(x.frame_start + 1, until) }),
        {},
        'clip-end',
      )}
      {number(
        'Repeats',
        x.repeat,
        (repeat) => ({ repeat }),
        { min: 0.01, step: 0.1, precision: 2 },
        'clip-repeat',
      )}
      {number(
        'Speed',
        100 / x.scale,
        (v) => ({ scale: 100 / v }),
        { min: 5, max: 2000, unit: ' %', precision: 0 },
        'clip-speed',
      )}
      {number(
        'Fade in',
        x.blend_in,
        (blend_in) => ({ blend_in }),
        { min: 0, max: length - x.blend_out },
        'clip-fade-in',
      )}
      {number(
        'Fade out',
        x.blend_out,
        (blend_out) => ({ blend_out }),
        { min: 0, max: length - x.blend_in },
        'clip-fade-out',
      )}
      {number(
        'Counts',
        x.influence * 100,
        (v) => ({ influence: v / 100 }),
        { min: 0, max: 100, unit: ' %', precision: 0, slider: true },
        'clip-influence',
      )}
      <Row label="Blending" title="How it joins what the tracks below give">
        <SelectField
          value={x.blend_type}
          options={[...BLENDS]}
          onChange={(blend_type) => set({ blend_type })}
        />
      </Row>
      <Row label="Outside" title="What it does before its start and after its end">
        <SelectField
          value={x.extrapolation}
          options={[...AFTER]}
          onChange={(extrapolation) => set({ extrapolation })}
        />
      </Row>
      <div class="stage-checks">
        <Checkbox label="Backwards" value={x.use_reverse} onChange={(reverse) => set({ reverse })} />
        <Checkbox label="Muted" value={x.mute} testId="clip-mute-strip" onChange={(mute) => set({ mute })} />
      </div>
    </div>
  );
}
