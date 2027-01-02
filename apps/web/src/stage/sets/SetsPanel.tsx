import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  readSet,
  SET_KINDS,
  SET_LIGHTS,
  SET_PALETTE_NAMES,
  SET_PROPS,
  filmScenes,
  listSets,
  setPiece,
  setRequestOf,
  type SetRecord,
  type SetSpot,
  type Vec3,
} from '@3d-editor/core';
import { viewport } from '../../editor/editor';
import { run, runLong, runResult } from '../act';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { clonePose } from '../../viewport/navigation';
import { showSet } from '../../viewport/stage-shot';
import { Checkbox, Panel, Row, SelectField } from '../../ui/fields/fields';
import { OperatorPanel, type OperatorGroup } from '../../ui/operators/OperatorPanel';
import { jsonSchemaOf } from '../../ui/operators/schemas';
import type { PanelProps } from '../../ui/panels';
import { actorOf } from '../creator/draft';
import { StudioView } from '../studio/StudioPicture';
import { dragMade } from '../studio/drag';
import { Dial, Tile, inWords, wordOptions } from '../studio/parts';
import { setNow, spotsShown } from './places';
import { StrewPanel } from './StrewPanel';
import '../stage.css';
import '../look/look.css';
import './sets.css';

/*
 * The Sets panel (docs/film-interface.md, "Building a set"): a place chosen by its picture, seen from its
 * camera spots while one changes it, then its marks and cameras to be used, things to put in it, and more
 * strewn over it.
 */

/** What a set is made from, as `set.create` and `set.update` take it. */
interface Request {
  kind: string;
  variant: string;
  seed: number;
  size?: number;
  season?: string;
  density?: number;
  age?: number;
  mist?: number;
  light?: string;
  palette?: string;
  params: Record<string, unknown>;
}

const fresh = (kind: string, seed = 1): Request => ({
  kind,
  variant: Object.keys(SET_KINDS[kind].variants)[0],
  seed,
  params: {},
});

export function SetsPanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  void filmRevisionOf(s).value;
  const sets = listSets(s.doc);
  const [chosen, choose] = useState<string | null>(() => setNow(s)?.root ?? null);
  const set = sets.find((x) => x.root === chosen) ?? null;
  // the set of what is selected becomes the one the panel is about
  const active = s.state.$activeId.value;
  useEffect(() => {
    const mine = sets.find(
      (x) => x.root === active || x.collection === s.doc.getObject(active ?? '')?.collection,
    );
    if (mine) choose(mine.root);
  }, [active]);
  return (
    <div class="stage-panel sets-panel" data-testid="sets-panel">
      <div class="stage-title">
        <SelectField
          testId="sets-target"
          title="A new place, or one of the project"
          value={set?.root ?? ''}
          options={[{ value: '', label: 'New set' }, ...sets.map((x) => ({ value: x.root, label: x.name }))]}
          onChange={(v) => choose(v || null)}
        />
      </div>
      {/* another set: another form */}
      <Wizard key={set?.root ?? 'new'} s={s} set={set} onMade={choose} />
      {set && <Spots s={s} set={set} />}
      <Props s={s} set={set} />
      {set && <StrewPanel key={`strew ${set.root}`} s={s} set={set} />}
      {set && <OperatorPanel key={`more ${set.root}`} s={s} id="sets-more" groups={moreOf(set)} />}
    </div>
  );
}

// ------------------------------------------------------------------ the place

