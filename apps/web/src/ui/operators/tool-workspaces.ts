import type { Workspace } from '../workspaces';

/** The workspaces with a Tools panel; what it offers in each is FILM_TOOLS (film-tools.ts, loaded with it). */
export const TOOL_WORKSPACES = [
  'Story',
  'Layout',
  'Character',
  'FX',
  'Lighting',
  'Edit',
  'Deliver',
] as const satisfies readonly Workspace[];
