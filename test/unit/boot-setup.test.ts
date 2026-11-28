import { expect, it } from 'vitest';
import { start } from '../../src/boot.js';

const DATABASE_URL = 'postgres://morgan:pw@localhost:5432/morgan';

it('refuses to finish setup until a safety model is named', async () => {
  await expect(start({ DATABASE_URL, ANTHROPIC_API_KEY: 'k' })).rejects.toThrow(
    /Setup is not finished: set SAFETY_MODEL/,
  );
});

it('refuses a safety model with no API key to run it on', async () => {
  await expect(start({ DATABASE_URL, SAFETY_MODEL: 'claude-haiku-4-5' })).rejects.toThrow(
    /set ANTHROPIC_API_KEY/,
  );
});
