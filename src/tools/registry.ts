import type { Untrusted } from '../safety/index.js';

/** What a tool does to the world. Only `read` is harmless; every other type can change something. */
export const ACTION_TYPES = ['read', 'create', 'overwrite', 'delete', 'send', 'execute'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** A tool the model may ask for. Only the policy gate may run one (STANDARDS section 7). */
export interface ToolDefinition {
  /** Dotted name, e.g. `clock.now`. */
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
  actionType: ActionType;
  /** True when the tool changes anything outside Morgan (such a tool is never retried). */
  changesState: boolean;
  /**
   * The path, recipient, URL host or command this call acts on, read from its arguments. Required
   * on every tool that is not a read: the gate refuses a registry where one is missing.
   */
  target?: (args: Record<string, unknown>) => string | undefined;
  /**
   * True when the person's words must name the target itself (a path), not just imply it. A `send`
   * or `execute` always must, whatever the tool says.
   */
  mustNameTarget?: boolean;
  /**
   * `signal` fires when the turn is stopped or the time limit passes; give up when it does.
   * The answer is `Untrusted` by type (STANDARDS section 6): a plain string does not compile, and
   * the gate fences it as data before the model sees it.
   */
  run: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<Untrusted>;
}
