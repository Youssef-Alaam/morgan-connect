import { describe, expect, it } from 'vitest';
import { OWNER_LABEL, decide, type LabelLookup } from './socket-proxy-policy.js';

const labelled = { Labels: { [OWNER_LABEL]: 'user-1' }, Image: 'x' };
const known: LabelLookup = (id) =>
  Promise.resolve(id === 'mine' ? { [OWNER_LABEL]: 'user-1' } : id === 'db' ? {} : undefined);
const ask = async (method: string, url: string, body?: unknown) =>
  (await decide({ method, url, body }, known)).allow;

describe('decide', () => {
  it('allows the lifecycle of a labelled container, with or without a version prefix', async () => {
    expect(await ask('GET', '/_ping')).toBe(true);
    expect(await ask('POST', '/v1.45/containers/create?name=sb', labelled)).toBe(true);
    for (const a of ['start', 'stop', 'pause', 'unpause'])
      expect(await ask('POST', `/containers/mine/${a}`)).toBe(true);
    expect(await ask('DELETE', '/containers/mine?force=1')).toBe(true);
    expect(await ask('GET', '/containers/mine/json')).toBe(true);
    expect(await ask('POST', '/containers/mine/exec', { Cmd: ['ls'] })).toBe(true);
    expect(await ask('POST', '/exec/abc123/start', { Detach: true })).toBe(true);
  });
  it('refuses to list every container, but lists by the owner label', async () => {
    expect(await ask('GET', '/containers/json?all=1')).toBe(false);
    const filters = encodeURIComponent(JSON.stringify({ label: [`${OWNER_LABEL}=user-1`] }));
    expect(await ask('GET', `/containers/json?filters=${filters}`)).toBe(true);
  });
  it.each([
    ['privileged', { HostConfig: { Privileged: true } }],
    ['CapAdd', { HostConfig: { CapAdd: ['SYS_ADMIN'] } }],
    ['a bind', { HostConfig: { Binds: ['/:/host'] } }],
    ['a bind mount', { HostConfig: { Mounts: [{ Type: 'bind', Source: '/', Target: '/h' }] } }],
    ['a malformed mount', { HostConfig: { Mounts: ['x'] } }],
    ['host network', { HostConfig: { NetworkMode: 'host' } }],
    ['a shared network', { HostConfig: { NetworkMode: 'container:db' } }],
    ['host pid', { HostConfig: { PidMode: 'host' } }],
    ['a device', { HostConfig: { Devices: [{ PathOnHost: '/dev/sda' }] } }],
    ['unconfined', { HostConfig: { SecurityOpt: ['seccomp=unconfined'] } }],
    ['a bad HostConfig', { HostConfig: 'x' }],
  ])('refuses create with %s', async (_n, extra) => {
    expect(await ask('POST', '/containers/create', { ...labelled, ...extra })).toBe(false);
  });
  it('allows a volume mount and no host config', async () => {
    const mounts = [{ Type: 'volume', Source: 'work', Target: '/work' }];
    expect(
      await ask('POST', '/containers/create', { ...labelled, HostConfig: { Mounts: mounts } }),
    ).toBe(true);
  });
  it('refuses create without the label, with an empty one, or without a JSON object', async () => {
    expect(await ask('POST', '/containers/create', { Image: 'x' })).toBe(false);
    expect(await ask('POST', '/containers/create', { Labels: { [OWNER_LABEL]: '' } })).toBe(false);
    expect(await ask('POST', '/containers/create', [])).toBe(false);
  });
  it('refuses to touch unlabelled or unknown containers, even to exec', async () => {
    expect(await ask('POST', '/containers/db/stop')).toBe(false);
    expect(await ask('DELETE', '/containers/db')).toBe(false);
    expect(await ask('POST', '/containers/db/exec', { Cmd: ['sh'] })).toBe(false);
    expect(await ask('POST', '/containers/ghost/start')).toBe(false);
  });
  it('refuses privileged exec and everything not listed', async () => {
    expect(await ask('POST', '/containers/mine/exec', { Privileged: true })).toBe(false);
    for (const [m, u] of [
      ['POST', '/containers/mine/kill'],
      ['POST', '/containers/mine/json'],
      ['GET', '/containers/mine/stop'],
      ['POST', '/images/create'],
      ['GET', '/volumes'],
      ['POST', '/build'],
      ['GET', '/containers/../info'],
    ] as const)
      expect(await ask(m, u)).toBe(false);
  });
});
