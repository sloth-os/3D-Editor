import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { base64Encode, type FilmShot } from '@3d-editor/core';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../../ui/icons';
import { useModalFocus } from '../../ui/modal-focus';
import { runTogether } from '../edit/actions';
import { URGENCY } from '../frames/pool';
import { picturesOf } from '../pictures';
import { addPoint, BOARD_WIDTH, paintStroke, PAPER, type BoardStroke, type BoardTool } from './drawing';

/*
 * The panel of a shot, drawn by hand: with a pen (its pressure is its width), a marker for shades and an
 * eraser, on paper or over the shot's own picture. Kept as an image of the project.
 */

const COLORS = ['#23211e', '#8d8a84', '#c9c5bc', '#c8452f', '#2f6fc4', '#e0a92e'];
const WIDTHS: Record<BoardTool, readonly number[]> = {
  PEN: [4, 8, 16],
  MARKER: [30, 60, 110],
  ERASER: [24, 60, 140],
};
const TOOLS: { id: BoardTool; label: string; key: string }[] = [
  { id: 'PEN', label: 'Pen', key: 'p' },
  { id: 'MARKER', label: 'Marker', key: 'm' },
  { id: 'ERASER', label: 'Eraser', key: 'e' },
];

export function DrawBoard({ s, shot, onClose }: { s: ProjectSession; shot: FilmShot; onClose: () => void }) {
  const r = s.doc.getRender();
  const width = BOARD_WIDTH;
  const height = Math.round((BOARD_WIDTH * r.resolution_y) / Math.max(1, r.resolution_x));
  const [tool, setTool] = useState<BoardTool>('PEN');
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(1);
  const [strokes, setStrokes] = useState<BoardStroke[]>([]);
  const [undone, setUndone] = useState<BoardStroke[]>([]);
  const [busy, setBusy] = useState(false);
  // what the strokes stand on; null: paper
  const [ground, setGround] = useState<CanvasImageSource | null>(null);
  const [changed, setChanged] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const done = useRef<HTMLCanvasElement | null>(null);
  const line = useRef<BoardStroke | null>(null);
  const raf = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(box);

  // the panel as it is
  useEffect(() => {
    const id = shot.film.board;
    const bytes = id && s.doc.getImageBytes(id);
    if (!bytes) return;
    let here = true;
    createImageBitmap(new Blob([bytes as BlobPart])).then(
      (b) => here && setGround((now) => now ?? b),
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, []);

  const drawn = useRef<{ ground: CanvasImageSource | null; strokes: readonly BoardStroke[] } | null>(null);
  useLayoutEffect(() => {
    const c = (done.current ??= Object.assign(document.createElement('canvas'), { width, height }));
    const g = c.getContext('2d')!;
    const had = drawn.current;
    // one more stroke is drawn over the others
    const more =
      had &&
      had.ground === ground &&
      strokes.length > had.strokes.length &&
      had.strokes.every((x, i) => x === strokes[i]);
    if (!more) {
      g.fillStyle = PAPER;
      g.fillRect(0, 0, width, height);
      if (ground) g.drawImage(ground, 0, 0, width, height);
    }
    for (const x of strokes.slice(more ? had.strokes.length : 0)) paintStroke(g, x);
    drawn.current = { ground, strokes };
    paint();
  }, [ground, strokes]);

  const paint = (): void => {
    raf.current = 0;
    const g = canvas.current?.getContext('2d');
    if (!g || !done.current) return;
    g.drawImage(done.current, 0, 0);
    if (line.current) paintStroke(g, line.current);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const add = (e: PointerEvent): void => {
    const b = canvas.current!.getBoundingClientRect();
    const all = e.getCoalescedEvents?.() ?? [];
    for (const x of all.length ? all : [e])
      addPoint(
        line.current!.points,
        ((x.clientX - b.left) / b.width) * width,
        ((x.clientY - b.top) / b.height) * height,
        x.pointerType === 'mouse' ? 0.5 : x.pressure,
      );
    raf.current ||= requestAnimationFrame(paint);
  };
  const finish = (): void => {
    const x = line.current;
    line.current = null;
    if (!x) return;
    setChanged(true);
    setUndone([]);
    setStrokes((list) => [...list, x]);
  };
  const undo = (): void => {
    if (!strokes.length) return;
    setUndone([...undone, strokes[strokes.length - 1]]);
    setStrokes(strokes.slice(0, -1));
  };
  const redo = (): void => {
    if (!undone.length) return;
    setStrokes([...strokes, undone[undone.length - 1]]);
    setUndone(undone.slice(0, -1));
  };
  const clear = (): void => {
    setGround(null);
    setStrokes([]);
    setUndone([]);
    setChanged(true);
  };

  const fromShot = async (): Promise<void> => {
    setBusy(true);
    try {
      const p = await picturesOf(s).pool.draw(
        {
          frame: shot.start + Math.floor((shot.length - shot.hold) / 2),
          width,
          height,
          quality: 'draft',
          bare: true,
        },
        // (before the little pictures of the cards, for which nobody waits)
        URGENCY.EXACT,
      );
      if (!p.data) throw new Error('there is no picture of it yet');
      const c = Object.assign(document.createElement('canvas'), { width: p.width, height: p.height });
      c.getContext('2d')!.putImageData(
        new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height),
        0,
        0,
      );
      setGround(c);
      setChanged(true);
    } catch (e) {
      toast(`The shot could not be drawn: ${e instanceof Error ? e.message : String(e)}`, 'warning');
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    // (a photograph is much smaller as JPEG, a drawing as PNG)
    const type = ground instanceof HTMLCanvasElement ? 'image/jpeg' : 'image/png';
    const blob = await new Promise<Blob | null>((ok) => done.current!.toBlob(ok, type, 0.9));
    setBusy(false);
    if (!blob) return;
    const data_base64 = base64Encode(new Uint8Array(await blob.arrayBuffer()));
    const ok = runTogether(s, [
      ['texture.image_import', { data_base64, name: `Board ${shot.shot.name}` }],
      ['film.shot', (results) => ({ shot: shot.shot.id, board: (results[0] as { image: string }).image })],
    ]);
    if (ok) onClose();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    e.stopPropagation();
    const key = e.key.toLowerCase();
    if (key === 'escape') onClose();
    else if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y')) {
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo();
      else undo();
    } else if (!e.ctrlKey && !e.metaKey) {
      const t = TOOLS.find((x) => x.key === key);
      if (t) setTool(t.id);
    }
  };

  return (
    <div class="modal-backdrop">
      <div
        ref={box}
        class="board-draw"
        role="dialog"
        aria-modal="true"
        aria-label={`Board of ${shot.shot.name}`}
        tabIndex={-1}
        data-testid="board-draw"
        onKeyDown={onKeyDown}
      >
        <div class="board-tools">
          <b>{shot.shot.name}</b>
          <div class="enum-row">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                class={`btn ${tool === t.id ? 'active' : ''}`}
                aria-pressed={tool === t.id}
                title={`${t.label} (${t.key.toUpperCase()})`}
                data-testid={`board-${t.id.toLowerCase()}`}
                onClick={() => setTool(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div class="board-sizes">
            {WIDTHS[tool].map((_w, i) => (
              <button
                key={i}
                type="button"
                class={size === i ? 'on' : ''}
                aria-pressed={size === i}
                aria-label={['Thin', 'Medium', 'Thick'][i]}
                title={['Thin', 'Medium', 'Thick'][i]}
                onClick={() => setSize(i)}
              >
                <i style={{ width: `${4 + 5 * i}px`, height: `${4 + 5 * i}px` }} />
              </button>
            ))}
          </div>
          {tool !== 'ERASER' && (
            <div class="board-colors">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  class={color === c ? 'on' : ''}
                  style={{ background: c }}
                  aria-label={`Colour ${c}`}
                  aria-pressed={color === c}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>
          )}
          <i class="script-gap" />
          <button type="button" class="btn" disabled={!strokes.length} title="Undo (Ctrl+Z)" onClick={undo}>
            Undo
          </button>
          <button type="button" class="btn" disabled={busy} onClick={clear}>
            Clear
          </button>
          {shot.shot.camera && (
            <button
              type="button"
              class="btn"
              disabled={busy}
              title="Puts the shot as its camera sees it under the drawing"
              data-testid="board-from-shot"
              onClick={() => void fromShot()}
            >
              <Icon name="camera" /> {busy ? 'One moment …' : 'Over the shot’s picture'}
            </button>
          )}
        </div>
        <div class="board-paper">
          <canvas
            ref={canvas}
            width={width}
            height={height}
            style={{ aspectRatio: `${width} / ${height}` }}
            data-testid="board-canvas"
            onPointerDown={(e) => {
              if (e.button !== 0 || line.current) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              line.current = { tool, color, width: WIDTHS[tool][size], points: [] };
              add(e);
            }}
            onPointerMove={(e) => line.current && add(e)}
            onPointerUp={finish}
            onPointerCancel={() => {
              line.current = null;
              paint();
            }}
          />
        </div>
        <div class="board-foot">
          <p>{shot.film.plan?.text || shot.shot.notes || ''}</p>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            class="btn primary"
            disabled={busy || !changed}
            data-testid="board-save"
            onClick={() => void save()}
          >
            Keep the drawing
          </button>
        </div>
      </div>
    </div>
  );
}
