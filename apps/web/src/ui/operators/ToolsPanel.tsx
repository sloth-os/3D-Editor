import { workspace } from '../../app/store';
import type { PanelProps } from '../panels';
import { FILM_TOOLS } from './film-tools';
import { OperatorPanel, type OperatorGroup } from './OperatorPanel';

/** The operators of the workspace's step, as forms. */
export function ToolsPanel({ s }: PanelProps) {
  const groups = (FILM_TOOLS as Partial<Record<string, readonly OperatorGroup[]>>)[workspace.value];
  return groups ? <OperatorPanel key={workspace.value} s={s} groups={groups} id="tools" /> : null;
}
