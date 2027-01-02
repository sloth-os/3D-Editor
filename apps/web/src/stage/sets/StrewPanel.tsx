import { useEffect } from 'preact/hooks';
import { STREW_STANDS, type SetRecord, type StrewStand } from '@3d-editor/core';
import { workspace } from '../../app/store';
import { lastOperator } from '../../editor/runner';
import type { ProjectSession } from '../../project/session';
import { Panel, Row, SelectField } from '../../ui/fields/fields';
import { refChoices } from '../../ui/operators/param-refs';
import { Dial } from '../studio/parts';
import { kindOptions, metres } from './StrewBar';
import { canStrew, strewStateOf } from './strew-state';

const STANDS: Record<StrewStand, string> = {
  UPRIGHT: 'Straight up',
  SURFACE: 'With the surface',
  LYING: 'On its side',
};

/** Strewing by hand: what, how wide and how much, and the brush for it. */
export function StrewPanel({ s, set }: { s: ProjectSession; set: SetRecord }) {
  const state = strewStateOf(s);
  const on = s.view.strewing.value;
  useEffect(() => {
    state.set.value = set.root;
  }, [set.root]);
  // the brush stays behind when one leaves for another workspace
  useEffect(() => () => void (s.view.strewing.value = false), [workspace.value]);
  const { size, turn, usual, things, stand, layer } = state;
  const [lo, hi] = size.value ?? usual.value.size;
  const chosen = things.value;
  const choices = refChoices('ownThing', 'things', { doc: s.doc, state: s.state, values: {} } as never);
  const left = choices.filter((c) => !chosen.includes(c.value));
  return (
    <Panel title="Strew by hand" id="sets-strew">
      <p class="hint">Paint over floors, tables and ground. Ctrl takes away.</p>
      <Row label="What">
        <SelectField
          value={state.kind.value}
          testId="strew-what"
          options={kindOptions(chosen.length)}
          onChange={(v) => {
            state.kind.value = v;
            size.value = null;
            stand.value = null;
          }}
        />
      </Row>
      {!state.kind.value && (
        <>
          <ul class="sets-spots" data-testid="strew-things">
            {chosen.map((v) => (
              <li key={v}>
                <span>{choices.find((c) => c.value === v)?.label ?? v}</span>
                <button
                  type="button"
                  class="btn"
                  onClick={() => (things.value = chosen.filter((x) => x !== v))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <Row label="Add" title="Your own models first, then the catalogue">
            <SelectField
              value=""
              testId="strew-add"
              options={[
                { value: '', label: 'Choose…' },
                ...left.map((c) => ({
                  value: c.value,
                  label: c.group ? `${c.label} (${c.group})` : c.label,
                })),
              ]}
              onChange={(v) => v && chosen.length < 20 && (things.value = [...chosen, v])}
            />
          </Row>
        </>
      )}
      <Dial
        label={`Width ${metres(state.width.value)}`}
        title="Of the brush, in the scene"
        unit=" m"
        value={state.width.value}
        min={0.05}
        max={10}
        testId="strew-panel-width"
        onChange={(v) => (state.width.value = v)}
      />
      <Dial
        label="How many"
        title="1 is usual for what is chosen"
        value={state.density.value}
        min={0.1}
        max={4}
        onChange={(v) => (state.density.value = v)}
      />
      <Dial
        label="Smallest"
        value={lo}
        min={0.1}
        max={5}
        testId="strew-smallest"
        onChange={(v) => (size.value = [v, Math.max(v, hi)])}
      />
      <Dial
        label="Largest"
        value={hi}
        min={0.1}
        max={5}
        testId="strew-largest"
        onChange={(v) => (size.value = [Math.min(lo, v), v])}
      />
      <Dial
        label="Turned from"
        unit="°"
        value={turn.value[0]}
        min={-180}
        max={180}
        integer
        onChange={(v) => (turn.value = [v, Math.max(v, turn.value[1])])}
      />
      <Dial
        label="to"
        unit="°"
        value={turn.value[1]}
        min={-180}
        max={180}
        integer
        onChange={(v) => (turn.value = [Math.min(v, turn.value[0]), v])}
      />
      <Row label="They stand">
        <SelectField
          value={stand.value ?? usual.value.stand}
          testId="strew-stand"
          options={STREW_STANDS.map((v) => ({ value: v, label: STANDS[v] }))}
          onChange={(v) => (stand.value = v)}
        />
      </Row>
      <Row label="Layer" title="A layer can be taken away as a whole: More of it, Strew things about">
        <input
          class="input"
          style={{ width: '100%', boxSizing: 'border-box' }}
          value={layer.value}
          maxLength={40}
          data-testid="strew-layer"
          onChange={(e) => {
            const v = e.currentTarget.value.trim();
            if (/^[A-Za-z][A-Za-z0-9 _-]*$/.test(v)) layer.value = v;
            else e.currentTarget.value = layer.peek();
          }}
        />
      </Row>
      <button
        type="button"
        class={`btn ${on ? 'active' : 'primary'}`}
        data-testid="strew-start"
        disabled={!on && !canStrew(state)}
        onClick={() => {
          s.state.mode = 'OBJECT';
          // (its form would lie over what is strewn on)
          lastOperator.value = null;
          s.view.strewing.value = !on;
        }}
      >
        {on ? 'Put the brush away' : 'Take the brush'}
      </button>
    </Panel>
  );
}
