/**
 * Ask ShopMaster when an AI is having a bad day (27 Dec 2026).
 *
 * WHY
 *   Five roads were built so that one company being down is nobody's problem.
 *   Two faults undid that. The first road stopped the whole question on an
 *   error it did not recognise - 500, 504, 403 - with four healthy roads
 *   behind it. And a road that DID answer, but whose answer the gate refused,
 *   was then asked for the reason it had failed; it had none, and the person
 *   got a crash instead of the next road.
 *
 *   The providers are pretend ones, told apart by the address they are called on.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const Order = require('../models/Order');
const { ask } = require('../utils/ai/assistant');

const GOOD = 'Your order was delivered on Monday.';
// Not this customer's, so the gate must refuse it on any road that is not the last.
const INVENTED = 'Your order SMP-260101-ZZZZZZ was delivered on Monday.';

const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
const says = {
  gemini: (text) => ok({ candidates: [{ content: { parts: [{ text }] } }] }),
  openai: (text) => ok({ choices: [{ message: { role: 'assistant', content: text } }] }),
};
const down = (status) => ({ ok: false, status, json: async () => ({}), text: async () => 'upstream' });

const KEYS = { GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', CLOUDFLARE_API_TOKEN: 'c', CLOUDFLARE_ACCOUNT_ID: 'acct', POLLINATIONS_API_KEY: 'p' };
const originals = { fetch: global.fetch, find: Order.find };
let asked;

/** Which road a call belongs to, from where it went and which model it named. */
const roadOf = (url, init) => {
  const u = String(url);
  if (u.includes(':embedContent')) return 'embed';
  if (u.includes('generativelanguage')) return u.includes('flash-lite') ? 'lite' : 'flash';
  if (u.includes('groq.com')) return JSON.parse(init.body).model.includes('compound') ? 'compound' : 'groq';
  if (u.includes('cloudflare.com')) return 'cloudflare';
  return 'nano';
};
const providers = (answers) => {
  global.fetch = vi.fn(async (url, init) => {
    const road = roadOf(url, init);
    if (road === 'embed') return down(500);
    if (asked.at(-1) !== road) asked.push(road);
    return answers[road] || down(500);
  });
};
const question = (over = {}) => ask({ role: 'customer', user: { _id: 'c1', name: 'A', email: 'a@test.local' }, question: 'where is my order', ...over });

beforeEach(() => {
  asked = [];
  Object.assign(process.env, KEYS);
  Order.find = () => chainableQuery([]);
  // Gemini waits a second or three between tries; nobody here is watching.
  vi.spyOn(global, 'setTimeout').mockImplementation((fn) => setImmediate(fn));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  global.fetch = originals.fetch;
  Order.find = originals.find;
  for (const k of Object.keys(KEYS)) process.env[k] = '';
});

describe('an error on one road is a reason to take the next', () => {
  it.each([500, 504, 403, 400, 429, 503])('Gemini says %i: the question is still answered', async (status) => {
    providers({ flash: down(status), lite: down(status), groq: says.openai(GOOD) });
    const r = await question();
    expect(r).toMatchObject({ ok: true, answer: GOOD });
    expect(asked).toEqual(['flash', 'lite', 'groq']);
  });

  it('the lighter Gemini answers when only the main one is overloaded', async () => {
    providers({ flash: down(504), lite: says.gemini(GOOD) });
    expect(await question()).toMatchObject({ ok: true, answer: GOOD });
    expect(asked).toEqual(['flash', 'lite']);
  });

  it('goes all the way to the last road', async () => {
    providers({ nano: says.openai(GOOD) });
    expect(await question()).toMatchObject({ ok: true, answer: GOOD });
    // The last road is `generate`, which asks Groq and Cloudflare once more without tools before nano.
    expect(asked).toEqual(['flash', 'lite', 'groq', 'compound', 'cloudflare', 'groq', 'cloudflare', 'nano']);
  });

  it('says why, for every road, when all of them are down', async () => {
    providers({});
    const r = await question();
    expect(r.ok).toBe(false);
    for (const road of ['gemini', 'groq', 'compound', 'cloudflare', 'nano']) expect(r.reason).toContain(road);
  });

  it('stays with Google when that is what was asked for', async () => {
    providers({ flash: down(500), groq: says.openai(GOOD) });
    expect((await question({ textModel: 'gemini' })).ok).toBe(false);
    expect(asked).toEqual(['flash']);
  });
});

describe('an answer the gate refused is a reason to take the next road, not a crash', () => {
  it.each([
    ['groq', 'compound'],
    ['compound', 'cloudflare'],
  ])('%s invents an order: %s is asked', async (bad, next) => {
    providers({ [bad]: says.openai(INVENTED), [next]: says.openai(GOOD) });
    const r = await question();
    expect(r).toMatchObject({ ok: true, answer: GOOD });
    expect(asked.slice(-2)).toEqual([bad, next]);
  });

  it.each(['groq', 'cloudflare'])('only %s is up and it invents an order: the answer is repaired, not lost', async (only) => {
    providers({ [only]: says.openai(INVENTED) });
    const r = await question();
    expect(r.ok).toBe(true);
    expect(r.answer).not.toContain('SMP-260101-ZZZZZZ');
    expect(r.quality.join()).toMatch(/invented order/);
  });
});
