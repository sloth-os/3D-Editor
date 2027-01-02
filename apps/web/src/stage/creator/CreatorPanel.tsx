import { Vector3 } from 'three';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  BEARDS,
  BROWS,
  CHARACTER_PRESETS,
  CLOTHES_SLOT,
  COATS,
  FACE_SHAPES,
  HAIR_STYLES,
  HUMANOID_KINDS,
  MOST_OUTFITS,
  NOSES,
  PATTERNS,
  SPECIES,
  USUAL_OUTFIT,
  meantToWear,
  modelFigures,
  outfitKey,
  outfitNamed,
  resolveCharacter,
  shownOutfit,
  specInOutfit,
  type CharacterSpec,
  type Vec3,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { viewport } from '../../editor/editor';
import { poseDirection, posePosition } from '../../viewport/navigation';
import { run, runResult } from '../act';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { EnumButtons, Panel, Row, SelectField, TextField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { PickField } from '../../ui/operators/PickField';
import { readyOutfits } from '../../ui/operators/param-refs';
import type { PanelProps } from '../../ui/panels';
import { placesFor } from '../sets/places';
import { StudioView } from '../studio/StudioPicture';
import { Dial, HexField, Tile, inWords, wordOptions } from '../studio/parts';
import { FigureCard, ModelCard } from './ModelCards';
import { Preview } from './Preview';
import {
  SLOTS,
  actorOf,
  actorsIn,
  byChance,
  changesOf,
  draftOf,
  figureAt,
  itemsOf,
  newDraft,
  withHair,
  outfitOn,
  putIn,
  renamed,
  stepped,
  wear,
  wearLike,
  withField,
  wornOf,
  type Chance,
  type Draft,
} from './draft';
import '../stage.css';
import '../look/look.css';
import './creator.css';

/*
 * The Creator (docs/film-interface.md, "Making a character"): somebody drawn while one chooses, from a
 * preset or from chance, put on a mark of the set or in the place of an actor, and changed later on.
 */

type Kind = NonNullable<CharacterSpec['kind']>;
type Set = (spec: CharacterSpec, final?: boolean) => void;

export function CreatorPanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  const signal = draftOf(s.view);
  const draft = signal.value;
  const actors = actorsIn(s.doc);
  const figures = modelFigures(s.doc);
  const active = s.state.$activeId.value;
  const chosen = actorOf(s.doc, active);
  // the panel goes along with the selection as long as nothing has been changed
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const id = chosen?.spec || chosen?.model ? chosen.id : (figureAt(s.doc, active)?.id ?? null);
    if (seen.current === id) return;
    const first = seen.current === undefined;
    seen.current = id;
    const d = signal.peek();
    if (id && d.of !== id && !d.past.length) signal.value = draftFor(s, id);
    else if (!first && !id && d.of && !d.past.length) signal.value = newDraft();
  });
  const actor = actors.find((a) => a.id === draft.of);
  const figure = figures.find((f) => f.id === draft.of);
  /** The actor from another program whose place somebody of the film's own is to take. */
  const [recast, setRecast] = useState<string | null>(null);
  // it was taken out of the scene
  const gone = draft.of !== null && !actor && !figure;
  useEffect(() => {
    if (gone) signal.value = { ...signal.peek(), of: null };
  }, [gone]);
  const last = useRef<CharacterSpec | null>(null);
  const set: Set = (spec, final = true) => {
    const d = signal.peek();
    // a slider's way is one step back
    if (!final) {
      last.current ??= d.spec;
      signal.value = stepped(d, spec, true);
      return;
    }
    signal.value = { ...stepped({ ...d, spec: last.current ?? d.spec }, spec) };
    last.current = null;
  };
  // clothes and hair are those of the outfit that is looked at
  const outfit = outfitOn(draft);
  const worn = specInOutfit(draft.spec, outfit);
  const setWorn: Set = (spec, final) => set(putIn(draft.spec, outfit, spec), final);
  return (
    <div class="stage-panel creator" data-testid="creator-panel">
      <div class="stage-title">
        <SelectField
          testId="creator-target"
          title="Somebody new, or somebody of the scene"
          value={draft.of ?? ''}
          options={[
            { value: '', label: 'New character' },
            ...actors.map((a) => ({
              value: a.id,
              label: a.spec ? a.name : `${a.name} (${a.model ? 'from another program' : 'mannequin'})`,
            })),
            ...figures.map((f) => ({ value: f.id, label: `${f.name} (not an actor yet)` })),
          ]}
          onChange={(id) => {
            setRecast(null);
            signal.value = id ? draftFor(s, id) : newDraft();
          }}
        />
        <button
          type="button"
          class="btn"
          title="Undoes the last change here"
          data-testid="creator-back"
          disabled={!draft.past.length}
          onClick={() => {
            const past = [...draft.past];
            const spec = past.pop()!;
            signal.value = { ...draft, spec, past };
          }}
        >
          Back
        </button>
      </div>
      {figure ? (
        <FigureCard
          key={figure.id}
          s={s}
          figure={figure}
          onMade={(id, at) => {
            signal.value = draftFor(s, id);
            if (at) nearer(at);
          }}
        />
      ) : actor?.model && recast !== actor.id ? (
        <ModelCard key={actor.id} s={s} who={actor} onRecast={() => setRecast(actor.id)} />
      ) : (
        <>
          <Preview look={{ spec: worn }} />
          <Give s={s} draft={draft} />
          <Outfits s={s} draft={draft} set={set} />
          <Presets
            draft={draft}
            set={set}
            chance={(what, seed) =>
              what === 'hair' || what === 'clothes'
                ? setWorn(byChance(worn, what, seed))
                : set(byChance(draft.spec, what, seed))
            }
            onName={(name) => (signal.value = { ...signal.peek(), name })}
          />
          <Body spec={draft.spec} set={set} />
          <Head spec={draft.spec} set={set} />
          <Hair spec={worn} set={setWorn} outfit={outfit} />
          <Clothes spec={worn} set={setWorn} outfit={outfit} />
        </>
      )}
    </div>
  );
}

