import type { OperatorRegistry } from '../operators/registry';
import { registerEditOperators } from './edit-operators';
import { registerFontOperators } from './font-operators';
import { registerStageOperators } from './stage-operators';
import { registerStoryOperators } from './story-operators';

/** Registers the operators of the film: script, shots, edit, titles, transitions, review and edit lists (film.*). */
export function registerFilmOperators(reg: OperatorRegistry): void {
  registerStoryOperators(reg);
  registerStageOperators(reg);
  registerEditOperators(reg);
  registerFontOperators(reg);
}
