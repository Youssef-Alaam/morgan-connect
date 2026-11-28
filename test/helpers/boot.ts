import { start, type Running } from '../../src/boot.js';
import { ScriptedEngine } from './fake-engine.js';

type Options = NonNullable<Parameters<typeof start>[1]>;

/** `start` with the safety model that setup now requires, answered by a scripted fake. */
export function startWithSafety(
  env: Record<string, string | undefined>,
  options: Options = {},
): Promise<Running> {
  return start(
    { SAFETY_MODEL: 'claude-haiku-4-5', ...env },
    { safetyEngine: new ScriptedEngine([]), ...options },
  );
}
