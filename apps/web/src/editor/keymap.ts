import { armatureOf } from '@3d-editor/core';
import { session, openDialog, dialog } from '../app/store';
import { flyModule, modelModule, modeModules, stageModule, type GuidedToolId } from '../stage/hooks';
import { hoveredArea, paletteOpen, popupMenu, run, viewport } from './editor';
import { fly } from './menus';

/**
 * Blender-style keymap. Keys are resolved per hovered area; viewport keys depend on the mode.
 * Numpad keys work directly; on keyboards without a numpad the number row emulates it in
 * Object Mode (in Edit Mode 1/2/3 switch vertex/edge/face select mode, like Blender).
 */
function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

type Handler = (e: KeyboardEvent) => boolean | void;

function combo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.code.startsWith('Numpad') ? e.code : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (k === ' ') k = 'Space';
  if (e.code === 'Space') k = 'Space';
  parts.push(k);
  return parts.join('+');
}

const NUMPAD_VIEWS: Record<string, () => void> = {
  Numpad1: () => run('view3d.view_axis', { type: 'FRONT' }, 'hotkey'),
  'Ctrl+Numpad1': () => run('view3d.view_axis', { type: 'BACK' }, 'hotkey'),
  Numpad3: () => run('view3d.view_axis', { type: 'RIGHT' }, 'hotkey'),
  'Ctrl+Numpad3': () => run('view3d.view_axis', { type: 'LEFT' }, 'hotkey'),
  Numpad7: () => run('view3d.view_axis', { type: 'TOP' }, 'hotkey'),
  'Ctrl+Numpad7': () => run('view3d.view_axis', { type: 'BOTTOM' }, 'hotkey'),
  Numpad5: () => run('view3d.view_persportho', {}, 'hotkey'),
  Numpad0: () => run('view3d.view_camera', {}, 'hotkey'),
  'Ctrl+Numpad0': () => run('view3d.object_as_camera', {}, 'hotkey'),
  'Ctrl+Alt+Numpad0': () => run('view3d.camera_to_view', {}, 'hotkey'),
  NumpadDecimal: () => run('view3d.view_selected', {}, 'hotkey'),
  Numpad4: () => run('view3d.view_orbit', { type: 'ORBITLEFT' }, 'hotkey'),
  Numpad6: () => run('view3d.view_orbit', { type: 'ORBITRIGHT' }, 'hotkey'),
  Numpad8: () => run('view3d.view_orbit', { type: 'ORBITUP' }, 'hotkey'),
  Numpad2: () => run('view3d.view_orbit', { type: 'ORBITDOWN' }, 'hotkey'),
  NumpadAdd: () => run('view3d.zoom', { delta: 1 }, 'hotkey'),
  NumpadSubtract: () => run('view3d.zoom', { delta: -1 }, 'hotkey'),
};

const EMULATED_NUMPAD: Record<string, string> = {
  '1': 'Numpad1',
  'Ctrl+1': 'Ctrl+Numpad1',
  '3': 'Numpad3',
  'Ctrl+3': 'Ctrl+Numpad3',
  '7': 'Numpad7',
  'Ctrl+7': 'Ctrl+Numpad7',
  '5': 'Numpad5',
  '0': 'Numpad0',
  'Ctrl+0': 'Ctrl+Numpad0',
  'Ctrl+Alt+0': 'Ctrl+Alt+Numpad0',
};

const GLOBAL: Record<string, Handler> = {
  'Ctrl+Z': () => run('ed.undo', {}, 'hotkey'),
  'Ctrl+Shift+Z': () => run('ed.redo', {}, 'hotkey'),
  'Ctrl+Y': () => run('ed.redo', {}, 'hotkey'),
  'Ctrl+S': () => run('wm.save_mainfile', {}, 'hotkey'),
  'Ctrl+N': () => run('wm.read_homefile', {}, 'hotkey'),
  'Ctrl+O': () => run('wm.open_mainfile', {}, 'hotkey'),
  'Ctrl+,': () => run('wm.preferences', {}, 'hotkey'),
  F3: () => run('wm.search_menu', {}, 'hotkey'),
  F12: () => run('render.render', {}, 'hotkey'),
  'Ctrl+F12': () => run('render.render', { animation: true }, 'hotkey'),
  'Ctrl+Shift+F12': () => run('wm.export_video', {}, 'hotkey'),
  F1: () => openDialog('shortcuts'),
  'Shift+R': () => run('screen.repeat_last', {}, 'hotkey'),
  Space: () => run('screen.animation_play', {}, 'hotkey'),
  'Shift+ArrowLeft': () => run('screen.frame_jump', { end: false }, 'hotkey'),
  'Shift+ArrowRight': () => run('screen.frame_jump', { end: true }, 'hotkey'),
  ArrowLeft: () => run('screen.frame_offset', { delta: -1 }, 'hotkey'),
  ArrowRight: () => run('screen.frame_offset', { delta: 1 }, 'hotkey'),
  ArrowUp: () => run('screen.keyframe_jump', { next: true }, 'hotkey'),
  ArrowDown: () => run('screen.keyframe_jump', { next: false }, 'hotkey'),
};