function draftFor(s: ProjectSession, id: string): Draft {
  const a = actorOf(s.doc, id);
  if (a?.spec) {
    const spec = withHair(a.spec);
    return { ...newDraft(), of: a.id, spec, from: spec, name: a.name };
  }
  // a mannequin, or a figure from another program: its place is taken by who is chosen here
  return { ...newDraft(), of: id, name: a?.name ?? '' };
}

// ------------------------------------------------------------------ into the scene

function Give({ s, draft }: { s: ProjectSession; draft: Draft }) {
  const signal = draftOf(s.view);
  const [at, setAt] = useState('');
  const actor = draft.of ? actorOf(s.doc, draft.of) : null;
  const after = (r: ReturnType<typeof runResult>) => {
    const made = r?.ok ? (r.result as { character?: string }) : null;
    if (!made?.character) return;
    signal.value = draftFor(s, made.character);
  };
  if (actor) {
    const changes = changesOf(draft.from, draft.spec);
    const any = !actor.spec || Object.keys(changes).length > 0;
    return (
      <div class="creator-give">
        <button
          type="button"
          class="btn primary"
          data-testid="creator-apply"
          disabled={!any}
          title={
            actor.spec
              ? 'Its keys, its walks and the shots that name it stay'
              : `The ${actor.model ? 'figure from another program' : 'mannequin'} goes; its keys, its walks and the shots that name it stay`
          }
          onClick={() =>
            after(
              actor.spec
                ? runResult('character.update', { character: actor.id, ...changes })
                : runResult('character.dress', { actor: actor.id, ...draft.spec }),
            )
          }
        >
          {actor.spec ? `Change ${actor.name}` : `Play ${actor.name}`}
        </button>
        <button
          type="button"
          class="btn"
          data-testid="creator-as-new"
          title="Another character that begins as this one"
          onClick={() => (signal.value = { ...draft, of: null, from: draft.spec })}
        >
          As a new one
        </button>
      </div>
    );
  }
  const places = placesFor(s);
  const place = places.find((p) => p.id === at) ?? places[0];
  return (
    <div class="creator-give">
      <TextField
        value={draft.name}
        testId="creator-name"
        title="Name"
        onChange={(name) => (signal.value = { ...signal.peek(), name: name.trim() })}
      />
      <SelectField
        value={place.id}
        testId="creator-place"
        title="Where it stands: a mark of the set, or the 3D cursor"
        options={places.map((p) => ({ value: p.id, label: p.label }))}
        onChange={setAt}
      />
      <button
        type="button"
        class="btn primary"
        data-testid="creator-create"
        onClick={() => {
          const r = runResult('character.create', {
            ...draft.spec,
            ...(draft.name ? { name: draft.name } : {}),
            location: place.at,
            facing_deg: place.facing_deg,
          });
          after(r);
          if (r?.ok) nearer(place.at);
        }}
      >
        Put in the scene
      </button>
    </div>
  );
}

