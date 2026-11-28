import { request, createServer, type IncomingMessage, type Server } from 'node:http';
import { z } from 'zod';
import { decide, type LabelLookup } from './socket-proxy-policy.js';

const InspectSchema = z.object({
  Config: z.object({ Labels: z.record(z.string(), z.string()).nullable() }).optional(),
});

export type Upstream = { socketPath: string } | { host: string; port: number };

const MAX_BODY = 1_000_000;
async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  data: Buffer;
}

/** Sends one request to the real Docker engine and collects the answer. */
function call(up: Upstream, method: string, path: string, body?: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers = body
      ? { 'content-type': 'application/json', 'content-length': body.length }
      : {};
    const r = request({ ...up, method, path, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 502,
          headers: res.headers,
          data: Buffer.concat(parts),
        });
      });
    });
    r.on('error', reject);
    r.end(body);
  });
}

/** A restricted front for the Docker socket: only requests `decide` allows reach the engine. */
export function createSocketProxy(upstream: Upstream): Server {
  const labelsOf: LabelLookup = async (id) => {
    const res = await call(upstream, 'GET', `/containers/${encodeURIComponent(id)}/json`);
    if (res.status !== 200) return undefined;
    const info = InspectSchema.parse(JSON.parse(res.data.toString()));
    return info.Config?.Labels ?? {};
  };
  return createServer((req, res) => {
    const reply = (status: number, message: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message }));
    };
    void (async () => {
      const raw = await readBody(req);
      if (raw === undefined) {
        reply(413, 'request body too large');
        return;
      }
      let body: unknown;
      if (raw.length > 0) {
        try {
          body = JSON.parse(raw.toString());
        } catch {
          reply(400, 'the body is not JSON');
          return;
        }
      }
      const method = req.method ?? 'GET';
      const url = req.url ?? '/';
      const verdict = await decide({ method, url, body }, labelsOf);
      if (!verdict.allow) {
        reply(403, `refused by the socket proxy: ${verdict.reason}`);
        return;
      }
      const out = await call(upstream, method, url, raw.length > 0 ? raw : undefined);
      res.writeHead(out.status, out.headers);
      res.end(out.data);
    })().catch(() => {
      reply(502, 'the Docker engine did not answer');
    });
  });
}
