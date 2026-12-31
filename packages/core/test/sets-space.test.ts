import { describe, expect, it } from 'vitest';
import { DeskScene, createFCurve, insertKeyframe, type SceneDoc, type Vec3 } from '../src';
import { readSetPieces, type SetSpace } from '../src/sets/space';
import { filmEditor } from './film-script-fixture';
import { yardFilm } from './film-yard-fixture';

const SCRIPT = `INT. YARD - DAY\n\nNobody is there.\n`;

const spaceOf = (doc: SceneDoc, set: string): SetSpace => new DeskScene(doc).setSpace(1, [set])!;
const label = (x: { label: string } | null) => x?.label ?? null;

describe('the pieces of a set, for cameras and people', () => {
  it('tells its ground from its water and what stands on them', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    box('Pond Water', [8, 0, 0.05], [4, 4, 0.1]);
    box('Table', [0, 0, 0.4], [1.4, 0.8, 0.8]);
    const space = spaceOf(doc, yard);
    expect(space.hasGround).toBe(true);
    expect(space.indoors).toBe(false);
    expect(space.groundAt(0, 0)).toBeCloseTo(0, 5);
    expect(space.groundAt(8, 0)).toBeCloseTo(0, 5);
    expect(space.groundAt(8, 0, true)).toBeCloseTo(0.1, 5);
    expect(space.groundAt(40, 0)).toBeNull();
    const [table, ...more] = space.pieces((l) => l === 'Table');
    expect(more).toEqual([]);
    expect(table.min.map((v) => +v.toFixed(3))).toEqual([-0.7, -0.4, 0]);
    expect(table.max.map((v) => +v.toFixed(3))).toEqual([0.7, 0.4, 0.8]);
    // ground and water are no pieces
    expect(space.pieces(() => true).map((p) => p.label)).toEqual(['Table']);
  });

  it('carries feet up a step, not up a table', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    box('Step', [0, 0, 0.15], [2, 2, 0.3]);
    box('Table', [5, 0, 0.4], [2, 2, 0.8]);
    const space = spaceOf(doc, yard);
    expect(space.footing(0, 0, 0)).toBeCloseTo(0.3, 5);
    // whoever is on the table already stays there; whoever is before it does not get up on it
    expect(space.footing(5, 0, 0.8)).toBeCloseTo(0.8, 5);
    expect(space.footing(5, 0, 0)).toBeCloseTo(0, 5);
    expect(label(space.bodyIn([5, 0, 0], 1.7, 0.25))).toBe('Table');
    expect(space.footing(40, 0, 0)).toBeNull();
  });

  it('finds what is in the way of a body', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    box('Wall', [0, 3, 1.5], [6, 0.3, 3]);
    box('Kerb', [0, -3, 0.05], [6, 0.3, 0.1]);
    const space = spaceOf(doc, yard);
    expect(label(space.bodyIn([0, 3, 0], 1.7, 0.25))).toBe('Wall');
    expect(label(space.bodyIn([0, 2.7, 0], 1.7, 0.25))).toBe('Wall');
    expect(space.bodyIn([0, 2.4, 0], 1.7, 0.25)).toBeNull();
    // over a kerb one steps
    expect(space.bodyIn([0, -3, 0.1], 1.7, 0.25)).toBeNull();
  });

  it('knows where a camera cannot stand', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    box('Hut', [6, 0, 1.5], [3, 3, 3]);
    const space = spaceOf(doc, yard);
    expect(space.cameraIn([0, 0, 1.6])).toBeNull();
    expect(label(space.cameraIn([0, 0, -2]))).toBe('Ground');
    expect(label(space.cameraIn([0, 0, 0.1]))).toBe('Ground');
    expect(space.cameraIn([0, 0, 0.4])).toBeNull();
    expect(label(space.cameraIn([6, 0, 1.6]))).toBe('Hut');
    expect(label(space.cameraIn([4.45, 0, 1.6]))).toBe('Hut');
    expect(space.cameraIn([4.2, 0, 1.6])).toBeNull();
  });

  it('measures what right before the lens covers of a picture', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    box('Post', [0, -4, 1.5], [0.6, 0.2, 3]);
    const space = spaceOf(doc, yard);
    const eye: Vec3 = [0, -5, 1.5];
    // a picture 60° wide and 36° high, along +Y
    const ray = (x: number, y: number): Vec3 => [x * 0.577, 1, y * 0.325];
    const covered = space.cover(eye, ray, 10);
    expect(covered).toBeGreaterThan(0.4);
    expect(covered).toBeLessThan(0.75);
    // its subject beyond 1.9 m, the post is no nearer than half way to it
    expect(space.cover(eye, ray, 1.9)).toBe(0);
    expect(space.cover([0, -12, 1.5], ray, 20)).toBe(0);
  });

  it('sees through panes, and through a wall drawn from its front alone', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    const pane = box('Pane', [0, 2, 1.5], [6, 0.02, 3]);
    const wall = box('Wall', [0, 6, 1.5], [6, 0.3, 3]);
    const paint = (id: string, material: object) => {
      const slot = doc.addMaterial({ name: 'M', ...material } as never);
      doc.updateObject(id, { material_slots: [slot] });
    };
    paint(pane, { transmission: 1 });
    const hit = () => {
      const space = spaceOf(doc, yard);
      return space.owners.get(space.cast([0, 0, 1.5], [0, 1, 0], 20)!.target.id)!.label;
    };
    expect(hit()).toBe('Wall');
    paint(pane, { transmission: 0 });
    expect(hit()).toBe('Pane');
    // from inside of a box whose back faces are not drawn, one looks out
    paint(wall, { use_backface_culling: true });
    const space = spaceOf(doc, yard);
    expect(space.cast([0, 6, 1.5], [0, 1, 0], 20)).toBeNull();
    expect(space.cast([0, 9, 1.5], [0, -1, 0], 20)).not.toBeNull();
  });

  it('leaves out ground cover, and what the desk knows by its role', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    const known = box('Statue', [3, 0, 1], [1, 1, 2]);
    doc.updateObject(known, { custom_props: { desk_role: 'landmark' } });
    const space = spaceOf(doc, yard);
    expect(space.pieces(() => true)).toEqual([]);
    expect(space.bodyIn([3, 0, 0], 1.7, 0.2)).toBeNull();
  });

  it('follows a piece that moves', () => {
    const { doc, yard, box } = yardFilm(SCRIPT);
    const cart = box('Cart', [0, 0, 0.5], [1, 1, 1]);
    const x = createFCurve({ target_type: 'object', target_id: cart, path: 'location', index: 0 });
    doc.setFCurve(insertKeyframe(insertKeyframe(x, 1, 0), 25, 6));
    const scene = new DeskScene(doc);
    expect(label(scene.setSpace(1, [yard])!.bodyIn([0, 0, 0], 1.7, 0.2))).toBe('Cart');
    expect(scene.setSpace(25, [yard])!.bodyIn([0, 0, 0], 1.7, 0.2)).toBeNull();
    expect(label(scene.setSpace(25, [yard])!.bodyIn([6, 0, 0], 1.7, 0.2))).toBe('Cart');
    expect(scene.setSpace(25, [yard])!.pieces((l) => l === 'Cart')[0].min[0]).toBeCloseTo(5.5, 3);
  });

  it('is a room between the walls of an interior, and says how much of a picture lies outside of it', () => {
    const { doc, ok } = filmEditor();
    const { collection } = ok('set.create', { kind: 'INTERIOR', variant: 'BEDROOM' });
    const space = spaceOf(doc, collection);
    expect(space.indoors).toBe(true);
    const walls = space.pieces((l) => /wall$/i.test(l));
    expect(walls.length).toBeGreaterThan(2);
    const [x0, x1] = [Math.min(...walls.map((w) => w.min[0])), Math.max(...walls.map((w) => w.max[0]))];
    const [y0, y1] = [Math.min(...walls.map((w) => w.min[1])), Math.max(...walls.map((w) => w.max[1]))];
    const c: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, 1.2];
    expect(space.inRoom(c)).toBe(true);
    expect(space.inRoom([x0 - 1, c[1], 1.2])).toBe(false);
    expect(space.inRoom([c[0], c[1], 12])).toBe(false);
    const narrow = (x: number, y: number): Vec3 => [x * 0.1, 1, y * 0.06];
    const broad = (x: number, y: number): Vec3 => [x * 3, 1, y * 2];
    // from the middle of the room there is nothing but room; from far before it, past its walls
    expect(space.outside(c, c, broad)).toBe(0);
    expect(space.outside([c[0], y0 - 6, 1.2], c, narrow)).toBe(0);
    expect(space.outside([c[0], y0 - 6, 1.2], c, broad)).toBeGreaterThan(0.4);
    // a subject in the garden is in no room
    expect(space.outside([c[0], y0 - 6, 1.2], [c[0], y0 - 20, 1.2], broad)).toBe(0);
  });

  it('has a hallway behind the door of a room, for those who go through it', () => {
    const { doc, ok } = filmEditor();
    const { collection, marks } = ok('set.create', { kind: 'INTERIOR', variant: 'KITCHEN' });
    const space = spaceOf(doc, collection);
    const [x, y] = marks.find((m: { name: string }) => m.name === 'door').at;
    const hall = space.pieces((label) => /hallway$/i.test(label))[0];
    const behind: Vec3 = [(hall.min[0] + hall.max[0]) / 2, y, 1];
    expect(Math.abs(behind[0] - x)).toBeLessThan(2.5);
    expect(space.inRoom(behind)).toBe(false);
    expect(space.inRoom(behind, true)).toBe(true);
    // the way there leaves no gap between the room and the hallway
    for (let t = 0; t <= 1; t += 0.05) {
      const p: Vec3 = [x + (behind[0] - x) * t, y, 1];
      expect(space.inRoom(p, true), `${p}`).toBe(true);
    }
  });

  it('is nothing for a set without meshes', () => {
    const { doc } = filmEditor();
    const empty = doc.addCollection({ name: 'Empty' });
    expect(readSetPieces(doc, [empty], 1)).toBeNull();
    expect(new DeskScene(doc).setSpace(1, [empty])).toBeNull();
    expect(new DeskScene(doc).setSpace(1)).toBeNull();
  });
});
