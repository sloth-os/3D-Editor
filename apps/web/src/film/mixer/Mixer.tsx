import { useEffect, useRef, useState } from 'preact/hooks';
import { BUS_COLORS, SOUND_BUSES, type FilmMix, type SoundBus } from '@3d-editor/core';
import { run } from '../../editor/editor';
import { transportOf, type Transport } from '../../playback/transport';
import { filmRevisionOf } from '../../project/revisions';
import { NumberField, SelectField } from '../../ui/fields/fields';
import { openOperator } from '../../ui/operators/state';
import type { PanelProps } from '../../ui/panels';
import { SoundPicker } from '../edit/SoundPicker';
import { PlayBar } from '../edit/TransportBar';
import { dbOf, Needle, placeOfDb } from './meter';
import '../edit/edit.css';
import './mixer.css';

/*
 * The levels of the film's sound: a strip for each bus with its fader and its meter, how far things go down
 * under dialogue, and the loudness of the whole. A fader is one step of the undo when it is let go. Solo
 * is only for the one who listens.
 */

const LOWEST = -36;
const HIGHEST = 12;

const STRIPS: Record<SoundBus, { label: string; param: string; make: [string, string][] }> = {
  DIALOGUE: {
    label: 'Dialogue',
    param: 'dialogue',
    make: [
      ['sound.speak_script', 'Speak the script'],
      ['sound.speak', 'A line'],
    ],
  },
  EFFECTS: {
    label: 'Effects',
    param: 'effects',
    make: [
      ['sound.foley', 'Steps, touches'],
      ['sound.space', 'Echo of rooms'],
    ],
  },
  AMBIENCE: { label: 'Ambience', param: 'ambience', make: [['sound.ambience', 'Places and air']] },
  MUSIC: { label: 'Music', param: 'music', make: [['sound.score', 'Score the film']] },
};
const ORDER: readonly SoundBus[] = ['DIALOGUE', 'EFFECTS', 'AMBIENCE', 'MUSIC'];

const TARGETS = [
  { value: '-14', label: 'Web, loud (−14)' },
  { value: '-16', label: 'Web (−16)' },
  { value: '-23', label: 'Television (−23)' },
  { value: '-27', label: 'Cinema (−27)' },
];

const set = (params: Record<string, unknown>) => run('sound.mix_settings', params, 'ui');
const db = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;

export function Mixer({ s }: PanelProps) {
  const t = transportOf(s);
  void filmRevisionOf(s).value;
  const { mix } = s.doc.getFilm();
  const [picking, setPicking] = useState<SoundBus | null>(null);
  const { strips } = t.cut.value;
  const solo = t.solo.value;
  const used = new Set(strips.filter((x) => x.strip.type === 'SOUND').map((x) => x.strip.bus));
  const color = (b: SoundBus) => `rgb(${BUS_COLORS[b].map((v) => Math.round(v * 255)).join(' ')})`;
  return (
    <div class="column mixer" data-testid="mixer">
      <PlayBar s={s} />
      <div class="mixer-desk">
        {ORDER.map((bus) => {
          const { label, param, make } = STRIPS[bus];
          const muted = mix.mute.includes(bus);
          const quiet = muted || (solo.size > 0 && !solo.has(bus));
          return (
            <section key={bus} class={`mixer-strip ${quiet ? 'quiet' : ''}`} data-testid={`mixer-${param}`}>
              <h3 style={{ borderColor: color(bus) }}>{label}</h3>
              <Level
                t={t}
                mix={mix}
                bus={bus}
                label={label}
                color={color(bus)}
                onDone={(v) => set({ [param]: v })}
              />
              <div class="mixer-switches">
                <button
                  type="button"
                  class={`mixer-switch mute ${muted ? 'on' : ''}`}
                  aria-pressed={muted}
                  title="Mute: left out of the film"
                  data-testid={`mixer-${param}-mute`}
                  onClick={() =>
                    set({ mute: SOUND_BUSES.filter((b) => (b === bus ? !muted : mix.mute.includes(b))) })
                  }
                >
                  M
                </button>
                <button
                  type="button"
                  class={`mixer-switch solo ${solo.has(bus) ? 'on' : ''}`}
                  aria-pressed={solo.has(bus)}
                  title="Solo: only for you, the film stays as it is"
                  data-testid={`mixer-${param}-solo`}
                  onClick={(e) => {
                    const next = new Set(e.shiftKey || solo.has(bus) ? solo : []);
                    if (solo.has(bus)) next.delete(bus);
                    else next.add(bus);
                    t.solo.value = next;
                  }}
                >
                  S
                </button>
              </div>
              <div class="mixer-make">
                {!used.has(bus) && <span>Nothing in it yet</span>}
                {make.map(([op, words]) => (
                  <button key={op} type="button" title={words} onClick={() => openOperator(op)}>
                    {words}…
                  </button>
                ))}
                {(bus === 'EFFECTS' || bus === 'AMBIENCE') && (
                  <button
                    type="button"
                    title="Search the sounds, hear them, lay one at the playhead"
                    data-testid={`mixer-${param}-sounds`}
                    onClick={() => setPicking(bus)}
                  >
                    Sounds…
                  </button>
                )}
              </div>
            </section>
          );
        })}
        <Whole s={s} t={t} mix={mix} />
      </div>
      {picking && <SoundPicker s={s} bus={picking} onClose={() => setPicking(null)} />}
    </div>
  );
}

