import { signal, type Signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  LOOK_FIELDS,
  LOOK_PRESETS,
  completeLook,
  lookWords,
  neutralLookValue,
  presetLook,
  type LookFieldName,
  type ExposureFinding,
  type LookSettings,
  type Vec3,
} from '@3d-editor/core';
import { run, runLong } from '../act';
import { shownFrame } from '../../editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { ColorField, EnumButtons, NumberField, Panel, Row, SelectField } from '../../ui/fields/fields';
import type { PanelProps } from '../../ui/panels';
import { shotsOf } from '../../viewport/follow-shots';
import { triedLook } from '../../viewport/film-hook';
import { show } from '../studio/StudioPicture';
import { SCOPES, paintScope, type Scope } from './scopes';
import {
  ShotLightSource,
  finished,
  lookAt,
  placeNow,
  placeOfShot,
  reddened,
  smaller,
  type ShotLightPicture,
} from './shown-shot';
import { areaOf, withArea, type Area } from './correction-edit';
import { CorrectionArea } from './CorrectionArea';
import { Corrections, type Chosen } from './Corrections';
import { Wheel } from './Wheel';
import '../stage.css';
import './look.css';

/*
 * The Look panel (docs/film-interface.md, "Look"): the present shot in the finished looks, the numbers of
 * its look with where each comes from, colour wheels, two pictures side by side, and scopes.
 */

type Target = 'film' | 'scene' | 'shot';

const WORDS: Record<Target, string> = { film: 'Film', scene: 'Scene', shot: 'Shot' };

export function LookPanel({ s }: PanelProps) {
  void filmRevisionOf(s).value;
  void sceneRevisionOf(s).value;
  const frame = shownFrame(s);
  const place = placeNow(s, frame);
  const source = useMemo(() => new ShotLightSource(s), [s]);
  useEffect(() => () => source.dispose(), [source]);
  void source.stale.value;
  useEffect(() => source.want(place));
  const chosen = useMemo(() => signal<Chosen | null>(null), [s]);
  const [wanted, setTarget] = useState<Target>('shot');
  const target: Target =
    wanted === 'shot' && !place?.id ? 'film' : wanted === 'scene' && !place?.scene ? 'film' : wanted;
  if (!place)
    return (
      <div class="stage-panel" data-testid="look-panel">
        <p class="stage-empty">Looks are judged on a picture: add a camera, or a shot, first.</p>
      </div>
    );
  const id = target === 'shot' ? place.id : target === 'scene' ? place.scene : undefined;
  return (
    <div class={`stage-panel look-panel ${chosen.value ? 'correcting' : ''}`} data-testid="look-panel">
      <div class="stage-title">
        <b>{place.name || 'Scene camera'}</b>
        <EnumButtons
          testId="look-target"
          title="Whose look is changed: the film’s goes for every shot, a scene and a shot change what they say"
          value={target}
          options={(['film', 'scene', 'shot'] as const)
            .filter((t) => t === 'film' || (t === 'scene' ? place.scene : place.id))
            .map((t) => ({ value: t, label: t === 'scene' ? `Scene ${place.scene}` : WORDS[t] }))}
          onChange={setTarget}
        />
      </div>
      <Seen s={s} source={source} place={place} chosen={chosen} target={target} id={id} />
      <Corrections
        s={s}
        place={place}
        target={target}
        id={id}
        all={lookAt(s.doc, place, null).corrections ?? []}
        own={ownLook(s, target, id)?.corrections ?? []}
        picture={source.picture.value}
        chosen={chosen}
      />
      <Presets s={s} source={source} target={target} id={id} />
      <Numbers s={s} place={place} target={target} id={id} />
    </div>
  );
}

// ------------------------------------------------------------------ the picture

