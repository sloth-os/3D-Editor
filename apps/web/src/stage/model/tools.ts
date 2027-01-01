import { toast } from '../../app/store';
import type { GuidedTool, GuidedToolId, GuideHost } from '../hooks';
import { Bisect } from './bisect';
import { Knife } from './knife';
import { VALUE_TOOLS } from './value-table';
import { LoopCutTool, ValueTool } from './value-tool';

/* The tools of Edit Mode that are guided by hand (docs/modelling.md, "With the mouse or a finger"). */

export function createGuided(
  host: GuideHost,
  tool: GuidedToolId,
  params: Record<string, unknown>,
): GuidedTool | null {
  const { state } = host.session;
  if (tool === 'KNIFE') return new Knife(host, params.only_selected === true);
  if (tool === 'BISECT') return new Bisect(host);
  if (tool === 'LOOP_CUT') return new LoopCutTool(host, VALUE_TOOLS.LOOP_CUT, params);
  if (!state.meshSelection.verts.size) {
    toast(`${VALUE_TOOLS[tool].name}: select something first`, 'warning');
    return null;
  }
  // in vertex mode without an edge a bevel is about the corners
  const corners = tool === 'BEVEL' && !('affect' in params) && !state.meshSelection.edges.size;
  return new ValueTool(host, VALUE_TOOLS[tool], corners ? { ...params, affect: 'VERTICES' } : params);
}
