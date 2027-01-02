import { useMemo, useRef, useState } from 'preact/hooks';
import {
  LIGHT_RIGS,
  SET_TIMES_OF_DAY,
  linearHex,
  listHours,
  listRigs,
  readSet,
  shotScene,
  type RigRecord,
  type SetTimeOfDay,
  type ShotLight,
} from '@3d-editor/core';
import { run, runLong } from '../act';
import { shownFrame } from '../../editor/shown-frame';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Checkbox, EnumButtons, Panel, Row, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { actorOf, actorsIn, lookOf } from '../creator/draft';
import { placeNow, type ShotPlace } from '../look/shown-shot';
import { StudioView } from '../studio/StudioPicture';
import { Dial, HexField, Tile, wordOptions } from '../studio/parts';
import type { PersonLook } from '../studio/protocol';
import '../stage.css';
import '../look/look.css';
import '../sets/sets.css';
import './light.css';

/*
 * The Light panel (docs/film-interface.md, "Light"): the hour of the shot, its scene or the whole film with
 * the sun on a dial, light rigs shown on the character they are for, the light laid by itself, and every
 * lamp that burns in the shot with who changes it.
 */

type Target = 'film' | 'scene' | 'shot';

export function LightPanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  void filmRevisionOf(s).value;
  const frame = shownFrame(s);
  const place = placeNow(s, frame) ?? { id: '', name: '', camera: null, frame, scene: '' };
  const [wanted, setTarget] = useState<Target>('shot');
  // the most that is there: a shot, its scene, else the film
  const target: Target =
    wanted === 'shot' && place.id ? 'shot' : wanted !== 'film' && place.scene ? 'scene' : 'film';
  return (
    <div class="stage-panel light-panel" data-testid="light-panel">
      <div class="stage-title">
        <b>{place.name || 'No shot here'}</b>
        <EnumButtons
          testId="light-target"
          title="What gets the hour and the rigs added here"
          value={target}
          options={(['film', 'scene', 'shot'] as const)
            .filter((t) => t === 'film' || (t === 'scene' ? place.scene : place.id))
            .map((t) => ({
              value: t,
              label: { film: 'Film', scene: `Scene ${place.scene}`, shot: 'Shot' }[t],
            }))}
          onChange={setTarget}
        />
      </div>
      <Hours s={s} place={place} target={target} />
      <Faces s={s} place={place} target={target} />
      <Lamps s={s} place={place} />
    </div>
  );
}

const where = (target: Target, place: ShotPlace): { shot?: string; scene?: string } =>
  target === 'shot' ? { shot: place.id } : target === 'scene' ? { scene: place.scene } : {};

// ------------------------------------------------------------------ the hour

/** Colours of the sky and the sun for hours that leave them to the set. */
const SKY: Record<
  string,
  { zenith: string; horizon: string; ground: string; sun: string; elevation: number }
> = {
  DAY: { zenith: '#3f82d8', horizon: '#c4def0', ground: '#8a9a78', sun: '#fff3d0', elevation: 48 },
  GOLDEN: { zenith: '#5a86c4', horizon: '#ffd08c', ground: '#93794f', sun: '#ffc070', elevation: 12 },
  DAWN: { zenith: '#7d95cf', horizon: '#f6c4bd', ground: '#7a7480', sun: '#ffc6a4', elevation: 4 },
  DUSK: { zenith: '#38457f', horizon: '#d98e86', ground: '#453f56', sun: '#ff9a76', elevation: -4 },
  NIGHT: { zenith: '#0c1836', horizon: '#263c62', ground: '#18202e', sun: '#dfe8ff', elevation: 40 },
  OVERCAST: { zenith: '#a4aeb6', horizon: '#c8ced1', ground: '#83897f', sun: '', elevation: 40 },
  STORM: { zenith: '#3b444f', horizon: '#6d7a83', ground: '#3b4347', sun: '', elevation: 40 },
};

