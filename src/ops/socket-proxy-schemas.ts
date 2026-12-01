import { z } from 'zod';

/** Every container Morgan starts carries this label; the proxy touches nothing without it. */
export const OWNER_LABEL = 'morgan.owner';
/** The only volume a person's containers may mount: named after the owner, never chosen. */
export const workVolume = (owner: string): string => `morgan-work-${owner}`;

const OWNER = '[A-Za-z0-9][A-Za-z0-9_.-]{0,127}';
const OwnerId = z.string().regex(new RegExp(`^${OWNER}$`));
const Strings = z.array(z.string());
const Limit = z.number().int().positive();
/** A numeric, non-root uid (and gid): no names, no zero, no leading zeros. */
const NumericUser = z.string().regex(/^[1-9]\d*(:[1-9]\d*)?$/);

// Docker decodes JSON keys case-insensitively and keeps the last duplicate. Every schema here is
// strict with canonical keys, and the proxy forwards only what these schemas output.
const Mount = z.strictObject({
  Type: z.literal('volume'),
  Source: z.string(),
  Target: z.literal('/work'),
  ReadOnly: z.boolean().optional(),
});

const HostConfig = z.strictObject({
  ReadonlyRootfs: z.literal(true),
  /** Every capability dropped and no privilege gain (setuid binaries) inside the container. */
  CapDrop: z.tuple([z.literal('ALL')]),
  SecurityOpt: z.tuple([z.literal('no-new-privileges:true')]),
  Memory: Limit,
  NanoCpus: Limit,
  PidsLimit: Limit,
  Mounts: z.array(Mount).max(1).optional(),
  NetworkMode: z.enum(['none', 'bridge']).optional(),
});

/** `POST /containers/create`: exactly what the runner sends, with limits required. */
export const CreateBody = z
  .strictObject({
    Image: z.string().min(1),
    Cmd: Strings.optional(),
    User: NumericUser,
    Labels: z.strictObject({ [OWNER_LABEL]: OwnerId }),
    Env: Strings.optional(),
    WorkingDir: z.string().optional(),
    HostConfig,
  })
  .refine(
    (b) => (b.HostConfig.Mounts ?? []).every((m) => m.Source === workVolume(b.Labels[OWNER_LABEL])),
    { error: "only the owner's work volume may be mounted" },
  );

/** `POST /containers/{id}/exec`: a command, never privileged, never as root. */
export const ExecBody = z.strictObject({
  Cmd: Strings.min(1),
  Env: Strings.optional(),
  WorkingDir: z.string().optional(),
  User: NumericUser.optional(),
});

/** `POST /exec/{id}/start`: detached only, so no stream is ever attached through the proxy. */
export const ExecStartBody = z.strictObject({
  Detach: z.literal(true),
  Tty: z.boolean().optional(),
});

/** The `filters` of `GET /containers/json`: exactly one owner label. */
export const ListFilters = z.strictObject({
  label: z.tuple([z.string().regex(new RegExp(`^morgan\\.owner=${OWNER}$`))]),
});
