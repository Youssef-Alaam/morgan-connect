import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_LABEL } from '../../src/ops/socket-proxy-policy.js';
import { SECRET_HEADER, createSocketProxy } from '../../src/ops/socket-proxy.js';
import { createDockerRunner } from '../../src/tools/index.js';

const socketPath =
  process.env['DOCKER_SOCKET'] ??
  (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock');
const hasDocker = process.platform === 'win32' || existsSync(socketPath);

// The image the other integration tests already pull; the container only sleeps.
const IMAGE = 'postgres:17-alpine';
const run = promisify(execFile);
const SECRET = 'integration-secret-'.padEnd(40, 'x');
const owner = `u-${String(Date.now())}`;
const limits = {
  ReadonlyRootfs: true,
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges:true'],
  Memory: 64e6,
  NanoCpus: 5e8,
  PidsLimit: 32,
};
const body = (extra: Record<string, unknown> = {}, host: Record<string, unknown> = {}) => ({
  Image: IMAGE,
  Cmd: ['sleep', '60'],
  User: '1000:1000',
  Labels: { [OWNER_LABEL]: owner },
  HostConfig: { ...limits, ...host },
  ...extra,
});
const vol = (m: Record<string, unknown>) => ({ Mounts: [{ Target: '/work', ...m }] });

describe.skipIf(!hasDocker)(
  'Docker through the socket proxy (skipped when no Docker socket)',
  () => {
    let server: Server;
    let base: string;
    const created: string[] = [];
    const api = (method: string, path: string, json?: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', [SECRET_HEADER]: SECRET },
        ...(json === undefined
          ? {}
          : { body: typeof json === 'string' ? json : JSON.stringify(json) }),
      });

    beforeAll(async () => {
      server = createSocketProxy({ socketPath }, SECRET);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    });
    afterAll(async () => {
      for (const id of created) await api('DELETE', `/containers/${id}?force=1`);
      server.close();
    });

    it('creates, starts, pauses, unpauses, stops and removes a labelled container', async () => {
      const res = await api('POST', '/containers/create', body());
      expect(res.status).toBe(201);
      const { Id } = (await res.json()) as { Id: string };
      created.push(Id);
      for (const step of ['start', 'pause', 'unpause', 'stop?t=1'])
        expect((await api('POST', `/containers/${Id}/${step}`)).status).toBeLessThan(300);
      expect((await api('DELETE', `/containers/${Id}`)).status).toBe(204);
    });
    it('refuses the dangerous creates, and lists only by the owner label', async () => {
      for (const [extra, host] of [
        [{}, { Privileged: true }],
        [{}, vol({ Type: 'bind', Source: '/' })],
        [{}, vol({ Type: 'volume', Source: 'pgdata' })],
        [{}, { NetworkMode: 'host' }],
        [{ NetworkingConfig: { EndpointsConfig: { db: {} } } }, {}],
        [{ Labels: {} }, {}],
      ])
        expect((await api('POST', '/containers/create', body(extra, host))).status).toBe(403);
      const dup = JSON.stringify(body()).replace(
        '"HostConfig":{',
        '"hostconfig":{"Privileged":true},"HostConfig":{',
      );
      expect((await api('POST', '/containers/create', dup)).status).toBe(403);
      expect((await fetch(`${base}/_ping`)).status).toBe(401);
      expect((await api('GET', '/containers/json?all=1')).status).toBe(403);
      const filters = encodeURIComponent(JSON.stringify({ label: [`${OWNER_LABEL}=${owner}`] }));
      expect((await api('GET', `/containers/json?filters=${filters}`)).status).toBe(200);
    });
    it('allows exec into a running labelled container, and refuses an unlabelled one', async () => {
      const res = await api('POST', '/containers/create', body());
      const { Id } = (await res.json()) as { Id: string };
      created.push(Id);
      await api('POST', `/containers/${Id}/start`);
      const ex = await api('POST', `/containers/${Id}/exec`, { Cmd: ['ls'], User: '1000' });
      expect(ex.status).toBe(201);
      const exec = ((await ex.json()) as { Id: string }).Id;
      expect((await api('POST', `/exec/${exec}/start`, { Detach: false })).status).toBe(403);
      expect((await api('POST', `/exec/${exec}/start`, { Detach: true })).status).toBe(200);
      const root = { Cmd: ['ls'], User: '0' };
      expect((await api('POST', `/containers/${Id}/exec`, root)).status).toBe(403);
      const { stdout } = await run('docker', ['create', '--entrypoint', 'sleep', IMAGE, '60']);
      const plain = stdout.trim();
      try {
        expect((await api('POST', `/containers/${plain}/exec`, { Cmd: ['ls'] })).status).toBe(403);
        expect((await api('POST', `/containers/${plain}/start`)).status).toBe(403);
      } finally {
        await run('docker', ['rm', '-f', plain]);
      }
    });
  },
);

describe.skipIf(!hasDocker)('the runner through the socket proxy', () => {
  it('runs a person container end to end and cannot touch an unlabelled one', async () => {
    const server = createSocketProxy({ socketPath }, SECRET);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const runner = createDockerRunner({ baseUrl, secret: SECRET });
    const mine = `runner-${String(Date.now())}`;
    const { stdout } = await run('docker', ['create', IMAGE, 'sleep', '60']);
    const plain = stdout.trim();
    try {
      const id = await runner.create({
        ownerId: mine,
        image: IMAGE,
        cmd: ['sleep', '60'],
        mountWork: true,
      });
      await runner.start(id);
      await runner.pause(id);
      expect(await runner.listOwned(mine)).toEqual([{ id, running: true, paused: true }]);
      await runner.unpause(id);
      await runner.stop(id);
      await runner.remove(id);
      expect(await runner.listOwned(mine)).toEqual([]);
      const refused = runner.start(plain);
      await expect(refused).rejects.toMatchObject({ status: 403 });
      await expect(refused).rejects.toThrow(`no ${OWNER_LABEL} label`);
    } finally {
      await run('docker', ['rm', '-f', plain]);
      await run('docker', ['volume', 'rm', '-f', `morgan-work-${mine}`]);
      server.close();
    }
  });
});
