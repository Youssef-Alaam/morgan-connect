import { describe, expect, it } from 'vitest';
import { createFakeRunner } from '../../test/helpers/fake-runner.js';
import { DEFAULT_LIMITS, RunnerError, createDockerRunner } from './runner.js';

interface Seen {
  method: string;
  url: string;
  body: unknown;
}
/** A Docker engine that records calls and answers from a script. */
function engine(answer: (url: string) => Response) {
  const seen: Seen[] = [];
  const fetchFn: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : '';
    expect(init?.headers).toMatchObject({ 'x-morgan-proxy-secret': 'k' });
    seen.push({
      method: init?.method ?? 'GET',
      url,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return Promise.resolve(answer(url));
  };
  return {
    seen,
    runner: createDockerRunner({ baseUrl: 'http://proxy:2375', secret: 'k', fetchFn }),
  };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('the Docker runner', () => {
  it("creates a labelled, read-only container with limits and the owner's volume", async () => {
    const { runner, seen } = engine(() => json({ Id: 'abc' }, 201));
    const id = await runner.create({
      ownerId: 'u1',
      image: 'img',
      cmd: ['sleep', '9'],
      memoryBytes: 1e8,
      nanoCpus: 5e8,
      pidsLimit: 16,
      user: '2000',
      mountWork: true,
    });
    expect(id).toBe('abc');
    expect(seen[0]?.body).toEqual({
      Image: 'img',
      Cmd: ['sleep', '9'],
      User: '2000',
      Labels: { 'morgan.owner': 'u1' },
      HostConfig: {
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
        Memory: 1e8,
        NanoCpus: 5e8,
        PidsLimit: 16,
        Mounts: [{ Type: 'volume', Source: 'morgan-work-u1', Target: '/work' }],
      },
    });
  });
  it('always sends limits, and escapes ids in the path', async () => {
    const { runner, seen } = engine(() => json({ Id: 'abc' }, 201));
    await runner.create({ ownerId: 'u1', image: 'img' });
    expect(seen[0]?.body).toMatchObject({
      User: DEFAULT_LIMITS.user,
      HostConfig: {
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
        Memory: DEFAULT_LIMITS.memoryBytes,
        PidsLimit: DEFAULT_LIMITS.pidsLimit,
      },
    });
    expect(seen[0]?.body).not.toHaveProperty('Env');
    await runner.start('a/../b');
    expect(seen[1]?.url).toBe('http://proxy:2375/containers/a%2F..%2Fb/start');
  });
  it('sends the plain lifecycle calls', async () => {
    const { runner, seen } = engine(() => new Response(null, { status: 204 }));
    await runner.start('c');
    await runner.pause('c');
    await runner.unpause('c');
    await runner.stop('c');
    await runner.remove('c');
    expect(seen.map((s) => `${s.method} ${s.url.replace('http://proxy:2375', '')}`)).toEqual([
      'POST /containers/c/start',
      'POST /containers/c/pause',
      'POST /containers/c/unpause',
      'POST /containers/c/stop',
      'DELETE /containers/c?force=1',
    ]);
  });
  it('asks for no network when the spec says so', async () => {
    const { runner, seen } = engine(() => json({ Id: 'abc' }, 201));
    await runner.create({ ownerId: 'u1', image: 'img', network: 'none' });
    expect(seen[0]?.body).toMatchObject({ HostConfig: { NetworkMode: 'none' } });
  });
  it('lists one person containers by label and reads their state', async () => {
    const { runner, seen } = engine(() =>
      json([
        { Id: 'a', State: 'running' },
        { Id: 'b', State: 'paused' },
        { Id: 'c', State: 'exited' },
      ]),
    );
    expect(await runner.listOwned('u1')).toEqual([
      { id: 'a', running: true, paused: false },
      { id: 'b', running: true, paused: true },
      { id: 'c', running: false, paused: false },
    ]);
    expect(decodeURIComponent(seen[0]?.url ?? '')).toContain('"morgan.owner=u1"');
  });
  it('turns a refusal into a RunnerError with the status', async () => {
    const { runner } = engine(() => json({ message: 'refused by the socket proxy' }, 403));
    const err = await runner.start('c').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunnerError);
    expect(err).toMatchObject({ status: 403 });
    expect((err as Error).message).toContain('refused by the socket proxy');
  });
});

describe('the fake runner', () => {
  it('follows Docker state rules and finds containers by person', async () => {
    const r = createFakeRunner();
    const a = await r.create({ ownerId: 'u1', image: 'i' });
    await r.create({ ownerId: 'u2', image: 'i' });
    await expect(r.pause(a)).rejects.toMatchObject({ status: 409 });
    await r.start(a);
    await r.pause(a);
    expect(await r.listOwned('u1')).toEqual([{ id: a, running: true, paused: true }]);
    await r.unpause(a);
    await r.stop(a);
    await r.remove(a);
    await expect(r.start(a)).rejects.toMatchObject({ status: 404 });
    expect(await r.listOwned('u1')).toEqual([]);
  });
});
