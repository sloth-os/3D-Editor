import { filmTimecode } from '@3d-editor/core';
import { run } from '../editor/editor';
import { transportOf } from '../playback/transport';
import { filmRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { Checkbox, EnumButtons, Panel, Row, SelectField, TextField } from '../ui/fields/fields';
import { FilmColor, LongText, Num } from './edit/ClipInspector';

/** The film as a whole: its title, its picture, how it opens and closes. */

const ASPECTS: readonly [string, string][] = [
  ['', 'As the picture is'],
  ['2.39', '2.39 : 1, very wide'],
  ['1.85', '1.85 : 1, wide'],
  ['1.777778', '16 : 9'],
  ['1.333333', '4 : 3, old television'],
  ['1', 'Square'],
];
const SIZES: readonly [string, number, number][] = [
  ['1280×720', 1280, 720],
  ['1920×1080', 1920, 1080],
  ['2560×1440', 2560, 1440],
  ['3840×2160', 3840, 2160],
  ['1080×1080', 1080, 1080],
  ['1080×1920', 1080, 1920],
];
const RATES = [12, 15, 24, 25, 30, 48, 50, 60];

export function FilmSettingsPanel({ s }: { s: ProjectSession }) {
  void filmRevisionOf(s).value;
  const f = s.doc.getFilm();
  const r = s.doc.getRender();
  const { film, strips } = transportOf(s).cut.value;
  const set = (params: Record<string, unknown>) => void run('film.settings', params, 'ui');
  const shape =
    f.aspect === null
      ? ''
      : (ASPECTS.find(([v]) => v && Math.abs(Number(v) - f.aspect!) < 0.005)?.[0] ?? 'own');
  const size = `${r.resolution_x}×${r.resolution_y}`;
  const sounds = strips.filter((x) => x.strip.type === 'SOUND').length;
  return (
    <div class="film-panel" data-testid="film-settings">
      <header>
        <b>{f.title || 'The film'}</b>
        <span class="hint">
          {filmTimecode(film.length, film.fps)} · {film.shots.length} shots · {sounds} sounds
        </span>
      </header>
      <Panel title="Film" id="film-film">
        <Row label="Title">
          <TextField value={f.title} testId="film-title" onChange={(title) => set({ title })} />
        </Row>
        <Row label="By">
          <TextField value={f.author} testId="film-author" onChange={(author) => set({ author })} />
        </Row>
        <Row full>
          <LongText
            value={f.logline}
            label="The story in a sentence"
            placeholder="The story in a sentence"
            set={(logline) => set({ logline })}
          />
        </Row>
      </Panel>
      <Panel title="Picture" id="film-picture">
        <Row label="Size">
          <SelectField
            value={size}
            testId="film-size"
            options={[
              ...SIZES.map(([value]) => ({ value, label: value.replace('×', ' × ') })),
              ...(SIZES.some(([v]) => v === size) ? [] : [{ value: size, label: size.replace('×', ' × ') }]),
            ]}
            onChange={(v) => {
              const to = SIZES.find(([k]) => k === v);
              if (to)
                run(
                  'data.set_property',
                  { kind: 'render', values: { resolution_x: to[1], resolution_y: to[2] } },
                  'ui',
                );
            }}
          />
        </Row>
        <Row label="Shape" title="Black bars above and below, or at the sides">
          <SelectField
            value={shape}
            testId="film-aspect"
            options={[
              ...ASPECTS.map(([value, label]) => ({ value, label })),
              ...(shape === 'own' ? [{ value: 'own', label: `${f.aspect!.toFixed(2)} : 1` }] : []),
            ]}
            onChange={(v) => v !== 'own' && set({ aspect: v ? Number(v) : null })}
          />
        </Row>
        <Row label="Frames a second" title="Set it before animating: what is animated keeps its frames">
          <SelectField
            value={String(film.fps)}
            options={[...new Set([...RATES, film.fps])]
              .sort((a, b) => a - b)
              .map((v) => ({ value: String(v), label: String(v) }))}
            onChange={(v) => run('data.set_property', { kind: 'scene', values: { fps: Number(v) } }, 'ui')}
          />
        </Row>
      </Panel>
      <Panel title="Beginning and end" id="film-ends">
        <Num
          label="Fade in"
          value={f.fade_in}
          min={0}
          unit=" frames"
          set={(v) => set({ fade_in: Math.round(v) })}
          testId="film-fade-in"
        />
        <Num
          label="Fade out"
          value={f.fade_out}
          min={0}
          unit=" frames"
          set={(v) => set({ fade_out: Math.round(v) })}
          testId="film-fade-out"
        />
        <Row label="Style">
          <EnumButtons
            value={f.fade_shape}
            options={[
              { value: 'FADE', label: 'Fade' },
              { value: 'IRIS', label: 'Circle' },
            ]}
            onChange={(fade_shape) => set({ fade_shape })}
            compact
          />
        </Row>
        <FilmColor label="Fade colour" value={f.fade_color} set={(fade_color) => set({ fade_color })} />
        <Num
          label="Tail"
          value={f.tail}
          min={0}
          unit=" frames"
          title="Frames after the last shot: room for the end credits"
          set={(v) => set({ tail: Math.round(v) })}
          testId="film-tail"
        />
      </Panel>
      <Panel title="Subtitles" id="film-subtitles">
        <Row full>
          <Checkbox
            value={f.burn_subtitles}
            label="Burned into the picture"
            onChange={(burn_subtitles) => set({ burn_subtitles })}
          />
        </Row>
        <p class="hint">They are always written as files beside the film too.</p>
      </Panel>
    </div>
  );
}
