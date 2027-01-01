import type { Mat4, Vec3 } from '../../math/types';
import {
  childOf,
  childrenOf,
  numberOf,
  numbersOf,
  textOf,
  type FbxFile,
  type FbxNode,
  type FbxValue,
} from './container';

/*
 * What an FBX file says, one way for all versions: objects with properties (their template's where they have none of
 * their own) and the connections between them. Files before 7 name objects instead of numbering them, keep a mesh
 * in its model and curves in "Takes": they are given the objects a newer file would have.
 */

export interface FbxProp {
  type: string;
  flags: string;
  values: FbxValue[];
}

export interface FbxObject {
  id: string;
  /** Model, Geometry, Material, Deformer … */
  kind: string;
  name: string;
  /** Mesh, LimbNode, Cluster … */
  sub: string;
  node: FbxNode;
  own: Map<string, FbxProp>;
  template: Map<string, FbxProp> | undefined;
}

export interface FbxLink {
  object: FbxObject;
  /** The property it is connected to ('' : the object itself). */
  prop: string;
}

export interface FbxScene {
  version: number;
  objects: Map<string, FbxObject>;
  /** What hangs on an object, in the order of the file. */
  under: (id: string) => readonly FbxLink[];
  /** What an object hangs on. */
  over: (id: string) => readonly FbxLink[];
  settings: Map<string, FbxProp>;
  /** The "Takes" of a file before 7. */
  takes: FbxNode | undefined;
  /** The program that wrote it. */
  creator: string;
  /** File coordinates (their unit, their axes) → metres, Z up, facing −Y. */
  toWorld: Mat4;
  /** Metres of one unit of the file. */
  unit: number;
}

/** The scene itself, which everything hangs on. */
export const ROOT = '0';

const unescape = (s: string): string =>
  s.replace(/FBXASC(\d{3})/g, (_m, n: string) => String.fromCharCode(Number(n)));

/** 'Name\0\1Class' (binary) and 'Class::Name' (text) as a name. */
export function nameOf(v: FbxValue | undefined): string {
  if (typeof v !== 'string') return '';
  const zero = v.indexOf('\0\x01');
  if (zero >= 0) return unescape(v.slice(0, zero));
  const at = v.indexOf('::');
  return unescape(at < 0 ? v : v.slice(at + 2)).replace(/\0/g, '');
}

/** One way to write 'Cube\0\1Model' and 'Model::Cube', which name the same object in different places. */
export function idOf(v: FbxValue | undefined): string {
  if (typeof v !== 'string') return v === undefined ? '' : String(v as number);
  const zero = v.indexOf('\0\x01');
  return zero >= 0 ? `${v.slice(zero + 2)}::${v.slice(0, zero)}` : v;
}

export function propsOf(n: FbxNode | undefined): Map<string, FbxProp> {
  const out = new Map<string, FbxProp>();
  const read = (list: FbxNode[], skip: number) => {
    for (const p of list) {
      const [name, type, ...rest] = p.values;
      if (typeof name !== 'string' || out.has(name)) continue;
      const flags = rest[skip - 3];
      out.set(name, {
        type: typeof type === 'string' ? type : '',
        flags: typeof flags === 'string' ? flags : '',
        values: p.values.slice(skip),
      });
    }
  };
  // P: name, type, label, flags, values… (before 7: Property: name, type, flags, values…)
  read(childrenOf(childOf(n, 'Properties70'), 'P'), 4);
  read(childrenOf(childOf(n, 'Properties60'), 'Property'), 3);
  return out;
}

