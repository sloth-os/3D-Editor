import type { ComponentChildren } from 'preact';
import {
  filmTimecode,
  roleActor,
  TITLE_ANIMATIONS,
  type FilmShot,
  type FilmStrip,
  type StripData,
  type TransitionType,
} from '@3d-editor/core';
import { run } from '../../editor/editor';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import {
  Checkbox,
  EnumButtons,
  NumberField,
  Panel,
  Row,
  SelectField,
  TextField,
  useEditedText,
} from '../../ui/fields/fields';
import type { PanelProps } from '../../ui/panels';
import { FilmSettingsPanel } from '../FilmSettings';
import { ClipPanel } from '../movies/ClipPanel';
import { PlatePanel } from '../movies/PlatePanel';
import { ApprovalRow } from '../review/approval';
import { openVoices } from '../voices/studio';
import { copyLook, ENDINGS, remove, removeShots, split, TRANSITION_NAMES } from './actions';
import { CameraMarks } from './CameraMarks';
import { stripColor } from './paint';
import { editStateOf } from './state';
import './edit.css';

/*
 * The settings of what is chosen in the edit timeline: strips, a shot or its transition; with nothing
 * chosen those of the film. Every change is one operator on all that is chosen.
 */

const BUSES = [
  { value: 'DIALOGUE', label: 'Dialogue' },
  { value: 'MUSIC', label: 'Music' },
  { value: 'EFFECTS', label: 'Effects' },
  { value: 'AMBIENCE', label: 'Ambience' },
] as const;
const BLENDS = [
  { value: 'OVER', label: 'Over the picture' },
  { value: 'ADD', label: 'Adds light' },
  { value: 'MULTIPLY', label: 'Darkens' },
  { value: 'SCREEN', label: 'Lightens' },
] as const;
const ANIMATIONS: Record<(typeof TITLE_ANIMATIONS)[number], string> = {
  NONE: 'Stands still',
  FADE: 'Letters fade in',
  RISE: 'Lines rise',
  TYPE: 'Typed',
  TRACK: 'Letters drift apart',
  ROLL: 'Rolls up',
};
const FITS = [
  { value: 'CONTAIN', label: 'Whole' },
  { value: 'COVER', label: 'Fills' },
  { value: 'STRETCH', label: 'Stretched' },
] as const;
const STATUSES = ['PLANNED', 'BLOCKING', 'ANIMATION', 'LIGHTING', 'EFFECTS', 'FINAL'] as const;
/** What a look over the edit mostly changes. */
const LOOKS = [
  ['exposure', 'Exposure', -5, 5, 0],
  ['temperature', 'Warmth', -1, 1, 0],
  ['contrast', 'Contrast', 0, 2, 1],
  ['saturation', 'Saturation', 0, 2, 1],
  ['vignette', 'Vignette', 0, 1, 0],
  ['bloom', 'Glow', 0, 1, 0],
  ['fade', 'Faded blacks', 0, 1, 0],
] as const;

export const word = (id: string): string => id.charAt(0) + id.slice(1).toLowerCase();

interface Range {
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  unit?: string;
  slider?: boolean;
  title?: string;
  testId?: string;
}

export function Num(p: { label: string; value: number; set: (v: number) => void } & Range) {
  const { label, value, set, title, ...more } = p;
  return (
    <Row label={label} title={title}>
      <NumberField
        value={value}
        step={1}
        precision={0}
        {...more}
        onChange={(v, final) => final && v !== value && set(v)}
      />
    </Row>
  );
}

/** A colour of the film. They are kept as the screen shows them, unlike those of materials. */
export function FilmColor(p: {
  label: string;
  value: readonly number[];
  set: (c: string) => void;
  testId?: string;
}) {
  const hex = p.value
    .slice(0, 3)
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  return (
    <Row label={p.label}>
      <div class="colorfield" style={{ background: `#${hex}` }} title={`#${hex}`}>
        <input
          type="color"
          value={`#${hex}`}
          aria-label={p.label}
          data-testid={p.testId}
          onChange={(e) => p.set((e.target as HTMLInputElement).value)}
        />
      </div>
    </Row>
  );
}

