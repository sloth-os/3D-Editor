import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  EFFECT_PRESETS,
  EFFECT_PRESET_NAMES,
  WINDS,
  effectOptions,
  emittersOf,
  linearHex,
  hexLinear,
  type ObjectData,
  type Vec3,
} from '@3d-editor/core';
import { viewport } from '../../editor/editor';
import { run, runResult } from '../act';
import { shownFrame } from '../../editor/shown-frame';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Checkbox, NumberField, Panel, Row, SelectField } from '../../ui/fields/fields';
import type { PanelProps } from '../../ui/panels';
import { StudioView } from '../studio/StudioPicture';
import { dragMade } from '../studio/drag';
import { Dial, HexField, Tile, inWords } from '../studio/parts';
import { windShown } from './wind-arrows';
import { placesFor } from '../sets/places';
import '../stage.css';
import '../look/look.css';
import '../sets/sets.css';
import './effects.css';

/*
 * The Effects panel (docs/film-interface.md, "Effects"): every effect by its picture, put where the cursor
 * is, on what is selected or where it is dropped; the chosen one with what one changes of it and what it
 * costs; and the wind, with arrows over the ground.
 */

type PresetName = keyof typeof EFFECT_PRESETS;

const SORTS: readonly { id: string; label: string; names: readonly string[] }[] = [
  {
    id: 'FIRE',
    label: 'Fire, smoke',
    names: 'campfire fire torch candle embers sparks chimney_smoke steam exhaust thruster explosion'.split(
      ' ',
    ),
  },
  {
    id: 'WEATHER',
    label: 'Weather, air',
    names:
      'rain downpour snow blizzard sand cloud fog_bank fog_wisps dust_motes leaves petals fireflies'.split(
        ' ',
      ),
  },
  {
    id: 'WATER',
    label: 'Water',
    names: 'splash fountain waterfall_mist bubbles water_rings'.split(' '),
  },
  {
    id: 'MOMENTS',
    label: 'Moments',
    names: 'poof footstep_dust impact_dust explosion splash fireworks confetti speed_lines'.split(' '),
  },
  {
    id: 'MAGIC',
    label: 'Magic, space',
    names: 'magic_sparkles magic_swirl portal star_field'.split(' '),
  },
];
/** Those a later version adds are found among all. */
const sortOf = (id: string): readonly PresetName[] =>
  id === 'ALL'
    ? EFFECT_PRESET_NAMES
    : EFFECT_PRESET_NAMES.filter((n) => SORTS.find((s) => s.id === id)!.names.includes(n));

export function EffectsPanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  const effects = s.doc.listObjects().filter((o) => o.effect);
  const active = s.state.$activeId.value;
  const chosen = effects.find((o) => o.id === active) ?? null;
  return (
    <div class="stage-panel effects-panel" data-testid="effects-panel">
      <Browser s={s} />
      {effects.length > 0 && (
        <Panel title={`In the scene (${effects.length})`} id="effects-here">
          <Row label="Effect">
            <SelectField
              testId="effects-chosen"
              value={chosen?.id ?? ''}
              options={[
                { value: '', label: 'Choose one' },
                ...effects.map((o) => ({ value: o.id, label: o.name })),
              ]}
              onChange={(id) => {
                s.state.selectedIds = id ? [id] : [];
                s.state.activeId = id || null;
              }}
            />
          </Row>
          {chosen && <Chosen key={chosen.id} s={s} o={chosen} />}
        </Panel>
      )}
      <Wind s={s} />
    </div>
  );
}

