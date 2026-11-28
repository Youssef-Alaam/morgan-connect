import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createSocketProxy } from '../../src/ops/socket-proxy.js';

const run = promisify(execFile);

/** The text of one top-level service block in compose.yaml. */
function service(name: string): string {
  const text = readFileSync('compose.yaml', 'utf8').replaceAll('\r', '');
  const start = text.indexOf(`\n  ${name}:\n`);
  expect(start, `service ${name} exists`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}\S|\n\S/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

it('gives the Docker socket to the proxy only, never to the app or the database', () => {
  expect(service('docker-proxy')).toContain('/var/run/docker.sock');
  for (const name of ['app', 'db']) expect(service(name)).not.toContain('docker.sock');
});
it('points the app at the proxy and keeps the proxy off the host network', () => {
  expect(service('app')).toContain('DOCKER_HOST: http://docker-proxy:2375');
  expect(service('docker-proxy')).not.toMatch(/ports:|network_mode/);
});
it('keeps the proxy on an internal network that only the app shares', () => {
  const text = readFileSync('compose.yaml', 'utf8').replaceAll('\r', '');
  expect(text).toMatch(/\n {2}docker-api:\n {4}internal: true\n/);
  expect(service('docker-proxy')).toContain('networks: [docker-api]');
  expect(service('app')).toContain('networks: [default, docker-api]');
  expect(service('db')).not.toContain('docker-api');
  for (const name of ['app', 'docker-proxy'])
    expect(service(name)).toContain('DOCKER_PROXY_SECRET: ${DOCKER_PROXY_SECRET:?');
});

it('gives the proxy its own healthcheck, not the app image /health one', async () => {
  const block = service('docker-proxy');
  expect(block).toContain('healthcheck:');
  const script = /- "(fetch\(.*)"\n/.exec(block)?.[1];
  expect(script, 'a node one-liner').toBeDefined();
  expect(script).toContain('/_ping');
  expect(script).not.toContain('/health');

  // Run the very command compose runs, against a real proxy in front of a fake engine.
  const engine = createServer((req, res) => res.end(req.url === '/_ping' ? 'OK' : '')).listen(0);
  const secret = 'healthcheck-secret-'.padEnd(40, 'x');
  const proxy = createSocketProxy(
    { host: '127.0.0.1', port: (engine.address() as AddressInfo).port },
    secret,
  ).listen(0, '127.0.0.1');
  await Promise.all([once(engine, 'listening'), once(proxy, 'listening')]);
  const PROXY_PORT = String((proxy.address() as AddressInfo).port);
  const check = (key: string) =>
    run(process.execPath, ['-e', script ?? ''], {
      env: { PATH: process.env['PATH'] ?? '', PROXY_PORT, DOCKER_PROXY_SECRET: key },
    }).then(
      () => 0,
      (e: unknown) => (e as { code: number }).code,
    );
  try {
    expect(await check(secret)).toBe(0);
    expect(await check('wrong'.padEnd(40, 'y'))).toBe(1);
  } finally {
    engine.close();
    proxy.close();
  }
});
