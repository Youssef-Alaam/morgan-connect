import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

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
