import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_LABEL } from './socket-proxy-policy.js';
import { SECRET_HEADER, createSocketProxy } from './socket-proxy.js';

const SECRET = 's'.repeat(32);
const host = {
  ReadonlyRootfs: true,
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges:true'],
  Memory: 1e8,
  NanoCpus: 1e9,
  PidsLimit: 64,
};
const labelled = {
  Image: 'x',
  User: '1000',
  Labels: { [OWNER_LABEL]: 'user-1' },
  HostConfig: host,
};

describe('the proxy server', () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });
  const listen = async (s: Server): Promise<number> => {
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return (s.address() as AddressInfo).port;
  };
  const seen: string[] = [];
  const engine = () =>
    createServer((req, res) => {
      const url = req.url ?? '';
      let got = '';
      req.on('data', (c: Buffer) => (got += c.toString()));
      req.on('end', () => seen.push(`${req.method ?? ''} ${url} ${got}`.trim()));
      const labels = url.includes('/mine/') ? { [OWNER_LABEL]: 'u' } : {};
      res.writeHead(url.includes('/gone/') ? 404 : 200, {
        'content-type': 'application/json',
        'proxy-authenticate': 'Basic',
        upgrade: 'h2c',
      });
      res.end(JSON.stringify({ Id: 'new', Config: { Labels: labels } }));
    });
  const sendAs = (secret: string) => (port: number, method: string, path: string, body?: string) =>
    new Promise<{ status: number; text: string; headers: object }>((resolve, reject) => {
      const headers = { [SECRET_HEADER]: secret };
      const r = request({ port, host: '127.0.0.1', method, path, headers }, (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, text, headers: res.headers });
        });
      });
      r.on('error', reject);
      r.end(body);
    });
  const send = sendAs(SECRET);

  it('forwards what is allowed and refuses the rest with a 403', async () => {
    const up = await listen(engine());
    const port = await listen(createSocketProxy({ host: '127.0.0.1', port: up }, SECRET));
    expect((await send(port, 'POST', '/containers/create', JSON.stringify(labelled))).status).toBe(
      200,
    );
    expect((await send(port, 'POST', '/containers/mine/start')).status).toBe(200);
    expect(seen).toContain(`POST /containers/create ${JSON.stringify(labelled)}`);
    const refused = await send(port, 'POST', '/containers/create', JSON.stringify({ Image: 'x' }));
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('refused by the socket proxy');
    expect((await send(port, 'POST', '/containers/other/start')).status).toBe(403);
    expect((await send(port, 'POST', '/containers/gone/start')).status).toBe(403);
  });
  it('rejects bad JSON and oversize bodies, and says so when the engine is down', async () => {
    const up = await listen(engine());
    const port = await listen(createSocketProxy({ host: '127.0.0.1', port: up }, SECRET));
    expect((await send(port, 'POST', '/containers/create', '{')).status).toBe(400);
    expect((await send(port, 'POST', '/containers/create', 'x'.repeat(1_100_000))).status).toBe(
      413,
    );
    const dead = await listen(createSocketProxy({ host: '127.0.0.1', port: 1 }, SECRET));
    expect((await send(dead, 'GET', '/_ping')).status).toBe(502);
  });
  it('forwards only the rebuilt body and path, never the raw duplicate keys', async () => {
    const up = await listen(engine());
    const port = await listen(createSocketProxy({ host: '127.0.0.1', port: up }, SECRET));
    const raw = JSON.stringify(labelled).replace('"Image":"x"', '"Image":"evil","Image":"x"');
    const ok = await send(port, 'POST', '/v1.45/containers/create', raw);
    expect(ok.status).toBe(200);
    expect(ok.headers).not.toHaveProperty('proxy-authenticate');
    expect(ok.headers).not.toHaveProperty('upgrade');
    expect(seen).toContain(`POST /containers/create ${JSON.stringify(labelled)}`);
    const sneaky = raw.replace('"HostConfig":{', '"HostConfig":{"privileged":true,');
    expect((await send(port, 'POST', '/containers/create', sneaky)).status).toBe(403);
  });
  it('refuses callers without the shared secret, and a short secret', async () => {
    const up = await listen(engine());
    const port = await listen(createSocketProxy({ host: '127.0.0.1', port: up }, SECRET));
    expect((await sendAs('wrong')(port, 'GET', '/_ping')).status).toBe(401);
    expect((await sendAs('t'.repeat(32))(port, 'GET', '/_ping')).status).toBe(401);
    expect(() => createSocketProxy({ host: '127.0.0.1', port: up }, 'short')).toThrow();
  });
});
