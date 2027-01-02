import type { OperatorRegistry } from '../operators/registry';
import { registerActionOperators } from './action-operators';
import { registerKeyOperators } from './key-operators';
import { registerLibraryOperators } from './library-operators';
import { registerMocapOperators } from './mocap/operators';
import { registerNlaOperators } from './nla-operators';
import { registerFixOperators } from './fix-operators';
import { registerSurfaceOperators } from './surface-operators';
import { registerPinOperators } from './pin-operators';
import { registerPoseLibraryOperators } from './pose-library';
import { registerPoseOperators } from './pose-operators';
import { registerReachOperators } from './reach-operators';
import { registerStanceOperators } from './stance-operators';

/**
 * Registers the operators of animation: keys (anim.*, pose.copy), poses (pose.library*), clips and the motion library
 * (action.*), contacts (anim.pin …), life (anim.follow_through …), tracks (nla.*), motion capture (mocap.*).
 */
export function registerClipOperators(reg: OperatorRegistry): void {
  registerKeyOperators(reg);
  registerActionOperators(reg);
  registerNlaOperators(reg);
  registerPoseOperators(reg);
  registerPoseLibraryOperators(reg);
  registerLibraryOperators(reg);
  registerReachOperators(reg);
  registerPinOperators(reg);
  registerFixOperators(reg);
  registerSurfaceOperators(reg);
  registerStanceOperators(reg);
  registerMocapOperators(reg);
}