const VIEWPORT_COMMON: Record<string, Handler> = {
  G: () => run('view3d.transform_modal', { mode: 'translate' }, 'hotkey'),
  R: () => run('view3d.transform_modal', { mode: 'rotate' }, 'hotkey'),
  S: () => run('view3d.transform_modal', { mode: 'resize' }, 'hotkey'),
  Home: () => run('view3d.view_all', {}, 'hotkey'),
  N: () => run('view3d.toggle_sidebar', {}, 'hotkey'),
  T: () => run('view3d.toggle_toolbar', {}, 'hotkey'),
  'Alt+Z': () => run('view3d.toggle_xray', {}, 'hotkey'),
  'Shift+Z': () => run('view3d.toggle_shading', { type: 'WIREFRAME' }, 'hotkey'),
  Z: () => run('wm.call_menu', { name: 'shading' }, 'hotkey'),
  '`': () => run('wm.call_menu', { name: 'view' }, 'hotkey'),
  'Shift+S': () => run('wm.call_menu', { name: 'snap' }, 'hotkey'),
  'Shift+A': () => run('wm.call_menu', { name: 'add' }, 'hotkey'),
  'Shift+C': () => {
    run('view3d.snap_cursor_to_center', {}, 'hotkey');
    run('view3d.view_all', {}, 'hotkey');
  },
  'Shift+Tab': () => run('view3d.toggle_snapping', {}, 'hotkey'),
  Tab: () => {
    const s = session.value;
    // (the modes for work by hand are left with it; a skeleton that is edited goes back to its poses)
    const now = s?.state.mode;
    if (now === 'POSE' || now === 'TEXTURE_PAINT' || now === 'WEIGHT_PAINT')
      return run('object.mode_set', { mode: 'OBJECT' }, 'hotkey');
    const o = s?.state.activeId ? s.doc.getObject(s.state.activeId) : null;
    if (o?.type === 'ARMATURE' && now === 'EDIT_ARMATURE')
      return run('object.mode_set', { mode: 'OBJECT' }, 'hotkey');
    const mode = o?.type === 'ARMATURE' && !modeModules.EDIT_ARMATURE && stageModule.load ? 'POSE' : 'EDIT';
    return run('object.mode_set', { mode, toggle: true }, 'hotkey');
  },
  'Ctrl+Tab': () => {
    const s = session.value;
    const m = s?.state.mode;
    const o = s?.state.activeId ? s.doc.getObject(s.state.activeId) : null;
    if (s && stageModule.load && (m === 'POSE' || (o && armatureOf(s.doc, o))))
      return run('object.mode_set', { mode: m === 'POSE' ? 'OBJECT' : 'POSE' }, 'hotkey');
    run('object.mode_set', { mode: m === 'SCULPT' ? 'OBJECT' : 'SCULPT' }, 'hotkey');
  },
  W: () => {
    const v = session.value?.view;
    if (!v) return;
    const order = ['select', 'move', 'rotate', 'scale', 'cursor'] as const;
    const i = order.indexOf(v.tool.value as (typeof order)[number]);
    v.tool.value = order[(i + 1) % order.length];
  },
};

