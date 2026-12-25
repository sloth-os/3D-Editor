import type { OperatorRegistry } from '../operators/registry';
import { registerActionOperators } from './action-operators';
import { registerKeyOperators } from './key-operators';
import { registerLibraryOperators } from './library-operators';
import { registerNlaOperators } from './nla-operators';
import { registerPoseOperators } from './pose-operators';
import { registerReachOperators } from './reach-operators';

/**
 * Registers the operators of animation: keys (anim.*, pose.copy), clips and the motion library
 * (action.*), life (anim.follow_through …), tracks (nla.*).
 */
export function registerClipOperators(reg: OperatorRegistry): void {
  registerKeyOperators(reg);
  registerActionOperators(reg);
  registerNlaOperators(reg);
  registerPoseOperators(reg);
  registerLibraryOperators(reg);
  registerReachOperators(reg);
}
