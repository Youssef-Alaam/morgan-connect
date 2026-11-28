import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_LABEL } from '../../src/ops/socket-proxy-policy.js';
import { createSocketProxy } from '../../src/ops/socket-proxy.js';

const socketPath =
  process.env['DOCKER_SOCKET'] ??
  (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock');
const hasDocker = process.platform === 'win32' || existsSync(socketPath);

// The image the other integration tests already pull; the container only sleeps.
const IMAGE = 'postgres:17-alpine';
const run = promisify(execFile);
const owner = `u-${String(Date.now())}`;
const body = (extra: Record<string, unknown> = {}) => ({
  Image: IMAGE,
  Entrypoint: ['sleep', '60'],
  Labels: { [OWNER_LABEL]: owner },
  ...extra,
});

describe.skipIf(!hasDocker)(
  'Docker through the socket proxy (skipped when no Docker socket)',
  () => {
    let server: Server;
    let base: string;
    const created: string[] = [];
    const api = (method: string, path: string, json?: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      });

    beforeAll(async () => {
      server = createSocketProxy({ socketPath });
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
      for (const extra of [
        { HostConfig: { Privileged: true } },
        { HostConfig: { CapAdd: ['SYS_ADMIN'] } },
        { HostConfig: { Binds: ['/:/host'] } },
        { HostConfig: { NetworkMode: 'host' } },
        { Labels: {} },
      ])
        expect((await api('POST', '/containers/create', body(extra))).status).toBe(403);
      expect((await api('GET', '/containers/json?all=1')).status).toBe(403);
      const filters = encodeURIComponent(JSON.stringify({ label: [`${OWNER_LABEL}=${owner}`] }));
      expect((await api('GET', `/containers/json?filters=${filters}`)).status).toBe(200);
    });
    it('allows exec into a running labelled container, and refuses an unlabelled one', async () => {
      const res = await api('POST', '/containers/create', body());
      const { Id } = (await res.json()) as { Id: string };
      created.push(Id);
      await api('POST', `/containers/${Id}/start`);
      expect((await api('POST', `/containers/${Id}/exec`, { Cmd: ['ls'] })).status).toBe(201);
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
