import type { OperatorRegistry } from '../operators/registry';
import { registerActionOperators } from './action-operators';
import { registerKeyOperators } from './key-operators';
import { registerNlaOperators } from './nla-operators';
import { registerPoseOperators } from './pose-operators';

/** Registers the operators of animation: keys (anim.*, pose.copy), clips (action.*), tracks (nla.*). */
export function registerClipOperators(reg: OperatorRegistry): void {
  registerKeyOperators(reg);
  registerActionOperators(reg);
  registerNlaOperators(reg);
  registerPoseOperators(reg);
}