function Seen({
  s,
  source,
  place,
  chosen,
  target,
  id,
}: {
  s: ProjectSession;
  source: ShotLightSource;
  place: NonNullable<ReturnType<typeof placeNow>>;
  chosen: Signal<Chosen | null>;
  target: Target;
  id?: string;
}) {
  void filmRevisionOf(s).value;
  const picture = source.picture.value;
  const tried = triedLook(s.view).value;
  const other = useMemo(() => new ShotLightSource(s), [s]);
  useEffect(() => () => other.dispose(), [other]);
  const [against, setAgainst] = useState('');
  const [wipe, setWipe] = useState(0.5);
  const [scope, setScope] = useState<Scope>('WAVEFORM');
  void other.stale.value;
  useEffect(() => other.want(against && against !== 'BEFORE' ? placeOfShot(s.doc, against) : null));
  const second = other.picture.value;
  const canvas = useRef<HTMLCanvasElement>(null);
  const scopes = useRef<HTMLCanvasElement>(null);
  const shots = shotsOf(s.doc);
  const { name = '', mask = false } = chosen.value ?? {};
  useEffect(() => {
    if (!picture) return;
    const next = requestAnimationFrame(() => {
      const { width, height } = picture;
      const data = finished(s.doc, picture, lookAt(s.doc, picture.place, tried));
      const g = scopes.current?.getContext('2d', { willReadFrequently: true });
      if (g) paintScope(g, scope, { data, width, height });
      if (mask) reddened(s.doc, picture, lookAt(s.doc, picture.place, tried), name, data);
      let left: Uint8ClampedArray | null = null;
      if (against === 'BEFORE') left = finished(s.doc, picture, completeLook({}));
      else if (against && second && second.width === width && second.height === height)
        left = finished(s.doc, second, lookAt(s.doc, second.place, null));
      if (left) {
        const edge = Math.round(wipe * width);
        for (let y = 0; y < height; y++) {
          const at = y * width * 4;
          data.set(left.subarray(at, at + edge * 4), at);
          if (edge > 0 && edge < width) data.set([255, 255, 255, 255], at + edge * 4);
        }
      }
      show(canvas.current, { width, height, data });
    });
    return () => cancelAnimationFrame(next);
  });
  const { corrections = [] } = lookAt(s.doc, place, null);
  const correction = lookAt(s.doc, place, tried).corrections?.find((c) => c.name === name);
  const aspect = picture ? picture.width / picture.height : 1;
  const area = correction && picture ? areaOf(s.doc, correction, place, aspect) : null;
  const lay = (a: Area, final: boolean) => {
    if (!final) {
      triedLook(s.view).value = { corrections: withArea(corrections, name, place.frame, a) };
      return;
    }
    const { x, y, width, height } = a;
    // one that is set at several frames is set at this one too; another is there all through
    const shape = corrections.find((c) => c.name === name)?.where.shape;
    run('look.correction_set', {
      target,
      ...(id ? { id } : {}),
      ...(place.id ? { frame: place.frame } : {}),
      name,
      shape: { x, y, width, height },
      key: (shape?.keys.length ?? 0) > 1,
      measure: false,
    });
    triedLook(s.view).value = null;
  };
  const slide = (e: PointerEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    setWipe(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  };
  return (
    <div class="look-seen">
      <div
        class={`look-picture ${source.drawing.value ? 'waiting' : ''} ${against ? 'wiped' : ''}`}
        data-testid="look-picture"
        data-ready={picture && picture.place.frame === place.frame && !source.drawing.value ? 'yes' : 'no'}
        onPointerDown={(e) => {
          if (!against) return;
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          slide(e);
        }}
        onPointerMove={(e) => against && e.buttons && slide(e)}
      >
        <canvas ref={canvas} role="img" aria-label="The shot as the film shows it" />
        {area && <CorrectionArea name={name} area={area} aspect={aspect} onChange={lay} />}
        {!picture && <span>{source.failed.value || 'Drawing the shot…'}</span>}
      </div>
      <Row label="Compare" title="Drag over the picture to move the edge between the two">
        <SelectField
          value={against}
          testId="look-compare"
          options={[
            { value: '', label: 'Off' },
            { value: 'BEFORE', label: 'Without a look' },
            ...shots.filter((x) => x.id !== place.id).map((x) => ({ value: x.id, label: x.name })),
          ]}
          onChange={setAgainst}
        />
      </Row>
      {against && against !== 'BEFORE' && place.id && (
        <button
          type="button"
          class="btn"
          data-testid="look-match"
          title="Changes the light and the grade of this shot until the two go together"
          onClick={() => void runLong(s, 'look.match', { shot: place.id, reference_shot: against })}
        >
          Match this shot to it
        </button>
      )}
      <canvas ref={scopes} class="look-scope" width={264} height={110} role="img" aria-label="Scope" />
      <EnumButtons
        testId="look-scope"
        value={scope}
        options={SCOPES.map((v) => ({
          value: v,
          label: { WAVEFORM: 'Waveform', PARADE: 'Parade', VECTOR: 'Vector', HISTOGRAM: 'Histogram' }[v],
        }))}
        onChange={setScope}
      />
    </div>
  );
}

// ------------------------------------------------------------------ finished looks

function Presets(p: { s: ProjectSession; source: ShotLightSource; target: Target; id?: string }) {
  const { s, source } = p;
  void filmRevisionOf(s).value;
  const picture = source.picture.value;
  const small = useMemo(
    () => (picture ? smaller(picture, Math.max(1, Math.round(picture.width / 96))) : null),
    [picture],
  );
  const [amount, setAmount] = useState(1);
  const own = ownLook(s, p.target, p.id);
  const apply = (preset: string, a = amount) =>
    run('look.apply_preset', { preset, target: p.target, ...(p.id ? { id: p.id } : {}), amount: a });
  return (
    <Panel title="Finished looks" id="look-presets">
      <div class="look-tiles">
        {LOOK_PRESETS.map((x) => (
          <button
            key={x.id}
            type="button"
            class={own?.preset === x.id ? 'on' : ''}
            title={x.description}
            aria-pressed={own?.preset === x.id}
            data-testid={`look-preset-${x.id}`}
            onClick={() => apply(x.id)}
            onPointerEnter={(e) =>
              e.pointerType === 'mouse' && (triedLook(s.view).value = presetLook(x, amount))
            }
            onPointerLeave={() => (triedLook(s.view).value = null)}
          >
            <Thumb s={s} picture={small} look={x.look} />
            <span>{x.label}</span>
          </button>
        ))}
      </div>
      <Row label="Strength">
        <NumberField
          slider
          value={amount}
          min={0}
          max={1}
          step={0.01}
          testId="look-amount"
          onChange={(v, final) => {
            setAmount(v);
            if (final && own?.preset) apply(own.preset, v);
          }}
        />
      </Row>
    </Panel>
  );
}

function Thumb(p: {
  s: ProjectSession;
  picture: Pick<ShotLightPicture, 'film' | 'width' | 'height'> | null;
  look: LookSettings;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!p.picture) return;
    const { width, height } = p.picture;
    show(canvas.current, { width, height, data: finished(p.s.doc, p.picture, p.look) });
  }, [p.picture, p.look]);
  return <canvas ref={canvas} width={96} height={54} aria-hidden="true" />;
}