/** Brings the viewport to somebody put where it shows nothing of them: far away, or out of the picture. */
function nearer(at: Readonly<Vec3>): void {
  const e = viewport.engine;
  if (!e) return;
  const eye = posePosition(e.pose);
  const to = new Vector3(...at).sub(eye);
  const away = to.length();
  const ahead = poseDirection(e.pose).negate().dot(to) / away;
  if (away > 9 || ahead < 0.8) run('view3d.view_selected', {});
}

// ------------------------------------------------------------------ outfits

/** Which of its outfits one sees and changes here; another one from words, its name, and whether it is on. */
function Outfits({ s, draft, set }: { s: ProjectSession; draft: Draft; set: Set }) {
  const signal = draftOf(s.view);
  const outfit = outfitOn(draft);
  const names = Object.keys(draft.spec.outfits ?? {});
  const stored = draft.of ? actorOf(s.doc, draft.of)?.spec : null;
  const look = (name: string) => (signal.value = { ...signal.peek(), outfit: name });
  const add = (words: string): void => {
    try {
      const meant = meantToWear(draft.spec, draft.name, words, outfit);
      if (meant.make) set({ ...draft.spec, outfits: { ...draft.spec.outfits, [meant.name]: meant.make } });
      look(meant.name);
      if (meant.lacks.length) toast(`The wardrobe has none: ${meant.lacks.join(', ')}`, 'warning');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'warning');
    }
  };
  /** Another name for it, or none: where scenes speak of it, they know at once. */
  const call = (to: string | null): void => {
    const d = signal.peek();
    if (to !== null) {
      const other = outfitKey(to) === USUAL_OUTFIT ? USUAL_OUTFIT : outfitNamed(d.spec, to);
      if (!to || to.length > 40 || to.includes('|') || (other !== null && other !== outfit)) {
        toast(other ? `It has something else called “${other}”` : 'A name has 1 to 40 letters', 'warning');
        return;
      }
    }
    const how = to === null ? { remove: true } : { rename: to };
    if (stored?.outfits?.[outfit] && !run('character.outfit', { character: d.of, name: outfit, ...how }))
      return;
    const as = (spec: CharacterSpec) => renamed(spec, outfit, to);
    signal.value = {
      ...d,
      spec: as(d.spec),
      from: as(d.from),
      past: d.past.map(as),
      outfit: to ?? USUAL_OUTFIT,
    };
  };
  const on = draft.of && stored ? shownOutfit(s.doc, draft.of) : null;
  const known = outfit === USUAL_OUTFIT || !!stored?.outfits?.[outfit];
  return (
    <div class="creator-outfits">
      <SelectField
        testId="creator-outfit"
        title="Which of its outfits you see and change here"
        value={outfit}
        options={[
          { value: USUAL_OUTFIT, label: 'Usual clothes' },
          ...names.map((n) => ({ value: n, label: n })),
        ]}
        onChange={look}
      />
      {names.length < MOST_OUTFITS && (
        <PickField
          value=""
          choices={readyOutfits}
          free
          placeholder="Another outfit…"
          label="Another outfit"
          title="Something else it can wear: pyjamas, or single garments over what you see"
          testId="creator-outfit-add"
          onChange={(words) => words && add(words)}
        />
      )}
      {outfit !== USUAL_OUTFIT && (
        <>
          <TextField
            value={outfit}
            testId="creator-outfit-name"
            title="Its name"
            onChange={(n) => call(n.trim())}
          />
          <button
            type="button"
            class="btn icon"
            title="Take this outfit away"
            aria-label={`Take “${outfit}” away`}
            data-testid="creator-outfit-remove"
            onClick={() => call(null)}
          >
            <Icon name="trash" size={12} />
          </button>
        </>
      )}
      {on !== null && (on !== outfit || names.length > 0) && (
        <button
          type="button"
          class="btn"
          disabled={on === outfit || !known}
          title={
            known
              ? 'Has it on in the scene while you work; what a shot shows says its scene'
              : 'Change the character first'
          }
          data-testid="creator-outfit-show"
          onClick={() => run('character.outfit', { character: draft.of, name: outfit, show: true })}
        >
          {on === outfit ? 'Has it on' : 'Put it on'}
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ presets and chance

const CHANCES: { value: Chance; label: string }[] = [
  { value: 'all', label: 'Anybody' },
  { value: 'body', label: 'Body' },
  { value: 'face', label: 'Face' },
  { value: 'hair', label: 'Hair' },
  { value: 'clothes', label: 'Clothes' },
];
/** The numbers of the people left to chance, one after the other: never the same twice in a sitting. */
let throwOf = Date.now() % 900_000;

function Presets(p: {
  draft: Draft;
  set: Set;
  chance: (what: Chance, seed: number) => void;
  onName: (name: string) => void;
}) {
  const { draft, set, chance, onName } = p;
  return (
    <Panel title="Begin with" id="creator-presets">
      <Row label="By chance" title="The age and the sex chosen under Body stay">
        <div class="stage-buttons">
          {CHANCES.map((c) => (
            <button
              key={c.value}
              type="button"
              class="btn"
              data-testid={`creator-chance-${c.value}`}
              onClick={() => chance(c.value, ++throwOf)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </Row>
      <div class="look-tiles creator-people" data-testid="creator-presets">
        {Object.entries(CHARACTER_PRESETS).map(([id, p]) => (
          <Tile
            key={id}
            label={p.label}
            title={p.about}
            testId={`creator-preset-${id}`}
            on={draft.spec === p.spec}
            onClick={() => {
              set(p.spec);
              if (!draft.of) onName(p.label);
            }}
          >
            <StudioView
              wish={{ kind: 'person', spec: p.spec, view: 'bust' }}
              width={84}
              height={96}
              label={p.label}
            />
          </Tile>
        ))}
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------ fields

const BUILD: { key: string; label: string; min: number; max: number; integer?: true; title: string }[] = [
  {
    key: 'heads',
    label: 'Heads high',
    min: 2.4,
    max: 8,
    title: 'Fewer heads: a larger head, more of a toon',
  },
  { key: 'weight', label: 'Weight', min: -1, max: 1, title: 'Thin to heavy' },
  { key: 'muscle', label: 'Muscle', min: 0, max: 1, title: 'Soft to strong' },
  { key: 'shoulders', label: 'Shoulders', min: -1, max: 1, title: 'Narrow to broad' },
  { key: 'waist', label: 'Waist', min: -1, max: 1, title: 'Slim to wide' },
  { key: 'hips', label: 'Hips', min: -1, max: 1, title: 'Narrow to wide' },
  { key: 'bust', label: 'Bust', min: 0, max: 1, title: 'Flat to full' },
  { key: 'belly', label: 'Belly', min: 0, max: 1, title: 'Flat to round' },
  { key: 'legs', label: 'Legs', min: -1, max: 1, title: 'Short to long, at the same height' },
  { key: 'arms', label: 'Arms', min: -1, max: 1, title: 'Short to long' },
  { key: 'neck', label: 'Neck', min: -1, max: 1, title: 'Short to long' },
  { key: 'hands', label: 'Hands', min: 0.7, max: 1.6, title: 'Size of the hands' },
  { key: 'feet', label: 'Feet', min: 0.7, max: 1.6, title: 'Size of the feet' },
];

const SKINS = '#fbd7bd #f6c39c #eaa678 #cf8a5c #a9693f #7c4a2d #55321f'.split(' ');
const HAIRS = '#1d1714 #4a2c1d #8a5a32 #c98d3f #e8c878 #b5482a #9a9a9a #f1ece4'.split(' ');

function Swatches(p: { colours: string[]; label: string; onChange: (hex: string) => void }) {
  return (
    <span class="creator-swatches">
      {p.colours.map((c) => (
        <button
          key={c}
          type="button"
          style={{ background: c }}
          title={`${p.label} ${c}`}
          aria-label={`${p.label} ${c}`}
          onClick={() => p.onChange(c)}
        />
      ))}
    </span>
  );
}

function Body({ spec, set }: { spec: CharacterSpec; set: Set }) {
  const d = resolveCharacter(spec);
  const creature = d.species !== 'person';
  return (
    <Panel title="Body" id="creator-body">
      <Row label="What">
        <SelectField
          testId="creator-species"
          value={d.species}
          options={wordOptions(SPECIES)}
          onChange={(species) => {
            // the coat and the skin belong to who it was
            const { coat: _, skin: __, ...rest } = spec;
            set({ ...rest, species, ...(species !== 'person' && !creature ? { clothes: [] } : {}) });
          }}
        />
      </Row>
      <Row label="Age">
        <SelectField
          testId="creator-kind"
          value={d.kind}
          options={wordOptions(HUMANOID_KINDS as readonly Kind[])}
          onChange={(kind) => {
            const { height: _, build, ...rest } = spec;
            const { heads: __, ...own } = build ?? {};
            set({ ...rest, build: own, kind });
          }}
        />
      </Row>
      <Dial
        label="Height"
        unit=" m"
        value={d.height}
        min={0.4}
        max={3}
        step={0.01}
        testId="creator-height"
        onChange={(height, final) => set({ ...spec, height }, final)}
      />
      <Row label={creature ? 'Coat' : 'Skin'}>
        <HexField
          label={creature ? 'Coat' : 'Skin'}
          testId="creator-skin"
          value={d.skin}
          onChange={(skin, final) => set({ ...spec, skin }, final)}
        />
        {!creature && <Swatches colours={SKINS} label="Skin" onChange={(skin) => set({ ...spec, skin })} />}
      </Row>
      {creature && (
        <>
          <Row label="Pattern">
            <SelectField
              value={d.coat.pattern}
              options={wordOptions(COATS)}
              onChange={(v) => set(withField(spec, 'coat', 'pattern', v))}
            />
          </Row>
          <Row label="Its colours" title="Muzzle and belly, stripes and patches, hollow of the ears, nose">
            {(['second', 'dark', 'inner', 'nose'] as const).map((k) => (
              <HexField
                key={k}
                label={
                  {
                    second: 'Belly and muzzle',
                    dark: 'Stripes and patches',
                    inner: 'Ears inside',
                    nose: 'Nose',
                  }[k]
                }
                value={d.coat[k]}
                onChange={(v, final) => set(withField(spec, 'coat', k, v), final)}
              />
            ))}
          </Row>
        </>
      )}
      {BUILD.map((b) => (
        <Dial
          key={b.key}
          label={b.label}
          title={b.title}
          value={Number(d.build[b.key as 'heads'])}
          min={b.min}
          max={b.max}
          testId={`creator-build-${b.key}`}
          onChange={(v, final) => set(withField(spec, 'build', b.key, v), final)}
        />
      ))}
      <Row label="Fingers">
        <EnumButtons
          value={String(d.build.fingers)}
          options={[
            { value: '4', label: 'Five' },
            { value: '3', label: 'Four, as in cartoons' },
          ]}
          onChange={(v) => set(withField(spec, 'build', 'fingers', Number(v)))}
        />
      </Row>
    </Panel>
  );
}

const FACE: { group: 'face' | 'eyes'; key: string; label: string; min?: number; title: string }[] = [
  { group: 'eyes', key: 'size', label: 'Eyes', title: 'Size of the eyes' },
  { group: 'eyes', key: 'spacing', label: 'Apart', title: 'Eyes close together to far apart' },
  { group: 'eyes', key: 'tilt', label: 'Slant', title: 'Outer corners down to up' },
  { group: 'eyes', key: 'lids', label: 'Lids', title: 'Wide awake to heavy' },
  { group: 'eyes', key: 'lashes', label: 'Lashes', min: 0, title: 'A thin line to long' },
  { group: 'face', key: 'brow_size', label: 'Brows', title: 'Thin to thick' },
  { group: 'face', key: 'nose_size', label: 'Nose', title: 'Small to large' },
  { group: 'face', key: 'mouth', label: 'Mouth', title: 'Narrow to wide' },
  { group: 'face', key: 'lips', label: 'Lips', min: 0, title: 'Thin to full' },
  { group: 'face', key: 'cheeks', label: 'Cheeks', title: 'Hollow to full' },
  { group: 'face', key: 'jaw', label: 'Jaw', title: 'Narrow to broad' },
  { group: 'face', key: 'chin', label: 'Chin', title: 'Small to strong' },
  { group: 'face', key: 'ears', label: 'Ears', title: 'Small to large' },
  { group: 'face', key: 'blush', label: 'Blush', min: 0, title: 'Red of the cheeks and the nose' },
];

function Head({ spec, set }: { spec: CharacterSpec; set: Set }) {
  const d = resolveCharacter(spec);
  const creature = d.species !== 'person';
  return (
    <Panel title="Face" id="creator-face">
      <Row label="Shape">
        <SelectField
          testId="creator-face-shape"
          value={d.face.shape}
          options={wordOptions(FACE_SHAPES)}
          onChange={(v) => set(withField(spec, 'face', 'shape', v))}
        />
      </Row>
      {!creature && (
        <Row label="Nose">
          <SelectField
            value={d.face.nose}
            options={wordOptions(NOSES)}
            onChange={(v) => set(withField(spec, 'face', 'nose', v))}
          />
        </Row>
      )}
      <Row label="Brows">
        <SelectField
          value={d.face.brows}
          options={wordOptions(BROWS)}
          onChange={(v) => set(withField(spec, 'face', 'brows', v))}
        />
      </Row>
      <Row label="Eyes, lips">
        <HexField
          label="Eyes"
          testId="creator-eyes"
          value={d.eyes.color}
          onChange={(v, final) => set(withField(spec, 'eyes', 'color', v), final)}
        />
        <HexField
          label="Lips"
          value={d.face.lip_color}
          onChange={(v, final) => set(withField(spec, 'face', 'lip_color', v), final)}
        />
      </Row>
      {FACE.map((f) => (
        <Dial
          key={`${f.group}.${f.key}`}
          label={f.label}
          title={f.title}
          value={Number((d[f.group] as unknown as Record<string, number>)[f.key])}
          min={f.min ?? -1}
          max={1}
          testId={`creator-${f.group}-${f.key}`}
          onChange={(v, final) => set(withField(spec, f.group, f.key, v), final)}
        />
      ))}
    </Panel>
  );
}

/** A title of what belongs to one outfit alone. */
const inOutfit = (title: string, outfit: string): string =>
  outfit === USUAL_OUTFIT ? title : `${title}: ${outfit}`;

function Hair({ spec, set, outfit }: { spec: CharacterSpec; set: Set; outfit: string }) {
  const d = resolveCharacter(spec);
  return (
    <Panel title={inOutfit('Hair and beard', outfit)} id="creator-hair" defaultOpen={false}>
      <Row label="Cut">
        <SelectField
          testId="creator-hair-style"
          value={d.hair.style}
          options={wordOptions(HAIR_STYLES)}
          onChange={(v) => set(withField(spec, 'hair', 'style', v))}
        />
      </Row>
      <Row label="Look">
        <SelectField
          testId="creator-hair-look"
          title="Single hairs on hair, beard, brows and fur, or smooth locks for a drawn film"
          value={spec.hair?.look ?? 'STRANDS'}
          options={[
            { value: 'STRANDS', label: 'Strands' },
            { value: 'SCULPTED', label: 'Sculpted' },
          ]}
          onChange={(v) => set(withField(spec, 'hair', 'look', v))}
        />
      </Row>
      <Row label="Colour">
        <HexField
          label="Hair"
          testId="creator-hair-color"
          value={d.hair.color}
          onChange={(v, final) => set(withField(spec, 'hair', 'color', v), final)}
        />
        <Swatches colours={HAIRS} label="Hair" onChange={(v) => set(withField(spec, 'hair', 'color', v))} />
      </Row>
      <Dial
        label="Length"
        value={d.hair.length}
        min={-1}
        max={1}
        testId="creator-hair-length"
        onChange={(v, final) => set(withField(spec, 'hair', 'length', v), final)}
      />
      <Dial
        label="Volume"
        value={d.hair.volume}
        min={-1}
        max={1}
        onChange={(v, final) => set(withField(spec, 'hair', 'volume', v), final)}
      />
      {['ponytail', 'bun', 'braids'].includes(d.hair.style) && (
        <Row label="Bands">
          <HexField
            label="Bands"
            value={d.hair.tie}
            onChange={(v, final) => set(withField(spec, 'hair', 'tie', v), final)}
          />
        </Row>
      )}
      <Row label="Beard">
        <SelectField
          testId="creator-beard"
          value={d.hair.beard}
          options={wordOptions(BEARDS)}
          onChange={(v) => set(withField(spec, 'hair', 'beard', v))}
        />
        {d.hair.beard !== 'none' && (
          <HexField
            label="Beard"
            value={d.hair.beard_color}
            onChange={(v, final) => set(withField(spec, 'hair', 'beard_color', v), final)}
          />
        )}
      </Row>
    </Panel>
  );
}

const PATTERNED = new Set(['top', 'outer', 'bottom']);
const LONG = new Set(['top', 'outer', 'bottom', 'cape', 'neck']);

function Clothes({ spec, set, outfit }: { spec: CharacterSpec; set: Set; outfit: string }) {
  const worn = wornOf(spec);
  const design = resolveCharacter({ ...spec, clothes: worn }).clothes;
  const [open, setOpen] = useState('');
  return (
    <Panel title={inOutfit('Clothes', outfit)} id="creator-clothes" defaultOpen={false}>
      {SLOTS.map(({ slot, label }) => {
        const c = worn.find((x) => CLOTHES_SLOT[x.item] === slot);
        const now = design.find((x) => CLOTHES_SLOT[x.item] === slot);
        const how = (v: Parameters<typeof wearLike>[2], final = true) => set(wearLike(spec, slot, v), final);
        return (
          <div key={slot} class="creator-worn">
            <Row label={label}>
              <SelectField
                testId={`creator-wear-${slot}`}
                value={c?.item ?? ''}
                options={[
                  { value: '', label: '–' },
                  ...itemsOf(slot).map((i) => ({ value: i, label: i === 'tshirt' ? 'T-shirt' : inWords(i) })),
                ]}
                onChange={(v) => set(wear(spec, slot, (v || null) as Parameters<typeof wear>[2]))}
              />
              {c && now && (
                <>
                  <HexField
                    label={`${label}: colour`}
                    testId={`creator-wear-${slot}-color`}
                    value={now.color}
                    onChange={(color, final) => how({ color }, final)}
                  />
                  <HexField
                    label={`${label}: trim`}
                    value={now.trim}
                    onChange={(trim, final) => how({ trim }, final)}
                  />
                  <button
                    type="button"
                    class="btn icon"
                    aria-label={`${label}: pattern and cut`}
                    title="Pattern and cut"
                    aria-expanded={open === slot}
                    onClick={() => setOpen(open === slot ? '' : slot)}
                  >
                    <Icon name={open === slot ? 'chevronDown' : 'chevronRight'} size={11} />
                  </button>
                </>
              )}
            </Row>
            {c && open === slot && (
              <div class="creator-cut">
                {PATTERNED.has(slot) && (
                  <Row label="Pattern">
                    <SelectField
                      value={c.pattern ?? 'plain'}
                      options={wordOptions(PATTERNS)}
                      onChange={(pattern) => how({ pattern })}
                    />
                    {c.pattern && c.pattern !== 'plain' && (
                      <HexField
                        label={`${label}: pattern`}
                        value={c.pattern_color ?? c.trim ?? '#ffffff'}
                        onChange={(pattern_color, final) => how({ pattern_color }, final)}
                      />
                    )}
                  </Row>
                )}
                <Dial
                  label="Fit"
                  title="Tight to far too large"
                  value={c.fit ?? 0}
                  min={-1}
                  max={1}
                  onChange={(fit, final) => how({ fit }, final)}
                />
                {LONG.has(slot) && (
                  <Dial
                    label="Length"
                    title="Shorter to longer"
                    value={c.length ?? 0}
                    min={-1}
                    max={1}
                    onChange={(length, final) => how({ length }, final)}
                  />
                )}
              </div>
            )}
          </div>
        );
      })}
    </Panel>
  );
}
