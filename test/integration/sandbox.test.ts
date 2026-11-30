import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createSocketProxy } from '../../src/ops/socket-proxy.js';
import { createDockerRunner, createSandboxes } from '../../src/tools/index.js';

const socketPath =
  process.env['DOCKER_SOCKET'] ??
  (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock');
const hasDocker = process.platform === 'win32' || existsSync(socketPath);
const run = promisify(execFile);
const SECRET = 'integration-secret-'.padEnd(40, 'x');

describe.skipIf(!hasDocker)('the sandbox image through the runner', () => {
  it('starts read-only with no network and no secrets, writes only in /work, pauses', async () => {
    await run('docker', ['build', '-q', '-t', 'morgan-sandbox:test', 'docker/sandbox']);
    const server = createSocketProxy({ socketPath }, SECRET);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const owner = `sbx-${String(Date.now())}`;
    const clock = { t: 0 };
    const boxes = createSandboxes({
      runner: createDockerRunner({ baseUrl, secret: SECRET }),
      image: 'morgan-sandbox:test',
      granted: () => Promise.resolve(true),
      idleMs: 1000,
      now: () => clock.t,
    });
    const sh = (id: string, cmd: string) => run('docker', ['exec', id, 'sh', '-c', cmd]);
    try {
      const id = await boxes.ensure(owner);
      expect((await sh(id, 'id -u')).stdout.trim()).toBe('1000');
      await sh(id, 'echo ok > /work/a.txt');
      await expect(sh(id, 'echo no > /etc/x')).rejects.toThrow();
      expect((await sh(id, 'ls /sys/class/net')).stdout.trim()).toBe('lo');
      const info = await run('docker', ['inspect', '-f', '{{json .Config.Env}}', id]);
      expect(info.stdout).not.toMatch(/DATABASE|SECRET|KEY|TOKEN/i);
      const hc = await run('docker', ['inspect', '-f', '{{json .HostConfig}}', id]);
      expect(JSON.parse(hc.stdout)).toMatchObject({
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
      });
      const mounts = await run('docker', ['inspect', '-f', '{{json .Mounts}}', id]);
      expect(JSON.parse(mounts.stdout)).toEqual([
        expect.objectContaining({
          Type: 'volume',
          Name: `morgan-work-${owner}`,
          Destination: '/work',
        }),
      ]);
      expect((await sh(id, 'grep CapEff /proc/self/status')).stdout).toMatch(/0{16}/);
      clock.t = 1000;
      expect(await boxes.pauseIdle()).toEqual([id]);
      expect(await boxes.ensure(owner)).toBe(id);
      expect((await sh(id, 'cat /work/a.txt')).stdout.trim()).toBe('ok');
    } finally {
      await boxes.remove(owner);
      await run('docker', ['volume', 'rm', '-f', `morgan-work-${owner}`]);
      server.close();
    }
  }, 120_000);
});
