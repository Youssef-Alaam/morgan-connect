import { expect, it } from 'vitest';
import { wrapUntrusted } from '../safety/index.js';
import { createDemoGatedTool } from './demo.js';

const text = (answer: Awaited<ReturnType<ReturnType<typeof createDemoGatedTool>['run']>>): string =>
  wrapUntrusted(answer, 'tool demo_gated');

it('is a state-changing tool that repeats a short note', async () => {
  const tool = createDemoGatedTool();
  expect(tool).toMatchObject({ name: 'demo.gated', actionType: 'overwrite', changesState: true });
  expect(text(await tool.run({ note: 'hello' }))).toContain('hello');
  expect(text(await tool.run({ note: 'x'.repeat(500) }))).toContain(`${'x'.repeat(200)}
<<<END`);
  expect(text(await tool.run({ note: 'x'.repeat(500) }))).not.toContain('x'.repeat(201));
  expect(text(await tool.run({}))).toContain('(no note)');
});
