import { useMemo, useRef, useState } from 'preact/hooks';
import type { NoteStroke } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { filmRevisionOf } from '../../project/revisions';
import { cutOf } from '../../playback/film';
import { filmNotes, strokePath, thinStroke } from './notes';
import { PEN_WIDTH, reviewOf } from './state';
import './review.css';

/*
 * What was drawn over the picture: the lines of the notes at the frame that rests, and the hand of the
 * one who draws. Lies in the film's picture (FilmView.tsx) and has its size.
 */

const H = 1000;

export function NotesOverlay({ s, frame }: { s: ProjectSession; frame: number }) {
  const review = reviewOf(s);
  const mine = review.strokes.value;
  const r = s.doc.getRender();
  const aspect = r.resolution_x / Math.max(1, r.resolution_y);
  const film = cutOf(s).value.film;
  const revision = filmRevisionOf(s).value;
  const notes = useMemo(() => filmNotes(s.doc, film), [s, film, revision]);
  const svg = useRef<SVGSVGElement>(null);
  const [line, setLine] = useState<number[] | null>(null);
  const here = notes.filter((n) => n.frame === frame && n.note.drawing?.length);
  const chosen = here.find((n) => n.note.id === review.note.value);
  // the chosen note alone, else all open ones of the frame
  const shown = chosen ? [chosen] : here.filter((n) => !n.note.resolved);
  if (!mine && !shown.length) return null;

  const at = (e: PointerEvent): [number, number] => {
    const b = svg.current!.getBoundingClientRect();
    return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height];
  };
  const inPicture = (v: number) => Math.max(-0.05, Math.min(1.05, v));
  const pen = { color: review.pen.value, width: PEN_WIDTH };
  const path = (x: NoteStroke, key: string | number) => (
    <path key={key} d={strokePath(x, H * aspect, H)} stroke={x.color} stroke-width={x.width * H} />
  );
  return (
    <svg
      ref={svg}
      class={`note-lines ${mine ? 'drawing' : ''}`}
      viewBox={`0 0 ${H * aspect} ${H}`}
      preserveAspectRatio="none"
      data-testid={mine ? 'note-canvas' : 'note-lines'}
      onPointerDown={(e) => {
        if (!mine) return;
        e.stopPropagation();
        if (e.button !== 0 || line) return;
        svg.current!.setPointerCapture(e.pointerId);
        setLine(at(e).map(inPicture));
      }}
      onPointerMove={(e) => {
        if (!line) return;
        const more = e.getCoalescedEvents?.() ?? [];
        setLine([...line, ...(more.length ? more : [e]).flatMap((x) => at(x).map(inPicture))]);
      }}
      onPointerUp={(e) => {
        if (!line) return;
        e.stopPropagation();
        review.strokes.value = [
          ...(review.strokes.peek() ?? []),
          { ...pen, points: thinStroke(line, aspect) },
        ];
        setLine(null);
      }}
      onPointerCancel={() => setLine(null)}
    >
      {shown.flatMap((n) => n.note.drawing!.map((x, i) => path(x, `${n.note.id}${i}`)))}
      {mine?.map(path)}
      {line && path({ ...pen, points: line }, 'line')}
    </svg>
  );
}
