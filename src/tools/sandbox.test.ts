import { describe, expect, it } from 'vitest';
import { createFakeRunner } from '../../test/helpers/fake-runner.js';
import { SANDBOX_OFF_MESSAGE, SandboxOffError, createSandboxes } from './sandbox.js';

const IDLE = 60_000;
function setup(grants: string[] = ['ann', 'bob']) {
  const runner = createFakeRunner();
  const clock = { t: 1_000 };
  const make = () =>
    createSandboxes({
      runner,
      image: 'morgan-sandbox',
      granted: (id) => Promise.resolve(grants.includes(id)),
      idleMs: IDLE,
      now: () => clock.t,
      limits: { memoryBytes: 256e6, nanoCpus: 5e8 },
    });
  return { runner, clock, make, boxes: make() };
}
const states = async (runner: ReturnType<typeof createFakeRunner>, id: string) =>
  (await runner.listOwned(id)).map((c) => (c.paused ? 'paused' : c.running ? 'running' : 'off'));

describe('a sandbox per granted person', () => {
  it('starts one container per person on first use and reuses it', async () => {
    const { boxes, runner } = setup();
    const a = await boxes.ensure('ann');
    expect(await boxes.ensure('ann')).toBe(a);
    const b = await boxes.ensure('bob');
    expect(b).not.toBe(a);
    expect(runner.specs.map((s) => s.ownerId)).toEqual(['ann', 'bob']);
    expect(await states(runner, 'ann')).toEqual(['running']);
  });
  it('makes two quick commands from one person share one container', async () => {
    const { boxes, runner } = setup();
    const ids = await Promise.all([boxes.ensure('ann'), boxes.ensure('ann')]);
    expect(ids[0]).toBe(ids[1]);
    expect(runner.specs).toHaveLength(1);
  });
  it('keeps going for the next caller after a start fails', async () => {
    const { boxes, runner } = setup();
    const create = runner.create;
    runner.create = () => Promise.reject(new Error('engine down'));
    await expect(boxes.ensure('ann')).rejects.toThrow('engine down');
    runner.create = create;
    expect(await boxes.ensure('ann')).toBeTruthy();
  });
  it('gives the container no credentials: no env, one work volume, no network, limits', async () => {
    const { boxes, runner } = setup();
    await boxes.ensure('ann');
    const spec = runner.specs[0];
    expect(spec).toMatchObject({
      ownerId: 'ann',
      mountWork: true,
      network: 'none',
      memoryBytes: 256e6,
      nanoCpus: 5e8,
    });
    expect(spec).not.toHaveProperty('env');
    expect(Object.keys(spec ?? {}).sort()).toEqual(
      ['cmd', 'image', 'memoryBytes', 'mountWork', 'nanoCpus', 'network', 'ownerId'].sort(),
    );
  });
  it('pauses after the idle time and unpauses on the next use', async () => {
    const { boxes, runner, clock } = setup();
    const id = await boxes.ensure('ann');
    clock.t += IDLE - 1;
    expect(await boxes.pauseIdle()).toEqual([]);
    clock.t += 1;
    expect(await boxes.pauseIdle()).toEqual([id]);
    expect(await states(runner, 'ann')).toEqual(['paused']);
    expect(await boxes.pauseIdle()).toEqual([]);
    expect(await boxes.ensure('ann')).toBe(id);
    expect(await states(runner, 'ann')).toEqual(['running']);
  });
  it('a use resets the idle clock, and one person idling does not pause another', async () => {
    const { boxes, runner, clock } = setup();
    await boxes.ensure('ann');
    clock.t += IDLE;
    await boxes.ensure('bob');
    await boxes.pauseIdle();
    expect(await states(runner, 'ann')).toEqual(['paused']);
    expect(await states(runner, 'bob')).toEqual(['running']);
  });
  it('finds the container again after a restart, by label alone', async () => {
    const { boxes, make, runner } = setup();
    const id = await boxes.ensure('ann');
    const restarted = make();
    expect(await restarted.ensure('ann')).toBe(id);
    expect(runner.specs).toHaveLength(1);
  });
  it('starts a stopped container instead of creating another', async () => {
    const { boxes, runner } = setup();
    const id = await boxes.ensure('ann');
    await boxes.stop('ann');
    expect(await states(runner, 'ann')).toEqual(['off']);
    expect(await boxes.ensure('ann')).toBe(id);
    expect(runner.specs).toHaveLength(1);
  });
  it('refuses a person without the grant and creates nothing', async () => {
    const { boxes, runner } = setup(['ann']);
    await expect(boxes.ensure('eve')).rejects.toBeInstanceOf(SandboxOffError);
    await expect(boxes.ensure('eve')).rejects.toThrow(SANDBOX_OFF_MESSAGE);
    expect(runner.specs).toEqual([]);
  });
  it('stops and removes only the caller own containers', async () => {
    const { boxes, runner } = setup();
    await boxes.ensure('ann');
    await boxes.ensure('bob');
    await boxes.stop('ann');
    expect(await states(runner, 'ann')).toEqual(['off']);
    expect(await states(runner, 'bob')).toEqual(['running']);
    await boxes.remove('ann');
    expect(await runner.listOwned('ann')).toEqual([]);
    expect(await runner.listOwned('bob')).toHaveLength(1);
    await boxes.stop('nobody');
    await boxes.remove('nobody');
  });
  it('does nothing to a person with no container, and stopping twice is harmless', async () => {
    const { boxes } = setup();
    await boxes.ensure('ann');
    await boxes.stop('ann');
    await boxes.stop('ann');
  });
});
