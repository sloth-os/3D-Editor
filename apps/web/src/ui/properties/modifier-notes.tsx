/**
 * What the form of a modifier's parameters cannot say by itself: the binding of a hook, the radius
 * of single vertices of a skin, and how fine a remesh comes out.
 */
import type { JSX } from 'preact';
import { skinRadii, type MeshData, type ModifierData, type ObjectData } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { run } from '../../editor/editor';
import { NumberField, Row } from '../fields/fields';
import type { SchemaChoice } from '../SchemaForm';

/** The vertex groups of a mesh as choices for `vertex_group` ('' is the whole mesh). */
export function vertexGroupChoices(
  s: ProjectSession,
  o: ObjectData,
): Record<string, SchemaChoice[]> | undefined {
  if (o.type !== 'MESH' || !o.data) return undefined;
  const groups = s.doc.getVertexGroups(o.data);
  return {
    vertex_group: [
      { value: '', label: groups.length ? '— whole mesh —' : '— no vertex groups —' },
      ...groups.map((g) => ({ value: g.name, label: g.name })),
    ],
  };
}

function setParams(o: ObjectData, m: ModifierData, params: Record<string, unknown>): void {
  run('object.modifier_set', { object: o.id, modifier: m.id, params }, 'ui');
}

interface NotesProps {
  s: ProjectSession;
  o: ObjectData;
  m: ModifierData;
}

function HookNotes({ s, o, m }: NotesProps) {
  const hook = typeof m.params.object === 'string' ? s.doc.getObject(m.params.object) : null;
  if (!hook) return <div class="hint">In Edit Mode, Vertex &gt; Hook to New Object makes the empty.</div>;
  const bound = Array.isArray(m.params.matrix_inverse);
  return (
    <Row label="" full>
      <button
        class={`btn ${bound ? '' : 'primary'}`}
        data-testid="mod-hook-bind"
        title="The vertices go back to their places in the mesh and follow the hook from where it is now"
        onClick={() => run('object.hook_reset', { object: o.id, modifier: m.id }, 'ui')}
      >
        {bound ? 'Bind Anew Here' : `Bind to ${hook.name}`}
      </button>
    </Row>
  );
}

/** The chosen vertices of `o` in Edit Mode. */
function chosenVertices(s: ProjectSession, o: ObjectData): number[] {
  return s.state.mode === 'EDIT' && s.state.activeId === o.id ? [...s.state.meshSelection.verts] : [];
}

function SkinNotes({ s, o, m }: NotesProps) {
  const mesh = o.data ? s.doc.getMesh(o.data) : null;
  if (!mesh) return null;
  const radii = skinRadii(mesh, m.params);
  const own = Array.isArray(m.params.radii) && m.params.radii.length > 0;
  const chosen = chosenVertices(s, o).filter((v) => v * 3 < mesh.positions.length);
  const mean = radii && chosen.length ? chosen.reduce((sum, v) => sum + radii[v], 0) / chosen.length : 0;
  const sameForAll = { ...m.params, radii: [] };
  return (
    <>
      {chosen.length > 0 && (
        <Row label="Chosen Radius" title="Radius at the chosen vertices, whatever the others have">
          <NumberField
            value={mean}
            min={0}
            max={1000}
            step={0.01}
            testId="mod-skin-chosen-radius"
            // (kept on release: the radii of a large skeleton are not sent with every step of a drag)
            onChange={(r, final) => {
              if (!final) return;
              const next = radii ?? skinRadii(mesh, sameForAll)!;
              for (const v of chosen) next[v] = r;
              setParams(o, m, { radii: next });
            }}
          />
        </Row>
      )}
      {chosen.length === 1 && !own && (
        <Row label="" full>
          <button
            class="btn"
            data-testid="mod-skin-take-root"
            disabled={m.params.root === chosen[0]}
            title="The tubes grow thinner from this vertex to the free ends"
            onClick={() => setParams(o, m, { root: chosen[0] })}
          >
            Root at Chosen Vertex
          </button>
        </Row>
      )}
      {own && (
        <Row label="" full>
          <button
            class="btn"
            data-testid="mod-skin-clear-radii"
            title="Radius and tip radius say again how thick the tubes are"
            onClick={() => setParams(o, m, { radii: [] })}
          >
            Forget Single Radii
          </button>
        </Row>
      )}
    </>
  );
}

/** The longest side of a mesh in object units. */
function longestSide(mesh: MeshData): number {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((x, i) => {
    low[i % 3] = Math.min(low[i % 3], x);
    high[i % 3] = Math.max(high[i % 3], x);
  });
  return Math.max(0, ...high.map((x, i) => x - low[i]));
}

function RemeshNotes({ s, o, m }: NotesProps) {
  const mesh = o.data ? s.doc.getMesh(o.data) : null;
  const size = Number(m.params.voxel_size);
  if (!mesh?.positions.length || !(size > 0)) return null;
  const side = longestSide(mesh);
  return (
    <div class="hint" data-testid="mod-remesh-hint">
      {Math.max(1, Math.round(side / size))} quads along the longest side ({side.toFixed(2)} m)
    </div>
  );
}

const NOTES: Record<string, (p: NotesProps) => JSX.Element | null> = {
  HOOK: HookNotes,
  SKIN: SkinNotes,
  REMESH: RemeshNotes,
};

export function ModifierNotes(p: NotesProps) {
  const Notes = NOTES[p.m.type];
  return Notes ? <Notes {...p} /> : null;
}
