import { recordUsage, type Db, type Owner } from '../data/index.js';
import type { Logger } from '../ops/index.js';
import {
  NOT_COVERED,
  createSafetyModel,
  type Engine,
  type EngineCallUsage,
  type SafetyVerdict,
} from '../providers/index.js';
import { wrapUntrusted, type SystemPrompt, type Untrusted } from '../safety/index.js';
import type { Gate } from './gate.js';
import type { Caller } from './recorder.js';

/** The safety model always runs on the API key route (A4, G1). */
const SAFETY_ROUTE = 'anthropic';

export interface SafetyAsk {
  caller: Caller;
  /** The person whose action is being checked: the cost is logged under them, against the admin's key. */
  owner: Owner;
  instructions: SystemPrompt;
  /** A plain string does not compile here. */
  evidence: Untrusted;
}

export interface Safety {
  /** A verdict, never free text. Anything but a valid verdict, or a switched-off route, is "not covered". */
  ask: (request: SafetyAsk) => Promise<SafetyVerdict>;
}

export interface SafetyOptions {
  db: Db;
  engine: Engine;
  /** The id written to the ledger. */
  model: string;
  /** The gate's model-call check: the terms policy file, then the admin's switch. */
  check: Gate['refuseModelCall'];
  logger: Pick<Logger, 'warn'>;
}

/** The trust check's model: both route locks first, one ledger row per billed call, fail closed. */
export function createSafety({ db, engine, model, check, logger }: SafetyOptions): Safety {
  const port = createSafetyModel(engine);
  return {
    ask: async ({ caller, owner, instructions, evidence }) => {
      if ((await check(caller, SAFETY_ROUTE)) !== undefined) return NOT_COVERED;
      const pending: Promise<void>[] = [];
      const onUsage = ({ status, ...used }: EngineCallUsage): void => {
        const sent = used.inputTokens + used.outputTokens;
        if (sent + used.cacheReadTokens + used.cacheWriteTokens === 0 && used.costUsd === 0) return;
        pending.push(
          recordUsage(db, {
            ...owner,
            channel: caller.channel,
            chatId: caller.chatId,
            model,
            status,
            purpose: 'safety',
            ...used,
          }).catch(() => {
            logger.warn({ turnId: caller.turnId }, 'safety check usage not recorded');
          }),
        );
      };
      const verdict = await port.ask({
        instructions,
        evidence: wrapUntrusted(evidence, 'the action being checked'),
        onUsage,
      });
      await Promise.all(pending);
      return verdict;
    },
  };
}
