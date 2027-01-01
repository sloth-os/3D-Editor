import type { OperatorRegistry } from '@3d-editor/core';

/**
 * A message as people read it. Messages name operators by their calls, `film.approve {"shots": ["B"]}`, which is what
 * agents and scripts send; here each call is the name the operator has in the menus: “Approve Shots”.
 */
export function operatorWords(registry: OperatorRegistry, message: string): string {
  return message.replace(
    /\b([a-z_0-9]+\.[a-z_0-9]+)(?: ?\{(?:[^{}]|\{[^{}]*\})*\})?/g,
    (call, id: string) => {
      const label = registry.get(id)?.label;
      return label ? `“${label}”` : call;
    },
  );
}
