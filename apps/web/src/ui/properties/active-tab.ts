import { signal } from '@preact/signals';

/** Tabs of the Properties editor, in Blender's order. */
export type PropertiesTabId =
  | 'render'
  | 'output'
  | 'scene'
  | 'world'
  | 'object'
  | 'modifiers'
  | 'particles'
  | 'physics'
  | 'constraints'
  | 'data'
  | 'material';

/**
 * The selected Properties tab. A signal so other editors can switch it (e.g. clicking a modifier
 * or constraint in the Outliner opens its tab, like Blender), in a module of its own so that they
 * need not load the tabs.
 */
export const activePropertiesTab = signal<PropertiesTabId>('object');