/** The fader of a bus and its meter, over one scale. */
function Level(p: {
  t: Transport;
  mix: FilmMix;
  bus: SoundBus;
  label: string;
  color: string;
  onDone: (db: number) => void;
}) {
  const was = p.mix.gain_db[p.bus];
  const [held, setHeld] = useState<number | null>(null);
  const shown = held ?? was;
  const done = (v: number) => {
    setHeld(null);
    if (v !== was) p.onDone(v);
  };
  return (
    <div class="mixer-level">
      <div class="mixer-throw">
        <div class="mixer-scale" aria-hidden="true">
          {[12, 6, 0, -6, -12, -24, -36].map((v) => (
            <i key={v} style={{ bottom: `${((v - LOWEST) / (HIGHEST - LOWEST)) * 100}%` }}>
              {Math.abs(v)}
            </i>
          ))}
        </div>
        <input
          type="range"
          class="mixer-fader"
          min={LOWEST}
          max={HIGHEST}
          step={0.5}
          value={Math.max(LOWEST, shown)}
          aria-label={`Level of ${p.label}`}
          aria-valuetext={`${db(shown)} dB`}
          title="Double click: 0 dB"
          data-testid={`mixer-fader-${p.bus.toLowerCase()}`}
          onInput={(e) => setHeld(Number(e.currentTarget.value))}
          onChange={(e) => done(Number(e.currentTarget.value))}
          onDblClick={() => done(0)}
        />
        <Meter t={p.t} of={[p.bus]} color={p.color} />
      </div>
      <output>{db(shown)} dB</output>
    </div>
  );
}

