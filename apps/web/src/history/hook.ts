import type { ComponentType } from 'preact';

/*
 * Where the window of earlier versions (docs/storage-and-sync.md "Versions") joins the dialogs. The editor's entry
 * names the module (ui/film-panels.ts); the embedded desk names none.
 */
export const versionsModule: { load: (() => Promise<ComponentType>) | null } = { load: null };
