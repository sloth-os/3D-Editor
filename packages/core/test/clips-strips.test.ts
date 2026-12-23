import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  SceneEvaluator,
  defaultNlaStrip,
  mapStripTime,
  mapTracksTime,
  nlaStripActionFrame,
  nlaStripsAt,
  splitNlaStrip,
  stripFit,
  withStripLength,
  type ActionChannel,
  type NlaStripData,
  type NlaTrackData,
} from '../src';

const strip = (o: Partial<NlaStripData>): NlaStripData =>
  withStripLength({
    ...defaultNlaStrip('s', 'S', 'a'),
    frame_start: 1,
    action_frame_start: 1,
    action_frame_end: 25,
    ...o,
  });
const track = (strips: NlaStripData[], more: Partial<NlaTrackData> = {}): NlaTrackData => ({
  id: 't',
  name: 'T',
  mute: false,
  solo: false,
  strips,
  ...more,
});
const flat = (path: string, index: number, value: number): ActionChannel => ({
  target: 'OBJECT',
  path,
  index,
  keyframes: [{ frame: 1, value, interpolation: 'LINEAR' }],
  extrapolation: 'CONSTANT',
});
const frames = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.floor((to - from) / step + 1e-9) + 1 }, (_, i) => from + i * step);

describe('cutting a strip', () => {
  const shows = (strips: NlaStripData[], frame: number) => {
    const now = nlaStripsAt(track(strips), frame);
    const { strip: s, frame: at } = now[now.length - 1];
    return nlaStripActionFrame(s, at);
  };

  it('leaves pieces that play what it played, also in the middle of a round, slowed down or backwards', () => {
    const cases: Partial<NlaStripData>[] = [
      {},
      { repeat: 3 },
      { repeat: 2.5, scale: 2 },
      { repeat: 2.5, scale: 0.7, use_reverse: true },
      { repeat: 1, use_reverse: true, scale: 1.5 },
      { repeat: 0.4 },
    ];
    for (const more of cases) {
      const s = strip({ ...more, frame_start: 10 });
      for (const at of [10.5, 14, 22.25, 34, 46, 58, 70]) {
        if (at >= s.frame_end) continue;
        const parts = splitNlaStrip(s, at);
        expect(parts.length, JSON.stringify([more, at])).toBeGreaterThan(1);
        expect(parts[0].id).toBe('s');
        expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length);
        expect(parts[0].frame_end).toBeCloseTo(at, 9);
        expect(parts[parts.length - 1].frame_end).toBeCloseTo(s.frame_end, 9);
        for (const p of parts) expect(withStripLength(p).frame_end).toBeCloseTo(p.frame_end, 6);
        // at a round's very end the strip shows its last frame, the next piece its first: the same pose
        // of a loop; everywhere else the frames are the same
        for (const f of frames(10, s.frame_end, 0.25)) {
          const round = 24 * (more.scale ?? 1);
          const into = (f - 10) / round;
          if (Math.abs(into - Math.round(into)) < 1e-6) continue;
          expect(shows(parts, f), `${JSON.stringify(more)} cut at ${at}, frame ${f}`).toBeCloseTo(
            shows([s], f),
            6,
          );
        }
      }
    }
  });

  it('gives each end its own fade, and carries on a fade the cut goes through', () => {
    const s = strip({ blend_in: 6, blend_out: 4 });
    const [a, b] = splitNlaStrip(s, 13);
    expect([a.blend_in, a.blend_out, b.blend_in, b.blend_out]).toEqual([6, 0, 0, 4]);
    const [c, d] = splitNlaStrip(s, 4);
    expect([c.blend_in, d.blend_in]).toEqual([6, 3]);
  });

  it('does nothing at its ends or outside it', () => {
    const s = strip({});
    for (const at of [0, 1, 25, 30]) expect(splitNlaStrip(s, at)).toEqual([s]);
  });
});

