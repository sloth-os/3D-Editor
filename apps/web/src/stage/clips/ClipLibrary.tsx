import { useMemo, useState } from 'preact/hooks';
import { objectCurves, tracksOf, type ActionData, type ObjectData } from '@3d-editor/core';
import { toast } from '../../app/store';
import { run } from '../../editor/editor';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { NumberField, Panel } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import { followedBone } from '../bone-shapes';
import { POSE_TAG } from '../pose-state';
import { ClipPreview } from './ClipPreview';
import { clipOwners } from './model';
import { placeClip } from './place';
import { CLIP_MIME, draggedClip } from './state';

/** Search and a row of filters show from this many clips on. */
const MANY = 9;

/**
 * The clips of the project as moving pictures: a click plays one on what is active from the current frame
 * on, a drag puts it on a track of the Clip editor; and what is animated by hand saved as a clip.
 */
export function ClipLibrary({ s }: { s: ProjectSession }) {
  const revision = sceneRevisionOf(s).value;
  const ids = s.state.$selectedIds.value;
  const scene = s.doc.getScene();
  const [search, setSearch] = useState('');
  const clips = useMemo(() => s.doc.listActions().filter((a) => !a.tags?.includes(POSE_TAG)), [s, revision]);
  const owner: ObjectData | null = ids.length ? (clipOwners(s.doc, ids)[0] ?? null) : null;
  // a rig to show them on: the active one, else the first of the scene
  const rig = useMemo(() => {
    const o = owner?.type === 'ARMATURE' ? owner : s.doc.listObjects().find((x) => x.type === 'ARMATURE');
    return o?.data ? { object: o, arm: s.doc.getArmature(o.data) } : null;
  }, [s, revision, owner?.id]);
  const bones = JSON.stringify(rig?.arm?.bones);
  const arm = useMemo(() => rig?.arm ?? null, [bones]);
  const words = search.trim().toLowerCase();
  const shown = clips.filter((a) => !words || `${a.name} ${a.tags?.join(' ')}`.toLowerCase().includes(words));
  const add = (clip: ActionData) => {
    if (owner) placeClip(s, owner, clip, Math.round(s.state.frame));
    else toast('Select what shall play the clip first');
  };
  return (
    <Panel title="Clips" id="clip-library">
      {clips.length >= MANY && (
        <input
          class="textfield"
          type="search"
          placeholder="Search clips"
          aria-label="Search clips"
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
      )}
      <div class="clip-cards" data-testid="clip-library">
        {shown.map((a) => (
          <div
            key={a.id}
            class="clip-card"
            draggable
            data-testid={`clip-card-${a.name}`}
            onDragStart={(e) => {
              draggedClip.value = a.id;
              e.dataTransfer?.setData(CLIP_MIME, a.id);
              if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
            }}
            onDragEnd={() => (draggedClip.value = null)}
          >
            <button
              type="button"
              title={`${a.name}: click to play it from the current frame on, or drag it onto a track${
                a.description ? `. ${a.description}` : ''
              }`}
              onClick={() => add(a)}
            >
              <ClipPreview
                clip={a}
                arm={arm}
                skip={(b) => !!rig && !!followedBone(rig.object.id, rig.object.pose?.bones[b])}
                fps={scene.fps}
              />
              <span>{a.name}</span>
              <small>
                {+((a.frame_end - a.frame_start) / scene.fps).toFixed(1)} s{a.use_cyclic ? ', loops' : ''}
              </small>
            </button>
            <button
              type="button"
              class="stage-card-remove"
              title={`Remove '${a.name}' from the project`}
              aria-label={`Remove ${a.name}`}
              onClick={() => run('action.remove', { actions: [a.id] }, 'ui')}
            >
              <Icon name="close" size={10} />
            </button>
          </div>
        ))}
        {!clips.length && (
          <p class="hint">
            No clips yet. Animate something, then save it here: it can play again, on others, faster or in a
            loop.
          </p>
        )}
      </div>
      {owner && <SaveClip key={owner.id} s={s} object={owner} />}
    </Panel>
  );
}

/** Frames an object's keys and clips cover. */
function framesOf(s: ProjectSession, o: ObjectData): [number, number] | null {
  let [a, b] = [Infinity, -Infinity];
  for (const c of objectCurves(s.doc, o))
    for (const k of c.fc.keyframes) [a, b] = [Math.min(a, k.frame), Math.max(b, k.frame)];
  for (const t of tracksOf(o))
    for (const x of t.strips) [a, b] = [Math.min(a, x.frame_start), Math.max(b, x.frame_end)];
  return a < b ? [Math.floor(a), Math.ceil(b)] : null;
}

function SaveClip({ s, object }: { s: ProjectSession; object: ObjectData }) {
  void sceneRevisionOf(s).value;
  const covered = framesOf(s, object);
  const [own, setOwn] = useState<[number, number] | null>(null);
  const [name, setName] = useState('');
  if (!covered) return null;
  const [from, to] = own ?? covered;
  const save = () => {
    const called = name.trim() || `${object.name} ${from}–${to}`;
    // what clips and keys give together; a clip of keys alone keeps its keys
    const bake = tracksOf(object).some((t) => t.strips.length);
    if (run('action.create_from', { object: object.id, from, to, name: called, bake }, 'ui')) {
      setName('');
      toast(`Saved '${called}'`);
    }
  };
  return (
    <form
      class="clip-save"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input
        class="textfield"
        placeholder={`Save the motion of ${object.name} as…`}
        aria-label="Name of the clip"
        value={name}
        maxLength={100}
        data-testid="clip-save-name"
        onInput={(e) => setName((e.target as HTMLInputElement).value)}
      />
      <div class="clip-save-range">
        <span class="hint">Frames</span>
        <NumberField
          integer
          value={from}
          testId="clip-save-from"
          onChange={(v) => setOwn([Math.min(v, to - 1), to])}
        />
        <NumberField
          integer
          value={to}
          testId="clip-save-to"
          onChange={(v) => setOwn([from, Math.max(v, from + 1)])}
        />
        <button type="submit" class="btn" data-testid="clip-save">
          Save clip
        </button>
      </div>
    </form>
  );
}