/** An hour as a small sky: its colours, and the sun or moon where it stands. */
function SkyPicture({ t }: { t: SetTimeOfDay }) {
  const base = SKY[t.light] ?? SKY.DAY;
  const c = {
    ...base,
    ...(t.zenith ? { zenith: t.zenith } : {}),
    ...(t.horizon ? { horizon: t.horizon } : {}),
  };
  const ground = t.ground ?? c.ground;
  const up = t.elevation ?? base.elevation;
  const sun = base.sun && (t.sun ?? base.sun);
  const y = 38 - Math.min(30, up * 0.55);
  const id = `sky-${t.id}`;
  return (
    <svg viewBox="0 0 80 52" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color={c.zenith} />
          <stop offset="0.78" stop-color={c.horizon} />
        </linearGradient>
        <radialGradient id={`${id}-sun`}>
          <stop offset="0.2" stop-color={sun || '#fff'} stop-opacity="0.75" />
          <stop offset="1" stop-color={sun || '#fff'} stop-opacity="0" />
        </radialGradient>
      </defs>
      <rect width="80" height="52" fill={`url(#${id})`} />
      {t.light === 'NIGHT' &&
        [
          [12, 8],
          [24, 15],
          [38, 6],
          [50, 17],
          [70, 9],
          [9, 22],
          [64, 24],
        ].map(([x, z]) => <circle key={x} cx={x} cy={z} r="0.7" fill="#fff" opacity="0.8" />)}
      {sun && (
        <>
          <circle cx="54" cy={y} r="17" fill={`url(#${id}-sun)`} />
          <circle cx="54" cy={y} r="4.2" fill={t.light === 'NIGHT' ? '#f3f6ff' : '#fffbe9'} />
        </>
      )}
      <path d="M0 40 Q22 33 44 39 T80 37 V52 H0Z" fill={ground} />
      {t.id === 'FOG' && <rect y="22" width="80" height="30" fill="#d9dedf" opacity="0.72" />}
      {t.id === 'STORM' && <path d="M14 14h30l8 5-14 4H20z" fill="#252c35" opacity="0.8" />}
    </svg>
  );
}

