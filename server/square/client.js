'use strict';
// Thin Square REST client using built-in fetch (no SDK dependency).
// READ-ONLY by default: any request that would change Square data is blocked unless
// SQUARE_ALLOW_WRITES=true in .env / Railway. The dashboard switch can still turn writes off.
const config = require('../config');
const settings = require('../settings');

// Endpoints that are reads even though they use POST.
const READ_POST_PATHS = [
  /^\/v2\/catalog\/search$/, /^\/v2\/catalog\/search-catalog-items$/, /^\/v2\/catalog\/batch-retrieve$/,
  /^\/v2\/orders\/search$/, /^\/v2\/orders\/batch-retrieve$/, /^\/v2\/inventory\/counts\/batch-retrieve$/,
];

class SquareError extends Error {
  constructor(status, body) {
    const first = body && body.errors && body.errors[0];
    super(`Square API ${status}: ${first ? `${first.code} ${first.detail || ''}` : 'request failed'}`);
    this.status = status; this.body = body;
  }
}

let callCount = 0;
function stats() { return { callCount }; }

function writesAllowed() {
  return config.square.allowWrites && settings.get('square').writesEnabled !== false;
}

function isRead(method, path) {
  if (method === 'GET') return true;
  if (method === 'POST') return READ_POST_PATHS.some((re) => re.test(path.split('?')[0]));
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(method, path, body, { allowWrite = false, retries = 3 } = {}) {
  if (!config.square.accessToken) throw new Error('SQUARE_ACCESS_TOKEN is not set');
  if (!isRead(method, path)) {
    if (!allowWrite || !writesAllowed()) {
      throw new Error('Blocked: Square write operations are disabled (read-only mode). Enable SQUARE_ALLOW_WRITES in .env and "Allow writes" in the dashboard.');
    }
  }
  const url = config.square.baseUrl + path;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      callCount++;
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${config.square.accessToken}`,
          'Square-Version': config.square.apiVersion,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : {};
      if (res.status === 429 || res.status >= 500) {
        lastErr = new SquareError(res.status, json);
        await sleep(1000 * Math.pow(2, attempt));
        continue;
      }
      if (!res.ok) throw new SquareError(res.status, json);
      return json;
    } catch (e) {
      if (e instanceof SquareError && e.status < 500 && e.status !== 429) throw e;
      lastErr = e;
      await sleep(1000 * Math.pow(2, attempt));
    }
  }
  throw lastErr;
}

const get = (path) => request('GET', path);
const post = (path, body) => request('POST', path, body);
const write = (method, path, body) => request(method, path, body, { allowWrite: true, retries: 0 });

module.exports = { request, get, post, write, writesAllowed, stats, SquareError };