/** Text of several lines, stored when the field is left or with Ctrl+Enter. */
export function LongText(p: {
  value: string;
  set: (v: string) => void;
  label: string;
  placeholder?: string;
  testId?: string;
}) {
  const [text, setText] = useEditedText(p.value);
  const store = () => text !== p.value && p.set(text);
  return (
    <textarea
      class="input"
      value={text}
      aria-label={p.label}
      placeholder={p.placeholder}
      data-testid={p.testId}
      onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
      onBlur={store}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) store();
        if (e.key === 'Escape') setText(p.value);
      }}
    />
  );
}

export function ClipInspector({ s }: PanelProps) {
  const { film, strips } = transportOf(s).cut.value;
  const c = editStateOf(s).chosen.value;
  const mine = strips.filter((x) => c.strips.has(x.strip.id));
  if (mine.length) return <StripSettings key={mine[0].strip.id} s={s} strips={mine} />;
  const shot = film.shots.find((x) => x.shot.id === c.transition || c.shots.has(x.shot.id));
  if (shot)
    return (
      <ShotSettings
        key={shot.shot.id}
        s={s}
        shots={film.shots.filter((x) => c.shots.has(x.shot.id))}
        shot={shot}
      />
    );
  return <FilmSettingsPanel s={s} />;
}

function Head(p: { color: string; title: string; about: string; children?: ComponentChildren }) {
  return (
    <header>
      <span class="swatch" style={{ background: p.color }} />
      <b title={p.title}>{p.title}</b>
      <span class="hint">{p.about}</span>
    </header>
  );
}

const NAMES: Record<StripData['type'], string> = {
  SOUND: 'Sound',
  TITLE: 'Title',
  SUBTITLE: 'Subtitle',
  IMAGE: 'Image',
  COLOR: 'Colour',
  ADJUSTMENT: 'Look',
  CLIP: 'Moving picture',
};

