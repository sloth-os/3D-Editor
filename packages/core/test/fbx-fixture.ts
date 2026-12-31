import { zlibSync } from 'fflate';

/*
 * A small writer of FBX files: a tree of records as binary (32 or 64 bit, lists packed or not) or as text, and a
 * builder of scenes in the way version 7 keeps them. Everything the tests of FBX import read is made with it.
 */

/** A value of a record: numbers with their kind, text, lists, bytes. */
export type FbxOut =
  { I: number } | { L: number } | { D: number } | string | Float64Array | Int32Array | Uint8Array;
export interface FbxRecord {
  name: string;
  values: FbxOut[];
  children: FbxRecord[];
}

export const rec = (name: string, values: FbxOut[] = [], children: FbxRecord[] = []): FbxRecord => ({
  name,
  values,
  children,
});
export const int = (I: number): FbxOut => ({ I });
export const long = (L: number): FbxOut => ({ L });
export const double = (D: number): FbxOut => ({ D });
export const doubles = (v: readonly number[]) => Float64Array.from(v);
export const ints = (v: readonly number[]) => Int32Array.from(v);
/** Ticks of a second. */
export const TICKS = 46186158000;

class Bytes {
  private data = new Uint8Array(1 << 12);
  length = 0;
  put(b: Uint8Array): void {
    if (this.length + b.length > this.data.length) {
      const more = new Uint8Array(2 * (this.length + b.length));
      more.set(this.data.subarray(0, this.length));
      this.data = more;
    }
    this.data.set(b, this.length);
    this.length += b.length;
  }
  number(size: number, set: (v: DataView) => void): void {
    const b = new Uint8Array(size);
    set(new DataView(b.buffer));
    this.put(b);
  }
  u8 = (n: number) => this.put(Uint8Array.of(n));
  u32 = (n: number) => this.number(4, (v) => v.setUint32(0, n, true));
  i64 = (n: number) => this.number(8, (v) => v.setBigInt64(0, BigInt(Math.round(n)), true));
  f64 = (n: number) => this.number(8, (v) => v.setFloat64(0, n, true));
  text = (s: string) => this.put(new TextEncoder().encode(s));
  over(at: number, wide: boolean, n: number): void {
    const v = new DataView(this.data.buffer);
    if (wide) v.setBigUint64(at, BigInt(n), true);
    else v.setUint32(at, n, true);
  }
  done = () => this.data.slice(0, this.length);
}

/** Version 7500 and later has 64 bit sizes. `packed`: lists deflated. */
export function binaryFbx(
  records: readonly FbxRecord[],
  o: { version?: number; packed?: boolean } = {},
): Uint8Array {
  const { version = 7400, packed = false } = o;
  const wide = version >= 7500;
  const out = new Bytes();
  const size = (n: number) => (wide ? out.i64(n) : out.u32(n));
  out.text('Kaydara FBX Binary  ');
  out.put(Uint8Array.of(0, 0x1a, 0));
  out.u32(version);
  const list = (letter: string, bytes: Uint8Array, count: number) => {
    const body = packed ? zlibSync(bytes) : bytes;
    out.text(letter);
    out.u32(count);
    out.u32(packed ? 1 : 0);
    out.u32(body.length);
    out.put(body);
  };
  const value = (v: FbxOut) => {
    if (typeof v === 'string') {
      // (a name and its class stand the other way round than in text files)
      const [kind, name] = v.includes('::') ? v.split('::') : [null, v];
      const bytes = new TextEncoder().encode(kind === null ? name : `${name}\0\x01${kind}`);
      out.text('S');
      out.u32(bytes.length);
      out.put(bytes);
    } else if (v instanceof Float64Array) list('d', new Uint8Array(v.buffer), v.length);
    else if (v instanceof Int32Array) list('i', new Uint8Array(v.buffer), v.length);
    else if (v instanceof Uint8Array) {
      out.text('R');
      out.u32(v.length);
      out.put(v);
    } else if ('I' in v) {
      out.text('I');
      out.u32(v.I >>> 0);
    } else if ('L' in v) {
      out.text('L');
      out.i64(v.L);
    } else {
      out.text('D');
      out.f64(v.D);
    }
  };
  const nothing = () => out.put(new Uint8Array(wide ? 25 : 13));
  const record = (r: FbxRecord) => {
    const start = out.length;
    size(0);
    size(r.values.length);
    size(0);
    const name = new TextEncoder().encode(r.name);
    out.u8(name.length);
    out.put(name);
    const values = out.length;
    r.values.forEach(value);
    out.over(start + (wide ? 16 : 8), wide, out.length - values);
    if (r.children.length) {
      r.children.forEach(record);
      nothing();
    }
    out.over(start, wide, out.length);
  };
  records.forEach(record);
  nothing();
  out.put(new Uint8Array(160));
  return out.done();
}

