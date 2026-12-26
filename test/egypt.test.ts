// Egypt as a country of its own: its pages hint in Egyptian, and سارة answers its customers in Egyptian Arabic,
// while Syria's and Jordan's prompt stays byte for byte what it was (it is the cached prefix of every request).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'zp-eg-'));
Object.assign(process.env, { ZP_NO_DOTENV: '1', DATA_DIR: dir, APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), PUBLIC_BASE_URL: 'https://pages.test', OMS_BASE_URL: 'http://127.0.0.1:9', OMS_API_KEY: 'k'.repeat(32), OMS_WEBHOOK_SECRET: randomBytes(24).toString('hex'),
  ADMIN_EMAIL: 'o@x.co', ADMIN_PASSWORD: 'password-1234' });
const { hintDefault } = await import('../src/shared/form-hints.ts');
const { systemPromptFor, profileOf } = await import('../src/server/assistant.ts');
const { SYSTEM_PROMPT, LEVANTINE_LINE, EGYPTIAN_LINE } = await import('../src/server/chat-prompt.ts');
const { PHONE_RULES } = await import('../src/shared/phone-rules.ts');
const { COUNTRIES } = await import('../src/shared/pixel-scope.ts');
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows keeps the db open */ } });

test('Egypt is a country the screen offers, with its phone rule', () => {
  assert.ok(COUNTRIES.some((c) => c.code === 'EG' && c.name === 'مصر'));
  assert.ok(new RegExp(PHONE_RULES.EG.national).test('1132367232'));
});

test("an Egyptian page's boxes hint in Egyptian, with an Egyptian number and a Cairo address", () => {
  assert.equal(hintDefault('hintName', 'EG', true), 'اكتب اسمك هنا ☝️');
  assert.equal(hintDefault('exPhone', 'EG', true), 'مثال: 01012345678');
  assert.equal(hintDefault('exAddress', 'EG', true), 'مثال: القاهرة، مدينة نصر');
  // Syria's and Jordan's are untouched.
  assert.equal(hintDefault('hintName', 'SY', true), 'اكتب اسمك هون ☝️');
  assert.equal(hintDefault('exPhone', 'JO', true), 'مثال: 0791234567');
});

test('سارة speaks Egyptian on an Egyptian page, and only there', () => {
  const p = profileOf('w1');
  const eg = systemPromptFor(p, '', 'EG');
  assert.ok(eg.includes(EGYPTIAN_LINE));
  assert.ok(!eg.includes(LEVANTINE_LINE));
  for (const c of ['SY', 'JO', '']) {
    const out = systemPromptFor(p, '', c);
    assert.ok(out.includes(LEVANTINE_LINE) && !out.includes(EGYPTIAN_LINE), c);
    // The same prompt as before Egypt, word for word.
    assert.equal(out, SYSTEM_PROMPT.replace('You are سارة (Sarah),', `You are ${p.name},`), c);
  }
});

test('the prompt names the Egyptian pound', () => {
  assert.ok(SYSTEM_PROMPT.includes('EGP جنيه'));
});
