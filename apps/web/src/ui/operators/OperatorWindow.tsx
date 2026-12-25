import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { registry } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../icons';
import { OperatorForm } from './OperatorForm';
import { paramSchema } from './schemas';
import { closeOperator, draftsOf, operatorWindow, type OperatorRequest } from './state';

/*
 * The operator window: the form of any operator. It floats beside the picture and does not block the
 * editor: one selects objects, plays and undoes while it is open, and sees what a run made. On a phone
 * it is a sheet over the lower half.
 */

/** Where it was left, for the next one (page pixels). */
let left: { x: number; y: number } | null = null;

export function OperatorWindow({ s }: { s: ProjectSession }) {
  const request = operatorWindow.value;
  if (!request || !registry.has(request.id)) return null;
  // (values handed over replace what was left in the form)
  return <Shown key={request.serial} s={s} request={request} />;
}

function Shown({ s, request }: { s: ProjectSession; request: OperatorRequest }) {
  const { id } = request;
  const def = registry.get(id)!;
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  const [at, setAt] = useState(left);
  const [about, setAbout] = useState(false);
  // what the parameter under the pointer or in hand is for
  const [help, setHelp] = useState<string | null>(null);
  const seeded = useRef(false);
  if (!seeded.current) {
    seeded.current = true;
    if (request.params) draftsOf(s).set(id, { ...request.params });
  }

  // the keyboard starts in the form, and goes back to where it was when the window closes
  useLayoutEffect(() => {
    before.current = document.activeElement;
    // (a touch screen's keyboard would cover the form: there the window itself takes it)
    const fields = 'input:not([type=file]), button, select, textarea, [tabindex]';
    const first = matchMedia('(pointer: coarse)').matches
      ? null
      : (box.current?.querySelector(`.param.wanted :is(${fields})`) ??
        box.current?.querySelector(`.param :is(${fields})`) ??
        box.current?.querySelector(`.operator-form :is(${fields})`));
    ((first as HTMLElement | null) ?? box.current)?.focus({ preventScroll: true });
    return () => {
      if (box.current?.contains(document.activeElement) || document.activeElement === document.body)
        (before.current as HTMLElement | null)?.focus?.({ preventScroll: true });
    };
  }, []);

  // it stays on the page when the page gets smaller
  useEffect(() => {
    const keep = () => {
      const r = box.current?.getBoundingClientRect();
      if (r && left) setAt((left = clamp(left.x, left.y, r.width)));
    };
    keep();
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, []);

  const drag = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const head = e.currentTarget as HTMLElement;
    const r = box.current!.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    head.setPointerCapture?.(e.pointerId);
    const move = (m: PointerEvent) => setAt((left = clamp(m.clientX - dx, m.clientY - dy, r.width)));
    const end = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', end);
      head.removeEventListener('pointercancel', end);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  };

  const explain = (e: Event) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.operator-form [data-param]');
    // of a part with parameters of its own: what its own label says
    const top = row?.parentElement?.closest('[data-param]');
    const text = row
      ? top
        ? row.querySelector('label[title], button[title]')?.getAttribute('title')
        : paramSchema(id)?.properties?.[row.dataset.param!]?.description
      : null;
    if (row) setHelp(text || null);
  };

  return (
    <div
      ref={box}
      class="operator-window"
      role="dialog"
      aria-label={def.label}
      tabIndex={-1}
      style={at ? { left: `${at.x}px`, top: `${at.y}px`, right: 'auto' } : undefined}
      data-testid="operator-window"
      data-operator={id}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onPointerOver={explain}
      onFocusIn={explain}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (e.defaultPrevented || e.isComposing || e.repeat) return;
          e.preventDefault();
          e.stopPropagation();
          closeOperator();
          return;
        }
        // letters and arrows are not the viewport's here; keys with Ctrl and the F keys are the editor's
        if (!e.ctrlKey && !e.metaKey && !/^F\d+$/.test(e.key)) e.stopPropagation();
      }}
    >
      <div class="operator-window-head" onPointerDown={drag}>
        <div>
          <strong>{def.label}</strong>
          <small>{id}</small>
        </div>
        <button
          type="button"
          class="btn flat icon"
          title="Close (Escape)"
          aria-label="Close"
          data-testid="operator-close"
          onClick={closeOperator}
        >
          <Icon name="close" />
        </button>
      </div>
      <div class="operator-window-body">
        <p
          class={`operator-about ${about ? 'open' : ''}`}
          title={about ? undefined : 'Click to read it all'}
          onClick={() => setAbout(!about)}
        >
          {def.description}
        </p>
        <OperatorForm s={s} id={id} testId="op" />
      </div>
      <div class="operator-help" aria-live="off" data-testid="operator-help">
        {help ?? 'Ctrl + Enter runs it. The picture behind stays in your hands.'}
      </div>
    </div>
  );
}

/** A place where the head of the window can still be taken hold of. */
function clamp(x: number, y: number, width: number): { x: number; y: number } {
  return {
    x: Math.round(Math.min(innerWidth - 80, Math.max(80 - width, x))),
    y: Math.round(Math.min(innerHeight - 40, Math.max(0, y))),
  };
}
