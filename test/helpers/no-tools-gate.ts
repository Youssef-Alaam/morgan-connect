import type { Gate } from '../../src/policy/index.js';

/** A gate that offers no tools and refuses nothing: for tests of the reply that need none. */
export const noToolsGate: Gate = {
  toolsFor: () => [],
  takeSwitchedOff: () => false,
  // Always allows: this stub must never stand in for the real gate in a test of the checks themselves.
  refuseModelCall: () => Promise.resolve(undefined),
  unknownTool: () => () => Promise.resolve('There is no such tool.'),
};