function Browser({ s }: { s: ProjectSession }) {
  const [sort, setSort] = useState('FIRE');
  const [at, setAt] = useState('cursor');
  const active = s.state.$activeId.value;
  const carrier = active ? s.doc.getObject(active) : null;
  const holds = carrier && !carrier.effect && ['MESH', 'EMPTY', 'ARMATURE'].includes(carrier.type);
  const places = placesFor(s).reverse();
  const place = places.find((p) => p.id === at) ?? places[0];
  const on = at === 'on' && holds;
  const add = (preset: PresetName) => {
    const { kind } = EFFECT_PRESETS[preset];
    const r = runResult('fx.add', {
      preset,
      ...(on ? { object: carrier.id } : { location: place.at.map((x) => Math.round(x * 1000) / 1000) }),
      ...(kind === 'ONCE' ? { frame: Math.round(s.state.frame) } : {}),
    });
    const id = r?.ok ? (r.result as { effect?: string }).effect : undefined;
    if (!id) return;
    s.state.selectedIds = [id];
    s.state.activeId = id;
  };
  return (
    <div class="effects-browser">
      <Row full>
        <SelectField
          testId="effects-sort"
          value={sort}
          options={[
            ...SORTS.map((x) => ({ value: x.id, label: x.label })),
            { value: 'ALL', label: 'All of them' },
          ]}
          onChange={setSort}
        />
      </Row>
      <div class="look-tiles effects-tiles">
        {sortOf(sort).map((n) => {
          const p = EFFECT_PRESETS[n];
          return (
            <div
              key={n}
              class="sets-thing"
              draggable
              onDragStart={(e) =>
                dragMade(e, 'fx.add', {
                  preset: n,
                  ...(p.kind === 'ONCE' ? { frame: Math.round(s.state.frame) } : {}),
                })
              }
            >
              <Tile
                label={p.label}
                title={`${p.description} ${p.kind === 'ONCE' ? 'Happens once, at this frame.' : ''}`}
                testId={`effect-${n}`}
                onClick={() => add(n)}
              >
                <EffectPicture preset={n} label={p.label} once={p.kind === 'ONCE'} />
              </Tile>
            </div>
          );
        })}
      </div>
      <Row label="Where" title="What fills the air goes with the camera or the set wherever this is">
        <SelectField
          testId="effects-place"
          value={on ? 'on' : place.id}
          options={[
            ...(holds ? [{ value: 'on', label: `On ${carrier.name}, goes along` }] : []),
            ...places.map((p) => ({ value: p.id, label: p.label })),
          ]}
          onChange={setAt}
        />
      </Row>
      <p class="hint">Click one, or drag it into the picture.</p>
    </div>
  );
}

const STEPS = 8;

/** An effect; under the pointer it runs. */
function EffectPicture({ preset, label, once }: { preset: string; label: string; once: boolean }) {
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (step === null) return;
    const t = setTimeout(() => setStep((step + 1) % STEPS), 160);
    return () => clearTimeout(t);
  }, [step]);
  return (
    <div onPointerEnter={(e) => e.pointerType === 'mouse' && setStep(0)} onPointerLeave={() => setStep(null)}>
      <StudioView
        wish={{
          kind: 'effect',
          params: { preset },
          ...(step === null ? {} : { at: (step + (once ? 0.5 : 0)) / STEPS }),
        }}
        width={128}
        height={96}
        label={label}
      />
    </div>
  );
}

function Chosen({ s, o }: { s: ProjectSession; o: ObjectData }) {
  const options = effectOptions(o.effect);
  const preset = EFFECT_PRESETS[o.effect!.preset as PresetName];
  const frame = shownFrame(s);
  /** What a slider shows on its way: the document gets it when it is let go. */
  const [moving, setMoving] = useState<Record<string, number | string>>({});
  const update = (values: Record<string, unknown>) => {
    run('fx.update', { effect: o.id, ...values });
    setMoving({});
  };
  const slide = (key: string) => (v: number, final: boolean) =>
    final ? update({ [key]: v }) : setMoving({ ...moving, [key]: v });
  const cost = useMemo(() => {
    const ev = viewport.engine?.ev;
    const mine = new Set([o.id, ...o.effect!.pieces]);
    let copies = 0;
    for (const b of ev?.sprites ?? []) if (mine.has(b.ownerId)) copies += b.count;
    return copies;
  }, [frame, sceneRevisionOf(s).value, viewport.engine?.ev]);
  const size = Math.round(Math.max(...o.scale) * 100) / 100;
  const once = preset?.kind === 'ONCE';
  return (
    <div data-testid="effect-chosen">
      <p class="hint">{preset?.description}</p>
      <Dial
        label="How much"
        title="0.3 a hint of it, 1 as described, 3 very dense"
        value={Number(moving.intensity ?? options.intensity)}
        min={0.1}
        max={5}
        testId="effect-intensity"
        onChange={slide('intensity')}
      />
      <Dial
        label="Size"
        title="Larger is slower too, as large things are"
        value={Number(moving.scale ?? size)}
        min={0.05}
        max={Math.max(10, size)}
        testId="effect-scale"
        onChange={slide('scale')}
      />
      <Row label="Colour">
        <HexField
          label="Colour"
          testId="effect-color"
          value={String(moving.color ?? linearHex(options.color ?? [0.8, 0.8, 0.8]))}
          onChange={(hex, final) =>
            final
              ? update({ color: hexLinear(hex).map((x) => Math.round(x * 1000) / 1000) })
              : setMoving({ ...moving, color: hex })
          }
        />
        {options.color && (
          <button type="button" class="btn" onClick={() => update({ color: null })}>
            Its own
          </button>
        )}
      </Row>
      <Row label={once ? 'Happens at' : 'From frame'}>
        <div class="effects-frames">
          {options.frame === null ? (
            <span class="hint">always there</span>
          ) : (
            <NumberField
              integer
              value={Number(moving.frame ?? options.frame)}
              testId="effect-frame"
              onChange={(v, final) => slide('frame')(v, final)}
            />
          )}
          <button
            type="button"
            class="btn"
            data-testid="effect-now"
            title="At the current frame"
            onClick={() => update({ frame: Math.round(frame) })}
          >
            Now
          </button>
          {!once && options.frame !== null && (
            <button type="button" class="btn" onClick={() => update({ frame: null, length: null })}>
              Always
            </button>
          )}
        </div>
      </Row>
      {!once && options.frame !== null && (
        <Row label="For" title="Frames it goes on">
          <NumberField
            integer
            value={Number(moving.length ?? options.length ?? 0)}
            min={0}
            step={1}
            title="0: without end"
            testId="effect-length"
            onChange={(v, final) => (final ? update({ length: v || null }) : slide('length')(v, false))}
          />
        </Row>
      )}
      <Dial
        label="Seed"
        title="Another seed, another variation"
        integer
        value={Number(moving.seed ?? options.seed)}
        min={0}
        max={999}
        onChange={slide('seed')}
      />
      {o.effect!.light !== null || !options.light ? (
        <Row label="Its light">
          <Checkbox value={options.light} testId="effect-light" onChange={(light) => update({ light })} />
        </Row>
      ) : null}
      <p class="hint" data-testid="effect-cost">
        {costWords(cost, emittersOf(o).length)}
      </p>
      <div class="stage-buttons">
        <button
          type="button"
          class="btn"
          data-testid="effect-remove"
          onClick={() => run('fx.remove', { effects: [o.id] })}
        >
          Take it out
        </button>
      </div>
    </div>
  );
}