function Hours({ s, place, target }: { s: ProjectSession; place: ShotPlace; target: Target }) {
  const hours = listHours(s.doc);
  const of = (t: Target) =>
    hours.find((h) =>
      t === 'shot'
        ? 'shot' in h.target && h.target.shot === place.id
        : 'scene' in h.target && h.target.scene === place.scene,
    )?.hour;
  // what holds in the shot: its own hour, else that of its scene
  const holds = target === 'film' ? undefined : target === 'shot' ? (of('shot') ?? of('scene')) : of('scene');
  const own = target === 'film' ? undefined : of(target);
  const id = target === 'shot' ? place.id : target === 'scene' ? place.scene : undefined;
  const world = s.doc.getWorld();
  const shown = place.id ? (shotScene(s.doc, place.id)?.world(world) ?? world) : world;
  const sun = {
    azimuth: own?.sun_azimuth ?? null,
    elevation: Math.round((shown.sun_elevation * 180) / Math.PI),
  };
  const set = (values: Record<string, unknown>) => {
    const time = holds && SET_TIMES_OF_DAY[holds.time] ? holds.time : 'AFTERNOON';
    const { sun_azimuth, sun_elevation, mist, brightness } = own ?? {};
    run('set.time_of_day', {
      target: target === 'film' ? 'project' : target,
      ...(id ? { id } : {}),
      ...Object.fromEntries(
        Object.entries({ time, sun_azimuth, sun_elevation, mist, brightness, ...values }).filter(
          ([, v]) => v !== undefined,
        ),
      ),
    });
  };
  const [moving, setMoving] = useState<Record<string, number>>({});
  const dial = (key: 'mist' | 'brightness') => (v: number, final: boolean) => {
    setMoving(final ? {} : { [key]: v });
    if (final) set({ [key]: v });
  };
  return (
    <Panel title="Hour and weather" id="light-hours">
      <div class="look-tiles light-hours">
        {Object.values(SET_TIMES_OF_DAY).map((t) => (
          <Tile
            key={t.id}
            label={t.label}
            title={t.description}
            on={holds?.time === t.id}
            testId={`light-time-${t.id}`}
            onClick={() => set({ time: t.id, sun_azimuth: undefined, sun_elevation: undefined })}
          >
            <SkyPicture t={t} />
          </Tile>
        ))}
      </div>
      {target === 'scene' && place.scene && <Seasons s={s} scene={place.scene} />}
      {own && !SET_TIMES_OF_DAY[own.time] && (
        <p class="hint">The scene has the light of its set, in another season.</p>
      )}
      {own && SET_TIMES_OF_DAY[own.time] && (
        <>
          <Row label="The sun" title="Where it stands: in the middle right above, at the rim on the horizon">
            <SunDial
              azimuth={sun.azimuth}
              elevation={sun.elevation}
              onChange={(sun_azimuth, sun_elevation) => set({ sun_azimuth, sun_elevation })}
            />
          </Row>
          <Dial
            label="Mist"
            title="Besides that of the hour"
            value={moving.mist ?? own.mist ?? 0}
            min={0}
            max={1}
            testId="light-mist"
            onChange={dial('mist')}
          />
          <Dial
            label="Brightness"
            title="Of sun and sky"
            value={moving.brightness ?? own.brightness ?? 1}
            min={0.1}
            max={3}
            testId="light-brightness"
            onChange={dial('brightness')}
          />
          <div class="stage-buttons">
            <button
              type="button"
              class="btn"
              data-testid="light-hour-remove"
              onClick={() => run('set.time_of_day', { target, id, remove: true })}
            >
              Back to the hour of the {target === 'shot' ? 'scene' : 'set'}
            </button>
          </div>
        </>
      )}
      {target === 'shot' && !own && holds && SET_TIMES_OF_DAY[holds.time] && (
        <p class="hint">
          {SET_TIMES_OF_DAY[holds.time]?.label ?? holds.time}, from scene {place.scene}. An hour chosen here
          is this shot’s alone.
        </p>
      )}
      {target === 'film' && (
        <p class="hint">The sets are built anew for the hour. Scenes with an hour of their own keep it.</p>
      )}
    </Panel>
  );
}

const WEATHERS = [
  { value: 'DRY', label: 'As it is' },
  { value: 'RAIN', label: 'Rain' },
  { value: 'AFTER_RAIN', label: 'After the rain' },
  { value: 'SNOW', label: 'Snow falls' },
  { value: 'SNOWED_IN', label: 'Snowed in' },
  { value: 'THAW', label: 'Thaw' },
];
const SEASONS = ['SPRING', 'SUMMER', 'AUTUMN', 'WINTER'];

/** The weather and the season of one scene. */
function Seasons({ s, scene }: { s: ProjectSession; scene: string }) {
  const info = s.doc.getFilm().scenes[scene];
  const set = info?.set ? readSet(s.doc, info.set) : null;
  return (
    <>
      <Row label="Weather" title="What falls and lies, with the light and the clouds that go with it">
        <SelectField
          testId="light-weather"
          value={info?.weather?.kind ?? 'DRY'}
          options={WEATHERS}
          onChange={(kind) => run('set.weather', { kind, scene })}
        />
      </Row>
      {set && (
        <Row label="Season" title="The set stays as it is for the other scenes">
          <SelectField
            testId="light-season"
            value={info?.hour?.season ?? String(set.info.params.season ?? 'SUMMER')}
            options={wordOptions(SEASONS)}
            onChange={(season) => run('set.time_of_day', { season, target: 'scene', id: scene })}
          />
        </Row>
      )}
    </>
  );
}