// ------------------------------------------------------------------ numbers

const ownLook = (s: ProjectSession, target: Target, id?: string): Partial<LookSettings> | null => {
  const film = s.doc.getFilm();
  if (target === 'film') return film.look;
  return target === 'scene' ? (film.scenes[id!]?.look ?? null) : s.doc.getShotFilm(id!).look;
};

/** Who says what a field of a look is: the shot, its scene, the film, or nobody. */
function saidBy(s: ProjectSession, place: { id: string; scene: string }, key: LookFieldName): Target | null {
  const film = s.doc.getFilm();
  if (place.id && s.doc.getShotFilm(place.id).look?.[key] !== undefined) return 'shot';
  if (place.scene && film.scenes[place.scene]?.look?.[key] !== undefined) return 'scene';
  return JSON.stringify(film.look[key]) === JSON.stringify(neutralLookValue(key)) ? null : 'film';
}

const GROUPS: { title: string; open: boolean; keys: LookFieldName[] }[] = [
  { title: 'Light', open: true, keys: ['exposure', 'temperature', 'tint', 'sky_shade', 'contact_shade'] },
  { title: 'Grade', open: true, keys: ['contrast', 'saturation', 'vibrance', 'fade'] },
  {
    title: 'Toning',
    open: false,
    keys: ['shadow_amount', 'shadow_color', 'highlight_amount', 'highlight_color', 'lut_amount'],
  },
  {
    title: 'Lens',
    open: true,
    keys: [
      'bloom',
      'bloom_threshold',
      'bloom_radius',
      'halation',
      'diffusion',
      'vignette',
      'vignette_softness',
      'aberration',
      'distortion',
    ],
  },
  { title: 'Film stock', open: false, keys: ['grain', 'grain_size', 'sharpen'] },
  {
    title: 'Drawing and air',
    open: false,
    keys: ['toon', 'toon_softness', 'outline', 'outline_inner', 'outline_color', 'shafts'],
  },
];
/** Ranges one sets by hand, where a field takes more than that. */
const HAND: Partial<Record<LookFieldName, [number, number]>> = {
  exposure: [-3, 3],
  contrast: [0.5, 1.8],
  saturation: [0, 2],
  bloom_threshold: [0, 4],
  outline: [0, 6],
  contact_shade: [0, 1],
};
const WHEELS = [
  { key: 'lift', label: 'Lift', title: 'Shadows', reach: 0.12 },
  { key: 'gamma', label: 'Gamma', title: 'Middle tones', reach: 0.5 },
  { key: 'gain', label: 'Gain', title: 'Highlights', reach: 0.45 },
] as const;

interface ExposureAnswer {
  shots: { faces: { name: string; brightness_pct: number }[]; findings: ExposureFinding[] }[];
}

/** What the measuring of a shot found, as lines to read. */
const exposureWords = (shot: ExposureAnswer['shots'][number]): string[] => [
  ...(shot.findings.length
    ? shot.findings.map((f) => f.message)
    : ['Nothing is too dark, too bright or hard to read.']),
  ...shot.faces.map((f) => `The face of ${f.name}: ${f.brightness_pct} % bright`),
];

