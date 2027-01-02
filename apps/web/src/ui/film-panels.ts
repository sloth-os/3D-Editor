import type { ComponentType } from 'preact';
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
import { newFilmModule } from '../film/story/new-film';
import { versionsModule } from '../history/hook';
import { importFiles } from '../io/import-export';
import { MEDIA_EXTENSIONS, mediaImport, MOVIE_EXTENSIONS, moviesModule } from '../io/media-hook';
import { libraryModule } from '../library/hook';
import { filmModule } from '../playback/hooks';
import { flyModule, modelModule, modeModules, stageModule, strewModule, uvModule } from '../stage/hooks';
import { dropMade } from '../stage/studio/drag';
import { finishModule } from '../viewport/film-hook';
import { TOOL_WORKSPACES } from './operators/tool-workspaces';
import { registerPanel } from './panels';

stageModule.load = () => import('../stage/stage');
stageModule.drop = dropMade;
uvModule.load = () => import('../stage/uv/UVEdit');
modeModules.TEXTURE_PAINT = {
  label: 'Texture Paint',
  menu: 'Paint',
  load: () => import('../stage/paint/paint-tools'),
};
modeModules.WEIGHT_PAINT = {
  label: 'Weight Paint',
  menu: 'Weights',
  load: () => import('../stage/weights/weight-tools'),
};
modeModules.EDIT_ARMATURE = {
  label: 'Edit Skeleton',
  menu: 'Bones',
  load: () => import('../stage/bones/bone-tools'),
};
strewModule.load = () => import('../stage/sets/strew-tools');
modelModule.load = () => import('../stage/model/tools');
flyModule.load = () => import('../stage/fly/fly');
finishModule.load = () => import('../viewport/film-finish');
mediaImport.accept = [...Object.values(MEDIA_EXTENSIONS).flat(), ...MOVIE_EXTENSIONS];
mediaImport.load = () => import('../io/media');
libraryModule.load = () =>
  import('../library').then((m) => {
    // (an item can be dragged only once its card shows, so the drop is there in time)
    libraryModule.drop = m.dropItem;
    return m;
  });
versionsModule.load = () => import('../history/VersionsDialog').then((m) => m.VersionsDialog);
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
  id: 'surfaces',
  label: 'Surfaces',
  slot: 'right',
  workspaces: ['Shading'],
  load: () => import('../stage/surface/SurfacePanel').then((m) => m.SurfacePanel),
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
  id: 'mixer',
  label: 'Mixer',
  slot: 'bottom',
  workspaces: ['Edit'],
  before: 'timeline',
  minHeight: 300,
  load: () => import('../film/mixer/Mixer').then((m) => m.Mixer),
});

registerPanel({
  id: 'script',
  label: 'Script',
  slot: 'main',
  workspaces: ['Story'],
  before: 'viewport',
  opens: true,
  load: () => import('../film/story/ScriptPage').then((m) => m.ScriptPage),
});

registerPanel({
  id: 'boards',
  label: 'Boards',
  slot: 'main',
  workspaces: ['Story'],
  before: 'viewport',
  load: () => import('../film/story/BoardsPage').then((m) => m.BoardsPage),
});

registerPanel({
  id: 'voices',
  label: 'Voices',
  slot: 'main',
  workspaces: ['Story'],
  before: 'viewport',
  viewport: true,
  load: () => import('../film/voices/VoicesPage').then((m) => m.VoicesPage),
});

registerPanel({
  id: 'scenes',
  label: 'Scene',
  slot: 'right',
  workspaces: ['Story'],
  before: 'director',
  opens: true,
  load: () => import('../film/story/ScenePanel').then((m) => m.ScenePanel),
});

registerPanel({
  id: 'films',
  label: 'Finished Films',
  slot: 'main',
  workspaces: ['Deliver'],
  load: () => import('../film/deliver/FilmsPage').then((m) => m.FilmsPage),
});

registerPanel({
  id: 'overview',
  label: 'Overview',
  slot: 'main',
  workspaces: ['Edit', 'Deliver'],
  load: () => import('../film/review/Overview').then((m) => m.Overview),
});

registerPanel({
  id: 'review',
  label: 'Review',
  slot: 'right',
  workspaces: ['Edit', 'Deliver'],
  before: 'properties',
  load: () => import('../film/review/ReviewPanel').then((m) => m.ReviewPanel),
});

registerPanel({
  id: 'steps',
  label: 'Steps',
  slot: 'right',
  workspaces: ['Story', 'Edit', 'Deliver'],
  before: 'director',
  load: () => import('../film/story/StepsPanel').then((m) => m.StepsPanel),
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
  id: 'creator',
  label: 'Creator',
  slot: 'right',
  workspaces: ['Character'],
  before: 'pose',
  load: () => import('../stage/creator/CreatorPanel').then((m) => m.CreatorPanel),
});

registerPanel({
  id: 'weights',
  label: 'Weights',
  slot: 'right',
  workspaces: ['Character'],
  load: () => import('../stage/weights/WeightPanel').then((m) => m.WeightPanel),
});

registerPanel({
  id: 'face',
  label: 'Face',
  slot: 'right',
  workspaces: ['Character', 'Animation'],
  before: 'pose',
  load: () => import('../stage/face/FacePanel').then((m) => m.FacePanel),
});

registerPanel({
  id: 'sets',
  label: 'Sets',
  slot: 'right',
  workspaces: ['Layout'],
  // the first workspace of everybody: it opens on the properties
  before: 'properties',
  load: () => import('../stage/sets/SetsPanel').then((m) => m.SetsPanel),
});

registerPanel({
  id: 'effects',
  label: 'Effects',
  slot: 'right',
  workspaces: ['FX'],
  before: 'properties',
  opens: true,
  load: () => import('../stage/effects/EffectsPanel').then((m) => m.EffectsPanel),
});

registerPanel({
  id: 'light',
  label: 'Light',
  slot: 'right',
  workspaces: ['Lighting'],
  before: 'properties',
  load: () => import('../stage/light/LightPanel').then((m) => m.LightPanel),
});

registerPanel({
  id: 'tools',
  label: 'Tools',
  slot: 'right',
  workspaces: TOOL_WORKSPACES,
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

registerPanel({
  id: 'paint',
  label: 'Paint',
  slot: 'right',
  workspaces: ['Shading'],
  load: () => import('../stage/paint/PaintPanel').then((m) => m.PaintPanel),
});

moviesModule.load = () => import('../film/movies/ImportWindow').then((m) => m.ImportWindow as ComponentType);
newFilmModule.load = () => import('../film/story/NewFilm').then((m) => m.NewFilm);
