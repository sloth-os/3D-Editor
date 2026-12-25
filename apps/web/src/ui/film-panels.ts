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
import { importFiles } from '../io/import-export';
import { MEDIA_EXTENSIONS, mediaImport } from '../io/media-hook';
import { filmModule } from '../playback/hooks';
import { stageModule } from '../stage/hooks';
import { finishModule } from '../viewport/film-hook';
import { TOOL_WORKSPACES } from './operators/tool-workspaces';
import { registerPanel } from './panels';

stageModule.load = () => import('../stage/stage');
finishModule.load = () => import('../viewport/film-finish');
mediaImport.accept = Object.values(MEDIA_EXTENSIONS).flat();
mediaImport.load = () => import('../io/media');
// a file dropped beside the areas that take files themselves comes in too, instead of the browser
// leaving the editor to show it
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  const files = [...(e.dataTransfer?.files ?? [])];
  if (e.defaultPrevented || !files.length) return;
  e.preventDefault();
  void importFiles(files);
});
filmModule.load = () => import('../playback/player').then((m) => m.filmPlayer);

registerPanel({
  id: 'pose',
  label: 'Pose',
  slot: 'right',
  workspaces: ['Character', 'Animation'],
  opens: true,
  load: () => import('../stage/PosePanel').then((m) => m.PosePanel),
});

registerPanel({
  id: 'graph',
  label: 'Graph Editor',
  slot: 'bottom',
  workspaces: ['Character', 'Animation'],
  before: 'uv',
  minHeight: 260,
  load: () => import('../stage/graph/GraphEditor').then((m) => m.GraphEditor),
});

registerPanel({
  id: 'clips',
  label: 'Clips',
  slot: 'bottom',
  workspaces: ['Character', 'Animation'],
  before: 'uv',
  minHeight: 260,
  load: () => import('../stage/clips/ClipEditor').then((m) => m.ClipEditor),
});

registerPanel({
  id: 'motion',
  label: 'Motion',
  slot: 'right',
  workspaces: ['Character', 'Animation'],
  load: () => import('../stage/MotionPanel').then((m) => m.MotionPanel),
});

registerPanel({
  id: 'edit',
  label: 'Edit',
  slot: 'bottom',
  workspaces: ['Edit', 'Deliver'],
  before: 'timeline',
  opens: true,
  minHeight: 320,
  load: () => import('../film/edit/EditTimeline').then((m) => m.EditTimeline),
});

registerPanel({
  id: 'clip',
  label: 'Clip',
  slot: 'right',
  workspaces: ['Edit'],
  before: 'director',
  opens: true,
  load: () => import('../film/edit/ClipInspector').then((m) => m.ClipInspector),
});

registerPanel({
  id: 'filmexport',
  label: 'Export',
  slot: 'right',
  workspaces: ['Deliver'],
  before: 'properties',
  opens: true,
  load: () => import('../film/deliver/ExportPanel').then((m) => m.ExportPanel),
});

registerPanel({
  id: 'look',
  label: 'Look',
  slot: 'right',
  workspaces: ['Lighting'],
  before: 'properties',
  opens: true,
  load: () => import('../stage/look/LookPanel').then((m) => m.LookPanel),
});

registerPanel({
  id: 'tools',
  label: 'Tools',
  slot: 'right',
  workspaces: TOOL_WORKSPACES,
  opens: ['Story'],
  load: () => import('./operators/ToolsPanel').then((m) => m.ToolsPanel),
});

registerPanel({
  id: 'media',
  label: 'Media',
  slot: 'bottom',
  workspaces: ['Story', 'Shading', 'Lighting', 'Edit'],
  before: 'info',
  minHeight: 240,
  load: () => import('./media/MediaBrowser').then((m) => m.MediaBrowser),
});