function StripSettings({ s, strips }: { s: ProjectSession; strips: FilmStrip[] }) {
  const t = transportOf(s);
  const [{ strip: x, start, length }] = strips;
  const { film } = t.cut.value;
  const ids = strips.map((k) => k.strip.id);
  // fields only one type has are offered while all that is chosen is of it
  const one = strips.every((k) => k.strip.type === x.type);
  const set = (params: Record<string, unknown>) =>
    void run('film.strip_update', { strip: ids, ...params }, 'ui');
  const style = (params: Record<string, unknown>) => set({ style: params });
  const finite = Number.isFinite(length) ? length : film.length - start;
  const shot = x.shot ? film.shots.find((k) => k.shot.id === x.shot)?.shot.name : null;
  const kind = one ? x.type : null;
  const text = kind === 'TITLE' || kind === 'SUBTITLE';
  return (
    <div class="film-panel" data-testid="clip-panel">
      <Head
        color={stripColor(x)}
        title={ids.length > 1 ? `${ids.length} strips` : x.name}
        about={ids.length > 1 ? '' : NAMES[x.type]}
      />
      {text && ids.length === 1 && (
        <Panel title="Text" id="clip-text">
          <Row full>
            <LongText
              value={x.text}
              label="Text"
              testId="clip-text"
              set={(v) => v.trim() && set({ text: v })}
            />
          </Row>
          {kind === 'SUBTITLE' && (
            <Row label="Speaker">
              <TextField value={x.speaker} onChange={(speaker) => set({ speaker })} />
            </Row>
          )}
        </Panel>
      )}
      {text && (
        <Panel title="Letters" id="clip-letters">
          <Num
            label="Size"
            value={x.style.size * 100}
            min={0.5}
            max={60}
            step={0.1}
            precision={1}
            unit=" %"
            title="Of the height of the picture"
            set={(v) => style({ size: v / 100 })}
            testId="clip-size"
          />
          <Row label="Font">
            <SelectField
              value={x.style.font ?? 'SANS'}
              options={[
                { value: 'SANS', label: 'Plain' },
                { value: 'ROUNDED', label: 'Rounded' },
                ...s.doc.listFonts().map((f) => ({ value: f.id, label: f.name })),
              ]}
              onChange={(font) => style({ font: font === 'SANS' ? null : font })}
            />
          </Row>
          <FilmColor label="Colour" value={x.style.color} set={(color) => style({ color })} />
          <Row label="Align">
            <EnumButtons
              value={x.style.align}
              options={[
                { value: 'LEFT', label: 'Left' },
                { value: 'CENTER', label: 'Middle' },
                { value: 'RIGHT', label: 'Right' },
              ]}
              onChange={(align) => style({ align })}
              compact
            />
          </Row>
          <Num
            label="Position X"
            value={x.style.x * 100}
            min={-50}
            max={150}
            unit=" %"
            slider
            title="0 is the left edge of the picture"
            set={(v) => style({ x: v / 100 })}
          />
          <Num
            label="Position Y"
            value={x.style.y * 100}
            min={-50}
            max={150}
            unit=" %"
            slider
            title="0 is the top of the picture"
            set={(v) => style({ y: v / 100 })}
          />
          <Row label="Animation">
            <SelectField
              value={x.style.animation}
              options={TITLE_ANIMATIONS.map((value) => ({ value, label: ANIMATIONS[value] }))}
              onChange={(animation) => style({ animation })}
            />
          </Row>
          <Num
            label="Spacing"
            value={x.style.tracking * 100}
            min={-20}
            max={200}
            unit=" %"
            set={(v) => style({ tracking: v / 100 })}
          />
          <Num
            label="Outline"
            value={x.style.outline * 100}
            min={0}
            max={50}
            unit=" %"
            set={(v) => style({ outline: v / 100 })}
          />
          <Num
            label="Shadow"
            value={x.style.shadow * 100}
            min={0}
            max={100}
            unit=" %"
            set={(v) => style({ shadow: v / 100 })}
          />
        </Panel>
      )}
      {kind === 'SOUND' && (
        <Panel title="Sound" id="clip-sound">
          {x.bus === 'DIALOGUE' && !!x.sound && !!s.doc.getSound(x.sound)?.speech?.text && (
            <Row label="Voice">
              <button
                type="button"
                class="btn"
                data-testid="clip-voices"
                title="Opens the line on the Voices page: speak it yourself, choose a take, set its ends"
                onClick={() => openVoices(s, { strip: x.id })}
              >
                {s.doc.getSound(x.sound)?.take ? 'Takes of this line' : 'Speak it yourself'}
              </button>
            </Row>
          )}
          <Num
            label="Level"
            value={x.gain_db}
            min={-60}
            max={24}
            step={0.1}
            precision={1}
            unit=" dB"
            set={(gain_db) => set({ gain_db })}
            testId="clip-gain"
          />
          <Num
            label="Pan"
            value={x.pan * 100}
            min={-100}
            max={100}
            slider
            title="−100 left, 100 right"
            set={(v) => set({ pan: v / 100 })}
          />
          <Row label="Bus" title="Music goes down under speech">
            <SelectField
              value={x.bus}
              options={[...BUSES]}
              onChange={(bus) => set({ bus })}
              testId="clip-bus"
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
            title="Left out at the beginning of the sound"
            set={(offset) => set({ offset })}
          />
          <Num
            label="Speed"
            value={x.speed * 100}
            min={5}
            max={2000}
            unit=" %"
            title="The pitch goes with it"
            set={(v) => set({ speed: v / 100 })}
          />
          <Row label="Repeat">
            <Checkbox
              value={x.loop}
              label="Loop"
              onChange={(loop) =>
                set({
                  loop,
                  ...(loop && !x.frame_length ? { frame_length: Math.max(1, Math.round(finite)) } : {}),
                })
              }
            />
          </Row>
          {x.envelope.length > 0 && (
            <div class="film-buttons">
              <button type="button" class="btn" onClick={() => set({ clear: ['envelope'] })}>
                Level steady again ({x.envelope.length} points)
              </button>
            </div>
          )}
        </Panel>
      )}
      {kind === 'CLIP' && <ClipPanel s={s} strip={x} at={t.frame.value - start} set={set} />}
      {kind === 'IMAGE' && (
        <Panel title="Image" id="clip-image">
          <Row label="Image">
            <SelectField
              value={x.image ?? ''}
              options={s.doc.listImages().map((k) => ({ value: k.id, label: k.name }))}
              onChange={(image) => set({ image })}
            />
          </Row>
          <Row label="Fit">
            <EnumButtons value={x.fit} options={[...FITS]} onChange={(fit) => set({ fit })} compact />
          </Row>
          <Num
            label="Size"
            value={x.scale * 100}
            min={1}
            max={1000}
            unit=" %"
            set={(v) => set({ scale: v / 100 })}
          />
          <Num
            label="Right"
            value={x.shift[0] * 100}
            min={-500}
            max={500}
            unit=" %"
            set={(v) => set({ shift: [v / 100, x.shift[1]] })}
          />
          <Num
            label="Up"
            value={x.shift[1] * 100}
            min={-500}
            max={500}
            unit=" %"
            set={(v) => set({ shift: [x.shift[0], v / 100] })}
          />
          <Num
            label="Zoom"
            value={((x.motion?.scale ?? x.scale) / x.scale - 1) * 100}
            min={-90}
            max={400}
            unit=" %"
            title="How much larger it has become at its end: a slow move over a still picture"
            set={(v) =>
              set({
                motion: v ? { scale: x.scale * (1 + v / 100), shift: x.motion?.shift ?? x.shift } : null,
              })
            }
          />
        </Panel>
      )}
      {kind === 'COLOR' && (
        <Panel title="Colour" id="clip-colour">
          <FilmColor label="Colour" value={x.color} set={(color) => set({ color })} />
        </Panel>
      )}
      {kind === 'ADJUSTMENT' && (
        <Panel title="What it changes" id="clip-look">
          {LOOKS.map(([id, label, min, max, rest]) => (
            <Num
              key={id}
              label={label}
              value={x.look?.[id] ?? rest}
              min={min}
              max={max}
              step={0.01}
              precision={2}
              slider
              set={(v) => set({ look: { [id]: v } })}
            />
          ))}
          <div class="film-buttons">
            <button
              type="button"
              class="btn"
              title="Take over the look of the shot at the playhead"
              onClick={() => copyLook(s, ids)}
            >
              As the shot here
            </button>
          </div>
        </Panel>
      )}
      <Panel title="When" id="clip-when">
        {ids.length === 1 && (
          <>
            <Num
              label="Start"
              value={start}
              min={-100_000}
              title={filmTimecode(Math.max(0, start), film.fps)}
              set={(to) => void run('film.strip_move', { strip: x.id, to: Math.round(to) }, 'ui')}
              testId="clip-from"
            />
            <Num
              label="Frames"
              value={Math.round(finite)}
              min={1}
              title={`${(finite / film.fps).toFixed(2)} seconds`}
              set={(v) => set({ frame_length: Math.round(v) })}
              testId="clip-frames"
            />
          </>
        )}
        <Num
          label="Fade in"
          value={x.fade_in}
          min={0}
          unit=" frames"
          set={(v) => set({ fade_in: Math.round(v) })}
          testId="clip-fade-in"
        />
        <Num
          label="Fade out"
          value={x.fade_out}
          min={0}
          unit=" frames"
          set={(v) => set({ fade_out: Math.round(v) })}
          testId="clip-fade-out"
        />
        <Row label="Anchor" title="Moves along when the shots before it get longer or shorter">
          <Checkbox
            value={!!x.shot}
            label={shot ? `To shot ${shot}` : 'To the shot at its start'}
            testId="clip-tied"
            onChange={(on) => void run('film.strip_move', { strip: ids, shot: on ? 'AT' : null }, 'ui')}
          />
        </Row>
      </Panel>
      {kind !== 'SOUND' && kind !== null && (
        <Panel title="Blending" id="clip-over" defaultOpen={kind === 'IMAGE' || kind === 'COLOR'}>
          <Num
            label="Opacity"
            value={x.opacity * 100}
            min={0}
            max={100}
            unit=" %"
            slider
            set={(v) => set({ opacity: v / 100 })}
          />
          {kind !== 'ADJUSTMENT' && (
            <Row label="Blend">
              <SelectField value={x.blend} options={[...BLENDS]} onChange={(blend) => set({ blend })} />
            </Row>
          )}
        </Panel>
      )}
      <Panel title="Strip" id="clip-strip">
        {ids.length === 1 && (
          <Row label="Name">
            <TextField value={x.name} onChange={(name) => name.trim() && set({ name })} />
          </Row>
        )}
        <Row label="">
          <Checkbox
            value={x.mute}
            label={x.type === 'SOUND' ? 'Not heard' : 'Not seen'}
            testId="clip-mute"
            onChange={(mute) => set({ mute })}
          />
        </Row>
        <Row label="">
          <Checkbox value={x.lock} label="Locked" testId="clip-lock" onChange={(lock) => set({ lock })} />
        </Row>
      </Panel>
      <div class="film-buttons">
        <button type="button" class="btn" onClick={() => split(s)}>
          Split at the playhead
        </button>
        <button type="button" class="btn" onClick={() => remove(s)}>
          Delete
        </button>
      </div>
    </div>
  );
}

