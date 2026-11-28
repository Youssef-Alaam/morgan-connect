/** Every container Morgan starts carries this label; the proxy touches nothing without it. */
export const OWNER_LABEL = 'morgan.owner';

export type Verdict = { allow: true } | { allow: false; reason: string };
export interface ProxyRequest {
  method: string;
  /** Path and query, as sent by the client. */
  url: string;
  body?: unknown;
}
/** The labels of a container, or `undefined` when it does not exist. */
export type LabelLookup = (id: string) => Promise<Record<string, string> | undefined>;

const ID = '([A-Za-z0-9][A-Za-z0-9_.-]*)';
const no = (reason: string): Verdict => ({ allow: false, reason });
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const filled = (v: unknown): boolean =>
  Array.isArray(v) ? v.length > 0 : isObj(v) ? Object.keys(v).length > 0 : Boolean(v);

const REFUSED_KEYS = [
  'CapAdd',
  'Binds',
  'Devices',
  'DeviceRequests',
  'VolumesFrom',
  'PortBindings',
  'PidMode',
  'IpcMode',
  'UtsMode',
  'UsernsMode',
  'CgroupnsMode',
  'Cgroup',
];

const hostNet = (net: unknown): boolean =>
  typeof net === 'string' && (net === 'host' || net.startsWith('container:'));
const badMount = (m: unknown): boolean => !isObj(m) || m['Type'] === 'bind';
const unconfined = (o: unknown): boolean => typeof o === 'string' && o.includes('unconfined');

/** Why a HostConfig must be refused, or `undefined` when it holds nothing dangerous. */
function badHost(host: Record<string, unknown>): string | undefined {
  const key = REFUSED_KEYS.find((k) => filled(host[k]));
  const mounts = host['Mounts'];
  const opts = host['SecurityOpt'];
  const problems: [boolean, string][] = [
    [host['Privileged'] === true, 'privileged containers are refused'],
    [key !== undefined, `${key ?? ''} is refused`],
    [hostNet(host['NetworkMode']), 'host or shared networking is refused'],
    [Array.isArray(mounts) && mounts.some(badMount), 'bind mounts are refused'],
    [Array.isArray(opts) && opts.some(unconfined), 'unconfined security options are refused'],
  ];
  return problems.find(([bad]) => bad)?.[1];
}

/** Why a create body must be refused, or `undefined` when it is a plain labelled container. */
function badCreate(body: unknown): string | undefined {
  if (!isObj(body)) return 'the body is not a JSON object';
  const labels = body['Labels'];
  const owner = isObj(labels) ? labels[OWNER_LABEL] : undefined;
  if (typeof owner !== 'string' || owner === '') return `the container has no ${OWNER_LABEL} label`;
  const host = body['HostConfig'];
  if (host === undefined) return undefined;
  return isObj(host) ? badHost(host) : 'HostConfig is not an object';
}

const OPEN_ROUTES: [string, RegExp][] = [
  ['GET', /^\/_ping$/],
  ['POST', /^\/exec\/[A-Za-z0-9]+\/start$/],
];
const CONTAINER = new RegExp(`^/containers/${ID}(?:/(start|stop|pause|unpause|json|exec))?$`);
const methodFits = (method: string, action: string | undefined): boolean =>
  (method === 'DELETE' && action === undefined) ||
  (method === 'GET' && action === 'json') ||
  (method === 'POST' && action !== undefined && action !== 'json');

const privilegedExec = (body: unknown): boolean => isObj(body) && body['Privileged'] === true;

/** Calls on one named container: allowed only when that container carries the owner label. */
async function decideOne(req: ProxyRequest, path: string, labelsOf: LabelLookup): Promise<Verdict> {
  const m = CONTAINER.exec(path);
  const action = m?.[2];
  if (m === null || !methodFits(req.method, action))
    return no(`${req.method} ${path} is not allowed`);
  const owner = (await labelsOf(m[1] ?? ''))?.[OWNER_LABEL];
  if (owner === undefined || owner === '') return no(`the container has no ${OWNER_LABEL} label`);
  return action === 'exec' && privilegedExec(req.body)
    ? no('privileged exec is refused')
    : { allow: true };
}

/** Decides one Docker API request. Pure apart from the label lookup. */
export async function decide(req: ProxyRequest, labelsOf: LabelLookup): Promise<Verdict> {
  const url = new URL(req.url, 'http://proxy');
  const path = url.pathname.replace(/^\/v\d+(\.\d+)?(?=\/)/, '');
  const { method } = req;
  if (OPEN_ROUTES.some(([m, re]) => m === method && re.test(path))) return { allow: true };
  if (method === 'GET' && path === '/containers/json')
    return (url.searchParams.get('filters') ?? '').includes(OWNER_LABEL)
      ? { allow: true }
      : no('list needs a morgan.owner filter');
  if (method === 'POST' && path === '/containers/create') {
    const reason = badCreate(req.body);
    return reason === undefined ? { allow: true } : no(reason);
  }
  return decideOne(req, path, labelsOf);
}
