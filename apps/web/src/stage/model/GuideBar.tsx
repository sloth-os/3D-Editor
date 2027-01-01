import type { ComponentChildren } from 'preact';
import { Icon } from '../../ui/icons';
import type { Guided } from './guided';
import '../hands/hands.css';
import './model.css';

/* The bar of a guided tool: what it is set to, and the two buttons that end it. */

const stop = (e: Event) => e.stopPropagation();

export function GuideBar(p: {
  tool: Guided;
  name: string;
  confirm: string;
  ready: () => boolean;
  onConfirm: () => void;
  children?: ComponentChildren;
}) {
  void p.tool.changed.value;
  return (
    <div class="hand-bar guide-bar" data-testid="guide-bar" data-tool={p.name}>
      <div class="hand-settings" onPointerDown={stop} onWheel={stop}>
        <b class="guide-name">{p.name}</b>
        {p.children}
      </div>
      <div class="hand-tools" role="toolbar" onPointerDown={stop} onWheel={stop}>
        <button
          type="button"
          title="Give up (Esc, right click)"
          data-testid="guide-cancel"
          onClick={() => p.tool.cancel()}
        >
          <Icon name="close" /> <span>Cancel</span>
        </button>
        <button
          type="button"
          class="guide-confirm"
          title={`${p.confirm} (Enter)`}
          disabled={!p.ready()}
          data-testid="guide-confirm"
          onClick={p.onConfirm}
        >
          <Icon name="check" /> <span>{p.confirm}</span>
        </button>
      </div>
    </div>
  );
}

/** A setting that is on or off, with its key. */
export function Switch(p: {
  on: () => boolean;
  label: string;
  keys?: string;
  title: string;
  id: string;
  onClick: () => void;
}) {
  const on = p.on();
  return (
    <button
      type="button"
      class={`btn guide-switch ${on ? 'active' : ''}`}
      title={p.keys ? `${p.title} (${p.keys})` : p.title}
      aria-pressed={on}
      data-testid={`guide-${p.id}`}
      onClick={p.onClick}
    >
      {p.label}
      {p.keys && <kbd>{p.keys}</kbd>}
    </button>
  );
}
