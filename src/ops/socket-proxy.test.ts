import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_LABEL } from './socket-proxy-policy.js';
import { createSocketProxy } from './socket-proxy.js';

const labelled = { Labels: { [OWNER_LABEL]: 'user-1' }, Image: 'x' };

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
      seen.push(`${req.method ?? ''} ${url}`);
      const labels = url.includes('/mine/') ? { [OWNER_LABEL]: 'u' } : {};
      res.writeHead(url.includes('/gone/') ? 404 : 200, {
        'content-type': 'application/json',
      });
      res.end(JSON.stringify({ Id: 'new', Config: { Labels: labels } }));
    });
  const send = (port: number, method: string, path: string, body?: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const r = request({ port, host: '127.0.0.1', method, path }, (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, text });
        });
      });
      r.on('error', reject);
      r.end(body);
    });

  it('forwards what is allowed and refuses the rest with a 403', async () => {
    const up = await listen(engine());
    const port = await listen(createSocketProxy({ host: '127.0.0.1', port: up }));
    expect((await send(port, 'POST', '/containers/create', JSON.stringify(labelled))).status).toBe(
      200,
    );
    expect((await send(port, 'POST', '/containers/mine/start')).status).toBe(200);
    expect(seen).toContain('POST /containers/create');
    const refused = await send(port, 'POST', '/containers/create', JSON.stringify({ Image: 'x' }));
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('refused by the socket proxy');
    expect((await send(port, 'POST', '/containers/other/start')).status).toBe(403);
    expect((await send(port, 'POST', '/containers/gone/start')).status).toBe(403);
  });
  it('rejects bad JSON and oversize bodies, and says so when the engine is down', async () => {
    const up = await listen(engine());
    const port = await listen(createSocketProxy({ host: '127.0.0.1', port: up }));
    expect((await send(port, 'POST', '/containers/create', '{')).status).toBe(400);
    expect((await send(port, 'POST', '/containers/create', 'x'.repeat(1_100_000))).status).toBe(
      413,
    );
    const dead = await listen(createSocketProxy({ host: '127.0.0.1', port: 1 }));
    expect((await send(dead, 'GET', '/_ping')).status).toBe(502);
  });
});