function ShotSettings({ s, shot, shots }: { s: ProjectSession; shot: FilmShot; shots: FilmShot[] }) {
  const t = transportOf(s);
  const { fps } = t.cut.value.film;
  const many = shots.length > 1;
  const ids = shots.length ? shots.map((x) => x.shot.id) : [shot.shot.id];
  const set = (params: Record<string, unknown>) => void run('film.shot', { shot: ids, ...params }, 'ui');
  const trim = (params: Record<string, unknown>) =>
    void run('film.trim', { shot: shot.shot.id, mode: 'RIPPLE', ...params }, 'ui');
  const cameras = s.doc.listObjects().filter((o) => o.type === 'CAMERA');
  return (
    <div class="film-panel" data-testid="shot-panel">
      <Head
        color="#5b7fa8"
        title={many ? `${shots.length} shots` : shot.shot.name}
        about={many ? '' : 'Shot'}
      />
      {!many && (
        <Panel title="Shot" id="shot-shot">
          <Row label="Name">
            <TextField
              value={shot.shot.name}
              testId="shot-name"
              onChange={(name) =>
                name.trim() && void run('desk.shot_update', { shot: shot.shot.id, name }, 'ui')
              }
            />
          </Row>
          <Row label="Camera">
            <SelectField
              value={shot.shot.camera ?? ''}
              options={[
                ...(shot.shot.camera ? [] : [{ value: '', label: 'None' }]),
                ...cameras.map((o) => ({ value: o.id, label: o.name })),
              ]}
              onChange={(camera) =>
                camera && void run('desk.shot_update', { shot: shot.shot.id, camera }, 'ui')
              }
            />
          </Row>
          <Num
            label="Frames"
            value={shot.length}
            min={1}
            title={`${(shot.length / fps).toFixed(2)} seconds; the shots after it move along`}
            set={(v) => trim({ end_by: Math.round(v) - shot.length })}
            testId="shot-frames"
          />
          <Row
            label="Time in it"
            title="Trimming shows more or less of what happens; this gives it more time"
          >
            <div class="shot-time">
              {[-1, -0.5, 0.5, 1].map((by) => (
                <button
                  key={by}
                  type="button"
                  class="btn"
                  title={`${by > 0 ? 'Time goes in' : 'Time is taken out'} where nobody moves or speaks; what follows moves along`}
                  data-testid={`shot-time-${by}`}
                  onClick={() => void run('film.shot_time', { shot: shot.shot.id, by }, 'ui')}
                >
                  {by > 0 ? '+' : '−'}
                  {Math.abs(by)} s
                </button>
              ))}
            </div>
          </Row>
        </Panel>
      )}
      {!many && <CameraMarks s={s} shot={shot} />}
      {!many && <PlatePanel s={s} shot={shot} />}
      <Panel title="Timing" id="shot-timing">
        <Num
          label="Speed"
          value={shot.speed * 100}
          min={5}
          max={2000}
          unit=" %"
          title="Under 100 is slow motion and lasts longer"
          set={(v) => set({ speed: v / 100 })}
          testId="shot-speed"
        />
        <Num
          label="Hold last frame"
          value={shot.hold}
          min={0}
          unit=" frames"
          title="Stays on its last picture"
          set={(v) => set({ hold: Math.round(v) })}
          testId="shot-hold"
        />
        <Num
          label="Gap before"
          value={shot.gap}
          min={0}
          unit=" frames"
          title="Nothing but strips: a card, a held breath"
          set={(v) => set({ gap: Math.round(v) })}
          testId="shot-gap"
        />
      </Panel>
      {!many && <ShotEdge s={s} shot={shot} />}
      {!many && <ShotEdge s={s} shot={shot} end />}
      <Panel title="Work" id="shot-work">
        <Row label="Status">
          <SelectField
            value={shot.film.status}
            options={STATUSES.map((value) => ({ value, label: word(value) }))}
            onChange={(status) => set({ status })}
          />
        </Row>
        <ApprovalRow shots={many ? shots : [shot]} />
      </Panel>
      <div class="film-buttons">
        <button type="button" class="btn" onClick={() => split(s)}>
          Split at the playhead
        </button>
        <button type="button" class="btn" onClick={() => removeShots(s, ids)}>
          Delete
        </button>
      </div>
    </div>
  );
}

