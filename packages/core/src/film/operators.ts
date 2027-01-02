import type { OperatorRegistry } from '../operators/registry';
import { registerApproveOperators } from './approve-operators';
import { registerCameraOperators } from './camera-operators';
import { registerConform } from './conform-operator';
import { registerCostumeOperators } from './costume-operators';
import { registerCutOperators } from './cut-operators';
import { registerOtherCutsOperators } from './other-cuts-operators';
import { registerEditOperators } from './edit-operators';
import { registerFindingOperators } from './finding-operators';
import { registerFontOperators } from './font-operators';
import { registerMediaOperators } from './media';
import { registerMovieOperators } from './movie-operators';
import { registerScreenOperator } from './screen-operator';
import { registerSplitScreen } from './split-screen';
import { registerPaceOperators } from './pace-operators';
import { registerDirectionOperators } from './direction-operators';
import { registerPerformOperators } from './perform-operators';
import { registerBoardOperators } from './board-operators';
import { registerInterchange } from './interchange/operators';
import { registerQuickstart } from './quickstart-operator';
import { registerStageOperators } from './stage-operators';
import { registerSwingOperators } from './swing-operator';
import { registerStoryOperators } from './story-operators';

/** Registers the operators of the film: script, shots, edit, titles, transitions, review and edit lists (film.*). */
export function registerFilmOperators(reg: OperatorRegistry): void {
  registerStoryOperators(reg);
  registerFindingOperators(reg);
  registerApproveOperators(reg);
  registerStageOperators(reg);
  registerCameraOperators(reg);
  registerPerformOperators(reg);
  registerDirectionOperators(reg);
  registerCostumeOperators(reg);
  registerSwingOperators(reg);
  registerEditOperators(reg);
  registerCutOperators(reg);
  registerOtherCutsOperators(reg);
  registerPaceOperators(reg);
  registerFontOperators(reg);
  registerMediaOperators(reg);
  registerMovieOperators(reg);
  registerSplitScreen(reg);
  registerScreenOperator(reg);
  registerBoardOperators(reg);
  registerInterchange(reg);
  registerQuickstart(reg);
  registerConform(reg);
}