const finite = (v: FbxValue | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export const propOf = (o: FbxObject | undefined, name: string): FbxProp | undefined =>
  o?.own.get(name) ?? o?.template?.get(name);

export function numberProp(o: FbxObject | undefined, name: string, fallback: number): number {
  return finite(propOf(o, name)?.values[0]) ?? fallback;
}

export function vectorProp(o: FbxObject | undefined, name: string, fallback: Vec3): Vec3 {
  const p = propOf(o, name);
  if (!p) return [...fallback];
  return [0, 1, 2].map((i) => finite(p.values[i]) ?? fallback[i]) as Vec3;
}

export const textProp = (o: FbxObject | undefined, name: string): string => {
  const v = propOf(o, name)?.values[0];
  return typeof v === 'string' ? v : '';
};

const NOTHING: readonly FbxLink[] = [];

export function sceneOf(file: FbxFile): FbxScene {
  const top = (name: string) => file.nodes.filter((n) => n.name === name);
  const templates = new Map<string, Map<string, FbxProp>>();
  for (const type of top('Definitions').flatMap((d) => childrenOf(d, 'ObjectType')))
    for (const t of childrenOf(type, 'PropertyTemplate')) {
      const key = textOf(type);
      // (a kind with several templates, as attributes have: by the name of the class too)
      templates.set(`${key}:${textOf(t)}`, propsOf(t));
      if (!templates.has(key)) templates.set(key, propsOf(t));
    }
  const ATTRIBUTES: Readonly<Record<string, string>> = {
    Camera: 'FbxCamera',
    Light: 'FbxLight',
    LimbNode: 'FbxSkeleton',
    Null: 'FbxNull',
  };

  const objects = new Map<string, FbxObject>();
  const links: [string, string, string][] = [];
  const add = (o: FbxObject) => {
    if (!objects.has(o.id)) objects.set(o.id, o);
  };
  let settings = propsOf(top('GlobalSettings')[0]);
  for (const node of top('Objects').flatMap((o) => o.children)) {
    if (node.name === 'GlobalSettings') {
      if (!settings.size) settings = propsOf(node);
      continue;
    }
    const numbered = typeof node.values[0] === 'number' || /^-?\d+$/.test(textOf(node));
    const [id, named, sub] = numbered ? node.values : [node.values[0], node.values[0], node.values[1]];
    if (id === undefined) continue;
    const o: FbxObject = {
      id: idOf(id),
      kind: node.name,
      name: nameOf(named),
      sub: typeof sub === 'string' ? sub : '',
      node,
      own: propsOf(node),
      template: undefined,
    };
    const special = node.name === 'NodeAttribute' ? ATTRIBUTES[o.sub] : undefined;
    // (attributes have one template for the kind most of them are: of no use to the others)
    o.template = special ? templates.get(`${node.name}:${special}`) : templates.get(node.name);
    add(o);
    if (numbered || node.name !== 'Model') continue;
    // before 7: a model holds its mesh, its shapes, or what makes it a light or a camera
    if (childOf(node, 'Vertices')) {
      add({ ...o, id: `${o.id}#mesh`, kind: 'Geometry', sub: 'Mesh' });
      links.push([`${o.id}#mesh`, o.id, '']);
      const shapes = childrenOf(node, 'Shape');
      if (shapes.length) {
        const blend = `${o.id}#shapes`;
        add({ ...o, id: blend, kind: 'Deformer', sub: 'BlendShape' });
        links.push([blend, `${o.id}#mesh`, '']);
        shapes.forEach((s, i) => {
          const name = textOf(s);
          const channel = `${blend}${i}`;
          const value = o.own.get(name);
          add({
            ...o,
            id: channel,
            name,
            kind: 'Deformer',
            sub: 'BlendShapeChannel',
            own: new Map(value ? [['DeformPercent', value]] : []),
          });
          add({ ...o, id: `${channel}#shape`, name, kind: 'Geometry', sub: 'Shape', node: s });
          links.push([channel, blend, ''], [`${channel}#shape`, channel, '']);
        });
      }
    } else if (/^(Light|Camera|LimbNode|Limb|Null)$/.test(o.sub)) {
      add({ ...o, id: `${o.id}#data`, kind: 'NodeAttribute' });
      links.push([`${o.id}#data`, o.id, '']);
    }
  }

  for (const c of top('Connections').flatMap((n) => n.children)) {
    if (c.name !== 'C' && c.name !== 'Connect') continue;
    const [, from, to, prop] = c.values;
    let target = idOf(to);
    if (target === 'Model::Scene') target = ROOT;
    // before 7 what bends a mesh hangs on its model
    const bends = objects.get(idOf(from))?.kind === 'Deformer' && objects.has(`${target}#mesh`);
    links.push([idOf(from), bends ? `${target}#mesh` : target, typeof prop === 'string' ? prop : '']);
  }
  const under = new Map<string, FbxLink[]>();
  const over = new Map<string, FbxLink[]>();
  const put = (m: Map<string, FbxLink[]>, id: string, l: FbxLink) => {
    const list = m.get(id);
    if (list) list.push(l);
    else m.set(id, [l]);
  };
  const seen = new Set<string>();
  for (const [from, to, prop] of links) {
    const [a, b] = [objects.get(from), objects.get(to)];
    const key = `${from}|${to}|${prop}`;
    if (!a || from === to || (!b && to !== ROOT) || seen.has(key)) continue;
    seen.add(key);
    put(under, to, { object: a, prop });
    if (b) put(over, from, { object: b, prop });
  }

  const unitCm = finite(settings.get('UnitScaleFactor')?.values[0]) ?? 1;
  const unit = (unitCm > 0 && unitCm < 1e9 ? unitCm : 1) / 100;
  const header = top('FBXHeaderExtension')[0];
  const about = propsOf(childOf(header, 'SceneInfo'));
  const creator = [
    textOf(top('Creator')[0]),
    textOf(childOf(header, 'Creator')),
    ...['Original|ApplicationName', 'LastSaved|ApplicationName'].map((k) => {
      const v = about.get(k)?.values[0];
      return typeof v === 'string' ? v : '';
    }),
  ].join(' ');
  return {
    version: file.version,
    objects,
    under: (id) => under.get(id) ?? NOTHING,
    over: (id) => over.get(id) ?? NOTHING,
    settings,
    takes: top('Takes')[0],
    creator,
    toWorld: axesOf(settings, unit),
    unit,
  };
}

/** The file's axes as a turn (a mirror for left-handed ones) into the editor's, with its unit. */
function axesOf(settings: ReadonlyMap<string, FbxProp>, unit: number): Mat4 {
  const get = (name: string, fallback: number) => finite(settings.get(name)?.values[0]) ?? fallback;
  const axes = [get('CoordAxis', 0), get('FrontAxis', 2), get('UpAxis', 1)];
  const sound = [0, 1, 2].every((a) => axes.includes(a));
  const [right, front, up] = sound ? axes : [0, 2, 1];
  const sign = (name: string) => (get(name, 1) < 0 ? -1 : 1);
  const m: Mat4 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  m[4 * right] = unit * (sound ? sign('CoordAxisSign') : 1);
  m[4 * front + 1] = -unit * (sound ? sign('FrontAxisSign') : 1);
  m[4 * up + 2] = unit * (sound ? sign('UpAxisSign') : 1);
  return m;
}

/** A matrix of a record (columns one after the other, as here); null when it is none. */
export function matrixOf(n: FbxNode | undefined): Mat4 | null {
  const v = numbersOf(n);
  if (v.length < 16) return null;
  const m = Array.from(v.subarray(0, 16));
  return m.every(Number.isFinite) ? m : null;
}

/** Frames per second the file was made at, by its settings. */
export function frameRateOf(s: FbxScene): number {
  const mode = finite(s.settings.get('TimeMode')?.values[0]) ?? 0;
  const rates = [30, 120, 100, 60, 50, 48, 30, 30, 29.97, 29.97, 25, 24, 1000, 23.976, 0, 96, 72, 59.94];
  if (mode === 14) return finite(s.settings.get('CustomFrameRate')?.values[0]) ?? 30;
  return rates[mode] || 30;
}

export { childOf, childrenOf, numberOf, numbersOf, textOf };