function costWords(copies: number, emitters: number): string {
  const n = copies.toLocaleString('en');
  const heavy =
    copies > 6000 ? ': heavy, an exported frame takes seconds longer' : copies > 1500 ? ': some' : '';
  return `At this frame ${n} ${copies === 1 ? 'puff or spark' : 'puffs and sparks'} from ${emitters} ${
    emitters === 1 ? 'source' : 'sources'
  }${heavy}.`;
}

// ------------------------------------------------------------------ wind

function Wind({ s }: { s: ProjectSession }) {
  const shown = windShown(s.view);
  useEffect(
    () => () => {
      shown.value = false;
    },
    [s],
  );
  const wind = s.doc
    .listObjects()
    .find((o) => o.force_field?.type === 'WIND' && o.type === 'EMPTY' && !o.parent);
  const speed = wind?.force_field?.strength ?? 0;
  const [moving, setMoving] = useState<{ speed?: number; heading?: number }>({});
  const heading = wind ? headingOf(s, wind) : 0;
  const blow = (v: { speed?: number; heading?: number }) => {
    run('fx.wind', { speed, heading, ...v });
    setMoving({});
    shown.value = true;
  };
  return (
    <Panel title="Wind" id="effects-wind" defaultOpen={false}>
      <div class="stage-buttons">
        {Object.entries(WINDS).map(([name, w]) => (
          <button
            key={name}
            type="button"
            class={`btn ${wind && Math.abs(speed - w.speed) < 0.05 ? 'active' : ''}`}
            data-testid={`wind-${name}`}
            onClick={() => {
              run('fx.wind', { wind: name, heading });
              shown.value = true;
            }}
          >
            {inWords(name)}
          </button>
        ))}
        {wind && (
          <button
            type="button"
            class="btn"
            data-testid="wind-remove"
            onClick={() => run('fx.wind', { remove: true })}
          >
            None
          </button>
        )}
      </div>
      {wind && (
        <>
          <Dial
            label="Speed"
            unit=" m/s"
            precision={1}
            value={moving.speed ?? speed}
            min={0}
            max={30}
            testId="wind-speed"
            onChange={(v, final) => (final ? blow({ speed: v }) : setMoving({ speed: v }))}
          />
          <Dial
            label="Blows to"
            title="Degrees from +X towards +Y"
            unit="°"
            integer
            value={moving.heading ?? heading}
            min={-180}
            max={180}
            testId="wind-heading"
            onChange={(v, final) => (final ? blow({ heading: v }) : setMoving({ heading: v }))}
          />
          <Row label="Arrows">
            <Checkbox
              value={shown.value}
              testId="wind-arrows"
              onChange={(v) => (shown.value = v)}
              label="Over the ground"
            />
          </Row>
        </>
      )}
      <p class="hint">It bends smoke and rain, and moves cloth, plants and hair that swings.</p>
    </Panel>
  );
}

/** Where a wind blows to: its own +Z, seen from above. */
function headingOf(s: ProjectSession, o: ObjectData): number {
  const m = viewport.engine?.ev?.byId.get(o.id)?.worldMatrix as readonly number[] | undefined;
  const z: Vec3 = m ? [m[8], m[9], m[10]] : [1, 0, 0];
  void s;
  return Math.round((Math.atan2(z[1], z[0]) * 180) / Math.PI);
}