/** The same records as a text file. */
export function textFbx(records: readonly FbxRecord[], version = 7400): Uint8Array {
  const lines = [
    `; FBX ${Math.floor(version / 1000)}.${Math.floor((version % 1000) / 100)}.0 project file`,
    '',
  ];
  const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
  const value = (v: FbxOut): string => {
    if (typeof v === 'string') return `"${v}"`;
    if (v instanceof Uint8Array) return `"${base64(v)}"`;
    if (v instanceof Float64Array || v instanceof Int32Array) return `*${v.length} {\na: ${v.join(',')}\n}`;
    return String('I' in v ? v.I : 'L' in v ? v.L : v.D);
  };
  const record = (r: FbxRecord, depth: number) => {
    const pad = '\t'.repeat(depth);
    // (bytes stand on a line of their own behind a comma)
    const bytes = r.values.length === 1 && r.values[0] instanceof Uint8Array;
    const said = r.values.map(value).join(', ');
    lines.push(
      `${pad}${r.name}: ${bytes ? `,\n${pad}\t` : ''}${said}${r.children.length || !r.values.length ? ' {' : ''}`,
    );
    if (!r.children.length && r.values.length) return;
    for (const c of r.children) record(c, depth + 1);
    lines.push(`${pad}}`);
  };
  for (const r of records) record(r, 0);
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

export type FbxProps = Record<string, number | readonly number[] | string>;

const propsOf = (props: FbxProps): FbxRecord =>
  rec(
    'Properties70',
    [],
    Object.entries(props).map(([name, v]) =>
      rec(
        'P',
        typeof v === 'string'
          ? [name, 'KString', '', '', v]
          : [name, 'Number', '', 'A', ...(typeof v === 'number' ? [v] : v).map(double)],
      ),
    ),
  );

/** A scene as versions from 7 on keep it. */
export class FbxBuilder {
  private next = 1000;
  readonly objects: FbxRecord[] = [];
  readonly links: FbxRecord[] = [];
  settings: FbxProps = {
    UpAxis: 1,
    UpAxisSign: 1,
    FrontAxis: 2,
    FrontAxisSign: 1,
    CoordAxis: 0,
    CoordAxisSign: 1,
    UnitScaleFactor: 1,
  };
  creator = 'Test writer';

  add(kind: string, name: string, sub: string, children: FbxRecord[] = [], cls = kind): number {
    const id = this.next++;
    this.objects.push(rec(kind, [long(id), `${cls}::${name}`, sub], children));
    return id;
  }
  link(from: number, to: number, prop?: string): void {
    this.links.push(rec('C', [prop ? 'OP' : 'OO', long(from), long(to), ...(prop ? [prop] : [])]));
  }
  model(name: string, sub: string, props: FbxProps = {}, parent = 0): number {
    const id = this.add('Model', name, sub, [rec('Version', [int(232)]), propsOf(props)]);
    this.link(id, parent);
    if (sub === 'LimbNode')
      this.link(this.add('NodeAttribute', name, 'LimbNode', [propsOf({ Size: 10 })]), id);
    return id;
  }
  /** What a light or a camera is. */
  attribute(model: number, sub: string, props: FbxProps): number {
    const id = this.add('NodeAttribute', '', sub, [propsOf(props)]);
    this.link(id, model);
    return id;
  }
  /** `faces`: corners of every polygon. `uv`: a pair for every corner. */
  mesh(
    model: number,
    points: readonly number[],
    faces: readonly (readonly number[])[],
    more: FbxRecord[] = [],
  ) {
    const id = this.add('Geometry', 'Shape', 'Mesh', [
      rec('Vertices', [doubles(points)]),
      rec('PolygonVertexIndex', [ints(faces.flatMap((f) => f.map((v, i) => (i === f.length - 1 ? ~v : v))))]),
      ...more,
    ]);
    this.link(id, model);
    return id;
  }
  material(model: number, name: string, props: FbxProps): number {
    const id = this.add('Material', name, '', [rec('ShadingModel', ['phong']), propsOf(props)]);
    this.link(id, model);
    return id;
  }
  /** A picture inside the file (`bytes`) or beside it. */
  texture(material: number, prop: string, file: string, bytes?: Uint8Array): void {
    const t = this.add('Texture', file, '', [
      rec('FileName', [`C:\\work\\${file}`]),
      rec('RelativeFilename', [file]),
    ]);
    this.link(t, material, prop);
    const v = this.add('Video', file, 'Clip', [
      rec('RelativeFilename', [file]),
      ...(bytes ? [rec('Content', [bytes])] : []),
    ]);
    this.link(v, t);
  }
  /** Weights of bones on a mesh; `at`: where each bone stood when it was bound, column by column. */
  skin(
    geometry: number,
    parts: readonly {
      bone: number;
      vertices: readonly number[];
      weights: readonly number[];
      at: readonly number[];
    }[],
  ): void {
    const skin = this.add('Deformer', '', 'Skin');
    this.link(skin, geometry);
    for (const p of parts) {
      const c = this.add('Deformer', '', 'Cluster', [
        rec('Indexes', [ints(p.vertices)]),
        rec('Weights', [doubles(p.weights)]),
        rec('Transform', [doubles([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p.at[12], -p.at[13], -p.at[14], 1])]),
        rec('TransformLink', [doubles(p.at)]),
      ]);
      this.link(c, skin);
      this.link(p.bone, c);
    }
  }
  /** A shape of a mesh, by way of others: each with how far each of its vertices goes. */
  blend(
    geometry: number,
    name: string,
    percent: number,
    shapes: readonly { full: number; vertices: readonly number[]; by: readonly number[] }[],
  ): number {
    const blend = this.add('Deformer', '', 'BlendShape');
    this.link(blend, geometry);
    const channel = this.add('Deformer', name, 'BlendShapeChannel', [
      rec('FullWeights', [doubles(shapes.map((s) => s.full))]),
      propsOf({ DeformPercent: percent }),
    ]);
    this.link(channel, blend);
    for (const s of shapes) {
      const g = this.add('Geometry', name, 'Shape', [
        rec('Indexes', [ints(s.vertices)]),
        rec('Vertices', [doubles(s.by)]),
      ]);
      this.link(g, channel);
    }
    return channel;
  }
  /** A take of one layer. `curves`: what of which object goes through which values ([second, value], straight). */
  take(
    name: string,
    seconds: number,
    curves: readonly {
      of: number;
      prop: string;
      part: string;
      keys: readonly (readonly [number, number])[];
    }[],
  ): void {
    const stack = this.add('AnimationStack', name, '', [
      propsOf({ LocalStart: 0, LocalStop: seconds * TICKS }),
    ]);
    const layer = this.add('AnimationLayer', 'Base', '');
    this.link(layer, stack);
    const nodes = new Map<string, number>();
    for (const c of curves) {
      const key = `${c.of} ${c.prop}`;
      if (!nodes.has(key)) {
        const start = Object.fromEntries(
          curves.filter((x) => `${x.of} ${x.prop}` === key).map((x) => [`d|${x.part}`, x.keys[0][1]]),
        );
        const node = this.add('AnimationCurveNode', c.prop, '', [propsOf(start)]);
        this.link(node, layer);
        this.link(node, c.of, c.prop);
        nodes.set(key, node);
      }
      const id = this.add('AnimationCurve', '', '', [
        rec('KeyTime', [doubles(c.keys.map(([t]) => t * TICKS))]),
        rec('KeyValueFloat', [doubles(c.keys.map(([, v]) => v))]),
        rec('KeyAttrFlags', [ints([4])]),
        rec('KeyAttrDataFloat', [doubles([0, 0, 0, 0])]),
        rec('KeyAttrRefCount', [ints([c.keys.length])]),
      ]);
      this.link(id, nodes.get(key)!, `d|${c.part}`);
    }
  }
  records(version = 7400): FbxRecord[] {
    return [
      rec('FBXHeaderExtension', [], [rec('FBXVersion', [int(version)]), rec('Creator', [this.creator])]),
      rec('GlobalSettings', [], [rec('Version', [int(1000)]), propsOf(this.settings)]),
      rec('Objects', [], this.objects),
      rec('Connections', [], this.links),
    ];
  }
  binary = (o: { version?: number; packed?: boolean } = {}) => binaryFbx(this.records(o.version), o);
  text = () => textFbx(this.records());
}

/** A box from −1 to 1, its faces wound outwards, times a size. */
export const boxPoints = (h: number): number[] =>
  [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? h : -h, i & 2 ? h : -h, i & 4 ? h : -h]);
