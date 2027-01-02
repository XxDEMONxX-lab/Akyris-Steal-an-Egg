'use strict';

const express = require('express');
const { randomId, hashPassword, verifyPassword } = require('../crypto');
const { getClientIp, createRateLimiter, createAuthMiddleware, parseCookies } = require('../middleware');

function sanitizeAdmin(admin) {
  return {
    id: admin.id,
    name: admin.name,
    email: admin.email,
    role: admin.role,
    createdAt: admin.createdAt,
    lastLoginAt: admin.lastLoginAt,
  };
}

function setSessionCookie(res, config, token, expiresAt) {
  const maxAge = Math.max(60, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  res.cookie(config.sessionCookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction && process.env.COOKIE_SECURE === 'true',
    maxAge: maxAge * 1000,
    path: '/',
  });
}

function clearSessionCookie(res, config) {
  res.clearCookie(config.sessionCookieName, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
  });
}

function createAuthRouter(store, config) {
  const router = express.Router();
  const requireAdmin = createAuthMiddleware(store, config);
  const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'admin_auth' });

  router.get('/status', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.sessionCookieName] || '';
    const found = token ? store.findSessionByToken(token) : null;
    res.json({
      ok: true,
      setupRequired: store.data.admins.length === 0,
      authenticated: Boolean(found),
      admin: found ? sanitizeAdmin(found.admin) : null,
      siteName: store.data.settings.siteName,
    });
  });

  // First-run owner registration — permanently locked once an admin exists
  router.post('/setup', authLimiter, (req, res) => {
    if (store.data.admins.length > 0) {
      return res.status(403).json({
        ok: false,
        error: 'SETUP_LOCKED',
        message: 'Initial setup has already been completed. Please sign in instead.',
      });
    }

    const name = String(req.body?.name || 'Owner').trim().slice(0, 60);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const seedSample = Boolean(req.body?.seedSample !== false);

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ ok: false, error: 'INVALID_EMAIL', message: 'Enter a valid email address.' });
    }
    if (password.length < 8) {
      return res.status(400).json({
        ok: false,
        error: 'WEAK_PASSWORD',
        message: 'Password must be at least 8 characters long.',
      });
    }

    const admin = {
      id: randomId('adm', 8),
      name: name || 'Owner',
      email,
      role: 'owner',
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    };
    store.data.admins.push(admin);

    if (seedSample) {
      store.seedSampleData();
    }

    const ip = getClientIp(req);
    const { token, expiresAt } = store.createSession(admin.id, {
      ip,
      userAgent: req.headers['user-agent'],
    });

    store.addLog({
      type: 'admin_login',
      status: 'success',
      ip,
      message: `Owner account created and signed in (${email}).`,
    });
    store.saveNow();

    setSessionCookie(res, config, token, expiresAt);
    res.status(201).json({
      ok: true,
      token,
      expiresAt,
      admin: sanitizeAdmin(admin),
    });
  });

  router.post('/login', authLimiter, (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const ip = getClientIp(req);

    if (!email || !password) {
      return res.status(400).json({
        ok: false,
        error: 'MISSING_CREDENTIALS',
        message: 'Email and password are required.',
      });
    }

    const admin = store.data.admins.find((a) => a.email === email);
    if (!admin || !verifyPassword(password, admin.passwordHash)) {
      store.addLog({
        type: 'admin_login',
        status: 'error',
        ip,
        message: `Failed console sign-in attempt for ${email}.`,
      });
      return res.status(401).json({
        ok: false,
        error: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
    }

    admin.lastLoginAt = new Date().toISOString();
    const { token, expiresAt } = store.createSession(admin.id, {
      ip,
      userAgent: req.headers['user-agent'],
    });

    store.addLog({
      type: 'admin_login',
      status: 'success',
      ip,
      message: `Console sign-in successful (${email}).`,
    });
    store.scheduleSave();

    setSessionCookie(res, config, token, expiresAt);
    res.json({
      ok: true,
      token,
      expiresAt,
      admin: sanitizeAdmin(admin),
    });
  });

  router.post('/logout', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[config.sessionCookieName] || '';
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const token = cookieToken || bearer;
    if (token) store.deleteSessionByToken(token);
    clearSessionCookie(res, config);
    res.json({ ok: true });
  });

  router.get('/me', requireAdmin, (req, res) => {
    res.json({
      ok: true,
      admin: sanitizeAdmin(req.admin),
      session: {
        id: req.adminSession.id,
        createdAt: req.adminSession.createdAt,
        expiresAt: req.adminSession.expiresAt,
      },
    });
  });

  router.post('/change-password', requireAdmin, (req, res) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');

    if (!verifyPassword(currentPassword, req.admin.passwordHash)) {
      return res.status(400).json({
        ok: false,
        error: 'WRONG_PASSWORD',
        message: 'Current password is incorrect.',
      });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({
        ok: false,
        error: 'WEAK_PASSWORD',
        message: 'New password must be at least 8 characters long.',
      });
    }

    req.admin.passwordHash = hashPassword(newPassword);
    // Invalidate other sessions for safety
    store.data.sessions = store.data.sessions.filter((s) => s.id === req.adminSession.id);
    store.addLog({
      type: 'admin_login',
      status: 'info',
      ip: getClientIp(req),
      message: `Password updated for ${req.admin.email}. Other sessions revoked.`,
    });
    store.saveNow();

    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  return router;
}

module.exports = { createAuthRouter, sanitizeAdmin };