/** Bars that follow what is heard: up at once, down slowly, with a line where they were highest. */
function Meter({
  t,
  of,
  color,
}: {
  t: Transport;
  of: readonly (SoundBus | 'LEFT' | 'RIGHT')[];
  color?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const playing = t.playing.value;
  const wanted = useRef(color);
  wanted.current = color;
  useEffect(() => {
    const el = ref.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const needles = of.map(() => new Needle());
    let raf = 0;
    const paint = (now: number) => {
      const w = (el.width = Math.max(1, Math.round(el.clientWidth * devicePixelRatio)));
      const h = (el.height = Math.max(1, Math.round(el.clientHeight * devicePixelRatio)));
      const levels = t.playing.peek() ? t.levelsAt(t.frame.peek()) : null;
      let moving = false;
      const each = w / of.length;
      of.forEach((k, i) => {
        const n = needles[i];
        n.take(dbOf(levels?.[k]?.[0] ?? 0), now);
        moving ||= n.level > -60;
        const x = Math.round(i * each);
        const bw = Math.max(2, Math.round(each) - (of.length > 1 ? 2 : 0));
        g.fillStyle = '#17181a';
        g.fillRect(x, 0, bw, h);
        const top = h * (1 - placeOfDb(n.level));
        const fill = g.createLinearGradient(0, h, 0, 0);
        fill.addColorStop(0, wanted.current ?? '#4aa86a');
        fill.addColorStop(placeOfDb(-9), wanted.current ?? '#5cc27c');
        fill.addColorStop(placeOfDb(-3), '#f0c04a');
        fill.addColorStop(1, '#e8573f');
        g.fillStyle = fill;
        g.fillRect(x, top, bw, h - top);
        if (n.held > -58) {
          g.fillStyle = n.held > -0.5 ? '#ff6b57' : 'rgba(255,255,255,0.75)';
          g.fillRect(x, h * (1 - placeOfDb(n.held)), bw, Math.max(1, devicePixelRatio));
        }
        // marks at 0, −10, −20 … dB
        g.fillStyle = 'rgba(0,0,0,0.45)';
        for (let v = -10; v > -60; v -= 10) g.fillRect(x, h * (1 - placeOfDb(v)), bw, 1);
      });
      raf = playing || moving ? requestAnimationFrame(paint) : 0;
    };
    raf = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(raf);
  }, [t, playing]);
  return <canvas ref={ref} class="mixer-meter" data-testid={`meter-${of[0].toLowerCase()}`} />;
}

/** The whole mix: what it is brought to, and what came of it. */
function Whole({ s, t, mix }: PanelProps & { t: Transport; mix: FilmMix }) {
  const levels = t.levels.value;
  const { sounds } = t.cut.value;
  const known = TARGETS.some((x) => Number(x.value) === mix.loudness);
  const short = levels ? mix.loudness - (levels.before + levels.gain_db) : 0;
  void s;
  return (
    <section class="mixer-strip whole" data-testid="mixer-whole">
      <h3>The film</h3>
      <div class="mixer-level">
        <div class="mixer-throw">
          <Meter t={t} of={['LEFT', 'RIGHT']} />
        </div>
        <output>L R</output>
      </div>
      <div class="mixer-fields">
        <label>
          <span>Loudness</span>
          <SelectField
            value={String(mix.loudness)}
            testId="mixer-target"
            options={[
              ...TARGETS,
              ...(known
                ? []
                : [{ value: String(mix.loudness), label: `${mix.loudness} LUFS`.replace('-', '−') }]),
            ]}
            onChange={(v) => set({ loudness: Number(v) })}
          />
        </label>
        <label>
          <span>Highest peak</span>
          <NumberField
            value={mix.peak}
            min={-12}
            max={0}
            step={0.5}
            precision={1}
            unit=" dB"
            onChange={(v, final) => final && set({ peak: v })}
          />
        </label>
        <label title="How far the music goes down while somebody speaks; places and effects go down less">
          <span>Down under speech</span>
          <NumberField
            value={mix.duck_db}
            min={0}
            max={30}
            step={1}
            precision={0}
            unit=" dB"
            testId="mixer-ducking"
            onChange={(v, final) => final && set({ ducking: v })}
          />
        </label>
        <p data-testid="mixer-report">
          {!sounds
            ? 'The film has no sound yet.'
            : !levels
              ? 'Measuring the film…'
              : `Mixed ${db(levels.gain_db)} dB to reach ${String(mix.loudness).replace('-', '−')} LUFS.` +
                (levels.limited_db > 0.5
                  ? ` The loudest moment is held down by ${levels.limited_db.toFixed(1)} dB.`
                  : '') +
                (short > 1 ? ` It stays ${short.toFixed(1)} dB quieter: its peaks leave no more room.` : '')}
        </p>
        <button
          type="button"
          class="btn"
          title="Beds of the places, steps, clothes, touches, impacts and rooms, from what the picture shows"
          onClick={() => openOperator('sound.design')}
        >
          Sound from the picture…
        </button>
      </div>
    </section>
  );
}
