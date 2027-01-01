import { filmTimeline, pictureRows } from '@3d-editor/core';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { closeDialog, session, toast } from '../../app/store';
import { bringMovies, saidOfMovies, type MovieChoice } from '../../io/movies';
import { Modal } from '../../ui/dialogs/Dialogs';
import { Checkbox, EnumButtons, NumberField, SelectField, TextField } from '../../ui/fields/fields';
import './movies.css';

/* The window for numbered pictures and archives: what they are, how fast they run, and how far it is. */

export interface ImportWindowProps {
  files: File[];
  /** Film frame a moving picture is laid at. */
  frame?: number;
}

export function ImportWindow({ files, frame }: ImportWindowProps) {
  const s = session.value;
  const fps = s?.doc.getScene().fps ?? 24;
  const packed = files.length === 1 && /\.zip$/i.test(files[0].name);
  const rows = useMemo(() => (packed ? [] : pictureRows(files.map((f) => f.name))), [files]);
  const shots = useMemo(() => (s ? filmTimeline(s.doc).shots.map((x) => x.shot.name) : []), [s]);
  const [choice, setChoice] = useState<MovieChoice>({
    as: 'MOVIE',
    fps,
    name: packed ? files[0].name.replace(/\.zip$/i, '') : rows[0]?.name || 'Pictures',
    look: 'DONE',
  });
  const [lay, setLay] = useState(frame !== undefined);
  const [step, setStep] = useState<{ words: string; share: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const set = (p: Partial<MovieChoice>) => setChoice({ ...choice, ...p });
  const start = async () => {
    setError(null);
    setStep({ words: packed ? 'Sending' : 'Packing the pictures', share: 0 });
    const mine = (abort.current = new AbortController());
    try {
      const done = await bringMovies(files, choice.as === 'SHOTS' ? { ...choice, name: undefined } : choice, {
        frame: lay && choice.as === 'MOVIE' ? frame : undefined,
        signal: mine.signal,
        on: (what, share) =>
          setStep({ words: what === 'SENDING' ? 'Sending' : 'Taking it apart on the server', share }),
      });
      closeDialog();
      toast(saidOfMovies(done), 'info', 8000);
    } catch (e) {
      if (mine.signal.aborted) return;
      setStep(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const about = packed
    ? `${files[0].name}, ${(files[0].size / 1048576).toFixed(1)} MB`
    : rows
        .slice(0, 3)
        .map((r) => `${r.name || 'pictures'}: ${r.files.length}, from ${r.first}`)
        .join(' · ');
  return (
    <Modal
      title="Moving pictures"
      width="440px"
      testId="movies-window"
      dismissible={!step}
      footer={
        <>
          <button class="btn" data-testid="movies-cancel" onClick={closeDialog}>
            {step ? 'Stop' : 'Cancel'}
          </button>
          <button
            class="btn primary"
            data-testid="movies-start"
            disabled={!!step || (choice.as === 'SHOTS' && !shots.length)}
            onClick={() => void start()}
          >
            Bring in
          </button>
        </>
      }
    >
      <div class="movies-window">
        <p class="hint" data-testid="movies-about">
          {about}
        </p>
        <EnumButtons
          value={choice.as}
          options={[
            { value: 'MOVIE', label: 'A moving picture' },
            { value: 'SHOTS', label: 'Finished shots' },
          ]}
          onChange={(as) => set({ as: as as MovieChoice['as'] })}
        />
        {choice.as === 'MOVIE' ? (
          <>
            <label>
              <span>Name</span>
              <TextField value={choice.name ?? ''} onChange={(name) => set({ name })} />
            </label>
            <label>
              <span>Pictures a second</span>
              <NumberField
                value={choice.fps ?? fps}
                min={0.1}
                max={240}
                step={1}
                precision={3}
                onChange={(v) => set({ fps: v })}
              />
            </label>
            {frame !== undefined && (
              <Checkbox value={lay} label={`Lay it into the film at frame ${frame}`} onChange={setLay} />
            )}
          </>
        ) : (
          <>
            <p class="hint">
              {shots.length
                ? `Each row of pictures goes back to the shot it is named after, and is shown instead of drawing it. The film’s shots: ${shots.slice(0, 8).join(', ')}${shots.length > 8 ? ` and ${shots.length - 8} more` : ''}.`
                : 'The film has no shots yet: there is nothing these pictures could belong to.'}
            </p>
            <label>
              <span>Look</span>
              <SelectField
                value={choice.look ?? 'DONE'}
                options={[
                  { value: 'DONE', label: 'Finished: shown as they are' },
                  { value: 'APPLY', label: 'Light (OpenEXR): the shot’s look goes over them' },
                ]}
                onChange={(look) => set({ look: look as MovieChoice['look'] })}
              />
            </label>
          </>
        )}
        {step && (
          <div class="movies-step" role="status" data-testid="movies-step">
            <progress max={1} value={step.share < 1 ? step.share : undefined} />
            <span>{step.words}…</span>
          </div>
        )}
        {error && (
          <p class="movies-error" role="alert" data-testid="movies-error">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