/** The sky seen from above: the direction is where the sun stands, the way from the rim how high. */
function SunDial(p: {
  azimuth: number | null;
  elevation: number;
  onChange: (azimuth: number, elevation: number) => void;
}) {
  const box = useRef<SVGSVGElement>(null);
  const [moving, setMoving] = useState<{ azimuth: number; elevation: number } | null>(null);
  const now = moving ?? { azimuth: p.azimuth ?? 60, elevation: Math.max(1, Math.min(89, p.elevation)) };
  const r = (1 - now.elevation / 90) * 40;
  // 0: in front of the set, which is below here; 90: to its right
  const a = (now.azimuth * Math.PI) / 180;
  const at = (e: PointerEvent) => {
    const b = box.current!.getBoundingClientRect();
    const x = ((e.clientX - b.left) / b.width - 0.5) * 100;
    const y = ((e.clientY - b.top) / b.height - 0.5) * 100;
    return {
      azimuth: Math.round((Math.atan2(x, y) * 180) / Math.PI),
      elevation: Math.round(Math.max(1, Math.min(89, (1 - Math.min(1, Math.hypot(x, y) / 40)) * 90))),
    };
  };
  const step = (azimuth: number, elevation: number) =>
    p.onChange(((azimuth + 540) % 360) - 180, Math.max(1, Math.min(89, elevation)));
  return (
    <div class="light-dial">
      <svg
        ref={box}
        viewBox="-50 -50 100 100"
        role="slider"
        tabIndex={0}
        aria-label="Where the sun stands"
        aria-valuetext={`${now.azimuth}° round, ${now.elevation}° high`}
        data-testid="light-sun"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setMoving(at(e));
        }}
        onPointerMove={(e) => moving && setMoving(at(e))}
        onPointerUp={() => {
          if (moving) p.onChange(moving.azimuth, moving.elevation);
          setMoving(null);
        }}
        onPointerCancel={() => setMoving(null)}
        onKeyDown={(e) => {
          const d = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key];
          if (!d) return;
          e.preventDefault();
          e.stopPropagation();
          step(now.azimuth + d[0], now.elevation + d[1]);
        }}
      >
        <circle r="40" class="sky" />
        <circle r="20" class="ring" />
        <path d="M-40 0H40M0 -40V40" class="ring" />
        <text y="48.5">front</text>
        <rect x="-6" y="-3.5" width="12" height="7" rx="1" class="set" />
        <line x2={Math.sin(a) * r} y2={Math.cos(a) * r} class="ray" />
        <circle cx={Math.sin(a) * r} cy={Math.cos(a) * r} r="5.5" class="sun" />
      </svg>
      <span>
        {now.elevation}° high
        {p.azimuth === null && !moving ? '' : `, ${now.azimuth}° round`}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ light on people