function Numbers(p: {
  s: ProjectSession;
  place: NonNullable<ReturnType<typeof placeNow>>;
  target: Target;
  id?: string;
}) {
  const { s, place, target, id } = p;
  void filmRevisionOf(s).value;
  const tried = triedLook(s.view);
  const look = lookAt(s.doc, place, tried.value);
  const to = { target, ...(id ? { id } : {}) };
  const set = (values: Partial<LookSettings>, final: boolean) => {
    if (!final) {
      tried.value = { ...tried.peek(), ...values };
      return;
    }
    run('look.set', { ...to, ...values });
    tried.value = null;
  };
  const clear = (keys: string[]) => run('look.set', { ...to, clear: keys });
  const [checked, setChecked] = useState<{ place: string; says: readonly string[] | null } | null>(null);
  const here = `${place.id} ${place.frame}`;
  const check = async (): Promise<void> => {
    setChecked({ place: here, says: null });
    const r = await runLong(s, 'look.exposure_check', { shots: [place.id], frame: place.frame });
    const [shot] = r?.ok ? (r.result as ExposureAnswer).shots : [];
    setChecked(shot ? { place: here, says: exposureWords(shot) } : null);
  };
  const own = ownLook(s, target, id);
  const label = (key: LookFieldName, text: string) => {
    const by = saidBy(s, place, key);
    const mine = own && own[key] !== undefined && by === target;
    return (
      <span class="look-label">
        {text}
        {by && (
          <button
            type="button"
            class={`look-by ${by} ${mine ? 'mine' : ''}`}
            title={
              mine
                ? 'Said here. Click to take it back'
                : `Comes from the ${by}: a change here goes for the ${target}`
            }
            disabled={!mine}
            onClick={() => clear([key])}
          >
            {WORDS[by]}
          </button>
        )}
      </span>
    );
  };
  return (
    <>
      <Panel title="Colour wheels" id="look-wheels">
        <div class="look-wheels">
          {WHEELS.map((w) => {
            const f = LOOK_FIELDS.find((x) => x.key === w.key)!;
            return (
              <div key={w.key}>
                <Wheel
                  label={w.label}
                  title={`${w.title}: drag for a colour, double click to reset`}
                  value={look[w.key]}
                  neutral={w.key === 'lift' ? 0 : 1}
                  reach={w.reach}
                  min={f.min}
                  max={f.max}
                  testId={`look-${w.key}`}
                  onChange={(v: Vec3, final) => set({ [w.key]: v }, final)}
                  onReset={() => clear([w.key])}
                />
                {label(w.key, '')}
              </div>
            );
          })}
        </div>
      </Panel>
      {GROUPS.map((g) => (
        <Panel key={g.title} title={g.title} id={`look-${g.title}`} defaultOpen={g.open}>
          {g.keys.map((key) => {
            const f = LOOK_FIELDS.find((x) => x.key === key)!;
            const value = look[key];
            const [min, max] = HAND[key] ?? [f.min, f.max];
            if (key === 'lut_amount' && !look.lut) return null;
            return (
              <div class="prop-row look-row" key={key} title={f.description}>
                <label>{label(key, f.label)}</label>
                <div>
                  {Array.isArray(value) ? (
                    <ColorField
                      value={[...value]}
                      testId={`look-${key}`}
                      onChange={(v, final) => set({ [key]: v as Vec3 }, final)}
                    />
                  ) : (
                    <NumberField
                      slider
                      integer={f.kind === 'INTEGER'}
                      value={Number(value)}
                      min={Math.min(min, Number(value))}
                      max={Math.max(max, Number(value))}
                      step={f.kind === 'INTEGER' ? 1 : (max - min) / 200}
                      precision={f.kind === 'INTEGER' ? 0 : 2}
                      testId={`look-${key}`}
                      onChange={(v, final) => set({ [key]: v }, final)}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </Panel>
      ))}
      <div class="look-foot">
        <p class="hint">{lookWords(look)}</p>
        <div class="stage-buttons">
          <button
            type="button"
            class="btn"
            title="Measures the picture: too dark, too bright, faces that cannot be read"
            data-testid="look-check"
            disabled={!place.id || checked?.says === null}
            onClick={() => void check()}
          >
            {checked?.says === null ? 'Measures…' : 'Check the exposure'}
          </button>
          <button
            type="button"
            class="btn"
            data-testid="look-clear"
            title={target === 'film' ? 'The film without a look' : 'Back to what comes from above'}
            onClick={() => clear(['all'])}
          >
            Take the {target}’s look back
          </button>
        </div>
        {checked?.says && checked.place === here && (
          <ul class="look-checked" role="status" data-testid="look-checked">
            {checked.says.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
