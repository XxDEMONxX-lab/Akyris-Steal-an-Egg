'use strict';

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0 && req.app.get('trust proxy')) {
    return forwarded.split(',')[0].trim();
  }
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return ip.replace(/^::ffff:/, '');
}

function createRateLimiter({ windowMs = 60 * 1000, max = 60, keyPrefix = 'global' } = {}) {
  const buckets = new Map();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, Math.max(30 * 1000, windowMs));
  if (cleanup.unref) cleanup.unref();

  return (req, res, next) => {
    const ip = getClientIp(req);
    const id = `${keyPrefix}:${ip}`;
    const now = Date.now();
    let bucket = buckets.get(id);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(id, bucket);
    }
    bucket.count += 1;

    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      return res.status(429).json({
        ok: false,
        error: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down and try again.',
        retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000),
      });
    }
    next();
  };
}

function createAuthMiddleware(store, config) {
  return (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    let token = cookies[config.sessionCookieName] || '';
    const authHeader = req.headers.authorization || '';
    if (!token && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }

    const found = store.findSessionByToken(token);
    if (!found) {
      return res.status(401).json({
        ok: false,
        error: 'UNAUTHORIZED',
        message: 'Authentication required. Please sign in to the Volt X console.',
      });
    }

    req.admin = found.admin;
    req.adminSession = found.session;
    req.sessionToken = token;
    next();
  };
}

function getBaseUrl(req, config) {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  const proto = req.app.get('trust proxy') && req.headers['x-forwarded-proto']
    ? String(req.headers['x-forwarded-proto']).split(',')[0].trim()
    : req.protocol;
  const host = req.get('host') || `localhost:${config.port}`;
  return `${proto}://${host}`;
}

module.exports = {
  parseCookies,
  getClientIp,
  createRateLimiter,
  createAuthMiddleware,
  getBaseUrl,
};
