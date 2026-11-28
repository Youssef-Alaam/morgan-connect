import { ownerOf, type Db } from '../data/index.js';
import type { Logger } from '../ops/index.js';
import type { EngineTool, EngineToolOutput } from '../providers/index.js';
import { untrusted, wrapUntrusted } from '../safety/index.js';
import {
  ACTION_TYPES,
  createClockTool,
  createDemoGatedTool,
  createVault,
  createVaultCaptureTool,
  type ToolDefinition,
  type VaultOptions,
} from '../tools/index.js';
import type { Approvals } from './approvals.js';
import { abortedError, runGuarded } from './guard.js';
import { createModelCallCheck } from './model-call.js';
import { decide, type Mode } from './profile.js';
import { profileFor } from './profiles.js';
import { createRecorder, type Caller } from './recorder.js';
import { beforeRun } from './not-approved.js';

export type { Caller };

export interface GateOptions {
  db: Db;
  /** The zone the clock tool answers in (the TIMEZONE setting). */
  timezone?: string;
  tools?: readonly ToolDefinition[];
  /** Add the harmless `demo.gated` test tool, which always needs approval (the DEMO_TOOLS setting). */
  demo?: boolean;
  /** Where `vault.capture` saves notes. Unset: the tool is not registered. */
  vault?: VaultOptions;
  /** Asks the owner before an `ask` tool runs. Without it, `ask` tools are refused. */
  approvals?: Approvals;
  logger?: Pick<Logger, 'error'>;
  /** A tool that runs longer than this is stopped (default 30 s). */
  toolTimeoutMs?: number;
  /** The clock for the terms policy's 90-day rule (default: the real one). */
  now?: () => Date;
  /** The terms policy file (default `policy/routes.json`). */
  routesFile?: string;
  /** Has the admin opted in to this grey route? Default: nobody has. */
  routeOptedIn?: (route: string) => boolean;
}

const UNKNOWN_REFUSAL = 'There is no such tool. Use only the tools you were given.';
const TIMEOUT_MESSAGE = 'The tool took too long and was stopped.';

/** The model sees `clock_now`: some model APIs do not allow dots in tool names. */
const engineName = (name: string): string => name.replaceAll('.', '_');

export interface Gate {
  /** The tools for one turn. They are the only way the engine can reach a tool. */
  toolsFor: (caller: Caller) => EngineTool[];
  /** For a tool name the model made up: refused, and recorded. */
  /** True once if a tool call in this turn was refused because the profile has it off. */
  takeSwitchedOff: (turnId: string) => boolean;
  /**
   * Before every model call, engine or safety model: the terms policy file and the admin's switch
   * must both say on. Returns the sentence to tell the person (and has written the audit row), or
   * undefined when the call may go ahead.
   */
  refuseModelCall: (caller: Caller, route: string) => Promise<string | undefined>;
  unknownTool: (caller: Caller) => (name: string, args: Record<string, unknown>) => Promise<string>;
}

/** A tool's error message can carry outside text too, so the model sees it fenced. */
function fencedError(tool: ToolDefinition, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const source = `tool ${engineName(tool.name)} error`;
  return new Error(wrapUntrusted(untrusted(message), source), { cause: error });
}

const defaultTools = (options: GateOptions): ToolDefinition[] => [
  createClockTool({ ...(options.timezone === undefined ? {} : { timezone: options.timezone }) }),
  ...(options.demo === true ? [createDemoGatedTool()] : []),
  ...(options.vault === undefined ? [] : [createVaultCaptureTool(createVault(options.vault))]),
];

/** Refuse a bad registry at startup, not on the first call. */
function checkTools(tools: readonly ToolDefinition[]): void {
  const names = new Set<string>();
  for (const tool of tools) {
    if (!(ACTION_TYPES as readonly string[]).includes(tool.actionType)) {
      throw new Error(`Tool ${tool.name} has an unknown action type`);
    }
    if (tool.actionType === 'read' && tool.changesState) {
      throw new Error(`Tool ${tool.name} changes state but is declared as a read`);
    }
    if (tool.actionType !== 'read' && tool.target === undefined) {
      throw new Error(`Tool ${tool.name} changes something but does not say what it acts on`);
    }
    if (names.has(engineName(tool.name))) throw new Error(`Two tools are named ${tool.name}`);
    names.add(engineName(tool.name));
  }
}

/** The person's profile on this chat decides; a chat nobody linked gets `off`. */
async function decisionFor(db: Db, caller: Caller, tool: ToolDefinition): Promise<Mode> {
  try {
    const owner = await ownerOf(db, caller);
    if (owner === undefined) return 'off';
    const { modes } = await profileFor(db, owner, caller);
    return decide(modes, tool.actionType);
  } catch {
    // Fail closed: a profile that cannot be read never lets a tool run.
    return 'off';
  }
}

/** The model-call check built from the gate's options (the logger may be absent). */
const modelCallCheck = ({ db, logger, now, routesFile, routeOptedIn }: GateOptions) =>
  createModelCallCheck({ db, logger, now, routesFile, optedIn: routeOptedIn });

/**
 * The one gate (L2): every tool call goes through here, is decided by the profile, and writes
 * exactly one audit row, after the run, so the row records how it went.
 */
export function createGate(options: GateOptions): Gate {
  const { db, approvals, logger } = options;
  const tools = options.tools ?? defaultTools(options);
  const timeoutMs = options.toolTimeoutMs ?? 30_000;
  checkTools(tools);
  const recorder = createRecorder(db, logger);
  /** Turns in which the user must be told something was switched off (read once by the reply). */
  const switchedOff = new Set<string>();

  async function invoke(
    tool: ToolDefinition,
    caller: Caller,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string | EngineToolOutput> {
    const decision = await decisionFor(db, caller, tool);
    const call = { caller, tool, args, decision };
    const stopped = await beforeRun(
      { decision, approvals, signal },
      { caller, tool, args },
      recorder,
    );
    if (stopped !== undefined) {
      if (decision === 'off' && caller.turnId !== undefined) switchedOff.add(caller.turnId);
      return stopped;
    }
    const ran = await runGuarded(tool, args, signal, timeoutMs);
    const outcome = ran.kind === 'ok' ? 'ok' : ran.kind === 'aborted' ? 'aborted' : 'error';
    await recorder.recordAfterRun({ ...call, outcome });
    // What a tool returns came from outside: the model gets it fenced as data (STANDARDS section 6).
    if (ran.kind === 'ok') return wrapUntrusted(ran.output, `tool ${engineName(tool.name)}`);
    if (ran.kind === 'timeout') return { text: TIMEOUT_MESSAGE, isError: true };
    if (ran.kind === 'aborted') throw abortedError();
    throw fencedError(tool, ran.error);
  }

  return {
    refuseModelCall: modelCallCheck(options),
    takeSwitchedOff: (turnId) => switchedOff.delete(turnId),
    toolsFor: (caller) =>
      tools.map((tool) => ({
        name: engineName(tool.name),
        description: tool.description,
        parameters: tool.parameters,
        run: (args, signal) => invoke(tool, caller, args, signal),
      })),
    unknownTool: (caller) => async (name, args) => {
      const tool = { name, actionType: 'unknown', changesState: false, parameters: {} };
      await recorder.record({ caller, tool, args, decision: 'off', outcome: 'refused' });
      return UNKNOWN_REFUSAL;
    },
  };
}