export const BOX_FACES = [
  [0, 2, 3, 1],
  [4, 5, 7, 6],
  [0, 1, 5, 4],
  [2, 6, 7, 3],
  [0, 4, 6, 2],
  [1, 3, 7, 5],
];

/** Column by column, no turn, at a place. */
export const placed = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

export interface FigureNames {
  hips: string;
  spine: string;
  neck: string;
  head: string;
  /** With `{S}` where the side stands (the words of `sides`). */
  shoulder: string;
  arm: string;
  forearm: string;
  hand: string;
  thigh: string;
  shin: string;
  foot: string;
  fingers?: readonly string[];
}

/**
 * A skeleton of a person in centimetres, Y up, facing Z, arms out: its bones named as a program names them, moved
 * by a take in which the left arm comes down by 60 degrees in a second and the hips go one metre forward.
 */
export function fbxFigure(names: FigureNames, sides: readonly [string, string], o: { mesh?: boolean } = {}) {
  const b = new FbxBuilder();
  const ids: Record<string, number> = {};
  const bone = (name: string, at: readonly number[], parent = 0) =>
    (ids[name] = b.model(name, 'LimbNode', { 'Lcl Translation': at }, parent));
  const hips = bone(names.hips, [0, 100, 0]);
  const spine = bone(names.spine, [0, 10, 0], hips);
  const neck = bone(names.neck, [0, 40, 0], spine);
  bone(names.head, [0, 10, 0], neck);
  sides.forEach((side, k) => {
    const x = k ? -1 : 1;
    const say = (name: string) => name.replace('{S}', side);
    const shoulder = bone(say(names.shoulder), [5 * x, 35, 0], spine);
    const arm = bone(say(names.arm), [12 * x, 0, 0], shoulder);
    const fore = bone(say(names.forearm), [28 * x, 0, 0], arm);
    const hand = bone(say(names.hand), [25 * x, 0, 0], fore);
    (names.fingers ?? []).forEach((f, i) => bone(say(f), [8 * x, 0, 2 * (2 - i)], hand));
    const thigh = bone(say(names.thigh), [9 * x, -5, 0], hips);
    const shin = bone(say(names.shin), [0, -45, 0], thigh);
    const foot = bone(say(names.foot), [0, -42, 0], shin);
    bone(`${say(names.foot)}End`, [0, -6, 14], foot);
  });
  if (o.mesh) {
    const body = b.model('Body', 'Mesh');
    const g = b.mesh(
      body,
      boxPoints(20).map((v, i) => (i % 3 === 1 ? v + 100 : v)),
      BOX_FACES,
    );
    b.skin(g, [
      { bone: hips, vertices: [0, 1, 2, 3, 4, 5, 6, 7], weights: Array(8).fill(1), at: placed(0, 100, 0) },
    ]);
  }
  const left = ids[names.arm.replace('{S}', sides[0])];
  b.take('Walk', 1, [
    { of: left, prop: 'Lcl Rotation', part: 'Z', keys: [[0, 0], [1, -60]] },
    { of: hips, prop: 'Lcl Translation', part: 'X', keys: [[0, 0], [1, 0]] },
    { of: hips, prop: 'Lcl Translation', part: 'Y', keys: [[0, 100], [1, 100]] },
    { of: hips, prop: 'Lcl Translation', part: 'Z', keys: [[0, 0], [1, 100]] },
  ]); // prettier-ignore
  return b;
}

/** The names of a plain skeleton (sides 'Left' and 'Right'). */
export const PLAIN_NAMES: FigureNames = {
  hips: 'Hips',
  spine: 'Spine',
  neck: 'Neck',
  head: 'Head',
  shoulder: '{S}Shoulder',
  arm: '{S}Arm',
  forearm: '{S}ForeArm',
  hand: '{S}Hand',
  thigh: '{S}UpLeg',
  shin: '{S}Leg',
  foot: '{S}Foot',
};

/** A box that names a picture; `picture`: the file holds it. */
export function fbxCrate(name: string, picture?: Uint8Array): Uint8Array {
  const b = new FbxBuilder();
  const m = b.model('Crate', 'Mesh', { 'Lcl Translation': [300, 100, 200] });
  b.mesh(m, boxPoints(100), BOX_FACES);
  b.texture(b.material(m, 'Wood', { DiffuseColor: [1, 1, 1] }), 'DiffuseColor', name, picture);
  return b.binary({ packed: true });
}