const OBJECT_MODE: Record<string, Handler> = {
  A: () => run('object.select_all', { action: 'SELECT' }, 'hotkey'),
  'Alt+A': () => run('object.select_all', { action: 'DESELECT' }, 'hotkey'),
  'Ctrl+I': () => run('object.select_all', { action: 'INVERT' }, 'hotkey'),
  X: () => run('object.delete', {}, 'hotkey'),
  Delete: () => run('object.delete', {}, 'hotkey'),
  'Shift+D': () => run('object.duplicate_move', {}, 'hotkey'),
  'Alt+D': () => run('object.duplicate_move', { linked: true }, 'hotkey'),
  H: () => run('object.hide_view_set', {}, 'hotkey'),
  'Shift+H': () => run('object.hide_view_set', { unselected: true }, 'hotkey'),
  'Alt+H': () => run('object.hide_view_clear', {}, 'hotkey'),
  'Ctrl+P': () => run('wm.call_menu', { name: 'parent' }, 'hotkey'),
  'Alt+P': () => run('wm.call_menu', { name: 'parent_clear' }, 'hotkey'),
  'Ctrl+Shift+C': () => run('wm.call_menu', { name: 'constraint_add_targets' }, 'hotkey'),
  'Ctrl+Alt+C': () => run('object.constraints_clear', {}, 'hotkey'),
  'Ctrl+Shift+T': () => run('wm.call_menu', { name: 'track' }, 'hotkey'),
  'Ctrl+Shift+A': () => run('object.duplicates_make_real', {}, 'hotkey'),
  'Alt+G': () => run('object.location_clear', {}, 'hotkey'),
  'Alt+R': () => run('object.rotation_clear', {}, 'hotkey'),
  'Alt+S': () => run('object.scale_clear', {}, 'hotkey'),
  'Ctrl+A': () => run('wm.call_menu', { name: 'apply' }, 'hotkey'),
  'Ctrl+J': () => run('object.join', {}, 'hotkey'),
  M: () => run('object.move_to_collection', { new_collection_name: 'Collection' }, 'hotkey'),
  I: () => run('anim.keyframe_insert', {}, 'hotkey'),
  'Alt+I': () => run('anim.keyframe_delete', {}, 'hotkey'),
};

/** Begins a guided tool; where there is none (the embedded desk) the operator runs as it is. */
const byHand = (tool: GuidedToolId, op?: string, params: Record<string, unknown> = {}) => {
  if (modelModule.load) return run('view3d.edit_modal', { tool, params }, 'hotkey');
  return op ? run(op, params, 'hotkey') : false;
};

const EDIT_MODE: Record<string, Handler> = {
  '1': () => run('mesh.select_mode', { type: 'VERT' }, 'hotkey'),
  '2': () => run('mesh.select_mode', { type: 'EDGE' }, 'hotkey'),
  '3': () => run('mesh.select_mode', { type: 'FACE' }, 'hotkey'),
  A: () => run('mesh.select_all', { action: 'SELECT' }, 'hotkey'),
  'Alt+A': () => run('mesh.select_all', { action: 'DESELECT' }, 'hotkey'),
  'Ctrl+I': () => run('mesh.select_all', { action: 'INVERT' }, 'hotkey'),
  'Ctrl+L': () => run('mesh.select_linked', {}, 'hotkey'),
  'Ctrl+=': () => run('mesh.select_more', {}, 'hotkey'),
  'Ctrl++': () => run('mesh.select_more', {}, 'hotkey'),
  'Ctrl+-': () => run('mesh.select_less', {}, 'hotkey'),
  'Ctrl+NumpadAdd': () => run('mesh.select_more', {}, 'hotkey'),
  'Ctrl+NumpadSubtract': () => run('mesh.select_less', {}, 'hotkey'),
  X: () => run('wm.call_menu', { name: 'delete' }, 'hotkey'),
  Delete: () => run('wm.call_menu', { name: 'delete' }, 'hotkey'),
  E: () => {
    if (run('mesh.extrude_region_move', { value: [0, 0, 0] }, 'hotkey'))
      run('view3d.transform_modal', { mode: 'translate', continue_last: true }, 'hotkey');
  },
  I: () => byHand('INSET', 'mesh.inset'),
  'Ctrl+B': () => byHand('BEVEL', 'mesh.bevel'),
  'Ctrl+Shift+B': () => byHand('BEVEL', 'mesh.bevel', { affect: 'VERTICES' }),
  'Ctrl+R': () => byHand('LOOP_CUT', 'mesh.loopcut_pick'),
  K: () => byHand('KNIFE'),
  'Shift+K': () => byHand('KNIFE', undefined, { only_selected: true }),
  J: () => run('mesh.vert_connect_path', {}, 'hotkey'),
  V: () => byHand('RIP', 'mesh.rip_move'),
  'Alt+E': () => run('wm.call_menu', { name: 'extrude' }, 'hotkey'),
  'Ctrl+E': () => run('wm.call_menu', { name: 'edge' }, 'hotkey'),
  'Ctrl+V': () => run('wm.call_menu', { name: 'vertex' }, 'hotkey'),
  'Ctrl+F': () => run('wm.call_menu', { name: 'face' }, 'hotkey'),
  'Shift+V': () => byHand('VERT_SLIDE', 'transform.vert_slide'),
  'Shift+E': () => byHand('CREASE', 'transform.edge_crease'),
  'Alt+S': () => byHand('SHRINK_FATTEN', 'transform.shrink_fatten'),
  'Alt+Shift+S': () => byHand('TO_SPHERE', 'transform.tosphere'),
  'Shift+G': () => run('wm.call_menu', { name: 'select_similar' }, 'hotkey'),
  F: () => run('mesh.edge_face_add', {}, 'hotkey'),
  M: () => run('wm.call_menu', { name: 'merge' }, 'hotkey'),
  P: () => run('wm.call_menu', { name: 'separate' }, 'hotkey'),
  U: () => run('wm.call_menu', { name: 'uv' }, 'hotkey'),
  Y: () => run('mesh.split', {}, 'hotkey'),
  'Shift+D': () => {
    if (run('mesh.duplicate_move', {}, 'hotkey'))
      run('view3d.transform_modal', { mode: 'translate', continue_last: true }, 'hotkey');
  },
  'Ctrl+T': () => run('mesh.quads_convert_to_tris', {}, 'hotkey'),
  'Alt+J': () => run('mesh.tris_convert_to_quads', {}, 'hotkey'),
  'Shift+N': () => run('mesh.normals_make_consistent', { inside: false }, 'hotkey'),
  O: () => {
    const st = session.value?.state;
    if (st) st.proportionalEditing = !st.proportionalEditing;
  },
};

