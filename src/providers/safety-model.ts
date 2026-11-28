import { z } from 'zod';
import type { Engine, EngineCallUsage } from './engine.js';

/** What the safety model must answer: whether the evidence covers the action, and why. */
const verdictSchema = z.strictObject({
  covered: z.boolean(),
  quote: z.string().max(2000),
  reason: z.string().max(1000),
});
export type SafetyVerdict = z.infer<typeof verdictSchema>;

/** The answer for anything that is not a valid verdict. It is never a yes (fail closed). */
export const NOT_COVERED: SafetyVerdict = {
  covered: false,
  quote: '',
  reason: 'The safety model gave no usable answer.',
};

const FORMAT =
  'Answer with one JSON object and nothing else: {"covered": true or false, "quote": "the exact words that cover the action, or empty", "reason": "one short sentence"}.';

export interface SafetyRequest {
  /** Trusted instruction text. The policy layer passes a `SystemPrompt` only. */
  instructions: string;
  /** The evidence, already fenced as untrusted data by `wrapUntrusted`. */
  evidence: string;
  /** Called once per model call, billed or not. */
  onUsage?: (call: EngineCallUsage) => void;
}

/** The one door to the safety model: one question in, one checked verdict out, never free text. */
export interface SafetyModel {
  ask: (request: SafetyRequest) => Promise<SafetyVerdict>;
}

/** Any answer that is not exactly the verdict object is "not covered". */
export function parseVerdict(text: string): SafetyVerdict {
  try {
    const parsed = verdictSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : NOT_COVERED;
  } catch {
    return NOT_COVERED;
  }
}

/** The safety model over an engine (Pi on the Anthropic route). A failed call is "not covered". */
export function createSafetyModel(engine: Engine): SafetyModel {
  return {
    ask: async ({ instructions, evidence, onUsage }) => {
      const session = engine.open({
        history: [],
        system: `${instructions}\n\n${FORMAT}`,
        ...(onUsage === undefined ? {} : { onUsage }),
      });
      try {
        return parseVerdict(await session.prompt(evidence));
      } catch {
        return NOT_COVERED;
      }
    },
  };
}