function Faces({ s, place, target }: { s: ProjectSession; place: ShotPlace; target: Target }) {
  const people = actorsIn(s.doc);
  const active = actorOf(s.doc, s.state.$activeId.value);
  const [chosen, choose] = useState<string>('');
  const who = active ?? people.find((p) => p.id === chosen) ?? people[0];
  const look = (who && lookOf(s.doc, who)) ?? PLAIN;
  const rigs = listRigs(s.doc).filter((r) => burnsIn(r, place));
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Panel title="Light on people" id="light-rigs">
        {who ? (
          <>
            <Row label="Whom">
              <SelectField
                testId="light-who"
                value={who.id}
                options={people.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(id) => {
                  choose(id);
                  s.state.selectedIds = [id];
                  s.state.activeId = id;
                }}
              />
            </Row>
            <div class="look-tiles light-rigs">
              {Object.values(LIGHT_RIGS).map((r) => (
                <Tile
                  key={r.id}
                  label={r.label}
                  title={r.description}
                  testId={`light-rig-${r.id}`}
                  on={rigs.some((x) => x.info.rig === r.id && x.info.subjects.includes(who.id))}
                  onClick={() =>
                    run('light_rig.add', {
                      rig: r.id,
                      subject: who.id,
                      ...where(target, place),
                      frame: Math.round(place.frame),
                    })
                  }
                >
                  <StudioView
                    wish={{ kind: 'person', ...look, view: 'bust', rig: r.id, turn: 14 }}
                    width={96}
                    height={84}
                    label={r.label}
                  />
                </Tile>
              ))}
            </div>
          </>
        ) : (
          <p class="hint">Rigs are laid for people: put somebody into the scene first.</p>
        )}
        {place.scene && (
          <div class="stage-buttons">
            <button
              type="button"
              class="btn primary"
              data-testid="light-auto"
              disabled={busy}
              title="Measures every shot of the scene and adds to each face what it lacks; rigs changed by hand stay"
              onClick={() => {
                setBusy(true);
                void runLong(s, 'light_rig.auto', { scene: place.scene }).then(() => setBusy(false));
              }}
            >
              {busy ? 'Measuring the shots…' : `Light scene ${place.scene} by itself`}
            </button>
          </div>
        )}
      </Panel>
      {rigs.length > 0 && (
        <Panel title={`Rigs that burn here (${rigs.length})`} id="light-used">
          {rigs.map((r) => (
            <Rig key={r.root} s={s} r={r} />
          ))}
        </Panel>
      )}
    </>
  );
}

const PLAIN: PersonLook = { spec: { kind: 'woman' } };

const burnsIn = (r: RigRecord, place: ShotPlace): boolean =>
  (!r.info.scenes.length && !r.info.shots.length) ||
  r.info.shots.includes(place.id) ||
  r.info.scenes.includes(place.scene);

