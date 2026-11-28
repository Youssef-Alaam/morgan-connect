import { afterAll, beforeAll, expect, it } from 'vitest';
import { start, type Running } from '../../src/boot.js';
import { roleUrls, startPostgres, type TestPostgres } from '../helpers/postgres.js';

let postgres: TestPostgres;
let running: Running;

beforeAll(async () => {
  postgres = await startPostgres();
  running = await start({
    ...roleUrls(postgres.url),
    PORT: '0',
    LOG_LEVEL: 'silent',
    ANTHROPIC_API_KEY: 'sk-test',
    SAFETY_MODEL: 'claude-haiku-5-5',
  });
}, 180_000);
afterAll(async () => {
  await running.stop();
  await postgres.stop();
});

it('boots with the key and a named safety model and no injected safety engine', () => {
  expect(running.safety.ask).toBeTypeOf('function');
});
