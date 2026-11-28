import { expectTypeOf, it } from 'vitest';
import { untrusted, type Untrusted } from '../safety/index.js';
import type { ToolDefinition } from './registry.js';

const base = {
  name: 't.x',
  description: 'd',
  parameters: {},
  actionType: 'read',
  changesState: false,
} as const;

it('a tool answers with Untrusted, never a plain string', () => {
  expectTypeOf<ReturnType<ToolDefinition['run']>>().toEqualTypeOf<Promise<Untrusted>>();
  const fine: ToolDefinition = { ...base, run: () => Promise.resolve(untrusted('ok')) };
  expectTypeOf(fine).toExtend<ToolDefinition>();
  // @ts-expect-error a tool that returns a plain string does not compile
  const plain: ToolDefinition = { ...base, run: () => Promise.resolve('ok') };
  expectTypeOf(plain).toExtend<ToolDefinition>();
});
