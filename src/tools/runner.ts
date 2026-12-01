import { z } from 'zod';
import { OWNER_LABEL, SECRET_HEADER, workVolume } from '../ops/index.js';

/** What to start. The runner adds the owner label; nothing here can ask for host access. */
export interface ContainerSpec {
  /** The person this container belongs to (`morgan.owner`). */
  ownerId: string;
  image: string;
  cmd?: string[];
  /** A numeric, non-root uid or uid:gid; root and names are refused by the proxy. */
  user?: string;
  memoryBytes?: number;
  nanoCpus?: number;
  pidsLimit?: number;
  /** Mount the owner's work volume (named from `ownerId`, never chosen) at `/work`. */
  mountWork?: boolean;
  /** `none` (no network at all) or `bridge`; the proxy refuses any other mode. */
  network?: 'none' | 'bridge';
}

/** Limits every container gets unless the spec sets its own; the proxy refuses a create without them. */
export const DEFAULT_LIMITS = {
  memoryBytes: 512 * 1024 * 1024,
  nanoCpus: 1e9,
  pidsLimit: 128,
  user: '1000:1000',
};

export interface DockerRunnerOptions {
  /** The socket proxy (`DOCKER_HOST`). */
  baseUrl: string;
  /** The proxy's shared secret (`DOCKER_PROXY_SECRET`). */
  secret: string;
  fetchFn?: typeof fetch;
}

export interface RunnerContainer {
  id: string;
  running: boolean;
  paused: boolean;
}

/** Starts and controls containers for one person at a time. The only way Morgan reaches Docker. */
export interface Runner {
  create: (spec: ContainerSpec) => Promise<string>;
  start: (id: string) => Promise<void>;
  pause: (id: string) => Promise<void>;
  unpause: (id: string) => Promise<void>;
  stop: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** The containers labelled for this person, found again by label after a restart. */
  listOwned: (ownerId: string) => Promise<RunnerContainer[]>;
}

export class RunnerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'RunnerError';
  }
}

const Created = z.object({ Id: z.string() });
const Listed = z.array(
  z.object({ Id: z.string(), State: z.string(), Status: z.string().optional() }),
);

/** The HostConfig the proxy allows: no capabilities, limits always set, at most the owner's volume. */
function hostConfig(spec: ContainerSpec): Record<string, unknown> {
  const host: Record<string, unknown> = {
    ReadonlyRootfs: true,
    CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges:true'],
    Memory: spec.memoryBytes ?? DEFAULT_LIMITS.memoryBytes,
    NanoCpus: spec.nanoCpus ?? DEFAULT_LIMITS.nanoCpus,
    PidsLimit: spec.pidsLimit ?? DEFAULT_LIMITS.pidsLimit,
  };
  if (spec.network !== undefined) host['NetworkMode'] = spec.network;
  if (spec.mountWork === true)
    host['Mounts'] = [{ Type: 'volume', Source: workVolume(spec.ownerId), Target: '/work' }];
  return host;
}

/** The Docker Engine API over HTTP, meant to be pointed at the socket proxy. */
export function createDockerRunner(opts: DockerRunnerOptions): Runner {
  const { baseUrl, secret, fetchFn = fetch } = opts;
  const headers = { 'content-type': 'application/json', [SECRET_HEADER]: secret };
  const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetchFn(`${baseUrl}${path}`, init);
    if (res.ok || res.status === 304) return res;
    const text = await res.text();
    throw new RunnerError(`Docker ${String(res.status)}: ${text.slice(0, 200)}`, res.status);
  };
  const act = async (method: string, path: string): Promise<void> => {
    await call(method, path);
  };
  const box = (id: string): string => `/containers/${encodeURIComponent(id)}`;
  return {
    async create(spec) {
      const res = await call('POST', '/containers/create', {
        Image: spec.image,
        ...(spec.cmd ? { Cmd: spec.cmd } : {}),
        User: spec.user ?? DEFAULT_LIMITS.user,
        Labels: { [OWNER_LABEL]: spec.ownerId },
        HostConfig: hostConfig(spec),
      });
      return Created.parse(await res.json()).Id;
    },
    start: (id) => act('POST', `${box(id)}/start`),
    pause: (id) => act('POST', `${box(id)}/pause`),
    unpause: (id) => act('POST', `${box(id)}/unpause`),
    stop: (id) => act('POST', `${box(id)}/stop`),
    remove: (id) => act('DELETE', `${box(id)}?force=1`),
    async listOwned(ownerId) {
      const filters = encodeURIComponent(JSON.stringify({ label: [`${OWNER_LABEL}=${ownerId}`] }));
      const res = await call('GET', `/containers/json?all=1&filters=${filters}`);
      return Listed.parse(await res.json()).map((c) => ({
        id: c.Id,
        running: c.State === 'running' || c.State === 'paused',
        paused: c.State === 'paused',
      }));
    },
  };
}