const MIDDLE = '';
/** How a shot begins from the one before it, or how it ends by itself. */
function ShotEdge({ s, shot, end = false }: { s: ProjectSession; shot: FilmShot; end?: boolean }) {
  const tr = (end ? shot.film.transition_out : shot.film.transition) ?? null;
  const id = end ? 'shot-ending' : 'shot-transition';
  const set = (params: Record<string, unknown>) =>
    void run(
      'film.transition',
      { shot: shot.shot.id, type: tr?.type ?? 'CUT', ...(end ? { end } : {}), ...params },
      'ui',
    );
  const names: Partial<Record<TransitionType, string>> = end ? ENDINGS : TRANSITION_NAMES;
  const types = Object.keys(names) as TransitionType[];
  const turned = tr && (tr.type === 'WIPE' || tr.type === 'PUSH' || tr.type === 'WHIP');
  const { center } = tr ?? {};
  const name = (object: string) => s.doc.getObject(object)?.name ?? 'Something that is gone';
  const people = [
    ...new Set([
      ...s.doc.getFilm().cast.flatMap((r) => roleActor(s.doc, r.name) ?? []),
      ...(typeof center === 'string' ? [center] : []),
    ]),
  ];
  return (
    <Panel title={end ? 'How it ends' : 'Transition'} id={id} defaultOpen={!end || !!tr}>
      <Row label="Type">
        <SelectField
          value={tr?.type ?? 'CUT'}
          testId={id}
          options={[
            { value: 'CUT', label: end ? 'With the cut' : 'Straight cut' },
            ...types.map((value) => ({
              value: value as string,
              label: names[value]!,
            })),
            ...(tr && !types.includes(tr.type) ? [{ value: tr.type, label: TRANSITION_NAMES[tr.type] }] : []),
          ]}
          onChange={(type) => set({ type })}
        />
      </Row>
      {tr && (
        <>
          <Num
            label="Length"
            value={tr.length}
            min={2}
            unit=" frames"
            title={end ? 'The last frames of the shot' : 'Half before the cut, half after it'}
            set={(v) => set({ length: Math.round(v) })}
            testId={`${id}-length`}
          />
          {(end || tr.type === 'DIP' || shot.gap > 0 || !shot.index) && (
            <FilmColor label="Colour" value={tr.color} set={(color) => set({ color })} />
          )}
          {turned && (
            <Num
              label="Direction"
              value={(tr.angle * 180) / Math.PI}
              min={-360}
              max={360}
              unit="°"
              title="0 to the right, 90 up"
              set={(angle_deg) => set({ angle_deg })}
            />
          )}
          {tr.type === 'IRIS' && (
            <Row label="About" title="What the circle closes on or opens from; it is followed as it moves">
              <SelectField
                value={typeof center === 'string' ? center : MIDDLE}
                testId={`${id}-center`}
                options={[
                  { value: MIDDLE, label: Array.isArray(center) ? 'A place in the picture' : 'The middle' },
                  ...people.map((value) => ({ value, label: name(value) })),
                ]}
                onChange={(v) => set({ center: v || null })}
              />
            </Row>
          )}
          {(tr.type === 'WIPE' || tr.type === 'IRIS') && (
            <Num
              label="Soft edge"
              value={tr.softness * 100}
              min={0}
              max={100}
              unit=" %"
              slider
              set={(v) => set({ softness: v / 100 })}
            />
          )}
          {end && !shot.ending && (
            <p class="hint">
              The next shot follows at once and begins with a transition, which goes before this ending.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
