'use strict';
// Password-protected admin sessions: scrypt password hash + HMAC-signed, HttpOnly cookie. No third-party auth service.
const crypto = require('crypto');
const config = require('./config');
const { getMeta, setMeta, audit } = require('./db');

function secret() {
  let s = config.admin.sessionSecret || getMeta('session_secret');
  if (!s) { s = crypto.randomBytes(32).toString('hex'); setMeta('session_secret', s); }
  return s;
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored || '').split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}

// Password source: stored hash (set from dashboard) → ADMIN_PASSWORD env (hashed on first boot).
function ensurePassword() {
  if (!getMeta('admin_password_hash') && config.admin.password) setMeta('admin_password_hash', hashPassword(config.admin.password));
  return Boolean(getMeta('admin_password_hash'));
}
function setPassword(pw) {
  if (!pw || pw.length < 8) throw new Error('Password must be at least 8 characters');
  setMeta('admin_password_hash', hashPassword(pw));
  setMeta('session_epoch', String(Date.now())); // invalidates existing sessions
  audit('password_changed', {});
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}
function unsign(token) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expect = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.exp < Date.now()) return null;
    if (p.iat < parseInt(getMeta('session_epoch', '0'), 10)) return null;
    return p;
  } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const COOKIE = 'lm_session';
function issueSession(res) {
  const p = { iat: Date.now(), exp: Date.now() + config.admin.sessionHours * 3600000 };
  const parts = [`${COOKIE}=${encodeURIComponent(sign(p))}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${config.admin.sessionHours * 3600}`];
  if (config.admin.secureCookies) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearSession(res) { res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`); }

// Simple in-memory brute-force protection.
const attempts = new Map();
function rateLimited(ip) {
  const a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60000) { a.n = 0; a.t = Date.now(); }
  return a.n >= 10;
}
function recordFailure(ip) { const a = attempts.get(ip) || { n: 0, t: Date.now() }; a.n++; attempts.set(ip, a); }

function requireAdmin(req, res, next) {
  const s = unsign(parseCookies(req)[COOKIE]);
  if (!s) return res.status(401).json({ error: 'Not signed in' });
  // CSRF defence in depth: state-changing requests must come from our own JS (custom header can't be set cross-site).
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'loteria-admin') return res.status(403).json({ error: 'Bad request origin' });
  next();
}

module.exports = { ensurePassword, setPassword, verifyPassword, issueSession, clearSession, requireAdmin, rateLimited, recordFailure, getHash: () => getMeta('admin_password_hash') };
