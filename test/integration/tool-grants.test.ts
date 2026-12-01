import { untrusted } from '../../src/safety/index.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { grantsOf, setGrant, withOwner } from '../../src/data/index.js';
import { createGate } from '../../src/policy/index.js';
import type { ToolDefinition } from '../../src/tools/index.js';
import { startIsolation, type Isolation } from '../helpers/isolation.js';

let ctx: Isolation;
beforeAll(async () => {
  ctx = await startIsolation();
}, 180_000);
afterAll(async () => {
  await ctx.stop();
});

const audit = (tool: string) =>
  ctx.owner
    .selectFrom('audit_log')
    .select(['decision', 'outcome', 'user_id', 'subject_user_id'])
    .where('tool', '=', tool)
    .execute();

it('the admin turns a grant on and off; the person reads only their own', async () => {
  const bob = { userId: ctx.bob.userId, grant: 'browser' };
  expect(await setGrant(ctx.app, ctx.alice, { ...bob, on: true })).toBe(true);
  expect(await grantsOf(ctx.app, ctx.bob)).toEqual(['browser', 'sandbox']);
  expect(await grantsOf(ctx.app, ctx.alice)).toEqual(['sandbox']);
  expect(await setGrant(ctx.app, ctx.alice, { ...bob, on: false })).toBe(true);
  expect(await grantsOf(ctx.app, ctx.bob)).toEqual(['sandbox']);
});

it('a member cannot grant themselves, by the function or by a direct write; refusals are audited', async () => {
  const self = { userId: ctx.bob.userId, grant: 'browser', on: true };
  expect(await setGrant(ctx.app, ctx.bob, self)).toBe(false);
  expect(await setGrant(ctx.app, ctx.alice, { ...self, grant: 'root' })).toBe(false);
  const direct = withOwner(ctx.app, ctx.bob, (trx) =>
    trx
      .insertInto('tool_grants')
      .values({ user_id: ctx.bob.userId, workspace_id: ctx.bob.workspaceId, grant_name: 'browser' })
      .execute(),
  );
  await expect(direct).rejects.toThrow(/row-level security/);
  expect(await grantsOf(ctx.app, ctx.bob)).toEqual(['sandbox']);
  const rows = await audit('admin.grant.set');
  expect(rows.filter((r) => r.outcome === 'refused')).toEqual([
    {
      decision: 'auto',
      outcome: 'refused',
      user_id: ctx.bob.userId,
      subject_user_id: ctx.bob.userId,
    },
    {
      decision: 'auto',
      outcome: 'refused',
      user_id: ctx.alice.userId,
      subject_user_id: ctx.bob.userId,
    },
  ]);
});

it('the gate refuses a tool whose grant is missing, as off, with an audit row', async () => {
  const run = vi.fn(() => Promise.resolve(untrusted('done')));
  const tool: ToolDefinition = {
    name: 'browser.look',
    description: 'test tool',
    parameters: { type: 'object' },
    actionType: 'read',
    changesState: false,
    grant: 'browser',
    run,
  };
  const gate = createGate({ db: ctx.app, tools: [tool] });
  const call = () => gate.toolsFor({ channel: 'fake', chatId: 'a', turnId: 't1' })[0]?.run({});
  expect(await call()).toMatchObject({ isError: true });
  expect(run).not.toHaveBeenCalled();
  expect(gate.takeSwitchedOff('t1')).toBe(true);
  expect(await audit('browser.look')).toEqual([
    { decision: 'off', outcome: 'refused', user_id: ctx.alice.userId, subject_user_id: null },
  ]);
  await setGrant(ctx.app, ctx.alice, { userId: ctx.alice.userId, grant: 'browser', on: true });
  expect(await call()).toContain('done');
  expect(run).toHaveBeenCalledOnce();
});
