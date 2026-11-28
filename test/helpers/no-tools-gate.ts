import type { Gate } from '../../src/policy/index.js';

/** A gate that offers no tools and refuses nothing: for tests of the reply that need none. */
export const noToolsGate: Gate = {
  toolsFor: () => [],
  takeSwitchedOff: () => false,
  refuseModelCall: () => Promise.resolve(undefined),
  unknownTool: () => () => Promise.resolve('There is no such tool.'),
};
