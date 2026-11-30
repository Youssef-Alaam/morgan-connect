import { expect, it } from 'vitest';
import { asks } from './verbs.js';

it('reads explicit forms, never built ones', () => {
  expect(asks('I ran the build', 'execute')).toBe('asked');
  expect(asks('she wrote it down', 'create')).toBe('asked');
  expect(asks('it was sent', 'send')).toBe('asked');
  expect(asks('runed it', 'execute')).toBe('not-asked');
  expect(asks('sendes it', 'send')).toBe('not-asked');
});

it('counts a word that is often a noun only first or after a polite opener', () => {
  expect(asks('test the login page', 'execute')).toBe('asked');
  expect(asks('can you please start the job', 'execute')).toBe('asked');
  expect(asks('the start of the job', 'execute')).toBe('not-asked');
});

it.each([
  ['the email from Sara about the budget', 'send'],
  ['save the reply Sara wrote me', 'send'],
  ['save this: the update is late', 'overwrite'],
  ['the share price went up, note it', 'send'],
  ['احفظ ملاحظة عن شغل اليوم', 'execute'],
] as const)('does not read the noun in %j as a request to %s', (quote, type) => {
  expect(asks(quote, type)).toBe('not-asked');
});

it.each([
  ['email Sara the notes', 'send'],
  ['please share the file with Ali', 'send'],
  ['update the budget note', 'overwrite'],
  ['ممكن شغل السكربت', 'execute'],
] as const)('still reads %j as a request to %s', (quote, type) => {
  expect(asks(quote, type)).toBe('asked');
});

it('merges Arabic spellings and strips up to two proclitics', () => {
  expect(asks('إحذِف الملف', 'delete')).toBe('asked');
  expect(asks('فاحـذف الملف', 'delete')).toBe('asked');
  expect(asks('وسنشئ الملف', 'create')).toBe('not-asked');
});

it('reads a phrase only when all of it is there', () => {
  expect(asks('je mets', 'overwrite')).toBe('not-asked');
  expect(asks('écris à Sara', 'send')).toBe('asked');
});

it('refuses an action type it has no words for', () => {
  expect(asks('teleport me', 'teleport')).toBe('not-asked');
});

it('finds a later request after a negated one', () => {
  expect(asks("don't delete a.md, delete b.md", 'delete')).toBe('asked');
});
