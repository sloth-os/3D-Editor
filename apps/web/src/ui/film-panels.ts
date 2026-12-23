/*
 * The panels of the film's steps (docs/film-interface.md, "A workspace or a panel"): one registerPanel
 * line for each, its code loaded with import() when it is first opened. Imported by the editor's entry
 * (main.tsx) only, never by the embedded desk, whose page loads no code after its start.
 *
 *   registerPanel({
 *     id: 'script',
 *     label: 'Script',
 *     slot: 'right',
 *     workspaces: ['Story'],
 *     before: 'director',
 *     load: () => import('./story/ScriptPanel').then((m) => m.ScriptPanel),
 *   });
 */
export {};
