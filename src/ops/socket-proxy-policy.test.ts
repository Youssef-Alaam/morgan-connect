import { describe, expect, it } from 'vitest';
import { OWNER_LABEL, decide, type LabelLookup } from './socket-proxy-policy.js';

const host = {
  ReadonlyRootfs: true,
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges:true'],
  Memory: 1e8,
  NanoCpus: 1e9,
  PidsLimit: 64,
};
const create = (extra: Record<string, unknown> = {}, hostExtra: Record<string, unknown> = {}) => ({
  Image: 'x',
  User: '1000:1000',
  Labels: { [OWNER_LABEL]: 'user-1' },
  ...extra,
  HostConfig: { ...host, ...hostExtra },
});
const known: LabelLookup = (id) =>
  Promise.resolve(id === 'mine' ? { [OWNER_LABEL]: 'user-1' } : id === 'db' ? {} : undefined);
const verdict = (method: string, url: string, body?: unknown) =>
  decide({ method, url, body }, known);
const ask = async (method: string, url: string, body?: unknown) =>
  (await verdict(method, url, body)).allow;
const filter = (label: unknown) => encodeURIComponent(JSON.stringify({ label }));

describe('decide', () => {
  it('allows the lifecycle of a labelled container, with or without a version prefix', async () => {
    expect(await ask('GET', '/_ping')).toBe(true);
    expect(await ask('POST', '/v1.45/containers/create?name=sb', create())).toBe(true);
    for (const a of ['start', 'stop?t=1', 'pause', 'unpause'])
      expect(await ask('POST', `/containers/mine/${a}`)).toBe(true);
    expect(await ask('DELETE', '/containers/mine?force=1')).toBe(true);
    expect(await ask('GET', '/containers/mine/json')).toBe(true);
    expect(await ask('POST', '/containers/mine/exec', { Cmd: ['ls'], User: '1000' })).toBe(true);
    expect(await ask('POST', '/exec/abc123/start', { Detach: true })).toBe(true);
  });
  it('forwards a rebuilt path and body, never the raw ones', async () => {
    const raw = { ...create(), Image: 'b' };
    expect(await verdict('POST', '/v1.45/containers/create?name=sb', raw)).toEqual({
      allow: true,
      path: '/containers/create?name=sb',
      body: JSON.stringify(create({ Image: 'b' })),
    });
  });
  it('refuses keys that differ from the canonical ones only by case', async () => {
    expect(await ask('POST', '/containers/create', { ...create(), image: 'y' })).toBe(false);
    expect(await ask('POST', '/containers/create', { ...create(), hostconfig: {} })).toBe(false);
    expect(await ask('POST', '/containers/create', create({}, { privileged: true }))).toBe(false);
    expect(await ask('POST', '/containers/mine/exec', { Cmd: ['ls'], privileged: true })).toBe(
      false,
    );
  });
  it('lists only by exactly one owner label', async () => {
    expect(await ask('GET', '/containers/json?all=1')).toBe(false);
    expect(await ask('GET', `/containers/json?filters=${filter([`${OWNER_LABEL}=user-1`])}`)).toBe(
      true,
    );
    for (const f of [
      filter([`x${OWNER_LABEL}=user-1`]),
      filter([`${OWNER_LABEL}=user-1`, 'a=b']),
      encodeURIComponent(JSON.stringify({ label: [`${OWNER_LABEL}=u`], status: ['running'] })),
      '%7Bnot-json%7D',
    ])
      expect(await ask('GET', `/containers/json?filters=${f}`)).toBe(false);
    const twice = `filters=${filter([`${OWNER_LABEL}=u`])}`;
    expect(await ask('GET', `/containers/json?${twice}&${twice}`)).toBe(false);
  });
  it.each([
    ['privileged', {}, { Privileged: true }],
    ['CapAdd', {}, { CapAdd: ['SYS_ADMIN'] }],
    ['a bind', {}, { Binds: ['/:/host'] }],
    ['host network', {}, { NetworkMode: 'host' }],
    ['a shared network', {}, { NetworkMode: 'container:db' }],
    ['another network', {}, { NetworkMode: 'morgan_internal' }],
    ['host pid', {}, { PidMode: 'host' }],
    ['a device', {}, { Devices: [{ PathOnHost: '/dev/sda' }] }],
    ['unconfined', {}, { SecurityOpt: ['seccomp=unconfined'] }],
    ['a cgroup parent', {}, { CgroupParent: '/' }],
    ['sysctls', {}, { Sysctls: { 'kernel.x': '1' } }],
    ['a runtime', {}, { Runtime: 'runc' }],
    ['masked paths', {}, { MaskedPaths: [] }],
    ['readonly paths', {}, { ReadonlyPaths: [] }],
    ['oom score', {}, { OomScoreAdj: -1000 }],
    ['ulimits', {}, { Ulimits: [] }],
    ['userns', {}, { UsernsMode: 'host' }],
    ['no memory limit', {}, { Memory: 0 }],
    ['no pids limit', {}, { PidsLimit: -1 }],
    ['no cpu limit', {}, { NanoCpus: undefined }],
    ['a bind mount', {}, { Mounts: [{ Type: 'bind', Source: '/', Target: '/h' }] }],
    ['an npipe mount', {}, { Mounts: [{ Type: 'npipe', Source: 'x', Target: '/h' }] }],
    ['a tmpfs mount', {}, { Mounts: [{ Type: 'tmpfs', Target: '/h' }] }],
    ['another volume', {}, { Mounts: [{ Type: 'volume', Source: 'pgdata', Target: '/h' }] }],
    [
      'volume options',
      {},
      {
        Mounts: [
          {
            Type: 'volume',
            Source: 'morgan-work-user-1',
            Target: '/h',
            VolumeOptions: { DriverConfig: { Name: 'local' } },
          },
        ],
      },
    ],
    ['a volume driver', {}, { VolumeDriver: 'x' }],
    ['NetworkingConfig', { NetworkingConfig: { EndpointsConfig: {} } }, {}],
    ['Links', {}, { Links: ['db:db'] }],
    ['an Entrypoint', { Entrypoint: ['sh'] }, {}],
    ['a root User', { User: '0' }, {}],
    ['a padded root User', { User: '00:0' }, {}],
    ['a named User', { User: 'app' }, {}],
    ['no User', { User: undefined }, {}],
    ['the sandbox network', {}, { NetworkMode: 'morgan-sandbox' }],
    ['a writable root', {}, { ReadonlyRootfs: false }],
    ['capabilities kept', {}, { CapDrop: undefined }],
    ['only some capabilities dropped', {}, { CapDrop: ['NET_RAW'] }],
    ['a capability added', {}, { CapAdd: ['SYS_ADMIN'] }],
    ['no no-new-privileges', {}, { SecurityOpt: undefined }],
    [
      'an extra security option',
      {},
      { SecurityOpt: ['no-new-privileges:true', 'seccomp=unconfined'] },
    ],
    [
      'a mount outside /work',
      {},
      { Mounts: [{ Type: 'volume', Source: 'morgan-work-user-1', Target: '/etc' }] },
    ],
    ['a second label', { Labels: { [OWNER_LABEL]: 'user-1', a: 'b' } }, {}],
    ['an odd owner', { Labels: { [OWNER_LABEL]: '../x' } }, {}],
    ['no HostConfig', { HostConfig: undefined }, {}],
  ])('refuses create with %s', async (_n, extra, hostExtra) => {
    const body = { ...create({}, hostExtra), ...extra };
    expect(await ask('POST', '/containers/create', body)).toBe(false);
  });
  it("allows only the owner's work volume", async () => {
    const mounts = [{ Type: 'volume', Source: 'morgan-work-user-1', Target: '/work' }];
    expect(await ask('POST', '/containers/create', create({}, { Mounts: mounts }))).toBe(true);
    const net = create({}, { NetworkMode: 'none' });
    expect(await ask('POST', '/containers/create', net)).toBe(true);
  });
  it('refuses paths that are not canonical, bad queries and stray bodies', async () => {
    for (const u of [
      '/containers/mine/../db/stop',
      '/containers/mine/./start',
      '/containers/mine%2Fstart',
      '/containers/mine/start#x',
      '//evil/_ping',
      '/containers/mine/start?',
      '/containers/mine/start?x=1',
      '/containers/mine/stop?t=1&t=2',
      '/containers/mine/stop?t=100',
      '/containers/create?name=../x',
    ])
      expect(await ask('POST', u, u.includes('create') ? create() : undefined)).toBe(false);
    expect(await ask('POST', '/containers/mine/start', { HostConfig: {} })).toBe(false);
  });
  it('refuses to touch unlabelled or unknown containers, even to exec', async () => {
    expect(await ask('POST', '/containers/db/stop')).toBe(false);
    expect(await ask('DELETE', '/containers/db')).toBe(false);
    expect(await ask('POST', '/containers/db/exec', { Cmd: ['sh'] })).toBe(false);
    expect(await ask('POST', '/containers/ghost/start')).toBe(false);
  });
  it('refuses privileged, root and attached exec, and everything not listed', async () => {
    for (const body of [
      { Cmd: ['sh'], Privileged: true },
      { Cmd: ['sh'], User: 'root' },
      { Cmd: ['sh'], User: '0:0' },
      { Cmd: ['sh'], User: '00' },
      { Cmd: ['sh'], User: 'app' },
      { Cmd: [] },
    ])
      expect(await ask('POST', '/containers/mine/exec', body)).toBe(false);
    expect(await ask('POST', '/exec/abc/start', { Detach: false })).toBe(false);
    expect(await ask('POST', '/exec/abc/start', {})).toBe(false);
    for (const [m, u] of [
      ['POST', '/containers/mine/kill'],
      ['POST', '/containers/mine/attach'],
      ['POST', '/containers/mine/json'],
      ['GET', '/containers/mine/stop'],
      ['POST', '/images/create'],
      ['GET', '/volumes'],
      ['POST', '/build'],
    ] as const)
      expect(await ask(m, u)).toBe(false);
  });
});
