/**
 * The doors around signing in (27 Dec 2026): what a half-finished sign-in may
 * do, whose password survives a Google link, what a sign-in route accepts as
 * an email, and what a new password ends.
 *
 * Each of these let somebody in, or kept the right person out, while every
 * test of the ordinary road was green.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { chainableQuery } from './helpers/testDouble.mjs';

const require = createRequire(import.meta.url);
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../app');
const User = require('../models/User');
const Session = require('../models/Session');
const AuthEvent = require('../models/AuthEvent');
const notifier = require('../utils/notify');
const google = require('../utils/googleIdentity');
const capabilities = require('../utils/capabilities');
const codes = require('../utils/auth/oneTimeCode');

const ID = '507f1f77bcf86cd799439011';
const EMAIL = 'someone@example.com';
const sign = (claims) => jwt.sign({ userId: ID, tv: 0, ...claims }, process.env.JWT_SECRET, { expiresIn: 300 });

let doc;
beforeEach(() => {
  doc = {
    _id: ID, name: 'Asha', email: EMAIL, role: 'customer', password: 'right', isVerified: true, isBlocked: false,
    failedLogins: 0, lockUntil: null, tokenVersion: 0, totp: { enabled: false },
    comparePassword: vi.fn(async function compare(p) { return p === this.password; }),
    save: vi.fn(async function save() { return this; }),
  };
  vi.spyOn(User, 'findOne').mockImplementation(() => chainableQuery(doc));
  vi.spyOn(User, 'findById').mockImplementation(() => chainableQuery(doc));
  vi.spyOn(User, 'exists').mockResolvedValue(null);
  vi.spyOn(User, 'updateOne').mockImplementation(async (q, u) => {
    Object.assign(doc, u.$set || {});
    for (const k of Object.keys(u.$unset || {})) delete doc[k];
    return { modifiedCount: 1 };
  });
  vi.spyOn(Session, 'create').mockImplementation(async (d) => ({ _id: 'sid', ...d }));
  vi.spyOn(Session, 'countDocuments').mockResolvedValue(0);
  vi.spyOn(Session, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
  vi.spyOn(Session, 'find').mockImplementation(() => chainableQuery([]));
  vi.spyOn(AuthEvent, 'create').mockResolvedValue({});
  vi.spyOn(notifier, 'notify').mockResolvedValue({});
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({}), text: async () => '' }); // no mail leaves
});
afterEach(() => vi.restoreAllMocks());

const post = (path, body, token) => {
  const r = request(app).post(`/api/auth${path}`);
  if (token) r.set('Authorization', `Bearer ${token}`);
  return r.send(body);
};

describe('a sign-in that is only half done', () => {
  it('the pending two-step token opens nothing: not the account, not step-up, not the password', async () => {
    doc.totp.enabled = true;
    const first = await post('/login', { email: EMAIL, password: 'right' });
    expect(first.body.code).toBe('totp_required');
    const pending = first.body.pending;

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${pending}`);
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('no_session');
    expect((await request(app).get('/api/auth/sessions').set('Cookie', `smp_at=${pending}`)).status).toBe(401);
    expect((await post('/reauth', { password: 'right' }, pending)).status).toBe(401);
    expect((await post('/change-password', { currentPassword: 'right', newPassword: 'taken-over' }, pending)).status).toBe(401);
    expect(doc.password).toBe('right');
  });

  it('the ten-minute step-up token is a proof beside a session, never a session', async () => {
    const res = await request(app).get('/api/auth/sessions').set('Authorization', `Bearer ${sign({ purpose: 'reauth', sid: 's1' })}`);
    expect(res.status).toBe(401);
  });

  it('an ordinary session token still works', async () => {
    const res = await request(app).get('/api/auth/sessions').set('Authorization', `Bearer ${sign({ role: 'customer', sid: 's1' })}`);
    expect(res.status).toBe(200);
  });

  it('with two-step on, the password alone on a new device earns no session, and the wait can only end at the code', async () => {
    doc.role = 'seller';
    doc.totp.enabled = true;
    Session.countDocuments.mockImplementation(async (q) => (q.deviceId ? 0 : 3)); // signed in before, never from here
    const res = await post('/login', { email: EMAIL, password: 'right' });
    expect(res.status).toBe(202);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(Session.create).not.toHaveBeenCalled();
    expect((await request(app).get('/api/auth/sessions').set('Authorization', `Bearer ${res.body.pending}`)).status).toBe(401);
  });
});

describe('Google sign-in to an address nobody had proved', () => {
  const withGoogle = () => {
    vi.spyOn(google, 'verifyGoogleCredential').mockResolvedValue({ googleId: 'g-1', email: EMAIL, name: 'Asha' });
    User.findOne.mockImplementation((q) => chainableQuery(q.googleId ? null : doc));
    return post('/google', { credential: 'token' });
  };

  it('ends the password somebody else typed, and any session of theirs', async () => {
    Object.assign(doc, { isVerified: false, password: 'the-strangers' });
    expect((await withGoogle()).status).toBe(200);
    expect(doc.isVerified).toBe(true);
    expect(doc.tokenVersion).toBe(1);
    expect(Session.updateMany).toHaveBeenCalledWith({ userId: ID, revokedAt: null }, expect.anything());

    const stranger = await post('/login', { email: EMAIL, password: 'the-strangers' });
    expect(stranger.status).toBe(400);
  });

  it('leaves a verified account its own password', async () => {
    expect((await withGoogle()).status).toBe(200);
    expect(doc.tokenVersion).toBe(0);
    expect((await post('/login', { email: EMAIL, password: 'right' })).status).toBe(200);
  });
});

describe('an email is text', () => {
  const query = { $regex: '^a' };
  it.each([
    ['/register', { name: 'Asha', email: query, password: 'secret1' }],
    ['/login', { email: query, password: 'secret1' }],
    ['/login', { email: EMAIL, password: { $ne: null } }],
    ['/verify-otp', { email: query, otp: '123456' }],
    ['/resend-otp', { email: query }],
    ['/forgot-password', { email: query }],
    ['/login/code', { email: query, otp: '123456' }],
    ['/login/code/resend', { email: query }],
    ['/login/code/resend', { email: [EMAIL] }],
  ])('%s refuses %j with a 400 and never asks the database', async (path, body) => {
    const res = await post(path, body);
    expect(res.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
  });
});

describe('a new password', () => {
  const lock = () => Object.assign(doc, { lockUntil: new Date(Date.now() + 10 * 60000), failedLogins: 4 });
  const reset = () => post('/reset-password', { token: 'from-the-mail', password: 'brand-new' });

  it('set from the mailed link lifts the fifteen-minute lock, as the lock message promises', async () => {
    lock();
    expect((await reset()).status).toBe(200);
    const res = await post('/login', { email: EMAIL, password: 'brand-new' });
    expect(res.status).toBe(200);
  });

  it('does not lift it for an account with two-step on: the lock also guards the six-digit code', async () => {
    lock();
    doc.totp.enabled = true;
    expect((await reset()).status).toBe(200);
    const res = await post('/login', { email: EMAIL, password: 'brand-new' });
    expect(res.status).toBe(429);
    expect(res.body.message).not.toMatch(/reset your password/);
  });

  it('ends a reset link still sitting in a mailbox, and so does a new email', async () => {
    const outstanding = () => Object.assign(doc, { resetTokenHash: 'hash', resetTokenExpiry: new Date(Date.now() + 60000) });
    outstanding();
    expect((await post('/change-password', { currentPassword: 'right', newPassword: 'brand-new' }, sign({ sid: 's1' }))).status).toBe(200);
    expect(doc.resetTokenHash).toBeUndefined();
    expect(doc.resetTokenExpiry).toBeUndefined();

    outstanding();
    vi.spyOn(codes, 'checkCode').mockResolvedValue({ ok: true, target: 'new@example.com' });
    expect((await post('/email/confirm', { otp: '123456' }, sign({ sid: 's1', tv: doc.tokenVersion }))).status).toBe(200);
    expect(doc.resetTokenHash).toBeUndefined();
    expect(doc.resetTokenExpiry).toBeUndefined();
  });
});

describe('a customer who opened a shop', () => {
  beforeEach(() => {
    Session.countDocuments.mockImplementation(async (q) => (q.deviceId ? 0 : 3));
    vi.spyOn(codes, 'sendCode').mockResolvedValue({ ok: true });
  });

  it('gets the emailed code on a new device like any other seller', async () => {
    vi.spyOn(capabilities, 'capabilitiesFor').mockResolvedValue({ seller: true, admin: false });
    const res = await post('/login', { email: EMAIL, password: 'right' });
    expect(res.status).toBe(202);
    expect(res.body.code).toBe('otp_required');
  });

  it('while a plain customer signs straight in', async () => {
    vi.spyOn(capabilities, 'capabilitiesFor').mockResolvedValue({ seller: false, admin: false });
    expect((await post('/login', { email: EMAIL, password: 'right' })).status).toBe(200);
  });
});
