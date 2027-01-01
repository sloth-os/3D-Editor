import type { GuidedToolId } from '../hooks';

/*
 * The guided tools with a value under the hand: which operator, which of its parameters, and how the
 * hand's way becomes a number. What they all do alike is in value-tool.tsx.
 */

/**
 * How the hand's way becomes the value.
 * - `WAY`: along the way the chosen edges slide, −1 … 1
 * - `EDGE`: along the edge of a vertex the hand goes towards
 * - `ALONG`: along the normal of what is chosen, as it is seen; away from the middle where there is none
 * - `AWAY`: farther from the middle of the selection, or nearer
 * - `FAR`: how far the hand is from where it began, whichever way it went; a finger to the right or up
 * - `ACROSS`: to the right, `span` pixels for 1
 * - `FREE`: the way itself, in the plane that faces the view
 */
export type Mapping = 'WAY' | 'EDGE' | 'ALONG' | 'AWAY' | 'FAR' | 'ACROSS' | 'FREE';

export interface ValueParam {
  param: string;
  label: string;
  map: Mapping;
  /** Metres of the world, units of the object, or a share. */
  unit: 'WORLD' | 'OBJECT' | 'SHARE';
  from?: number;
  min?: number;
  max?: number;
  span?: number;
}

export interface SwitchParam {
  param: string;
  label: string;
  key: string;
  title: string;
  /** The values it goes through; false and true without. */
  values?: [unknown, unknown];
  /** What the tool begins with; without it, what the operator takes by itself. */
  initial?: unknown;
}

export interface ValueSpec {
  name: string;
  operator: string;
  /** The first is under the hand; `second` after its key. */
  value: ValueParam;
  second?: ValueParam & { key: string; title: string };
  switches?: SwitchParam[];
  /** It makes new lines of edges. */
  line?: boolean;
  /** A number the wheel turns. */
  count?: { param: string; label: string; min: number; max: number };
}

export type ValueToolId = Exclude<GuidedToolId, 'KNIFE' | 'BISECT'>;

const even = (title: string): SwitchParam => ({ param: 'use_even', label: 'Even', key: 'E', title });
const clamp: SwitchParam = {
  param: 'use_clamp',
  label: 'Clamp',
  key: 'C',
  title: 'Stop at the next edges',
  initial: true,
};

export const VALUE_TOOLS: Record<ValueToolId, ValueSpec> = {
  LOOP_CUT: {
    name: 'Loop Cut',
    operator: 'mesh.loopcut',
    line: true,
    value: { param: 'factor', label: 'Slide', map: 'WAY', unit: 'SHARE', min: -1, max: 1 },
    count: { param: 'number_cuts', label: 'Loops', min: 1, max: 100 },
  },
  EDGE_SLIDE: {
    name: 'Edge Slide',
    operator: 'transform.edge_slide',
    value: { param: 'value', label: 'Slide', map: 'WAY', unit: 'SHARE', min: -10, max: 10 },
    switches: [
      even('Keep one distance to the neighbouring loop'),
      { param: 'flipped', label: 'Flip', key: 'F', title: 'Even: measure from the loop on the other side' },
      clamp,
    ],
  },
  VERT_SLIDE: {
    name: 'Vertex Slide',
    operator: 'transform.vert_slide',
    value: { param: 'value', label: 'Slide', map: 'EDGE', unit: 'SHARE', min: -10, max: 10 },
    switches: [even('All go the same distance'), clamp],
  },
  OFFSET_LOOPS: {
    name: 'Offset Edge Loops',
    operator: 'mesh.offset_edge_loops_slide',
    line: true,
    value: {
      param: 'value',
      label: 'Offset',
      map: 'ACROSS',
      unit: 'SHARE',
      from: 0.25,
      min: 0.001,
      max: 0.999,
      span: 260,
    },
  },
  EXTRUDE: {
    name: 'Extrude',
    operator: 'mesh.extrude_region_shrink_fatten',
    value: { param: 'value', label: 'Height', map: 'ALONG', unit: 'OBJECT' },
    switches: [{ ...even('All faces move by the same distance'), param: 'use_even_offset' }],
  },
  INSET: {
    name: 'Inset',
    operator: 'mesh.inset',
    value: { param: 'thickness', label: 'Width', map: 'FAR', unit: 'OBJECT', min: 0 },
    second: {
      param: 'depth',
      label: 'Height',
      map: 'ALONG',
      unit: 'OBJECT',
      key: 'H',
      title: 'The hand raises or sinks the faces inside',
    },
    switches: [
      { param: 'use_individual', label: 'Each face', key: 'I', title: 'Every face gets its own frame' },
    ],
  },
  BEVEL: {
    name: 'Bevel',
    operator: 'mesh.bevel',
    value: { param: 'offset', label: 'Width', map: 'FAR', unit: 'OBJECT', min: 0 },
    second: {
      param: 'profile',
      label: 'Profile',
      map: 'ACROSS',
      unit: 'SHARE',
      from: 0.5,
      min: 0,
      max: 1,
      span: 260,
      key: 'P',
      title: 'The hand shapes the bevel: hollow, flat, round, square',
    },
    switches: [
      {
        param: 'clamp_overlap',
        label: 'Clamp',
        key: 'C',
        title: 'Stop where bevels would meet',
        initial: true,
      },
      {
        param: 'affect',
        label: 'Corners',
        key: 'V',
        title: 'Bevel the chosen vertices instead of edges',
        values: ['EDGES', 'VERTICES'],
      },
    ],
    count: { param: 'segments', label: 'Segments', min: 1, max: 100 },
  },
  RIP: {
    name: 'Rip',
    operator: 'mesh.rip_move',
    value: { param: 'value', label: 'Move', map: 'FREE', unit: 'WORLD' },
  },
  SHRINK_FATTEN: {
    name: 'Shrink/Fatten',
    operator: 'transform.shrink_fatten',
    value: { param: 'value', label: 'Distance', map: 'ALONG', unit: 'WORLD', min: -1000, max: 1000 },
    switches: [{ ...even('All faces move by the same distance'), param: 'use_even_offset' }],
  },
  PUSH_PULL: {
    name: 'Push/Pull',
    operator: 'transform.push_pull',
    value: { param: 'value', label: 'Distance', map: 'AWAY', unit: 'WORLD', min: -1000, max: 1000 },
  },
  TO_SPHERE: {
    name: 'To Sphere',
    operator: 'transform.tosphere',
    value: { param: 'value', label: 'Share', map: 'ACROSS', unit: 'SHARE', min: 0, max: 1, span: 260 },
  },
  CREASE: {
    name: 'Edge Crease',
    operator: 'transform.edge_crease',
    value: { param: 'value', label: 'Crease', map: 'ACROSS', unit: 'SHARE', min: 0, max: 1, span: 260 },
  },
};
