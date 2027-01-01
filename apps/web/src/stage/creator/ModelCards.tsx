import { useState } from 'preact/hooks';
import {
  DESK_PROPS,
  HUMANOID_KINDS,
  type FaceControlName,
  type ModelFacts,
  type ModelFigure,
  type Vec3,
} from '@3d-editor/core';
import { runResult } from '../act';
import type { ProjectSession } from '../../project/session';
import { NumberField, Panel, Row, SelectField, TextField } from '../../ui/fields/fields';
import { FACE_PARTS } from '../face/face-map';
import { placesFor } from '../sets/places';
import { figureLook } from '../studio/figures';
import { inWords, wordOptions } from '../studio/parts';
import type { StudioPicture } from '../studio/protocol';
import { actorsIn, lookOf, type ActorRow } from './draft';
import { Preview } from './Preview';

/*
 * Figures from other programs in the Creator (docs/film-interface.md, "Figures from other programs"): one
 * that is no actor yet with what it is asked before it becomes one, and one that acts with what it can do.
 */

type Kind = ModelFacts['kind'] | '';
const SIDES: Readonly<Record<string, string>> = { L: 'Left', R: 'Right' };

/** `upper_arm.L` as a label: "Left upper arm". */
function boneLabel(slot: string): string {
  const [bone, side] = slot.split('.');
  return side ? `${SIDES[side]} ${bone.replaceAll('_', ' ')}` : inWords(bone);
}

/** An imported figure with what makes an actor of it. */
export function FigureCard(p: {
  s: ProjectSession;
  figure: ModelFigure;
  /** It acts now; `at`: where it was put, when it is somewhere else than it stood. */
  onMade: (actor: string, at: Vec3 | null) => void;
}) {
  const { s, figure } = p;
  const [name, setName] = useState(figure.name);
  const [kind, setKind] = useState<Kind>('');
  const [height, setHeight] = useState<number | null>(null);
  const [plays, setPlays] = useState('');
  const [at, setAt] = useState('');
  const [bones, setBones] = useState<Readonly<Record<string, string>>>({});
  const [seen, setSeen] = useState<StudioPicture['figure'] | null>(null);
  const actors = actorsIn(s.doc);
  const plain = actors.find((a) => a.id === plays) ?? null;
  const places = placesFor(s);
  const place = places.find((x) => x.id === at) ?? null;
  const open = figure.lacks.filter((slot) => !bones[slot]);
  const named = Object.keys(bones).length ? { bones: { ...bones } } : {};
  const as = { ...(kind ? { kind } : {}), ...named };
  const own = s.doc.getArmature(s.doc.getObject(figure.id)?.data ?? '')?.bones.map((b) => b.name) ?? [];
  const taken = new Set(Object.values(bones));
  // it is as tall as whoever it takes the place of, unless another height is asked for
  const tall = Number(plain && s.doc.getObject(plain.id)?.custom_props?.[DESK_PROPS.heightM]) || seen?.height;
  return (
    <>
      {open.length ? (
        <p class="stage-empty" data-testid="figure-bones-missing">
          {open.length === figure.lacks.length && figure.lacks.length > 6
            ? 'Its bones have names nobody can guess. Only a figure with the bones of a person can act: '
            : 'Some of its bones have names nobody can guess: '}
          say below which they are.
        </p>
      ) : (
        <Preview
          look={{ ...figureLook(s.doc, figure.id), ...(Object.keys(as).length ? { as } : {}) }}
          onDrawn={(x) => setSeen(x.figure ?? null)}
        />
      )}
      {figure.lacks.length > 0 && (
        <Panel title="Bones not found" id="figure-bones">
          {figure.lacks.map((slot) => (
            <Row key={slot} label={boneLabel(slot)}>
              <SelectField
                testId={`figure-bone-${slot}`}
                value={bones[slot] ?? ''}
                options={[
                  { value: '', label: 'Choose…' },
                  ...own
                    .filter((b) => b === bones[slot] || !taken.has(b))
                    .map((b) => ({ value: b, label: b })),
                ]}
                onChange={(b) => {
                  const { [slot]: _, ...rest } = bones;
                  setBones(b ? { ...rest, [slot]: b } : rest);
                }}
              />
            </Row>
          ))}
        </Panel>
      )}
      <div class="creator-rows">
        <Row label="Name" title="What the script and the shots call it">
          <TextField value={name} testId="figure-name" onChange={(v) => setName(v.trim())} />
        </Row>
        <Row label="Kind" title="Whose postures it has">
          <SelectField<Kind>
            testId="figure-kind"
            value={kind}
            options={[
              { value: '', label: 'By its height' },
              ...wordOptions(HUMANOID_KINDS as readonly ModelFacts['kind'][]),
            ]}
            onChange={setKind}
          />
        </Row>
        <Row label="Height" title="In metres">
          <NumberField
            value={height ?? tall ?? NaN}
            placeholder="As it came"
            min={0.2}
            max={10}
            step={0.01}
            precision={2}
            unit="m"
            testId="figure-height"
            onChange={setHeight}
          />
        </Row>
        <Row label="Plays" title="An actor of the scene whose keys, walks, holds and shots it takes over">
          <SelectField
            testId="figure-plays"
            value={plain?.id ?? ''}
            options={[
              { value: '', label: 'Somebody new' },
              ...actors.map((a) => ({ value: a.id, label: a.name })),
            ]}
            onChange={setPlays}
          />
        </Row>
        {!plain && (
          <Row label="Stands" title="Where it is, a free mark of the set, or the 3D cursor">
            <SelectField
              testId="figure-place"
              value={place?.id ?? ''}
              options={[
                { value: '', label: 'Where it is' },
                ...places.map((x) => ({ value: x.id, label: x.label })),
              ]}
              onChange={setAt}
            />
          </Row>
        )}
      </div>
      <div class="creator-give">
        <button
          type="button"
          class="btn primary"
          data-testid="figure-make"
          disabled={open.length > 0}
          title={
            open.length
              ? `Name its bones first: ${open.map(boneLabel).join(', ')}`
              : 'It gets the skeleton of the film, and walks, acts and talks like everybody else'
          }
          onClick={() => {
            const r = runResult('character.from_model', {
              model: figure.id,
              ...named,
              ...(kind ? { kind } : {}),
              ...(height ? { height } : {}),
              ...(plain ? { actor: plain.id } : {}),
              // somebody whose place it takes keeps the name, unless another one was typed
              ...(name && !(plain && name === figure.name) ? { name } : {}),
              ...(place && !plain ? { location: place.at, facing_deg: place.facing_deg } : {}),
            });
            const made = r?.ok ? (r.result as { character: string }) : null;
            if (made) p.onMade(made.character, plain ? null : (place?.at ?? null));
          }}
        >
          {plain ? `Let it play ${plain.name}` : 'Make it an actor'}
        </button>
      </div>
      {seen && <FaceFacts acts={seen.acts} lacks={seen.lacks} />}
    </>
  );
}