function Rig({ s, r }: { s: ProjectSession; r: RigRecord }) {
  const [moving, setMoving] = useState<Record<string, number>>({});
  const { info } = r;
  const auto = !LIGHT_RIGS[info.rig];
  const slide = (key: string) => (v: number, final: boolean) => {
    setMoving(final ? {} : { [key]: v });
    if (final) run('light_rig.update', { name: r.root, [key]: v });
  };
  const select = () => {
    s.state.selectedIds = r.lamps.map((l) => l.id);
    s.state.activeId = r.lamps[0]?.id ?? r.root;
  };
  return (
    <div class="light-rig" data-testid={`light-used-${info.rig}`}>
      <div class="light-rig-head">
        <button type="button" class="face-event" title="Select its lamps" onClick={select}>
          {r.name}
        </button>
        <span class="hint">
          {info.shots.length
            ? `${info.shots.length} ${info.shots.length === 1 ? 'shot' : 'shots'}`
            : info.scenes.length
              ? `scene ${info.scenes.join(', ')}`
              : 'everywhere'}
        </span>
        <button
          type="button"
          class="btn icon"
          aria-label={`Take ${r.name} away`}
          title="Take it away"
          data-testid="light-rig-remove"
          onClick={() => run('light_rig.remove', { name: r.root })}
        >
          <Icon name="trash" size={12} />
        </button>
      </div>
      {!auto && (
        <>
          <Dial
            label="Strength"
            value={moving.intensity ?? info.intensity}
            min={0}
            max={4}
            testId="light-rig-intensity"
            onChange={slide('intensity')}
          />
          <Dial
            label="Warmth"
            title="Blue to orange"
            value={moving.warmth ?? info.warmth}
            min={-1}
            max={1}
            testId="light-rig-warmth"
            onChange={slide('warmth')}
          />
          <Row label="Key from">
            <EnumButtons
              value={info.side > 0 ? 'RIGHT' : 'LEFT'}
              options={[
                { value: 'LEFT', label: 'Left' },
                { value: 'RIGHT', label: 'Right' },
              ]}
              onChange={(side) => run('light_rig.update', { name: r.root, side })}
            />
          </Row>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ every lamp of the shot

const MOST = 40;

function Lamps({ s, place }: { s: ProjectSession; place: ShotPlace }) {
  const { doc } = s;
  const revision = `${sceneRevisionOf(s).value} ${filmRevisionOf(s).value}`;
  const lamps = useMemo(() => {
    const view = shotScene(doc, place.id || null);
    const ofRigs = new Set(listRigs(doc).flatMap((r) => r.lamps.map((l) => l.id)));
    return doc
      .listObjects()
      .filter((o) => o.type === 'LIGHT' && o.data && !ofRigs.has(o.id))
      .filter((o) => !view?.hides(o) && !(view?.hidden(o) ?? o).hide_render)
      .map((o) => ({ o, light: doc.getLight(o.data!)! }))
      .filter((x) => x.light)
      .sort(
        (a, b) =>
          Number(b.light.type === 'SUN') - Number(a.light.type === 'SUN') || b.light.energy - a.light.energy,
      );
  }, [revision, place.id]);
  const film = doc.getFilm();
  const scene = place.scene ? (film.scenes[place.scene]?.lights ?? {}) : {};
  const shot = place.id ? doc.getShotFilm(place.id).lights : {};
  return (
    <Panel title={`Lamps in this shot (${lamps.length})`} id="light-lamps" defaultOpen={false}>
      {!lamps.length && <p class="hint">None but the sky and the rigs above.</p>}
      {lamps.slice(0, MOST).map(({ o, light }) => (
        <Lamp
          key={o.id}
          s={s}
          place={place}
          id={o.id}
          name={o.name}
          color={[...light.color]}
          scene={scene[o.id]}
          shot={shot[o.id]}
        />
      ))}
      {lamps.length > MOST && <p class="hint">And {lamps.length - MOST} weaker ones.</p>}
    </Panel>
  );
}

function Lamp(p: {
  s: ProjectSession;
  place: ShotPlace;
  id: string;
  name: string;
  color: number[];
  scene?: ShotLight;
  shot?: ShotLight;
}) {
  const [gain, setGain] = useState<number | null>(null);
  const says = { ...p.scene, ...p.shot };
  const here = { light: p.id, ...(p.place.id ? { shot: p.place.id } : { scene: p.place.scene }) };
  const can = !!(p.place.id || p.place.scene);
  const by =
    p.shot && Object.keys(p.shot).length ? 'Shot' : p.scene && Object.keys(p.scene).length ? 'Scene' : '';
  return (
    <div class="light-lamp" data-testid={`light-lamp-${p.name}`}>
      <Checkbox
        value={!says.mute}
        onChange={(on) => can && run('light_rig.shot_light', { ...here, mute: !on })}
      />
      <button
        type="button"
        class="face-event"
        title="Select the lamp"
        onClick={() => {
          p.s.state.selectedIds = [p.id];
          p.s.state.activeId = p.id;
        }}
      >
        {p.name}
      </button>
      {by && (
        <button
          type="button"
          class={`look-by ${by === 'Shot' ? 'mine' : ''}`}
          disabled={by !== 'Shot'}
          title={
            by === 'Shot'
              ? 'Changed in this shot. Click to take it back'
              : `Changed by scene ${p.place.scene}`
          }
          onClick={() => run('light_rig.shot_light', here)}
        >
          {by}
        </button>
      )}
      <Dial
        label=""
        title="Factor of its strength in this shot"
        value={gain ?? says.gain ?? 1}
        min={0}
        max={Math.max(4, says.gain ?? 1)}
        onChange={(v, final) => {
          setGain(final ? null : v);
          if (final && can) run('light_rig.shot_light', { ...here, gain: v });
        }}
      />
      <HexField
        label={`${p.name}: its colour in this shot`}
        value={linearHex((says.color ?? p.color) as [number, number, number])}
        onChange={(color, final) => final && can && run('light_rig.shot_light', { ...here, color })}
      />
    </div>
  );
}