function Wizard({
  s,
  set,
  onMade,
}: {
  s: ProjectSession;
  set: SetRecord | null;
  onMade: (root: string) => void;
}) {
  const stored = useMemo<Request | null>(() => {
    if (!set) return null;
    const { palette, ...r } = setRequestOf(set) as Request & { palette?: unknown };
    return { ...r, ...(typeof palette === 'string' ? { palette } : {}) };
  }, [set && JSON.stringify(set.info)]);
  const [draft, setDraft] = useState<Request>(() => stored ?? fresh('FOREST'));
  // it was changed from elsewhere (another device, undo): the form shows what is
  useEffect(() => {
    if (stored) setDraft(stored);
  }, [stored]);
  const [camera, setCamera] = useState(0);
  const [views, setViews] = useState(0);
  const [scene, setScene] = useState('');
  const kind = SET_KINDS[draft.kind];
  const scenes = filmScenes(s.doc);
  const change = (r: Partial<Request>) => setDraft({ ...draft, ...r });
  const { light, ...others } = draft;
  const made = { ...others, ...(light && !kind.own_sky ? { light } : {}) };
  const differs = stored && JSON.stringify(stored) !== JSON.stringify(draft);
  const own = useMemo(
    () =>
      Object.entries(
        (jsonSchemaOf(kind.schema) as { properties?: Record<string, OwnField> }).properties ?? {},
      ),
    [kind],
  );
  const variant = kind.variants[draft.variant];
  const basics = { ...kind.basics, ...variant?.basics };
  const defaults = variant?.params ?? {};
  const build = async () => {
    if (set) {
      const { kind: _, light: __, ...rest } = draft;
      await runLong(s, 'set.update', { set: set.root, ...rest });
      return;
    }
    const r = await runLong(s, 'set.create', { ...made, ...(scene ? { scene } : {}) });
    const root = r?.ok ? (r.result as { root?: string }).root : undefined;
    if (!root) return;
    standBefore(s, root);
    onMade(root);
  };
  return (
    <>
      <div class="sets-seen">
        <div class="creator-picture" data-testid="sets-preview" data-camera={camera}>
          <StudioView
            wish={{ kind: 'set', params: made, camera }}
            width={384}
            height={216}
            wait={250}
            first
            label={`${kind.name}, ${inWords(draft.variant)}`}
            onDrawn={(p) => setViews(p.facts?.cameras ?? 0)}
          />
          {views > 1 && (
            <button
              type="button"
              class="btn sets-turn"
              data-testid="sets-view-next"
              title="The next of its camera spots"
              onClick={() => setCamera((camera + 1) % views)}
            >
              View {(camera % views) + 1}/{views}
            </button>
          )}
        </div>
        <div class="sets-do">
          <button
            type="button"
            class="btn"
            data-testid="sets-another"
            title="Another place of the same sort"
            onClick={() => change({ seed: draft.seed + 1 })}
          >
            Another one
          </button>
          {!set && scenes.length > 0 && (
            <SelectField
              value={scene}
              testId="sets-scene"
              title="The scene of the script that plays there: only its shots see it, at the hour of its heading"
              options={[
                { value: '', label: 'For the whole film' },
                ...scenes.map((x) => ({
                  value: x.number,
                  label: `Scene ${x.number}: ${x.place || x.heading}`,
                })),
              ]}
              onChange={setScene}
            />
          )}
          <button
            type="button"
            class="btn primary"
            data-testid="sets-build"
            disabled={!!set && !differs}
            title={set ? 'What somebody moved, deleted or coloured by hand stays so' : undefined}
            onClick={() => void build()}
          >
            {set ? 'Change the set' : 'Build it'}
          </button>
        </div>
      </div>
      {!set && (
        <Panel title="Where" id="sets-kinds">
          <div class="look-tiles">
            {Object.values(SET_KINDS).map((k) => (
              <Tile
                key={k.id}
                label={k.name}
                title={k.description}
                on={k.id === draft.kind}
                testId={`sets-kind-${k.id}`}
                onClick={() => {
                  setCamera(0);
                  setDraft(fresh(k.id));
                }}
              >
                <StudioView
                  wish={{ kind: 'set', params: { ...fresh(k.id) }, camera: 0 }}
                  width={128}
                  height={72}
                  label={k.name}
                />
              </Tile>
            ))}
          </div>
        </Panel>
      )}
      <Panel title="What it is like" id="sets-like">
        <Row label="Which">
          <SelectField
            value={draft.variant}
            testId="sets-variant"
            title={variant?.note}
            options={wordOptions(Object.keys(kind.variants))}
            onChange={(v) => {
              setCamera(0);
              setDraft({ ...fresh(draft.kind, draft.seed), variant: v });
            }}
          />
        </Row>
        <Dial
          label="Seed"
          title="Another seed, another place of the same sort"
          integer
          value={draft.seed}
          min={0}
          max={1_000_000}
          testId="sets-seed"
          onChange={(seed, final) => final && change({ seed })}
        />
        {!set && !kind.own_sky && (
          <Row label="Hour, weather" title="Left open, the heading of the scene says it">
            <SelectField
              value={draft.light ?? ''}
              testId="sets-light"
              options={[
                { value: '', label: scene ? 'As the script says' : 'As usual there' },
                ...wordOptions(SET_LIGHTS),
              ]}
              onChange={(v) => change({ light: v || undefined })}
            />
          </Row>
        )}
        {kind.seasons.length > 1 && (
          <Row label="Season">
            <SelectField
              value={draft.season ?? basics.season}
              testId="sets-season"
              options={wordOptions(kind.seasons)}
              onChange={(season) => change({ season })}
            />
          </Row>
        )}
        <Row label="Colours">
          <SelectField
            value={draft.palette ?? 'NATURAL'}
            testId="sets-palette"
            options={wordOptions(SET_PALETTE_NAMES)}
            onChange={(palette) => change({ palette })}
          />
        </Row>
        <Kept
          label="Size"
          title="Width of the playing area"
          unit=" m"
          value={draft.size ?? basics.size}
          min={kind.size[0]}
          max={kind.size[1]}
          onChange={(size) => change({ size: Math.round(size) })}
        />
        <Kept
          label="Fullness"
          title="How much grows, lies and stands about"
          value={draft.density ?? basics.density}
          min={0}
          max={2}
          onChange={(density) => change({ density })}
        />
        <Kept
          label="Age"
          title="New and tidy to old, worn, overgrown"
          value={draft.age ?? basics.age}
          min={0}
          max={1}
          onChange={(age) => change({ age })}
        />
        <Kept
          label="Mist"
          value={draft.mist ?? basics.mist}
          min={0}
          max={1}
          onChange={(mist) => change({ mist })}
        />
        {own
          .filter(([name]) => name !== 'light')
          .map(([name, f]) => (
            <Own
              key={`${draft.kind} ${draft.variant} ${name}`}
              name={name}
              field={f}
              value={draft.params[name] ?? defaults[name] ?? f.default}
              onChange={(v) => change({ params: { ...draft.params, [name]: v } })}
            />
          ))}
      </Panel>
    </>
  );
}

