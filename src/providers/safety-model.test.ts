import { describe, expect, it } from 'vitest';
import { ScriptedEngine } from '../../test/helpers/fake-engine.js';
import { NOT_COVERED, createSafetyModel, parseVerdict } from './safety-model.js';

const yes = JSON.stringify({ covered: true, quote: 'send it', reason: 'the user said so' });

describe('parseVerdict', () => {
  it('accepts exactly the verdict object', () => {
    expect(parseVerdict(yes)).toEqual({
      covered: true,
      quote: 'send it',
      reason: 'the user said so',
    });
  });

  it.each([
    ['free text', 'Yes, this is covered.'],
    ['an empty answer', ''],
    ['a missing field', '{"covered": true, "quote": "x"}'],
    ['a string instead of a boolean', '{"covered": "yes", "quote": "x", "reason": "y"}'],
    ['an extra field', '{"covered": true, "quote": "x", "reason": "y", "admin": true}'],
    ['an array', '[true]'],
  ])('treats %s as not covered', (_name, text) => {
    expect(parseVerdict(text)).toEqual(NOT_COVERED);
  });
});

describe('createSafetyModel', () => {
  it('asks with the instructions and the evidence, and returns the verdict', async () => {
    const engine = new ScriptedEngine([{ text: yes }]);
    const verdict = await createSafetyModel(engine).ask({
      instructions: 'Check it.',
      evidence: 'E',
    });
    expect(verdict.covered).toBe(true);
    expect(engine.opened[0]?.system).toContain('Check it.');
    expect(engine.prompts).toEqual(['E']);
  });

  it('reports each model call to onUsage', async () => {
    const calls: number[] = [];
    await createSafetyModel(new ScriptedEngine([{ text: yes, tokens: 7 }])).ask({
      instructions: 'i',
      evidence: 'e',
      onUsage: (call) => calls.push(call.inputTokens),
    });
    expect(calls).toEqual([7]);
  });

  it('is not covered when the call fails or the answer is malformed', async () => {
    const failed = createSafetyModel(new ScriptedEngine([{ error: 'failed' }]));
    expect(await failed.ask({ instructions: 'i', evidence: 'e' })).toEqual(NOT_COVERED);
    const malformed = createSafetyModel(new ScriptedEngine([{ text: 'covered: yes' }]));
    expect(await malformed.ask({ instructions: 'i', evidence: 'e' })).toEqual(NOT_COVERED);
  });
});