describe('strips in time', () => {
  it('stretch to where their ends go', () => {
    const s = strip({ frame_start: 11, repeat: 2, blend_in: 4 });
    const m = mapStripTime(s, (f) => 1 + (f - 1) * 1.5);
    expect(m).toMatchObject({ frame_start: 16, frame_end: 88, scale: 1.5, blend_in: 6 });
    expect(withStripLength(m).frame_end).toBeCloseTo(88, 9);
    expect(mapStripTime(s, (f) => f + 5)).toMatchObject({ frame_start: 16, scale: 1, blend_in: 4 });
  });

  it('are cut where time changes its speed, so that the rest keeps its own', () => {
    const twice = (f: number) => (f < 13 ? f : f < 20 ? 13 + (f - 13) * 2 : f + 7);
    const [t] = mapTracksTime([track([strip({})])], twice, [13, 20]);
    expect(t.strips.map((s) => [s.frame_start, s.frame_end, s.scale])).toEqual([
      [1, 13, 1],
      [13, 27, 2],
      [27, 32, 1],
    ]);
  });

  it('find out whether they fit on a track', () => {
    const t = track([strip({ id: 'x', frame_start: 11 })]); // 11 … 35
    const at = (frame_start: number, action_frame_end = 25) =>
      stripFit(t, strip({ id: 'n', frame_start, action_frame_end })).fit;
    expect(at(35)).toBe('FREE');
    expect(at(40)).toBe('FREE');
    expect(at(30)).toBe('OVERLAPS');
    expect(at(1)).toBe('OVERLAPS');
    expect(at(11)).toBe('BLOCKED');
    expect(at(15, 10)).toBe('BLOCKED');
    expect(at(5, 60)).toBe('BLOCKED');
    // it is not in its own way
    expect(stripFit(t, t.strips[0]).fit).toBe('FREE');
  });
});

describe('strips that follow each other on a track', () => {
  const scene = () => {
    const doc = SceneDoc.create();
    const cube = doc.listObjects().find((o) => o.type === 'MESH')!.id;
    const a = doc.addAction({
      name: 'A',
      frame_end: 25,
      channels: [flat('location', 0, 10), flat('location', 1, 5)],
    });
    const b = doc.addAction({ name: 'B', frame_end: 25, channels: [flat('location', 0, 20)] });
    const at = (frame: number) =>
      new SceneEvaluator(doc).evaluate(frame).objects.find((o) => o.id === cube)!.data.location;
    return { doc, cube, a, b, at };
  };

  it('fade from the pose one ends in into the next, over a gap too when it is held', () => {
    const { doc, cube, a, b, at } = scene();
    for (const start of [25, 26, 40]) {
      doc.updateObject(cube, {
        nla_tracks: [
          track([
            strip({ id: 'a', action: a }),
            strip({ id: 'b', action: b, frame_start: start, blend_in: 10 }),
          ]),
        ],
      });
      expect(at(start)[0]).toBeCloseTo(10, 6);
      expect(at(start + 5)[0]).toBeCloseTo(15, 6);
      expect(at(start + 10)[0]).toBeCloseTo(20, 6);
      // a channel the second clip lacks fades to what is below: the stored 0
      expect(at(start)[1]).toBeCloseTo(5, 6);
      expect(at(start + 5)[1]).toBeCloseTo(2.5, 6);
      expect(at(start + 10)[1]).toBeCloseTo(0, 6);
      expect(at(start + 12)[1]).toBeCloseTo(0, 6);
    }
  });

  it('do so on an upper track too, when they follow at once; after a gap the tracks below show', () => {
    const { doc, cube, a, b, at } = scene();
    const put = (start: number) =>
      doc.updateObject(cube, {
        nla_tracks: [
          track([
            strip({ id: 'a', action: a, extrapolation: 'NOTHING' }),
            strip({ id: 'b', action: b, frame_start: start, blend_in: 10, extrapolation: 'NOTHING' }),
          ]),
        ],
      });
    put(26);
    expect(at(26)[0]).toBeCloseTo(10, 6);
    expect(at(31)[0]).toBeCloseTo(15, 6);
    put(40);
    expect(at(30)[0]).toBe(0);
    expect(at(45)[0]).toBeCloseTo(10, 6);
  });

  it('scale the bone locations of a clip made on a larger body, and nothing else', () => {
    const { doc, cube, a } = scene();
    doc.updateAction(a, {
      channels: [flat('location', 0, 10), flat('pose.bones["hips"].location', 2, -0.4)],
    });
    doc.updateObject(cube, {
      pose: {
        bones: { hips: { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] } },
      } as never,
      nla_tracks: [track([{ ...strip({ action: a }), location_scale: 0.5 }])],
    });
    const o = new SceneEvaluator(doc).evaluate(5).objects.find((x) => x.id === cube)!;
    expect(o.data.location[0]).toBe(10);
    expect(o.data.pose!.bones.hips.location[2]).toBeCloseTo(-0.2, 9);
  });
});