/** A slider whose value is taken over when it is let go: each value is a whole place to draw. */
function Kept(p: Omit<Parameters<typeof Dial>[0], 'onChange'> & { onChange: (v: number) => void }) {
  const [moving, setMoving] = useState<number | null>(null);
  return (
    <Dial
      {...p}
      value={moving ?? p.value}
      onChange={(v, final) => {
        setMoving(final ? null : v);
        if (final) p.onChange(v);
      }}
    />
  );
}

interface OwnField {
  type?: string;
  enum?: (string | number)[];
  anyOf?: { const?: string | number }[];
  minimum?: number;
  maximum?: number;
  default?: unknown;
  description?: string;
}

/** A parameter of the kind alone, by what its schema says of it. */
function Own({
  name,
  field: f,
  value,
  onChange,
}: {
  name: string;
  field: OwnField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const label = inWords(name);
  const choices = f.enum ?? f.anyOf?.map((x) => x.const).filter((x) => x !== undefined);
  if (choices)
    return (
      <Row label={label} title={f.description}>
        <SelectField
          value={String(value ?? '')}
          title={f.description}
          options={choices.map((c) => ({ value: String(c), label: inWords(String(c)) }))}
          onChange={(v) => onChange(choices.find((c) => String(c) === v))}
        />
      </Row>
    );
  if (f.type === 'boolean')
    return (
      <Row label={label} title={f.description}>
        <Checkbox value={!!value} onChange={onChange} />
      </Row>
    );
  if ((f.type === 'number' || f.type === 'integer') && f.minimum !== undefined && f.maximum !== undefined)
    return (
      <Kept
        label={label}
        title={f.description}
        integer={f.type === 'integer'}
        value={Number(value ?? f.minimum)}
        min={f.minimum}
        max={f.maximum}
        onChange={onChange}
      />
    );
  return null;
}

// ------------------------------------------------------------------ places

function Spots({ s, set }: { s: ProjectSession; set: SetRecord }) {
  const shown = spotsShown(s.view);
  useEffect(() => {
    shown.value = { set: set.root, hover: '' };
    return () => (shown.value = null);
  }, [set.root]);
  const hover = (name: string) => (shown.value = { set: set.root, hover: name });
  const actor = actorOf(s.doc, s.state.$activeId.value);
  const marks = set.spots.filter((x) => x.kind === 'mark');
  const cameras = set.spots.filter((x) => x.kind === 'camera');
  const list = (spots: SetSpot[], button: (x: SetSpot) => preact.ComponentChildren) => (
    <ul class="sets-spots">
      {spots.map((x) => (
        <li key={x.name} title={x.note} onPointerEnter={() => hover(x.name)} onPointerLeave={() => hover('')}>
          <span>{inWords(x.name)}</span>
          {button(x)}
        </li>
      ))}
    </ul>
  );
  return (
    <Panel title="Marks and cameras" id="sets-spots">
      {list(marks, (x) => (
        <>
          <button
            type="button"
            class="btn"
            data-testid={`sets-mark-${x.name}`}
            disabled={!actor}
            title={
              actor
                ? `${actor.name} stands there, keyed at this frame when it moves`
                : 'Select a character first'
            }
            onClick={() => actor && standAt(s, actor.id, x)}
          >
            {actor ? `${actor.name} here` : 'Stand here'}
          </button>
          <button
            type="button"
            class="btn"
            title="The 3D cursor goes there: what is added next stands on it"
            onClick={() => (s.state.cursorLocation = [...x.at] as Vec3)}
          >
            Cursor
          </button>
        </>
      ))}
      {list(cameras, (x) => (
        <button
          type="button"
          class="btn"
          data-testid={`sets-camera-${x.name}`}
          title="Look through a camera at this place"
          onClick={() => lookFrom(s, set, x)}
        >
          Look
        </button>
      ))}
    </Panel>
  );
}

/** Puts an actor on a mark, turned the way the mark faces; a channel that is keyed gets a key at this frame. */
export function standAt(s: ProjectSession, actor: string, spot: Pick<SetSpot, 'at' | 'yaw'>): void {
  const o = s.doc.getObject(actor);
  if (!o) return;
  run('object.transform_set', {
    objects: [actor],
    location: spot.at.map((x) => Math.round(x * 1000) / 1000),
    rotation_euler: [o.rotation_euler[0], o.rotation_euler[1], spot.yaw],
  });
}

/** The viewport looks at a set from its first camera spot: what the preview showed. */
function standBefore(s: ProjectSession, root: string): void {
  const e = viewport.engine;
  const spot = readSet(s.doc, root)?.spots.find((x) => x.kind === 'camera' && x.look);
  if (!e || !spot?.look) return;
  s.view.cameraView.value = false;
  showSet(s, root);
  const [dx, dy, dz] = [0, 1, 2].map((a) => spot.at[a] - spot.look![a]);
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 0.1) return;
  const pose = clonePose(e.pose);
  pose.target.set(...spot.look);
  pose.distance = distance;
  pose.yaw = Math.atan2(dx, -dy);
  pose.pitch = Math.asin(dz / distance);
  pose.ortho = false;
  // a little wider than the camera: the viewport is often narrow
  pose.fovY = 2 * Math.atan(18 / Math.min(35, spot.lens ?? 35));
  e.setPose(pose);
}

