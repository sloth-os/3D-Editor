import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useSignalEffect } from '@preact/signals';
import {
  filmTimecode,
  heardSeconds,
  isWav,
  lineFileName,
  overPicture,
  readWav,
  timeForLine,
  type LineTake,
  type PcmSound,
  type VoiceLine,
} from '@3d-editor/core';
import { run } from '../../editor/editor';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import { transportOf } from '../../playback/transport';
import { Checkbox, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { pickFiles } from '../edit/actions';
import { filmPainter } from '../shown';
import { droppedFiles, isSoundFile, takeFiles } from './files';
import { COUNT_S, lineKey, meterWord, onMeter, studioOf, type Review, type Studio } from './studio';
import { Waveform } from './Waveform';
import './voices.css';

/*
 * The Voices page (docs/film-interface.md, "Recording the voices"): the lines of the script with what says
 * them, the picture of the line that is spoken, its words large under it, and its takes.
 */

const VOICE_WORD = { NOTHING: 'No voice yet', VOICE: 'Made voice', TAKE: 'Recorded' } as const;

export function VoicesPage({ s }: PanelProps) {
  const studio = studioOf(s);
  const state = studio.state.value;
  const { lines: all } = studio.told.value;
  const lines = studio.lines.value;
  const line = studio.line.value;
  const [list, setList] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const page = useRef<HTMLDivElement>(null);

  // the film stands in the viewport under the page while it is here, and as it was afterwards
  useEffect(() => {
    const before = s.view.filmView.peek();
    studio.show();
    const hidden = () => document.hidden && studio.hidden();
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      studio.leave();
      transportOf(s).pause();
      s.view.filmView.value = before;
    };
  }, [s, studio]);

  // keys: whoever speaks looks at the words, not at the buttons
  useEffect(() => {
    // a button that was clicked keeps the focus, and the keys go on working; only who came to it with the
    // keyboard means the button with Space and Enter
    let byKeys = true;
    const onPointer = () => (byKeys = false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') byKeys = true;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      // the tab that opened the page belongs to it
      const own = page.current?.closest('.main-area') ?? page.current;
      const inside = !el || el === document.body || !!own?.contains(el);
      if (!inside) return;
      const { key } = e;
      const used = (): void => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (studio.busy) {
        used();
        if (key === 'Escape') studio.cancel();
        else if (key === ' ' || key === 'Enter' || key.toLowerCase() === 'r') void studio.stop();
        return;
      }
      if (el?.closest('input, select, textarea, [contenteditable]')) return;
      if (el?.closest('[role=slider]') && key !== 'r') return;
      if (byKeys && el?.closest('button, summary') && (key === ' ' || key === 'Enter')) return;
      const review = studio.review.peek();
      const does: Record<string, () => void> = {
        r: () => void studio.record(),
        ' ': () => (review ? studio.hear() : studio.play()),
        Enter: () => review && studio.keep(),
        Escape: () => studio.discard(),
        ArrowDown: () => studio.step(1),
        ArrowUp: () => studio.step(-1),
        n: () => studio.next(),
        p: () => (review ? studio.watch() : studio.play()),
      };
      const act = does[key.length === 1 ? key.toLowerCase() : key];
      if (!act) return;
      used();
      act();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [studio]);

  if (!all.length)
    return (
      <div class="overview-none" data-testid="voices-none">
        <p>
          Nobody says anything in the script yet. Under a name in capitals stands what is said; every such
          line can be spoken here.
        </p>
      </div>
    );

  const drop = async (e: DragEvent, onto: VoiceLine | null) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    e.stopPropagation();
    setOver(null);
    const files = await droppedFiles(e.dataTransfer);
    if (!studio.busy) await takeFiles(s, files, studio.told.peek().lines, onto);
  };
  const dragOver = (e: DragEvent, on: string) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    setOver(on);
  };
  const i = line ? lines.indexOf(line) : -1;
  const done = lines.filter((l) => l.voice === 'TAKE').length;
  return (
    <div
      class={`voices ${list ? 'listed' : ''}`}
      ref={page}
      data-testid="voices"
      data-state={state}
      onDragOver={(e) => dragOver(e, 'page')}
      onDragLeave={(e) => e.currentTarget === e.target && setOver(null)}
      onDrop={(e) => void drop(e, line)}
    >
      <Lines
        studio={studio}
        lines={lines}
        all={all}
        line={line}
        over={over}
        onChoose={(l) => {
          studio.choose(l);
          setList(false);
        }}
        onOver={dragOver}
        onDrop={drop}
      />
      <div class="voices-booth">
        <div class="voices-head">
          <button
            type="button"
            class="btn voices-list-open"
            aria-expanded={list}
            data-testid="voices-list"
            onClick={() => setList(!list)}
          >
            <Icon name="menu" /> Lines
          </button>
          <button
            type="button"
            class="btn flat"
            title="The line before (↑)"
            disabled={i <= 0 || studio.busy}
            data-testid="voices-prev"
            onClick={() => studio.step(-1)}
          >
            <Icon name="prev" />
          </button>
          <span class="voices-count" data-testid="voices-count">
            {i + 1} of {lines.length}
          </span>
          <button
            type="button"
            class="btn flat"
            title="The next line (↓)"
            disabled={i < 0 || i >= lines.length - 1 || studio.busy}
            data-testid="voices-forward"
            onClick={() => studio.step(1)}
          >
            <Icon name="next" />
          </button>
          <span class="voices-done" title={`${done} of ${lines.length} lines have a take`}>
            <i style={{ width: `${(done / Math.max(1, lines.length)) * 100}%` }} />
          </span>
          <button
            type="button"
            class="btn"
            disabled={studio.busy || done === lines.length}
            title="The next line without a take (N)"
            data-testid="voices-next"
            onClick={() => studio.next()}
          >
            Next open line
          </button>
        </div>
        {line && <Booth key={lineKey(line)} s={s} studio={studio} line={line} />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------ the lines

function Lines(p: {
  studio: Studio;
  lines: readonly VoiceLine[];
  all: readonly VoiceLine[];
  line: VoiceLine | null;
  over: string | null;
  onChoose: (l: VoiceLine) => void;
  onOver: (e: DragEvent, on: string) => void;
  onDrop: (e: DragEvent, l: VoiceLine) => void;
}) {
  const { studio } = p;
  const { cast } = studio.s.doc.getFilm();
  const color = (name: string) =>
    cast.find((r) => r.name.toUpperCase() === name.toUpperCase())?.color ?? '#999';
  const speakers = [...new Set(p.all.map((l) => l.speaker))];
  const own = useRef<HTMLButtonElement>(null);
  const key = p.line && lineKey(p.line);
  useEffect(() => own.current?.scrollIntoView?.({ block: 'nearest' }), [key]);
  const { fps } = transportOf(studio.s).film;
  let scene = '';
  return (
    <nav class="voices-lines" aria-label="Lines of the script">
      <div class="voices-filter">
        <SelectField
          value={studio.who.value}
          testId="voices-who"
          title="Whose lines"
          options={[
            { value: '', label: `Everybody (${p.all.length} lines)` },
            ...speakers.map((n) => ({
              value: n,
              label: `Only ${n} (${p.all.filter((l) => l.speaker === n).length})`,
            })),
          ]}
          onChange={(v) => {
            if (!studio.busy) studio.who.value = v;
          }}
        />
        <button
          type="button"
          class="btn flat"
          title="Recorded files: they find their lines by their names, like “03-02 BEN.wav”"
          data-testid="voices-files"
          onClick={() => pickMany((files) => void takeFiles(studio.s, files, p.all, null))}
        >
          <Icon name="plus" />
        </button>
      </div>
      <div class="voices-scroll">
        {p.lines.map((l) => {
          const head = l.scene !== scene ? (scene = l.scene) : null;
          const k = lineKey(l);
          const seconds = (l.strip?.length ?? l.place?.length ?? 0) / fps;
          return (
            <>
              {head !== null && (
                <h4 key={`scene ${k}`}>
                  {l.scene}. {l.heading}
                </h4>
              )}
              <button
                key={k}
                ref={k === key ? own : undefined}
                type="button"
                class={`voices-line ${k === key ? 'on' : ''} ${p.over === k ? 'over' : ''}`}
                aria-current={k === key}
                data-testid="voices-line"
                data-voice={l.voice}
                disabled={studio.busy}
                title={VOICE_WORD[l.voice]}
                onClick={() => p.onChoose(l)}
                onDragOver={(e) => p.onOver(e, k)}
                onDrop={(e) => p.onDrop(e, l)}
              >
                <i class={`voices-dot ${l.voice.toLowerCase()}`} aria-label={VOICE_WORD[l.voice]} />
                <span>
                  <b style={{ color: color(l.speaker) }}>{l.speaker}</b>
                  {l.text}
                </span>
                <small>{seconds ? `${seconds.toFixed(1)} s` : ''}</small>
              </button>
            </>
          );
        })}
      </div>
    </nav>
  );
}

function pickMany(use: (files: File[]) => void): void {
  const el = document.createElement('input');
  el.type = 'file';
  el.multiple = true;
  el.accept = 'audio/*,.wav,.mp3,.ogg,.opus,.flac,.m4a';
  el.onchange = () => el.files?.length && use([...el.files]);
  el.click();
}

// ------------------------------------------------------------------------------------ a line

function Booth({ s, studio, line }: { s: PanelProps['s']; studio: Studio; line: VoiceLine }) {
  const state = studio.state.value;
  const review = studio.review.value;
  const trouble = studio.trouble.value;
  const { fps } = transportOf(s).film;
  const recording = state === 'RECORDING';
  const counting = state === 'COUNT';
  return (
    <>
      <div class={`voices-stage ${state.toLowerCase()}`}>
        <Picture s={s} />
        {counting && <Count studio={studio} />}
        {recording && (
          <span class="voices-live" role="status">
            <i /> Recording
          </span>
        )}
      </div>
      <Pace studio={studio} line={line} fps={fps} />
      <div class="voices-words" data-testid="voices-words">
        <p class="voices-who">
          <b>{line.speaker}</b>
          {line.how && <i>({line.how})</i>}
          {line.off && <i>not seen while it speaks</i>}
        </p>
        <p class="voices-text" style={{ fontSize: `${wordSize(line.text)}em` }}>
          {line.text}
        </p>
      </div>
      {trouble && (
        <p class="voices-trouble" role="alert" data-testid="voices-trouble">
          <Icon name="warning" /> {trouble}
        </p>
      )}
      <Controls s={s} studio={studio} line={line} />
      {review ? (
        <ReviewCard studio={studio} review={review} fps={fps} />
      ) : (
        !studio.busy && <Takes s={s} studio={studio} line={line} fps={fps} />
      )}
    </>
  );
}

/** Long lines stand smaller, so that they are seen whole. */
const wordSize = (text: string): number =>
  text.length > 220 ? 1.15 : text.length > 110 ? 1.45 : text.length > 50 ? 1.8 : 2.2;

/** The film's picture, as the viewport under this page draws it. */
function Picture({ s }: PanelProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { width, height } = useMemo(() => {
    const r = s.doc.getRender();
    const k = Math.min(1, 960 / Math.max(r.resolution_x, r.resolution_y));
    return { width: Math.round(r.resolution_x * k), height: Math.round(r.resolution_y * k) };
  }, [s, filmRevisionOf(s).value]);
  const some = transportOf(s).cut.value.film.length > 0;
  useEffect(() => {
    let raf = 0;
    let drawn = -1;
    let still = 0;
    // while it plays every picture, at rest a few times a second: the viewport may still be drawing
    const paint = () => {
      raf = requestAnimationFrame(paint);
      const t = transportOf(s);
      const mark = t.frame.peek();
      if (mark === drawn && !t.playing.peek() && ++still % 12) return;
      drawn = mark;
      const c = ref.current?.getContext('2d');
      if (c) filmPainter(s.view)?.(c, width, height);
    };
    raf = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(raf);
  }, [s, width, height]);
  if (!some)
    return (
      <p class="voices-nopicture">
        The scene has no shots yet: the voice can be recorded, and is heard once it has.
      </p>
    );
  return <canvas ref={ref} width={width} height={height} data-testid="voices-picture" />;
}

function Count({ studio }: { studio: Studio }) {
  const left = Math.max(1, Math.min(COUNT_S, Math.ceil(studio.clock.value)));
  return (
    <div class="voices-three" key={left} data-testid="voices-count-in" aria-live="assertive">
      {left}
    </div>
  );
}

/** The time the picture has for the line, and how far it is. */
function Pace({ studio, line, fps }: { studio: Studio; line: VoiceLine; fps: number }) {
  const bar = useRef<HTMLElement>(null);
  const picture = line.until ? line.until.shot / fps : null;
  const now = (line.strip?.length ?? line.place?.length ?? 0) / fps;
  const whole = Math.max(picture ?? 0, now, 0.5);
  useSignalEffect(() => {
    const at = studio.state.value === 'RECORDING' ? -studio.clock.value / whole : 0;
    if (bar.current) {
      bar.current.style.width = `${Math.max(0, Math.min(1, at)) * 100}%`;
      bar.current.classList.toggle('over', at > 1);
    }
  });
  const next = line.until?.next;
  return (
    <div class="voices-pace" data-testid="voices-pace">
      <div class="voices-pace-bar">
        <u style={{ width: `${(now / whole) * 100}%` }} title={`The line takes ${now.toFixed(1)} s now`} />
        <i ref={bar} />
        {next != null && next / fps < whole && (
          <s style={{ left: `${(next / fps / whole) * 100}%` }} title="The next line begins" />
        )}
      </div>
      <span>
        {now > 0 && `${line.voice === 'NOTHING' ? 'About ' : ''}${now.toFixed(1)} s`}
        {picture !== null && ` · its picture lasts ${picture.toFixed(1)} s`}
      </span>
    </div>
  );
}

function Controls({ s, studio, line }: { s: PanelProps['s']; studio: Studio; line: VoiceLine }) {
  const state = studio.state.value;
  const mic = studio.mic.value;
  const settings = studio.settings.value;
  const devices = studio.devices.value;
  const review = !!studio.review.value;
  const t = transportOf(s);
  const playing = t.playing.value && !studio.busy;
  const live = state === 'COUNT' || state === 'RECORDING';
  return (
    <div class="voices-controls">
      <div class="voices-buttons">
        <button
          type="button"
          class="btn"
          disabled={studio.busy || !line.place}
          title="Plays the picture with the line as it is now (Space)"
          data-testid="voices-play"
          onClick={() => studio.play()}
        >
          <Icon name={playing ? 'pause' : 'play'} /> {playing ? 'Stop' : 'Play'}
        </button>
        <button
          type="button"
          class={`voices-record ${live ? 'live' : ''}`}
          disabled={state === 'OPENING'}
          title={
            live ? 'Stops the recording (Space); Escape throws it away' : 'Counts three, then records (R)'
          }
          data-testid="voices-record"
          onClick={() => void (live ? studio.stop() : studio.record())}
        >
          <i />{' '}
          {state === 'OPENING'
            ? 'Waiting for the microphone…'
            : live
              ? 'Stop'
              : review || line.takes.length
                ? 'Record again'
                : 'Record'}
        </button>
        {!mic && state === 'IDLE' && (
          <button
            type="button"
            class="btn voices-mic"
            data-testid="voices-check"
            title="Opens the microphone, so that the meter shows how loud you are"
            onClick={() => void studio.listen()}
          >
            Check microphone
          </button>
        )}
        {mic && !live && (
          <button
            type="button"
            class="btn voices-mic"
            data-testid="voices-mic-off"
            title="Closes the microphone"
            onClick={() => studio.closeMic()}
          >
            Microphone off
          </button>
        )}
      </div>
      {mic && <Meter studio={studio} />}
      {studio.tooSlow.value && (
        <p class="hint" data-testid="voices-slow">
          This device draws the picture too slowly to play it while it records, so it stands still.
        </p>
      )}
      <details class="voices-settings">
        <summary>Recording settings</summary>
        {devices.length > 0 && (
          <label class="voices-device">
            <span>Microphone</span>
            <SelectField
              value={
                devices.some((d) => d.id === settings.device)
                  ? settings.device
                  : (mic?.device.id ?? devices[0].id)
              }
              testId="voices-device"
              options={devices.map((d) => ({ value: d.id, label: d.label }))}
              onChange={(device) => !studio.busy && studio.set({ device })}
            />
          </label>
        )}
        <Checkbox
          value={!studio.still.value}
          testId="voices-runs"
          label="Play the picture while recording (off: it stands at the line)"
          onChange={(runs) => {
            studio.still.value = !runs;
            studio.tooSlow.value = false;
          }}
        />
        <Checkbox
          value={settings.hear}
          testId="voices-hear"
          label="Play the film’s sound while recording (with headphones)"
          onChange={(hear) => studio.set({ hear })}
        />
        <Checkbox
          value={settings.stop}
          testId="voices-autostop"
          label="Stop by itself when the line has been said"
          onChange={(stop) => studio.set({ stop })}
        />
        <Checkbox
          value={settings.timing}
          testId="voices-timing"
          label="Keep the moment I spoke at (off: the first word falls where the line begins)"
          onChange={(timing) => studio.set({ timing })}
        />
      </details>
    </div>
  );
}

/** The level at the microphone: too quiet, right, too loud. */
function Meter({ studio }: { studio: Studio }) {
  const bar = useRef<HTMLElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const top = useRef({ peak: 0, at: 0 });
  useSignalEffect(() => {
    const v = studio.mic.value?.level.value ?? 0;
    const now = performance.now();
    if (v >= top.current.peak || now - top.current.at > 1800) top.current = { peak: v, at: now };
    if (bar.current) bar.current.style.width = `${onMeter(v) * 100}%`;
    if (!word.current) return;
    const w = meterWord(top.current.peak);
    if (word.current.dataset.word === w) return;
    word.current.dataset.word = w;
    word.current.textContent = { quiet: 'Quiet', good: 'Good level', loud: 'Too loud' }[w];
  });
  return (
    <div class="voices-meter" data-testid="voices-meter">
      <div class="voices-meter-bar" aria-hidden="true">
        <i ref={bar} />
        <s style={{ left: '50%' }} />
        <s style={{ left: '95%' }} />
      </div>
      <span ref={word} data-testid="voices-meter-word" />
    </div>
  );
}

// ------------------------------------------------------------------------------------ takes

function ReviewCard({ studio, review: r, fps }: { studio: Studio; review: Review; fps: number }) {
  const { ready } = r;
  const seconds = ready.to - ready.from;
  const picture = r.line.until ? r.line.until.shot / fps : null;
  const timing = studio.settings.value.timing;
  // the keys now mean the recording, not the button that was pressed last
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => card.current?.focus(), []);
  return (
    <div class="voices-take review" ref={card} tabIndex={-1} data-testid="voices-review">
      <p>
        <b>Keep it?</b> {seconds.toFixed(2)} s
        {picture !== null && (
          <span class={seconds > picture + 0.05 ? 'bad' : ''}>
            {seconds > picture + 0.05
              ? `, ${(seconds - picture).toFixed(1)} s longer than its picture`
              : `, its picture lasts ${picture.toFixed(1)} s`}
          </span>
        )}
        {timing && Math.abs(r.late) > 0.02 && (
          <span>
            , spoken {Math.abs(r.late).toFixed(2)} s {r.late > 0 ? 'later' : 'earlier'} than the line begins
          </span>
        )}
      </p>
      <Waveform
        samples={ready.sound.channels[0]}
        rate={ready.sound.rate}
        from={ready.from}
        to={ready.to}
        words={ready.words}
        onCut={(a, b) => studio.cut(ready.cut + a, ready.cut + b)}
      />
      {r.notes.map((n) => (
        <p key={n} class="voices-note" data-testid="voices-note">
          <Icon name="info" /> {n}
        </p>
      ))}
      <div class="voices-buttons">
        <button
          type="button"
          class="btn"
          data-testid="voices-hear-it"
          title="Space"
          onClick={() => studio.hear()}
        >
          <Icon name="play" /> Listen
        </button>
        {r.line.place && (
          <button
            type="button"
            class="btn"
            data-testid="voices-watch"
            title="Plays the picture with this recording (P)"
            onClick={() => studio.watch()}
          >
            <Icon name="film" /> With the picture
          </button>
        )}
        <button
          type="button"
          class="btn primary"
          data-testid="voices-keep"
          title="Enter"
          onClick={() => studio.keep()}
        >
          <Icon name="check" /> Keep
        </button>
        <button
          type="button"
          class="btn"
          data-testid="voices-discard"
          title="Escape"
          onClick={() => studio.discard()}
        >
          Throw away
        </button>
      </div>
    </div>
  );
}

function Takes({
  s,
  studio,
  line,
  fps,
}: {
  s: PanelProps['s'];
  studio: Studio;
  line: VoiceLine;
  fps: number;
}) {
  void sceneRevisionOf(s).value;
  const at = { scene: line.scene, line: line.line };
  const over = overPicture(line, fps);
  const heard = line.takes.find((t) => t.number === line.take);
  const [open, setOpen] = useState<number | null>(null);
  const shown = line.takes.find((t) => t.number === open) ?? heard;
  const set = (more: Record<string, unknown>) => run('sound.take_set', { ...at, ...more });
  return (
    <div class="voices-takes" data-testid="voices-takes">
      <div class="voices-choices" role="radiogroup" aria-label="What says the line">
        {(line.made || line.voice === 'VOICE') && (
          <Choice
            on={line.voice === 'VOICE'}
            label="Made voice"
            testId="voices-made"
            onChoose={() => set({ take: 'MADE' })}
          />
        )}
        {line.takes.map((t) => (
          <Choice
            key={t.sound}
            on={t.number === line.take}
            open={t === shown}
            label={`Take ${t.number}`}
            hint={`${t.seconds.toFixed(1)} s${t.clipped ? ', crackles' : ''}`}
            testId={`voices-take-${t.number}`}
            onChoose={() => {
              setOpen(t.number);
              if (t.number !== line.take) set({ take: t.number });
            }}
          />
        ))}
        <button
          type="button"
          class="btn"
          title={`A recorded file for this line, or drop it here. Files named like “${lineFileName(line)}” find their lines by themselves`}
          data-testid="voices-file"
          onClick={() =>
            pickFiles(
              'audio/*,.wav,.mp3,.ogg,.opus,.flac,.m4a',
              (f) => isSoundFile(f) && void takeFiles(s, [f], [line], line),
            )
          }
        >
          File…
        </button>
      </div>
      {!line.takes.length && (
        <p class="hint">
          {line.voice === 'VOICE'
            ? 'The made voice says it for now. Press Record and speak it yourself, or drop a recorded file here.'
            : 'Nobody says it yet. Press Record and speak it, or drop a recorded file here.'}
        </p>
      )}
      {studio.dropped.value && lineKey(studio.dropped.value.line) === lineKey(line) && (
        <button type="button" class="btn flat" data-testid="voices-back" onClick={() => studio.bringBack()}>
          Bring back the recording that was not kept
        </button>
      )}
      {shown && (
        <TakeCard
          key={shown.sound}
          s={s}
          studio={studio}
          take={shown}
          onSet={set}
          onGone={() => setOpen(null)}
        />
      )}
      {line.strip && (
        <div class="voices-nudge" data-testid="voices-nudge">
          <span>
            Against the picture <b>{filmTimecode(line.strip.speech, fps)}</b>
          </span>
          {[-5, -1, 1, 5].map((n) => (
            <button
              key={n}
              type="button"
              class="btn"
              title={`${Math.abs(n)} frame${Math.abs(n) > 1 ? 's' : ''} ${n < 0 ? 'earlier' : 'later'}`}
              data-testid={`voices-nudge${n}`}
              onClick={() => {
                set({ move_by: n / fps });
              }}
            >
              {n > 0 ? `+${n}` : `−${-n}`}
            </button>
          ))}
        </div>
      )}
      {over !== null && over > 0.05 && line.until && (
        <div class="voices-over" data-testid="voices-over">
          <span>
            The line is <b>{over.toFixed(1)} s</b> longer than its picture. As it is, it goes on over what
            follows.
          </span>
          <button
            type="button"
            class="btn"
            data-testid="voices-longer"
            title="Gives the shot time at its end; everything after it moves along"
            onClick={() => {
              const time = timeForLine(line, transportOf(s).film);
              if (time) run('film.shot_time', time);
            }}
          >
            Make the shot longer
          </button>
        </div>
      )}
    </div>
  );
}

function Choice(p: {
  on: boolean;
  open?: boolean;
  label: string;
  hint?: string;
  testId: string;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={p.on}
      class={`voices-choice ${p.on ? 'on' : ''}`}
      data-testid={p.testId}
      onClick={p.onChoose}
    >
      <i /> {p.label}
      {p.hint && <small>{p.hint}</small>}
    </button>
  );
}

const decoded = new WeakMap<Uint8Array, PcmSound>();

function TakeCard(p: {
  s: PanelProps['s'];
  studio: Studio;
  take: LineTake;
  onSet: (more: Record<string, unknown>) => boolean;
  onGone: () => void;
}) {
  const { s, take } = p;
  const sound = s.doc.getSound(take.sound);
  const bytes = s.doc.getSoundBytes(take.sound);
  if (!sound?.take || !bytes || !isWav(bytes)) return null;
  let pcm = decoded.get(bytes);
  if (!pcm) decoded.set(bytes, (pcm = readWav(bytes)));
  const { from, to } = sound.take;
  return (
    <div class="voices-take" data-testid="voices-take">
      <Waveform
        samples={pcm.channels[0]}
        rate={pcm.rate}
        from={from}
        to={to}
        words={sound.speech?.words}
        onCut={(a, b) => p.onSet({ take: take.number, from: a, to: b, use: false })}
      />
      {take.says && (
        <p class="voices-note">
          <Icon name="info" /> The script was changed since: here it says “{take.says}”
        </p>
      )}
      <div class="voices-buttons">
        <button
          type="button"
          class="btn"
          data-testid="voices-take-hear"
          onClick={() => p.studio.listenTo(pcm, from, to)}
        >
          <Icon name="play" /> Listen
        </button>
        <span class="voices-length">{heardSeconds(sound).toFixed(2)} s</span>
        <i class="script-gap" />
        <button
          type="button"
          class="btn"
          data-testid="voices-remove"
          title={`Removes take ${take.number}; undo brings it back`}
          onClick={() => {
            if (p.onSet({ take: take.number, remove: true })) p.onGone();
          }}
        >
          <Icon name="trash" /> Delete take {take.number}
        </button>
      </div>
    </div>
  );
}
