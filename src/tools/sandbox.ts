import type { ContainerSpec, Runner, RunnerContainer } from './runner.js';

/** What a person without the sandbox grant is told. */
export const SANDBOX_OFF_MESSAGE = 'The sandbox is switched off for you.';

export class SandboxOffError extends Error {
  constructor() {
    super(SANDBOX_OFF_MESSAGE);
    this.name = 'SandboxOffError';
  }
}

export interface SandboxOptions {
  runner: Runner;
  /** The sandbox image (`docker/sandbox`). */
  image: string;
  /** The admin's grant for this person; a missing grant is `off`. */
  granted: (ownerId: string) => Promise<boolean>;
  /** A running sandbox with no use for this long is paused. */
  idleMs: number;
  now: () => number;
  /** CPU and memory limits from config; the runner's defaults apply to what is left out. */
  limits?: Pick<ContainerSpec, 'memoryBytes' | 'nanoCpus' | 'pidsLimit'>;
}

/** One container per granted person, started on demand and paused when idle. */
export interface Sandboxes {
  /** The id of the person's running container, creating, starting or unpausing it as needed. */
  ensure: (ownerId: string) => Promise<string>;
  /** Pauses every sandbox this process has seen in use that has been idle too long. */
  pauseIdle: () => Promise<string[]>;
  /** Stops the person's own containers. */
  stop: (ownerId: string) => Promise<void>;
  /** Removes the person's own containers (their work volume stays). */
  remove: (ownerId: string) => Promise<void>;
}

/** One job at a time per key, so two quick commands never create two containers. */
function perKey(): <T>(key: string, job: () => Promise<T>) => Promise<T> {
  const busy = new Map<string, Promise<unknown>>();
  return (key, job) => {
    const run = (busy.get(key) ?? Promise.resolve()).then(job, job);
    busy.set(
      key,
      run.catch(() => undefined),
    );
    return run;
  };
}

/** What the sandbox container is: no env, no network, one work volume, limits from config. */
const sandboxSpec = (o: SandboxOptions, ownerId: string): ContainerSpec => ({
  ownerId,
  image: o.image,
  cmd: ['sleep', 'infinity'],
  mountWork: true,
  network: 'none',
  ...o.limits,
});

/**
 * The state is the container's `morgan.owner` label, found again by `listOwned` after a restart.
 * Only the last-use time lives in memory: a sandbox left running by a past process is paused
 * once it has been used again and then sits idle. Every call lists the person's own containers
 * by label first and acts only on those ids (the ownership check).
 */
export function createSandboxes(opts: SandboxOptions): Sandboxes {
  const { runner, granted, idleMs, now } = opts;
  const lastUsed = new Map<string, number>();
  const serial = perKey();
  const bring = async (ownerId: string): Promise<string> => {
    const [found] = await runner.listOwned(ownerId);
    const id = found?.id ?? (await runner.create(sandboxSpec(opts, ownerId)));
    if (found?.paused === true) await runner.unpause(id);
    else if (found?.running !== true) await runner.start(id);
    lastUsed.set(ownerId, now());
    return id;
  };
  const pauseOne = async (ownerId: string): Promise<string[]> => {
    const at = lastUsed.get(ownerId);
    if (at === undefined || now() - at < idleMs) return [];
    lastUsed.delete(ownerId);
    const running = (await runner.listOwned(ownerId)).filter((c) => c.running && !c.paused);
    for (const c of running) await runner.pause(c.id);
    return running.map((c) => c.id);
  };
  const each = (ownerId: string, act: (c: RunnerContainer) => Promise<void>): Promise<void> => {
    lastUsed.delete(ownerId);
    return serial(ownerId, async () => {
      for (const c of await runner.listOwned(ownerId)) await act(c);
    });
  };
  return {
    async ensure(ownerId) {
      if (!(await granted(ownerId))) throw new SandboxOffError();
      return serial(ownerId, () => bring(ownerId));
    },
    async pauseIdle() {
      const paused: string[] = [];
      for (const ownerId of [...lastUsed.keys()])
        paused.push(...(await serial(ownerId, () => pauseOne(ownerId))));
      return paused;
    },
    stop: (ownerId) =>
      each(ownerId, async (c) => {
        if (c.running) await runner.stop(c.id);
      }),
    remove: (ownerId) => each(ownerId, (c) => runner.remove(c.id)),
  };
}
