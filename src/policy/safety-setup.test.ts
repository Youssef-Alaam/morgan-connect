import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { atomicWrite } from '../ops/index.js';
import { assertSafetyReady } from './safety-setup.js';

const route = (verdict: string, verified = '2026-11-24'): string =>
  JSON.stringify({
    routes: [
      { id: 'anthropic', label: 'Anthropic API key', verdict, source: 'https://x.test', verified },
    ],
  });

async function file(text: string): Promise<string> {
  const path = join(mkdtempSync(join(tmpdir(), 'routes-')), 'routes.json');
  await atomicWrite(path, text);
  return path;
}

const ready = { model: 'm', hasKey: true, now: new Date('2026-11-28T00:00:00Z') };

it('returns the model when it is named, has a key and its route is on', async () => {
  expect(assertSafetyReady({ ...ready, routesFile: await file(route('allowed')) })).toBe('m');
});

it('refuses to finish setup without SAFETY_MODEL, with a plain message', () => {
  expect(() => assertSafetyReady({ ...ready, model: undefined })).toThrow(/set SAFETY_MODEL/);
});

it('refuses without an API key', () => {
  expect(() => assertSafetyReady({ ...ready, hasKey: false })).toThrow(/ANTHROPIC_API_KEY/);
});

it.each([
  ['switched off in the file', route('off')],
  ['not verified for 90 days', route('allowed', '2026-01-01')],
  [
    'not listed',
    JSON.stringify({
      routes: [
        {
          id: 'http',
          label: 'h',
          verdict: 'allowed',
          source: 'https://x.test',
          verified: '2026-11-24',
        },
      ],
    }),
  ],
])('refuses when the route is %s', async (_name, text) => {
  const routesFile = await file(text);
  expect(() => assertSafetyReady({ ...ready, routesFile })).toThrow(
    /route for SAFETY_MODEL is off/,
  );
});
