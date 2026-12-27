/**
 * The API being asked to stop, which every deploy does (27 Dec 2026).
 *
 * WHY
 *   Nothing listened for the signal, so a release cut off whoever was in the
 *   middle of something. For a page that is a retry. For a cancelled prepaid
 *   order it is money sent back at the gateway and an order that still says it
 *   is active, because the refund goes out before the order is saved.
 *
 *   Real sockets here; only the process and the database are stood in for.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import http from 'http';

const require = createRequire(import.meta.url);
const { stopper } = require('../utils/gracefulStop');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
let port;
let finish; // lets the request in progress end
let events;
const agent = new http.Agent({ keepAlive: true });

const get = (path) =>
  new Promise((resolve, reject) => {
    http.get({ port, path, agent }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });

beforeEach(async () => {
  events = [];
  server = http.createServer((req, res) => {
    if (req.url !== '/slow') return res.end('quick');
    finish = () => {
      events.push('request finished');
      res.end('saved');
    };
  });
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  vi.restoreAllMocks();
});

const stopping = (over = {}) =>
  stopper(server, {
    closeDb: async () => events.push('database closed'),
    exit: (code) => events.push(`exit ${code}`),
    limitMs: 2000,
    ...over,
  });

describe('told to stop', () => {
  it('lets the request in progress finish, then closes the database, then goes', async () => {
    const slow = get('/slow');
    await wait(50);
    const stopped = stopping()('SIGTERM');
    await wait(100);
    expect(events).toEqual([]); // still waiting for it
    finish();
    expect(await slow).toBe('saved');
    await stopped;
    expect(events).toEqual(['request finished', 'database closed', 'exit 0']);
  });

  it('takes no new request while it waits', async () => {
    const slow = get('/slow');
    await wait(50);
    const stopped = stopping()('SIGTERM');
    expect(await get('/').catch((e) => e.code)).toMatch(/ECONNREFUSED|ECONNRESET/);
    finish();
    await slow;
    await stopped;
  });

  it('is not held up by a browser that keeps its connection open', async () => {
    await get('/');
    const from = Date.now();
    await stopping()('SIGTERM');
    expect(Date.now() - from).toBeLessThan(1000);
    expect(events).toEqual(['database closed', 'exit 0']);
  });

  it('does not wait for ever: past the limit it goes anyway, and says so', async () => {
    const slow = get('/slow').catch((e) => e);
    await wait(50);
    await stopping({ limitMs: 200 })('SIGTERM');
    expect(events).toEqual(['database closed', 'exit 1']);
    server.closeAllConnections();
    await slow;
  });

  it('is not held up by a database that will not close', async () => {
    await stopping({ limitMs: 200, closeDb: () => new Promise(() => {}) })('SIGTERM');
    expect(events).toEqual(['exit 1']);
  });

  it('stops once, however often it is told', async () => {
    const stop = stopping();
    await Promise.all([stop('SIGTERM'), stop('SIGTERM'), stop('SIGINT')]);
    expect(events).toEqual(['database closed', 'exit 0']);
  });
});
