import type { Db } from './data/index.js';
import type { Config, Logger } from './ops/index.js';
import {
  assertSafetyReady,
  createAnthropicEngine,
  createModelCallCheck,
  createSafety,
  type Engine,
  type Safety,
} from './policy/index.js';

/** Setup is not finished until a safety model is named on an API key route that is on (A4). Returns its id. */
export const safetyModelOf = (config: Config, injected: Engine | undefined): string =>
  assertSafetyReady({
    model: config.SAFETY_MODEL,
    hasKey: config.ANTHROPIC_API_KEY !== undefined || injected !== undefined,
  });

/** The safety model on the admin's key, or the engine a test passes in its place. */
export function safetyFor(
  config: Config,
  {
    model,
    injected,
    db,
    logger,
  }: { model: string; injected: Engine | undefined; db: Db; logger: Logger },
): Safety {
  const engine =
    injected ?? createAnthropicEngine({ apiKey: config.ANTHROPIC_API_KEY ?? '', modelId: model });
  return createSafety({ db, engine, model, check: createModelCallCheck({ db, logger }), logger });
}
