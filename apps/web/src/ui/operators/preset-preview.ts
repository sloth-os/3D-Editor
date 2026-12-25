import type { ComponentChildren } from 'preact';

/*
 * Pictures of named presets: a panel that can draw what a preset looks like says so here, and every
 * form that has the parameter shows its values as tiles with their pictures instead of a list of names.
 */

export type PresetPreview = (operator: string, param: string, value: string) => ComponentChildren | null;

const previews: PresetPreview[] = [];

/** Adds a source of preset pictures; the last one added is asked first. Returns how to take it out. */
export function registerPresetPreview(preview: PresetPreview): () => void {
  previews.unshift(preview);
  return () => {
    const at = previews.indexOf(preview);
    if (at >= 0) previews.splice(at, 1);
  };
}

/** The picture of a preset, or null when nobody draws one. */
export function presetPreview(operator: string, param: string, value: string): ComponentChildren | null {
  for (const p of previews) {
    const picture = p(operator, param, value);
    if (picture !== null && picture !== undefined) return picture;
  }
  return null;
}