function handle(map: Record<string, Handler>, key: string, e: KeyboardEvent): boolean {
  const h = map[key];
  if (!h) return false;
  const r = h(e);
  return r !== false;
}

/**
 * How long after a key typed into a field that was then taken away the next keys still count as
 * typing for it (each one extends it): a pause in typing, not a deliberate shortcut.
 */
export const TYPING_PAUSE_MS = 1500;

/**
 * Keys of the editor whose browser default acts on the page itself: Save Page As (Ctrl/Cmd+S) and
 * the file chooser whose file the tab opens in place of the page (Ctrl/Cmd+O). A page that ignores
 * them (the embeddable desk: it has no Save or Open) still keeps them from the browser, wherever the
 * focus is, and on a layout without Latin letters too (keptCombo()).
 */
export const KEPT_FROM_BROWSER: ReadonlySet<string> = new Set(['Ctrl+S', 'Ctrl+O']);

/**
 * The combination a key press is to the browser's own shortcuts (combo() names it by the letter the
 * layout types). A layout whose key types no Latin letter (Cyrillic, Greek, Hebrew, ...) leaves the
 * browser the key's letter on a US keyboard: Ctrl+Ы is Ctrl+S to it, so it saves the page. A key
 * that types a Latin letter is that letter's shortcut (Dvorak's Ctrl+R on the O key reloads).
 */
function keptCombo(e: KeyboardEvent): string {
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (!letter || !(e.ctrlKey || e.metaKey) || e.altKey || /^[a-z]$/i.test(e.key)) return combo(e);
  return ['Ctrl', ...(e.shiftKey ? ['Shift'] : []), letter[1]].join('+');
}

/**
 * Installs the window-level keymap. `ignore`: key combinations (as combo() names them, e.g.
 * 'Ctrl+N', 'F3') the page leaves alone: the embeddable desk ignores the keys that open chrome it
 * hides (embed/guards.ts DESK_IGNORED_KEYS). The browser keeps what it does with them, except for
 * those of KEPT_FROM_BROWSER, which do nothing at all. `blocked`: while it says so, no key acts, as
 * while one of the editor's own windows is open (`dialog`): the embeddable desk blocks the keymap
 * while a modal window of its own is open (embed/DeskApp.tsx deskModals), so Space and Enter press
 * the window's focused button and Ctrl+Z or the arrows change nothing behind it. The editor passes
 * none.
 */