/** A figure from another program that acts. */
export function ModelCard({ s, who, onRecast }: { s: ProjectSession; who: ActorRow; onRecast: () => void }) {
  const { of, kind, acts, lacks } = who.model!;
  const height = Number(s.doc.getObject(who.id)?.custom_props?.[DESK_PROPS.heightM]) || who.model!.height;
  return (
    <>
      <Preview look={lookOf(s.doc, who)!} />
      <p class="stage-empty" data-testid="model-about">
        From another program{of === who.name ? '' : `, where it is “${of}”`}: {inWords(kind).toLowerCase()},{' '}
        {height.toFixed(2)} m. How it looks is changed on its materials and meshes.
      </p>
      <div class="creator-give">
        <button
          type="button"
          class="btn"
          data-testid="model-recast"
          title="Somebody of the film's own making takes its place; its keys, its walks and the shots that name it stay"
          onClick={onRecast}
        >
          Play it by one of the film's own
        </button>
      </div>
      <FaceFacts acts={acts} lacks={lacks} />
    </>
  );
}

/** What a face can do, by its parts. */
function FaceFacts({ acts, lacks }: { acts: readonly string[]; lacks: readonly string[] }) {
  const can = new Set(acts);
  const says = (controls: readonly FaceControlName[]): string => {
    const some = controls.filter((c) => can.has(c));
    if (some.length === controls.length) return 'All of it';
    if (!some.length) return 'Nothing';
    const not = controls.filter((c) => !can.has(c));
    return not.length <= some.length ? `All but ${listed(not)}` : `Only ${listed(some)}`;
  };
  return (
    <Panel title="What its face can do" id="model-face">
      {acts.length ? (
        FACE_PARTS.map((part) => (
          <Row key={part.title} label={part.title}>
            <span class="creator-can" data-testid={`model-face-${part.title}`}>
              {says(part.controls)}
            </span>
          </Row>
        ))
      ) : (
        <p class="stage-empty" data-testid="model-face-none">
          Nothing: it has no blend shapes and no bones in its face. It turns its head, and its mouth stays
          shut when it talks.
        </p>
      )}
      {acts.length > 0 && lacks.length > 0 && (
        <p class="stage-empty">What it cannot do comes of the model: it has no blend shape for it.</p>
      )}
    </Panel>
  );
}

const listed = (names: readonly string[]): string => names.map((n) => inWords(n).toLowerCase()).join(', ');
