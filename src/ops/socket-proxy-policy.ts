import type { ZodType } from 'zod';
import {
  CreateBody,
  ExecBody,
  ExecStartBody,
  ListFilters,
  OWNER_LABEL,
} from './socket-proxy-schemas.js';

export { OWNER_LABEL };

/** Allowed calls carry the only path and body the proxy may forward: rebuilt, never the raw ones. */
export type Verdict =
  { allow: true; path: string; body?: string } | { allow: false; reason: string };
export interface ProxyRequest {
  method: string;
  /** Path and query, as sent by the client. */
  url: string;
  body?: unknown;
}
/** The labels of a container, or `undefined` when it does not exist. */
export type LabelLookup = (id: string) => Promise<Record<string, string> | undefined>;

interface Route {
  method: string;
  re: RegExp;
  /** Allowed query keys and the values each may take. */
  query?: Record<string, RegExp>;
  body?: ZodType;
  /** The path names a container that must carry the owner label. */
  labelled?: boolean;
}

const ID = '([A-Za-z0-9][A-Za-z0-9_.-]*)';
const FLAG = /^(0|1|true|false)$/;
const C = (rest: string): RegExp => new RegExp(`^/containers/${ID}${rest}$`);
const route = (method: string, re: RegExp, extra: Omit<Route, 'method' | 're'> = {}): Route => ({
  method,
  re,
  ...extra,
});
const ROUTES: Route[] = [
  route('GET', /^\/_ping$/),
  route('POST', /^\/containers\/create$/, {
    query: { name: /^[A-Za-z0-9][\w.-]*$/ },
    body: CreateBody,
  }),
  route('GET', /^\/containers\/json$/, { query: { all: FLAG, filters: /^\{.*\}$/ } }),
  route('POST', C('/(start|pause|unpause)'), { labelled: true }),
  route('POST', C('/stop'), { query: { t: /^\d{1,2}$/ }, labelled: true }),
  route('DELETE', C(''), { query: { force: FLAG }, labelled: true }),
  route('GET', C('/json'), { labelled: true }),
  route('POST', C('/exec'), { body: ExecBody, labelled: true }),
  route('POST', /^\/exec\/[A-Za-z0-9]+\/start$/, { body: ExecStartBody }),
];

const no = (reason: string): Verdict => ({ allow: false, reason });

/** The path without the API version, or `undefined` when the raw URL is not already canonical. */
function canonicalPath(url: URL, raw: string): string | undefined {
  if (`${url.pathname}${url.search}` !== raw || url.pathname.includes('%')) return undefined;
  return url.pathname.replace(/^\/v\d+\.\d+(?=\/)/, '');
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The rebuilt list filters: exactly one owner label, required on every list. */
function rebuildFilters(out: URLSearchParams, path: string): Verdict | undefined {
  if (path !== '/containers/json') return undefined;
  const parsed = ListFilters.safeParse(parseJson(out.get('filters') ?? ''));
  if (!parsed.success) return no(`list needs exactly one ${OWNER_LABEL} label filter`);
  out.set('filters', JSON.stringify(parsed.data));
  return undefined;
}

/** The rebuilt query, or why it is refused: unknown keys, repeats and odd values all are. */
function rebuildQuery(url: URL, path: string, allowed: Record<string, RegExp>): string | Verdict {
  const out = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    const re = allowed[key];
    if (re === undefined || out.has(key) || !re.test(value))
      return no(`query ${key} is not allowed`);
    out.set(key, value);
  }
  return rebuildFilters(out, path) ?? (out.size > 0 ? `?${out.toString()}` : '');
}

/** The rebuilt JSON body, or why it is refused. Routes without a schema take no body. */
function rebuildBody(route: Route, body: unknown): { body?: string } | Verdict {
  if (route.body === undefined) return body === undefined ? {} : no('this call takes no body');
  const parsed = route.body.safeParse(body);
  if (!parsed.success) return no(`the body is refused: ${parsed.error.issues[0]?.message ?? ''}`);
  return { body: JSON.stringify(parsed.data) };
}

const isVerdict = (v: unknown): v is Verdict => typeof v === 'object' && v !== null && 'allow' in v;

async function ownerOk(id: string, labelsOf: LabelLookup): Promise<boolean> {
  const owner = (await labelsOf(id))?.[OWNER_LABEL];
  return owner !== undefined && owner !== '';
}

/** Decides one Docker API request. Pure apart from the label lookup. */
export async function decide(req: ProxyRequest, labelsOf: LabelLookup): Promise<Verdict> {
  const url = new URL(req.url, 'http://proxy');
  const path = canonicalPath(url, req.url);
  if (path === undefined) return no('the path is not in canonical form');
  const found = ROUTES.find((r) => r.method === req.method && r.re.test(path));
  if (found === undefined) return no(`${req.method} ${path} is not allowed`);
  const query = rebuildQuery(url, path, found.query ?? {});
  if (isVerdict(query)) return query;
  const body = rebuildBody(found, req.body);
  if (isVerdict(body)) return body;
  const id = found.re.exec(path)?.[1] ?? '';
  if (found.labelled === true && !(await ownerOk(id, labelsOf)))
    return no(`the container has no ${OWNER_LABEL} label`);
  return { allow: true, path: `${path}${query}`, ...body };
}