export function installKeymap(
  opts: { ignore?: ReadonlySet<string>; blocked?: () => boolean } = {},
): () => void {
  // in the capture phase, before any field: fields stop many of the keys typed into them, and the
  // listener below leaves keys typed into a field alone, so it would not keep a Ctrl+S typed into one
  const kept = [...KEPT_FROM_BROWSER].filter((k) => opts.ignore?.has(k));
  const onKept = (e: KeyboardEvent) => {
    // a keydown without a key (browsers' autofill sends some to the field it fills) is none of them
    if (typeof e.key !== 'string' || typeof e.code !== 'string') return;
    if (kept.includes(keptCombo(e))) e.preventDefault();
  };
  // The field keys are being typed into, while the typing goes on. When it is taken away under the
  // person's fingers (an agent made another object active, ran another operation, removed what it
  // edits, or reordered the list it is in: Chromium takes the focus from a field that moves), the keys
  // typed on reach the editor: they were meant for the field, not to play the animation (Space), undo
  // (Ctrl+Z) or delete (X). Enter, Escape, Tab and pointer presses end the typing, so a shortcut
  // pressed right after them works.
  let typing: { field: EventTarget; at: number } | null = null;
  const onTyped = (e: KeyboardEvent) => {
    if (!isTyping(e)) return;
    typing =
      e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab'
        ? null
        : { field: e.target!, at: performance.now() };
  };
  const onPointer = () => {
    typing = null;
  };
  /**
   * Whether the field typed into lost the keyboard focus to no element: it was taken out of the page,
   * or moved or hidden in it. (A focus the page moves on to another element, a menu item, is not that.)
   */
  const lostFocus = (field: EventTarget): boolean => {
    const focus = document.activeElement;
    return !(field as Node).isConnected || !focus || focus === document.body;
  };
  /** Whether a key is typed on after the field it was typed into went away (see above). */
  const typedForGoneField = (e: KeyboardEvent): boolean => {
    if (!typing || isTyping(e) || !lostFocus(typing.field)) return false;
    const now = performance.now();
    if (now - typing.at > TYPING_PAUSE_MS) {
      typing = null;
      return false;
    }
    typing =
      e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab' ? null : { field: typing.field, at: now };
    return true;
  };
  const onKey = (e: KeyboardEvent) => {
    if (typedForGoneField(e)) {
      e.preventDefault();
      return;
    }
    // Escape closes a popup menu or the operator search first, wherever the focus is: also in a field
    // of a window under it (one with nothing typed to cancel passes the Escape on). It is used up, so
    // the window under the menu stays open. Not a held key's repeats, nor the Escape that ends an IME
    // composition (Safari sends it after the composition, with key code 229).
    if (e.key === 'Escape' && (paletteOpen.value || popupMenu.value)) {
      if (e.repeat || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      paletteOpen.value = false;
      popupMenu.value = null;
      e.preventDefault();
      return;
    }
    if (isTyping(e) || (e.repeat && !['ArrowLeft', 'ArrowRight'].includes(e.key))) return;
    // modal transform swallows keys
    if (viewport.interaction?.modal) {
      if (viewport.interaction.modalKey(e)) e.preventDefault();
      return;
    }
    // a guided tool takes the keys it knows; the view may be turned with the others
    const guided = viewport.interaction?.guided.peek();
    if (guided && !paletteOpen.value && !popupMenu.value && !dialog.value) {
      const k = combo(e);
      if (guided.key(e)) e.preventDefault();
      else if (NUMPAD_VIEWS[k]) {
        NUMPAD_VIEWS[k]();
        e.preventDefault();
      } else if ((k === 'Home' || k === 'Alt+Z') && handle(VIEWPORT_COMMON, k, e)) e.preventDefault();
      return;
    }
    // other keys do nothing while a popup menu or the search is open
    if (paletteOpen.value || popupMenu.value) return;
    if (dialog.value || opts.blocked?.()) return;
    const key = combo(e);
    if (opts.ignore?.has(key)) return;
    if (handle(GLOBAL, key, e)) {
      e.preventDefault();
      return;
    }
    const s = session.value;
    if (!s) return;
    if (hoveredArea.value !== 'viewport') return;
    if (NUMPAD_VIEWS[key]) {
      NUMPAD_VIEWS[key]();
      e.preventDefault();
      return;
    }
    // (the key is another letter on other keyboards)
    if (e.code === 'Backquote' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && flyModule.load) {
      fly();
      e.preventDefault();
      return;
    }
    const mode = s.state.mode;
    if (mode === 'EDIT' && handle(EDIT_MODE, key, e)) {
      e.preventDefault();
      return;
    }
    if (mode === 'POSE' && viewport.interaction?.stage?.key(key)) {
      e.preventDefault();
      return;
    }
    if (viewport.interaction?.tools?.key(key)) {
      e.preventDefault();
      return;
    }
    if (mode !== 'EDIT') {
      const emu = EMULATED_NUMPAD[key];
      if (emu && NUMPAD_VIEWS[emu]) {
        NUMPAD_VIEWS[emu]();
        e.preventDefault();
        return;
      }
      if (mode === 'OBJECT' && handle(OBJECT_MODE, key, e)) {
        e.preventDefault();
        return;
      }
    }
    if (handle(VIEWPORT_COMMON, key, e)) e.preventDefault();
  };
  if (kept.length) window.addEventListener('keydown', onKept, true);
  window.addEventListener('keydown', onTyped, true);
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('keydown', onKey);
  return () => {
    if (kept.length) window.removeEventListener('keydown', onKept, true);
    window.removeEventListener('keydown', onTyped, true);
    window.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('keydown', onKey);
  };
}

/** Shortcut reference shown in the Help dialog. */
export const SHORTCUT_HELP: [string, string][] = [
  [
    'Navigation',
    'MMB drag orbit · Shift+MMB pan · Wheel/Ctrl+MMB zoom · Alt+LMB emulates MMB · touch: 1 finger orbit, 2 fingers pan/zoom',
  ],
  [
    'Views',
    'Numpad 1/3/7 (Ctrl = opposite) · 5 persp/ortho · 0 camera · . frame selected · Home frame all · ` view menu · Shift+` fly: W A S D, Q E, wheel, G ground, R record, Enter stay, Escape back',
  ],
  [
    'Select',
    'LMB click/drag box · Shift extend · Ctrl subtract · A all · Alt+A none · Ctrl+I invert · Alt+click edge loop',
  ],
  [
    'Transform',
    'G move · R rotate · S scale · then X/Y/Z axis (Shift = plane) · type numbers · Ctrl snap · Shift precision',
  ],
  [
    'Object',
    'Shift+A add · X delete · Shift+D duplicate · Alt+D linked · Ctrl+J join · Ctrl+P parent menu · Alt+P clear parent · H hide · Ctrl+A apply · Shift+Ctrl+A make instances real',
  ],
  [
    'Constraints',
    'Shift+Ctrl+C add constraint (targeting the other selected object) · Ctrl+Alt+C clear constraints · Shift+Ctrl+T track menu',
  ],
  [
    'Edit Mode',
    'Tab toggle · 1/2/3 vert/edge/face · E extrude · I inset · Ctrl+B bevel · Ctrl+R loop cut · F fill · M merge · X delete · Ctrl+V/E/F vertex, edge, face menu',
  ],
  [
    'Cut and slide',
    'K knife (Shift+K selected only) · J connect · V rip · G G slide edges or vertices · Shift+V vertex slide · Alt+S shrink/fatten · Shift+Alt+S to sphere · Shift+E crease · Shift+G select similar · then move the mouse or type a number, click or Enter keeps, Esc or right click gives up',
  ],
  [
    'Pose Mode',
    'Ctrl+Tab on a character · click a part or bone · drag it, G/R/S, X/Y/Z own axis (again: world) · A all · Alt+A none · Shift+M mirror · [ ] parent, child · I key · Ctrl+C, Ctrl+V, Ctrl+Shift+V mirrored · Alt+G/R/S clear',
  ],
  [
    'Animation',
    'I insert keyframe · Alt+I delete · Space play · ←/→ frame · ↑/↓ keyframes · Shift+←/→ start/end',
  ],
  [
    'Operators',
    'F3 search · Enter run, or open the form of what needs settings · Shift+Enter always the form · in a form Ctrl+Enter run · Escape close',
  ],
  ['Menus', '↑/↓ move · → open submenu · ← back · a letter jumps to its entry · Enter choose · Escape close'],
  [
    'Files',
    'Drop models, pictures, sounds, fonts, scripts (.fountain, .txt), subtitles (.srt, .vtt) and look-up tables (.cube) on the page · on the edit timeline sounds and pictures land at that frame',
  ],
  [
    'General',
    'Ctrl+Z undo · Ctrl+Shift+Z redo · F3 search · F12 render · Ctrl+F12 render animation · Ctrl+Shift+F12 export video · Ctrl+S save · Shift+R repeat last · N sidebar · T toolbar',
  ],
];
