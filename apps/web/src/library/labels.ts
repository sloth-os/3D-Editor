import type { ThingKind } from '@3d-editor/core';
import type { IconName } from '../ui/icons';

/** The kinds of things as the page says them: one, and several. */
export const KIND_LABELS: Readonly<Record<ThingKind, readonly [string, string]>> = {
  CHARACTER: ['Character', 'Characters'],
  SET: ['Set', 'Sets'],
  OBJECT: ['Object', 'Objects'],
  EFFECT: ['Effect', 'Effects'],
  LIGHT: ['Light', 'Lights'],
  COLLECTION: ['Collection', 'Collections'],
  MATERIAL: ['Material', 'Materials'],
  CLIP: ['Clip', 'Clips'],
  SOUND: ['Sound', 'Sounds'],
  LOOK: ['Look', 'Looks'],
};

export const KIND_ICONS: Readonly<Record<ThingKind, IconName>> = {
  CHARACTER: 'user',
  SET: 'home',
  OBJECT: 'object',
  EFFECT: 'particles',
  LIGHT: 'light',
  COLLECTION: 'collection',
  MATERIAL: 'material',
  CLIP: 'film',
  SOUND: 'sound',
  LOOK: 'world',
};

/** '12 May 2026', or the time of day for today. */
export function dayOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Tags as they are typed: with commas between them. */
export const splitTags = (text: string): string[] =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