/** Looks through the set's camera at a spot, or through one put there. */
function lookFrom(s: ProjectSession, set: SetRecord, spot: SetSpot): void {
  let id = setPiece(s.doc, set.root, `camera:${spot.name}`)?.id ?? null;
  if (!id) {
    const r = runResult('object.camera_add', {
      location: spot.at,
      name: `${set.name} ${inWords(spot.name)}`,
    });
    id = s.state.activeId;
    if (!r?.ok || !id) return;
    if (spot.look) run('object.look_at', { objects: [id], target: spot.look });
    if (spot.lens) run('camera.properties_set', { lens: spot.lens });
  }
  s.state.selectedIds = [id];
  s.state.activeId = id;
  s.view.followShots.value = false;
  run('view3d.object_as_camera', {});
}

// ------------------------------------------------------------------ things

const CATEGORIES = [...new Set([...SET_PROPS.values()].map((p) => p.category))];

function Props({ s, set }: { s: ProjectSession; set: SetRecord | null }) {
  const [category, setCategory] = useState<string>('PLANTS');
  const [find, setFind] = useState('');
  const words = find.trim().toLowerCase();
  const props = [...SET_PROPS.values()].filter((p) =>
    words ? `${p.name} ${p.id} ${p.description}`.toLowerCase().includes(words) : p.category === category,
  );
  const params = (model: string) => ({ model, ...(set ? { set: set.root } : {}) });
  return (
    <Panel title="Things to put in it" id="sets-props" defaultOpen={!!set}>
      <Row full>
        <div class="sets-find">
          <SelectField
            value={category}
            testId="sets-prop-category"
            options={wordOptions(CATEGORIES)}
            onChange={(c) => {
              setCategory(c);
              setFind('');
            }}
          />
          <input
            type="search"
            class="textfield"
            placeholder="Find a thing"
            aria-label="Find a thing"
            data-testid="sets-prop-find"
            value={find}
            onInput={(e) => setFind(e.currentTarget.value)}
          />
        </div>
      </Row>
      <p class="hint">Click: it stands at the 3D cursor. Or drag it into the picture.</p>
      <div class="look-tiles sets-things">
        {props.slice(0, 60).map((p) => (
          <div
            key={p.id}
            class="sets-thing"
            draggable
            onDragStart={(e) => dragMade(e, 'set.prop', params(p.id))}
          >
            <Tile
              label={p.name}
              title={p.description}
              testId={`sets-prop-${p.id}`}
              onClick={() =>
                run('set.prop', {
                  ...params(p.id),
                  location: s.state.cursorLocation.map((x) => Math.round(x * 1000) / 1000),
                })
              }
            >
              <StudioView
                wish={{ kind: 'prop', params: { model: p.id } }}
                width={84}
                height={72}
                label={p.name}
              />
            </Tile>
          </div>
        ))}
        {!props.length && <p class="hint">Nothing here is called that.</p>}
      </div>
    </Panel>
  );
}

