import { timingSafeEqual } from 'node:crypto';
import { request, createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, Server } from 'node:http';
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
  headers: IncomingHttpHeaders;
  data: Buffer;
}

/** The header the app sends with the shared secret; the proxy refuses calls without it. */
export const SECRET_HEADER = 'x-morgan-proxy-secret';
const HOP_BY_HOP = /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade)$/;
const UPSTREAM_TIMEOUT_MS = 120_000;

/** The engine's headers minus hop-by-hop ones; the body is sent whole with its own length. */
function endToEnd(headers: IncomingHttpHeaders, length: number): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = { ...headers, 'content-length': String(length) };
  for (const h of Object.keys(out)) if (HOP_BY_HOP.test(h)) Reflect.deleteProperty(out, h);
  return out;
}

const secretFits = (sent: string | string[] | undefined, secret: Buffer): boolean =>
  typeof sent === 'string' &&
  Buffer.byteLength(sent) === secret.length &&
  timingSafeEqual(Buffer.from(sent), secret);

/** Sends one request to the real Docker engine and collects the answer. */
function call(up: Upstream, method: string, path: string, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers =
      body !== undefined
        ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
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
    r.setTimeout(UPSTREAM_TIMEOUT_MS, () => r.destroy(new Error('the engine timed out')));
    r.on('error', reject);
    r.end(body);
  });
}

/**
 * A restricted front for the Docker socket: only requests `decide` allows reach the engine, and
 * only in the rebuilt form `decide` returns. Callers must send the shared secret.
 */
export function createSocketProxy(upstream: Upstream, secret: string): Server {
  if (secret.length < 32) throw new Error('the proxy secret must be at least 32 characters');
  const key = Buffer.from(secret);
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
    if (!secretFits(req.headers[SECRET_HEADER], key)) {
      req.resume();
      reply(401, 'the proxy secret is missing or wrong');
      return;
    }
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
      const out = await call(upstream, method, verdict.path, verdict.body);
      res.writeHead(out.status, endToEnd(out.headers, out.data.length));
      res.end(out.data);
    })().catch(() => {
      reply(502, 'the Docker engine did not answer');
    });
  });
}
