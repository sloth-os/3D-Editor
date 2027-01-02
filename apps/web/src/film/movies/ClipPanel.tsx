import { clipAt, type StripClip, type StripData } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { EnumButtons, Panel, Row, SelectField } from '../../ui/fields/fields';
import { Num } from '../edit/ClipInspector';

/* What a clip shows, where in the picture, and where it goes. */

const ENDS = [
  { value: 'HOLD', label: 'Stays' },
  { value: 'LOOP', label: 'Again' },
  { value: 'BLANK', label: 'Gone' },
] as const;
const FITS = [
  { value: 'CONTAIN', label: 'Whole' },
  { value: 'COVER', label: 'Fills' },
  { value: 'STRETCH', label: 'Stretched' },
] as const;
const WINDOWS = [
  { value: 'NONE', label: 'The whole picture' },
  { value: 'RECTANGLE', label: 'A rectangle' },
  { value: 'ELLIPSE', label: 'An ellipse' },
  { value: 'LINE', label: 'One side of a line' },
] as const;

export function ClipPanel(p: {
  s: ProjectSession;
  strip: StripData;
  /** Frame of the strip the film stands at. */
  at: number;
  set: (params: Record<string, unknown>) => void;
}) {
  const { s, strip: x, set } = p;
  const c: StripClip = x.clip ?? { end: 'HOLD', turn: 0 };
  const w = c.window;
  const shots = s.doc.getScene().shots ?? [];
  const keys = c.keys ?? [];
  const at = Math.max(0, Math.round(p.at));
  const now = clipAt(x, at);
  // with keys a field says what it is at the playhead; without, for all of the clip
  const place = (field: Record<string, unknown>) =>
    keys.length
      ? set({
          keys: [
            ...keys.filter((k) => k.frame !== at),
            { ...keys.find((k) => k.frame === at), ...field, frame: at },
          ],
        })
      : set(field);
  return (
    <>
      <Panel title="Moving picture" id="clip-movie">
        <Row label="Shows">
          <SelectField
            value={c.shot ? `shot:${c.shot}` : `movie:${c.movie ?? ''}`}
            testId="clip-source"
            options={[
              ...(c.shot || c.movie ? [] : [{ value: 'movie:', label: 'Nothing yet' }]),
              ...s.doc.listMovies().map((m) => ({ value: `movie:${m.id}`, label: m.name })),
              ...shots.map((k) => ({ value: `shot:${k.id}`, label: `Shot ${k.name}` })),
            ]}
            onChange={(v) => {
              const id = v.slice(v.indexOf(':') + 1);
              if (id) set(v.startsWith('shot:') ? { source_shot: id } : { movie: id });
            }}
          />
        </Row>
        <Num
          label="Start at"
          value={x.offset}
          min={0}
          max={100_000}
          step={0.01}
          precision={2}
          unit=" s"
          title="Left out at its beginning"
          testId="clip-offset"
          set={(offset) => set({ offset })}
        />
        <Num
          label="Speed"
          value={x.speed * 100}
          min={5}
          max={2000}
          unit=" %"
          testId="clip-speed"
          set={(v) => set({ speed: v / 100 })}
        />
        <Row label="At its end">
          <EnumButtons value={c.end} options={[...ENDS]} onChange={(end) => set({ end })} compact />
        </Row>
      </Panel>
      <Panel title="Place" id="clip-place">
        <Row label="Fit">
          <EnumButtons value={x.fit} options={[...FITS]} onChange={(fit) => set({ fit })} compact />
        </Row>
        <Num
          label="Size"
          value={now.scale * 100}
          min={1}
          max={1000}
          unit=" %"
          testId="clip-scale"
          set={(v) => place({ scale: v / 100 })}
        />
        <Num
          label="Right"
          value={now.shift[0] * 100}
          min={-500}
          max={500}
          unit=" %"
          set={(v) => place({ shift: [v / 100, now.shift[1]] })}
        />
        <Num
          label="Up"
          value={now.shift[1] * 100}
          min={-500}
          max={500}
          unit=" %"
          set={(v) => place({ shift: [now.shift[0], v / 100] })}
        />
        <Num
          label="Turned"
          value={now.turn}
          min={-3600}
          max={3600}
          unit="°"
          title="Degrees counter-clockwise"
          set={(turn) => place({ turn })}
        />
        <Row label="Window" title="The part of the frame it shows in">
          <SelectField
            value={w?.shape ?? 'NONE'}
            options={[...WINDOWS]}
            testId="clip-window"
            onChange={(shape) => set({ window: shape === 'NONE' ? null : { shape } })}
          />
        </Row>
        {w &&
          (
            [
              ['x', 'Middle across', 0, 100],
              ['y', 'Middle down', 0, 100],
              ...(w.shape === 'LINE'
                ? []
                : ([
                    ['width', 'Width', 0, 300],
                    ['height', 'Height', 0, 300],
                  ] as const)),
            ] as const
          ).map(([field, label, min, max]) => (
            <Num
              key={field}
              label={label}
              value={(now.window?.[field] ?? w[field]) * 100}
              min={min === 0 && max === 100 ? -300 : min}
              max={max === 100 ? 400 : max}
              unit=" %"
              set={(v) => (keys.length ? place({ [field]: v / 100 }) : set({ window: { [field]: v / 100 } }))}
            />
          ))}
        {w && (
          <Num
            label="Line"
            value={w.line * 100}
            min={0}
            max={20}
            step={0.1}
            precision={1}
            unit=" %"
            title="Width of a line along its edge, of the height of the picture"
            set={(v) => set({ window: { line: v / 100 } })}
          />
        )}
        <div class="film-buttons">
          <button
            type="button"
            class="btn"
            data-testid="clip-key"
            title="Keeps its place at the playhead: between two places it goes softly"
            onClick={() =>
              set({
                keys: [
                  ...keys.filter((k) => k.frame !== at),
                  { ...keys.find((k) => k.frame === at), frame: at, scale: now.scale, shift: now.shift },
                ],
              })
            }
          >
            Place at frame {at}
          </button>
          {keys.length > 0 && (
            <button type="button" class="btn" data-testid="clip-still" onClick={() => set({ keys: [] })}>
              Stand still ({keys.length} place{keys.length === 1 ? '' : 's'})
            </button>
          )}
        </div>
      </Panel>
    </>
  );
}