const moreOf = (set: SetRecord): OperatorGroup[] => [
  {
    title: 'More of it',
    open: false,
    rows: [
      {
        id: 'set.dress',
        title: 'Strew things about',
        hint: 'Flowers, stones, cargo; dishes, papers, toys, packed boxes as people leave them. Or say in words how it looks.',
        only: [
          'theme',
          'words',
          'things',
          'order',
          'where',
          'spot',
          'radius',
          'spacing',
          'density',
          'seed',
          'layer',
          'scene',
        ],
        labels: {
          scene: 'Only in scenes',
          words: 'Or in words',
          things: 'Or these things',
          order: 'In order',
        },
        preset: { set: set.root },
        units: { radius: ' m', spacing: ' m' },
        verb: 'Strew',
      },
      {
        id: 'set.swap',
        title: 'Your own model in its place',
        hint: 'A lamp, a door or a bench you made stands where that of the set stood. Light, hinge and seat go along.',
        only: ['what', 'by', 'film', 'fit', 'size', 'front', 'keep_light', 'remove', 'renew'],
        labels: {
          what: 'In the place of',
          by: 'Your model',
          film: 'In every set of the film',
          fit: 'As large as',
          front: 'Its front looks to',
          keep_light: 'The light stays',
          remove: "Bring the catalogue's back",
          renew: 'Take changed models again',
        },
        preset: { set: set.root },
        verb: 'Put it there',
      },
      {
        id: 'set.ground',
        title: 'A path, a stream, a hill',
        only: ['kind', 'spot', 'points', 'width', 'height'],
        preset: { set: set.root },
        units: { width: ' m', height: ' m' },
        verb: 'Shape',
      },
      {
        id: 'set.weather',
        title: 'Weather in a scene',
        hint: 'Rain or snow with what goes with it: wet streets, puddles, light and clouds.',
        only: ['kind', 'scene', 'amount', 'from', 'to', 'light', 'effect'],
        labels: { kind: 'Weather', light: 'Light and clouds', effect: 'Seen falling' },
        verb: 'Set',
      },
      {
        id: 'set.time_of_day',
        title: 'Another season in a scene',
        hint: 'The set stays as it is; this scene plays in its winter, or years later.',
        only: ['id', 'season', 'age', 'density', 'dressing'],
        labels: { id: 'Scene', dressing: 'Strewn things' },
        preset: { target: 'scene' },
        verb: 'Set',
      },
      {
        id: 'set.sky',
        title: 'Another sky',
        only: ['light', 'sun_azimuth', 'sun_elevation', 'mist', 'clouds', 'stars', 'moon', 'wind'],
        units: { sun_azimuth: '°', sun_elevation: '°' },
        preset: { set: set.root },
        verb: 'Set',
      },
    ],
  },
];
