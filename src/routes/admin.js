'use strict';

const express = require('express');
const crypto = require('node:crypto');
const {
  randomId,
  randomToken,
  sha256,
  hmacSha256,
  hashPassword,
  generateLicenseKey,
  encryptPayload,
  decryptPayload,
  maskKey,
  canonicalVerifyMessage,
  slugify,
} = require('../crypto');
const { createAuthMiddleware, getClientIp, getBaseUrl } = require('../middleware');
const { isValidDiscordWebhook, sendDiscordWebhook } = require('../webhook');
const { generateOneLiner, generateLuauLoader, generateStandaloneSnippet } = require('../luaGenerator');
const { getEffectiveStatus } = require('./v1');
const { sanitizeAdmin } = require('./auth');

function formatKeyForAdmin(k, projectMap) {
  const effectiveStatus = getEffectiveStatus(k);
  return {
    ...k,
    effectiveStatus,
    projectName: projectMap.get(k.projectId)?.name || 'Unknown',
    boundDevices: Array.isArray(k.boundDevices) ? k.boundDevices : (k.hwid ? [k.hwid] : []),
  };
}

function canAccessProject(admin, projectId) {
  const role = admin.role || 'owner';
  if (role === 'owner' || role === 'admin') return true;
  const allowed = Array.isArray(admin.allowedProjectIds) ? admin.allowedProjectIds : [];
  return allowed.includes(projectId);
}

function requireRole(...roles) {
  return (req, res, next) => {
    const role = req.admin?.role || 'owner';
    if (!roles.includes(role)) {
      return res.status(403).json({
        ok: false,
        error: 'FORBIDDEN',
        message: `Requires ${roles.join(' or ')} role.`,
      });
    }
    next();
  };
}

function derivePassphraseKey(passphrase, saltHex) {
  return crypto.scryptSync(String(passphrase), Buffer.from(saltHex, 'hex'), 32);
}

function createAdminRouter(store, config) {
  const router = express.Router();
  const requireAdmin = createAuthMiddleware(store, config);
  router.use(requireAdmin);

  // ---- Real-Time Server-Sent Events (SSE) ----
  router.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event, payload) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // Ignore broken pipe
      }
    };

    sendEvent('ready', {
      ok: true,
      activeSessions: store.execSessions.size,
      serverTime: new Date().toISOString(),
    });

    const onLog = (entry) => {
      if (canAccessProject(req.admin, entry.projectId) || !entry.projectId) {
        sendEvent('log', entry);
      }
    };
    const onSessions = (info) => sendEvent('sessions', info);
    const keepAlive = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 25000);
    if (keepAlive.unref) keepAlive.unref();

    store.on('log', onLog);
    store.on('sessions', onSessions);

    req.on('close', () => {
      clearInterval(keepAlive);
      store.off('log', onLog);
      store.off('sessions', onSessions);
    });
  });

  // ---- Overview / Telemetry ----
  router.get('/overview', (req, res) => {
    const visibleProjects = store.data.projects.filter((p) => canAccessProject(req.admin, p.id));
    const visibleIds = new Set(visibleProjects.map((p) => p.id));
    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    const visibleKeys = store.data.keys.filter((k) => visibleIds.has(k.projectId));

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    let activeKeys = 0;
    let pausedKeys = 0;
    let bannedKeys = 0;
    let expiredKeys = 0;
    let totalExecutions = 0;
    const tiers = { lifetime: 0, premium: 0, standard: 0, trial: 0 };

    for (const k of visibleKeys) {
      const eff = getEffectiveStatus(k);
      if (eff === 'active') activeKeys++;
      else if (eff === 'paused') pausedKeys++;
      else if (eff === 'banned') bannedKeys++;
      else if (eff === 'expired') expiredKeys++;
      totalExecutions += k.executionCount || 0;
      tiers[k.tier] = (tiers[k.tier] || 0) + 1;
    }

    const last24h = now - dayMs;
    let blocked24h = 0;
    let auths24h = 0;
    for (const log of store.data.logs) {
      if (log.projectId && !visibleIds.has(log.projectId)) continue;
      const t = new Date(log.createdAt).getTime();
      if (t >= last24h) {
        if (log.type === 'auth_success') auths24h++;
        if (['auth_fail', 'hwid_mismatch', 'blacklist_hit', 'tamper_alert'].includes(log.type)) blocked24h++;
      }
    }

    const days = [];
    const bucket = new Map();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now - i * dayMs);
      const key = d.toISOString().slice(0, 10);
      const entry = { date: key, label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), allowed: 0, blocked: 0 };
      days.push(entry);
      bucket.set(key, entry);
    }
    for (const log of store.data.logs) {
      if (log.projectId && !visibleIds.has(log.projectId)) continue;
      const dateKey = String(log.createdAt || '').slice(0, 10);
      const b = bucket.get(dateKey);
      if (!b) continue;
      if (log.type === 'auth_success') b.allowed += 1;
      else if (['auth_fail', 'hwid_mismatch', 'blacklist_hit', 'tamper_alert'].includes(log.type)) b.blocked += 1;
    }

    res.json({
      ok: true,
      metrics: {
        totalKeys: visibleKeys.length,
        activeKeys,
        pausedKeys,
        bannedKeys,
        expiredKeys,
        activeProjects: visibleProjects.filter((p) => p.status === 'active').length,
        totalProjects: visibleProjects.length,
        totalScripts: store.data.scripts.filter((s) => visibleIds.has(s.projectId)).length,
        totalVariables: store.data.variables.filter((v) => visibleIds.has(v.projectId)).length,
        activeSessions: store.listExecutionSessions().filter((s) => visibleIds.has(s.projectId)).length,
        totalExecutions,
        auths24h,
        blocked24h,
        blacklistCount: store.data.blacklist.length,
      },
      tiers,
      timeline: days,
      recentLogs: store.data.logs
        .filter((l) => !l.projectId || visibleIds.has(l.projectId))
        .slice(0, 12)
        .map((l) => ({
          ...l,
          projectName: l.projectId ? projectMap.get(l.projectId)?.name || 'Unknown' : 'System',
        })),
      maintenanceMode: Boolean(store.data.settings.maintenanceMode),
      storageMode: store.storageMode,
    });
  });

  router.post('/seed-sample', requireRole('owner', 'admin'), (req, res) => {
    const result = store.seedSampleData();
    res.json({ ok: true, ...result });
  });

  // ---- Live Active Sessions ----
  router.get('/sessions', requireRole('owner', 'admin'), (req, res) => {
    res.json({ ok: true, sessions: store.listExecutionSessions() });
  });

  router.delete('/sessions/:id', requireRole('owner', 'admin'), (req, res) => {
    const killed = store.killExecutionSessionById(req.params.id);
    if (!killed) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Active session not found or already expired.' });
    }
    store.addLog({
      type: 'admin_login',
      status: 'warn',
      projectId: killed.projectId,
      keyPreview: killed.keyPreview,
      hwid: killed.hwid,
      ip: getClientIp(req),
      message: `Admin force-killed active Lua session (${killed.id}).`,
    });
    res.json({ ok: true });
  });

  // ---- Projects ----
  router.get('/projects', (req, res) => {
    const projects = store.data.projects
      .filter((p) => canAccessProject(req.admin, p.id))
      .map((p) => ({
        ...p,
        appSecret: req.admin.role === 'reseller' ? undefined : p.appSecret,
        checkpoints: p.checkpoints || {
          enabled: false,
          steps: 2,
          minSecondsPerStep: 5,
          keyDurationHours: 24,
          keyTier: 'trial',
          externalUrls: [],
        },
        keyCount: store.data.keys.filter((k) => k.projectId === p.id).length,
        scriptCount: store.data.scripts.filter((s) => s.projectId === p.id).length,
      }));
    res.json({ ok: true, projects });
  });

  router.post('/projects', requireRole('owner', 'admin'), (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 64);
    if (!name) {
      return res.status(400).json({ ok: false, error: 'INVALID_NAME', message: 'Project name is required.' });
    }
    const cp = req.body?.checkpoints || {};
    const project = {
      id: randomId('prj', 8),
      name,
      slug: slugify(name),
      description: String(req.body?.description || '').trim().slice(0, 280),
      appId: `vx_app_${randomToken(9).replace(/[^a-zA-Z0-9]/g, '').slice(0, 14).toLowerCase()}`,
      appSecret: randomToken(32),
      status: 'active',
      requireHwid: req.body?.requireHwid !== false,
      requireSignature: Boolean(req.body?.requireSignature),
      allowKeyless: Boolean(req.body?.allowKeyless),
      hwidResetCooldownHours: Math.max(0, Math.min(720, Number(req.body?.hwidResetCooldownHours ?? 24))),
      maxExecutionsPerHour: Math.max(1, Math.min(10000, Number(req.body?.maxExecutionsPerHour ?? 120))),
      scriptVersion: String(req.body?.scriptVersion || '1.0.0').trim().slice(0, 24),
      announcement: String(req.body?.announcement || '').trim().slice(0, 300),
      checkpoints: {
        enabled: Boolean(cp.enabled),
        steps: Math.max(1, Math.min(5, Number(cp.steps || 2))),
        minSecondsPerStep: Math.max(3, Math.min(120, Number(cp.minSecondsPerStep || 5))),
        keyDurationHours: Math.max(1, Math.min(720, Number(cp.keyDurationHours || 24))),
        keyTier: ['trial', 'standard', 'premium'].includes(cp.keyTier) ? cp.keyTier : 'trial',
        externalUrls: Array.isArray(cp.externalUrls)
          ? cp.externalUrls.map((u) => String(u).trim()).filter((u) => /^https?:\/\//.test(u)).slice(0, 5)
          : [],
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.data.projects.unshift(project);
    store.addLog({
      type: 'key_created',
      status: 'info',
      projectId: project.id,
      ip: getClientIp(req),
      message: `Created project "${project.name}".`,
    });
    store.saveNow();
    res.status(201).json({ ok: true, project });
  });

  router.patch('/projects/:id', requireRole('owner', 'admin'), (req, res) => {
    const project = store.data.projects.find((p) => p.id === req.params.id);
    if (!project) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Project not found.' });

    const body = req.body || {};
    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 64);
      if (!name) return res.status(400).json({ ok: false, error: 'INVALID_NAME', message: 'Project name cannot be empty.' });
      project.name = name;
      project.slug = slugify(name);
    }
    if (body.description !== undefined) project.description = String(body.description).trim().slice(0, 280);
    if (body.status === 'active' || body.status === 'disabled') project.status = body.status;
    if (body.requireHwid !== undefined) project.requireHwid = Boolean(body.requireHwid);
    if (body.requireSignature !== undefined) project.requireSignature = Boolean(body.requireSignature);
    if (body.allowKeyless !== undefined) project.allowKeyless = Boolean(body.allowKeyless);
    if (body.hwidResetCooldownHours !== undefined) {
      project.hwidResetCooldownHours = Math.max(0, Math.min(720, Number(body.hwidResetCooldownHours)));
    }
    if (body.scriptVersion !== undefined) project.scriptVersion = String(body.scriptVersion).trim().slice(0, 24);
    if (body.announcement !== undefined) project.announcement = String(body.announcement).trim().slice(0, 300);
    if (body.checkpoints && typeof body.checkpoints === 'object') {
      const cur = project.checkpoints || {};
      const cp = body.checkpoints;
      project.checkpoints = {
        enabled: cp.enabled !== undefined ? Boolean(cp.enabled) : Boolean(cur.enabled),
        steps: cp.steps !== undefined ? Math.max(1, Math.min(5, Number(cp.steps))) : (cur.steps || 2),
        minSecondsPerStep: cp.minSecondsPerStep !== undefined
          ? Math.max(3, Math.min(120, Number(cp.minSecondsPerStep)))
          : (cur.minSecondsPerStep || 5),
        keyDurationHours: cp.keyDurationHours !== undefined
          ? Math.max(1, Math.min(720, Number(cp.keyDurationHours)))
          : (cur.keyDurationHours || 24),
        keyTier: ['trial', 'standard', 'premium'].includes(cp.keyTier) ? cp.keyTier : (cur.keyTier || 'trial'),
        externalUrls: Array.isArray(cp.externalUrls)
          ? cp.externalUrls.map((u) => String(u).trim()).filter((u) => /^https?:\/\//.test(u)).slice(0, 5)
          : (cur.externalUrls || []),
      };
    }
    project.updatedAt = new Date().toISOString();

    store.saveNow();
    res.json({ ok: true, project });
  });

  router.post('/projects/:id/rotate-secret', requireRole('owner', 'admin'), (req, res) => {
    const project = store.data.projects.find((p) => p.id === req.params.id);
    if (!project) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Project not found.' });
    project.appSecret = randomToken(32);
    project.updatedAt = new Date().toISOString();
    store.addLog({
      type: 'key_updated',
      status: 'warn',
      projectId: project.id,
      ip: getClientIp(req),
      message: `Rotated HMAC appSecret for "${project.name}".`,
    });
    store.saveNow();
    res.json({ ok: true, project });
  });

  router.delete('/projects/:id', requireRole('owner'), (req, res) => {
    const idx = store.data.projects.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Project not found.' });
    const [removed] = store.data.projects.splice(idx, 1);
    store.data.keys = store.data.keys.filter((k) => k.projectId !== removed.id);
    store.data.scripts = store.data.scripts.filter((s) => s.projectId !== removed.id);
    store.data.variables = store.data.variables.filter((v) => v.projectId !== removed.id);
    store.addLog({
      type: 'key_deleted',
      status: 'warn',
      ip: getClientIp(req),
      message: `Deleted project "${removed.name}" and its keys/scripts/vars.`,
    });
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- License Keys (reseller-scoped with credit quota!) ----
  router.get('/keys', (req, res) => {
    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    const search = String(req.query.search || '').trim().toLowerCase();
    const projectId = String(req.query.projectId || '').trim();
    const status = String(req.query.status || '').trim();
    const tier = String(req.query.tier || '').trim();

    let items = store.data.keys
      .filter((k) => canAccessProject(req.admin, k.projectId))
      .map((k) => formatKeyForAdmin(k, projectMap));
    if (projectId) items = items.filter((k) => k.projectId === projectId);
    if (status) items = items.filter((k) => k.effectiveStatus === status);
    if (tier) items = items.filter((k) => k.tier === tier);
    if (search) {
      items = items.filter(
        (k) =>
          k.key.toLowerCase().includes(search) ||
          String(k.label || '').toLowerCase().includes(search) ||
          String(k.hwid || '').toLowerCase().includes(search) ||
          String(k.ip || '').toLowerCase().includes(search),
      );
    }

    res.json({ ok: true, keys: items, total: items.length });
  });

  router.post('/keys', (req, res) => {
    const body = req.body || {};
    const project = store.data.projects.find((p) => p.id === body.projectId) ||
      store.data.projects.find((p) => canAccessProject(req.admin, p.id));
    if (!project || !canAccessProject(req.admin, project.id)) {
      return res.status(403).json({ ok: false, error: 'NO_PROJECT', message: 'Select a project you have access to.' });
    }

    const quantity = Math.max(1, Math.min(100, Math.floor(Number(body.quantity || 1))));

    // Reseller credit check
    if (req.admin.role === 'reseller') {
      const avail = Number(req.admin.credits ?? 0);
      if (avail < quantity) {
        return res.status(403).json({
          ok: false,
          error: 'INSUFFICIENT_CREDITS',
          message: `Insufficient reseller credits (${avail} remaining, requested ${quantity}).`,
        });
      }
      req.admin.credits = avail - quantity;
    }

    const prefix = String(body.prefix || store.data.settings.defaultKeyPrefix || 'VOLTX').trim();
    const tier = ['standard', 'premium', 'lifetime', 'trial'].includes(body.tier) ? body.tier : 'standard';
    const label = String(body.label || '').trim().slice(0, 100);
    const maxDevices = Math.max(1, Math.min(20, Math.floor(Number(body.maxDevices || 1))));
    const customKey = quantity === 1 ? String(body.customKey || '').trim().toUpperCase().slice(0, 64) : '';
    const durationDays = body.durationDays !== undefined && body.durationDays !== '' && body.durationDays !== null
      ? Number(body.durationDays)
      : null;

    let expiresAt = null;
    if (tier !== 'lifetime') {
      if (body.expiresAt) {
        const dt = new Date(body.expiresAt);
        if (!Number.isNaN(dt.getTime())) expiresAt = dt.toISOString();
      } else if (Number.isFinite(durationDays) && durationDays > 0) {
        expiresAt = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
      }
    }

    const existingSet = new Set(store.data.keys.map((k) => k.key.toUpperCase()));
    const created = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < quantity; i++) {
      let keyVal = customKey || generateLicenseKey(prefix);
      let guard = 0;
      while (existingSet.has(keyVal.toUpperCase()) && guard < 10) {
        keyVal = generateLicenseKey(prefix);
        guard++;
      }
      if (existingSet.has(keyVal.toUpperCase())) {
        return res.status(409).json({ ok: false, error: 'DUPLICATE_KEY', message: 'A license key with that value already exists.' });
      }
      existingSet.add(keyVal.toUpperCase());

      const record = {
        id: randomId('key', 8),
        key: keyVal,
        projectId: project.id,
        label: quantity > 1 && label ? `${label} #${i + 1}` : label,
        tier,
        status: 'active',
        hwid: null,
        boundDevices: [],
        maxDevices,
        ip: null,
        executionCount: 0,
        expiresAt,
        lastUsedAt: null,
        lastHwidResetAt: null,
        createdBy: req.admin.email,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.data.keys.unshift(record);
      created.push(record);
    }

    store.addLog({
      type: 'key_created',
      status: 'success',
      projectId: project.id,
      keyPreview: quantity === 1 ? maskKey(created[0].key) : `${quantity} keys`,
      ip: getClientIp(req),
      message: `${req.admin.name || req.admin.email} generated ${quantity} ${tier} key(s) for "${project.name}".`,
    });
    if (store.data.settings.webhookEvents.keyCreated) {
      sendDiscordWebhook(store, {
        title: 'License Keys Generated',
        description: `Created **${quantity}** ${tier} key(s) for **${project.name}**.`,
        status: 'info',
      }).catch(() => {});
    }
    store.saveNow();

    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    res.status(201).json({
      ok: true,
      keys: created.map((k) => formatKeyForAdmin(k, projectMap)),
      rawKeys: created.map((k) => k.key),
      remainingCredits: req.admin.role === 'reseller' ? req.admin.credits : null,
    });
  });

  router.patch('/keys/:id', (req, res) => {
    const keyRecord = store.data.keys.find((k) => k.id === req.params.id);
    if (!keyRecord || !canAccessProject(req.admin, keyRecord.projectId)) {
      return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'License key not found.' });
    }

    const body = req.body || {};
    if (body.label !== undefined) keyRecord.label = String(body.label).trim().slice(0, 100);
    if (['standard', 'premium', 'lifetime', 'trial'].includes(body.tier) && req.admin.role !== 'reseller') {
      keyRecord.tier = body.tier;
      if (body.tier === 'lifetime' && body.expiresAt === undefined) {
        keyRecord.expiresAt = null;
      }
    }
    if (['active', 'paused', 'banned'].includes(body.status)) keyRecord.status = body.status;
    if (body.maxDevices !== undefined && req.admin.role !== 'reseller') {
      keyRecord.maxDevices = Math.max(1, Math.min(20, Math.floor(Number(body.maxDevices))));
    }
    if (body.expiresAt !== undefined && req.admin.role !== 'reseller') {
      keyRecord.expiresAt = body.expiresAt ? new Date(body.expiresAt).toISOString() : null;
    }
    if (body.extendDays && req.admin.role !== 'reseller') {
      const days = Number(body.extendDays);
      if (Number.isFinite(days) && days > 0) {
        const base = keyRecord.expiresAt && new Date(keyRecord.expiresAt).getTime() > Date.now()
          ? new Date(keyRecord.expiresAt).getTime()
          : Date.now();
        keyRecord.expiresAt = new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
      }
    }
    if (body.resetHwid) {
      keyRecord.hwid = null;
      keyRecord.boundDevices = [];
      keyRecord.lastHwidResetAt = new Date().toISOString();
    }
    keyRecord.updatedAt = new Date().toISOString();

    store.addLog({
      type: body.resetHwid ? 'hwid_reset' : 'key_updated',
      status: 'info',
      projectId: keyRecord.projectId,
      keyPreview: maskKey(keyRecord.key),
      ip: getClientIp(req),
      message: body.resetHwid
        ? 'Admin cleared HWID binding.'
        : `Updated license key (status: ${keyRecord.status}, tier: ${keyRecord.tier}).`,
    });
    store.saveNow();

    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    res.json({ ok: true, key: formatKeyForAdmin(keyRecord, projectMap) });
  });

  router.post('/keys/bulk', requireRole('owner', 'admin'), (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const action = String(req.body?.action || '');
    if (ids.length === 0) {
      return res.status(400).json({ ok: false, error: 'NO_IDS', message: 'Select at least one key.' });
    }
    const idSet = new Set(ids);
    let affected = 0;

    if (action === 'delete') {
      const before = store.data.keys.length;
      store.data.keys = store.data.keys.filter((k) => !idSet.has(k.id));
      affected = before - store.data.keys.length;
    } else if (['activate', 'pause', 'ban', 'reset_hwid'].includes(action)) {
      for (const k of store.data.keys) {
        if (!idSet.has(k.id)) continue;
        if (action === 'activate') k.status = 'active';
        if (action === 'pause') k.status = 'paused';
        if (action === 'ban') k.status = 'banned';
        if (action === 'reset_hwid') {
          k.hwid = null;
          k.boundDevices = [];
        }
        k.updatedAt = new Date().toISOString();
        affected++;
      }
    } else {
      return res.status(400).json({ ok: false, error: 'INVALID_ACTION', message: 'Unsupported bulk action.' });
    }

    store.addLog({
      type: action === 'delete' ? 'key_deleted' : 'key_updated',
      status: action === 'delete' || action === 'ban' ? 'warn' : 'info',
      ip: getClientIp(req),
      message: `Bulk action "${action}" applied to ${affected} key(s).`,
    });
    store.saveNow();
    res.json({ ok: true, affected });
  });

  router.delete('/keys/:id', requireRole('owner', 'admin'), (req, res) => {
    const idx = store.data.keys.findIndex((k) => k.id === req.params.id);
    if (idx === -1) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'License key not found.' });
    const [removed] = store.data.keys.splice(idx, 1);
    store.addLog({
      type: 'key_deleted',
      status: 'warn',
      projectId: removed.projectId,
      keyPreview: maskKey(removed.key),
      ip: getClientIp(req),
      message: 'Deleted license key.',
    });
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- Encrypted Lua Scripts (with protection toggles) ----
  router.get('/scripts', requireRole('owner', 'admin'), (req, res) => {
    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    const baseUrl = getBaseUrl(req, config);
    const scripts = store.data.scripts.map((s) => {
      const project = projectMap.get(s.projectId);
      let code = '';
      try {
        code = decryptPayload(s.encryptedPayload, config.masterKey);
      } catch {
        code = '-- Unable to decrypt script payload';
      }
      return {
        id: s.id,
        projectId: s.projectId,
        projectName: project?.name || 'Unknown',
        name: s.name,
        version: s.version,
        description: s.description,
        sha256Hash: s.sha256Hash,
        sizeBytes: s.sizeBytes,
        loaderToken: s.loaderToken,
        isLoaderEnabled: Boolean(s.isLoaderEnabled),
        protection: s.protection || { minify: false, encodeStrings: false, watermark: true, antiTamper: false },
        executionCount: s.executionCount || 0,
        code,
        oneLiner: generateOneLiner({ baseUrl, loaderToken: s.loaderToken }),
        luauLoader: project ? generateLuauLoader({ baseUrl, project, script: s }) : '',
        standaloneSnippet: project ? generateStandaloneSnippet({ baseUrl, project }) : '',
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      };
    });
    res.json({ ok: true, scripts });
  });

  router.post('/scripts', requireRole('owner', 'admin'), (req, res) => {
    const body = req.body || {};
    const project = store.data.projects.find((p) => p.id === body.projectId) || store.data.projects[0];
    if (!project) {
      return res.status(400).json({ ok: false, error: 'NO_PROJECT', message: 'Create a project before adding a script.' });
    }
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) return res.status(400).json({ ok: false, error: 'INVALID_NAME', message: 'Script name is required.' });
    const code = String(body.code || '-- Volt X protected script\nprint("Hello from Volt X!")\n');
    const nowIso = new Date().toISOString();
    const prot = body.protection || {};
    const script = {
      id: randomId('scr', 8),
      projectId: project.id,
      name,
      version: String(body.version || '1.0.0').trim().slice(0, 24),
      description: String(body.description || '').trim().slice(0, 240),
      encryptedPayload: encryptPayload(code, config.masterKey),
      sha256Hash: sha256(code),
      sizeBytes: Buffer.byteLength(code, 'utf8'),
      loaderToken: `ldr_${randomToken(18)}`,
      isLoaderEnabled: body.isLoaderEnabled !== false,
      protection: {
        minify: Boolean(prot.minify),
        encodeStrings: Boolean(prot.encodeStrings),
        watermark: prot.watermark !== false,
        antiTamper: Boolean(prot.antiTamper),
      },
      executionCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.data.scripts.unshift(script);
    store.addLog({
      type: 'key_created',
      status: 'info',
      projectId: project.id,
      ip: getClientIp(req),
      message: `Added encrypted script "${script.name}" (v${script.version}).`,
    });
    store.saveNow();

    const baseUrl = getBaseUrl(req, config);
    res.status(201).json({
      ok: true,
      script: {
        ...script,
        encryptedPayload: undefined,
        projectName: project.name,
        code,
        oneLiner: generateOneLiner({ baseUrl, loaderToken: script.loaderToken }),
        luauLoader: generateLuauLoader({ baseUrl, project, script }),
        standaloneSnippet: generateStandaloneSnippet({ baseUrl, project }),
      },
    });
  });

  router.patch('/scripts/:id', requireRole('owner', 'admin'), (req, res) => {
    const script = store.data.scripts.find((s) => s.id === req.params.id);
    if (!script) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Script not found.' });
    const body = req.body || {};

    if (body.name !== undefined) script.name = String(body.name).trim().slice(0, 80) || script.name;
    if (body.version !== undefined) script.version = String(body.version).trim().slice(0, 24);
    if (body.description !== undefined) script.description = String(body.description).trim().slice(0, 240);
    if (body.isLoaderEnabled !== undefined) script.isLoaderEnabled = Boolean(body.isLoaderEnabled);
    if (body.protection && typeof body.protection === 'object') {
      const cur = script.protection || {};
      script.protection = {
        minify: body.protection.minify !== undefined ? Boolean(body.protection.minify) : Boolean(cur.minify),
        encodeStrings: body.protection.encodeStrings !== undefined ? Boolean(body.protection.encodeStrings) : Boolean(cur.encodeStrings),
        watermark: body.protection.watermark !== undefined ? Boolean(body.protection.watermark) : (cur.watermark !== false),
        antiTamper: body.protection.antiTamper !== undefined ? Boolean(body.protection.antiTamper) : Boolean(cur.antiTamper),
      };
    }
    if (body.code !== undefined) {
      const code = String(body.code);
      script.encryptedPayload = encryptPayload(code, config.masterKey);
      script.sha256Hash = sha256(code);
      script.sizeBytes = Buffer.byteLength(code, 'utf8');
    }
    if (body.rotateToken) {
      script.loaderToken = `ldr_${randomToken(18)}`;
    }
    script.updatedAt = new Date().toISOString();
    store.saveNow();

    const project = store.data.projects.find((p) => p.id === script.projectId);
    const baseUrl = getBaseUrl(req, config);
    const code = decryptPayload(script.encryptedPayload, config.masterKey);
    res.json({
      ok: true,
      script: {
        ...script,
        encryptedPayload: undefined,
        projectName: project?.name || 'Unknown',
        code,
        oneLiner: generateOneLiner({ baseUrl, loaderToken: script.loaderToken }),
        luauLoader: project ? generateLuauLoader({ baseUrl, project, script }) : '',
        standaloneSnippet: project ? generateStandaloneSnippet({ baseUrl, project }) : '',
      },
    });
  });

  router.delete('/scripts/:id', requireRole('owner', 'admin'), (req, res) => {
    const idx = store.data.scripts.findIndex((s) => s.id === req.params.id);
    if (idx === -1) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Script not found.' });
    store.data.scripts.splice(idx, 1);
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- Remote Server-Side Variables ----
  router.get('/variables', requireRole('owner', 'admin'), (req, res) => {
    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    const variables = store.data.variables.map((v) => {
      let value = v.value;
      if (v.isSecret && v.encryptedValue) {
        try {
          value = decryptPayload(v.encryptedValue, config.masterKey);
        } catch {
          value = '';
        }
      }
      return {
        id: v.id,
        projectId: v.projectId,
        projectName: projectMap.get(v.projectId)?.name || 'Unknown',
        name: v.name,
        value,
        isSecret: Boolean(v.isSecret),
        createdAt: v.createdAt,
        updatedAt: v.updatedAt,
      };
    });
    res.json({ ok: true, variables });
  });

  router.post('/variables', requireRole('owner', 'admin'), (req, res) => {
    const body = req.body || {};
    const project = store.data.projects.find((p) => p.id === body.projectId) || store.data.projects[0];
    if (!project) return res.status(400).json({ ok: false, error: 'NO_PROJECT', message: 'Create a project first.' });
    const name = String(body.name || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64);
    if (!name) return res.status(400).json({ ok: false, error: 'INVALID_NAME', message: 'Variable name is required.' });
    const isSecret = Boolean(body.isSecret);
    const valStr = String(body.value ?? '');
    const nowIso = new Date().toISOString();

    const record = {
      id: randomId('var', 8),
      projectId: project.id,
      name,
      value: isSecret ? null : valStr,
      isSecret,
      encryptedValue: isSecret ? encryptPayload(valStr, config.masterKey) : null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.data.variables.unshift(record);
    store.saveNow();
    res.status(201).json({
      ok: true,
      variable: { ...record, encryptedValue: undefined, value: valStr, projectName: project.name },
    });
  });

  router.delete('/variables/:id', requireRole('owner', 'admin'), (req, res) => {
    const idx = store.data.variables.findIndex((v) => v.id === req.params.id);
    if (idx === -1) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Variable not found.' });
    store.data.variables.splice(idx, 1);
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- Anti-Leak Trace Lookup ----
  router.get('/traces', requireRole('owner', 'admin'), (req, res) => {
    const q = String(req.query.q || '').trim().toUpperCase();
    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    let items = store.data.traces;
    if (q) {
      items = items.filter(
        (t) =>
          String(t.traceId || '').toUpperCase().includes(q) ||
          String(t.keyPreview || '').toUpperCase().includes(q) ||
          String(t.hwid || '').toUpperCase().includes(q),
      );
    }
    res.json({
      ok: true,
      traces: items.slice(0, 100).map((t) => ({
        ...t,
        projectName: projectMap.get(t.projectId)?.name || 'Unknown',
      })),
    });
  });

  // ---- Team & Reseller Accounts (Owner Only) ----
  router.get('/team', requireRole('owner'), (req, res) => {
    res.json({ ok: true, team: store.data.admins.map(sanitizeAdmin) });
  });

  router.post('/team', requireRole('owner'), (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim().slice(0, 60);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const role = ['admin', 'reseller'].includes(body.role) ? body.role : 'reseller';
    const credits = role === 'reseller' ? Math.max(0, Math.floor(Number(body.credits || 0))) : null;
    const allowedProjectIds = Array.isArray(body.allowedProjectIds) ? body.allowedProjectIds.map(String) : [];

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ ok: false, error: 'INVALID_INPUT', message: 'Valid name and email are required.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ ok: false, error: 'WEAK_PASSWORD', message: 'Password must be at least 8 characters.' });
    }
    if (store.data.admins.some((a) => a.email === email)) {
      return res.status(409).json({ ok: false, error: 'EMAIL_EXISTS', message: 'An account with this email already exists.' });
    }

    const member = {
      id: randomId('adm', 8),
      name,
      email,
      role,
      credits,
      allowedProjectIds,
      passwordHash: hashPassword(password),
      totpEnabled: false,
      totpSecret: null,
      recoveryCodeHashes: [],
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
    };
    store.data.admins.push(member);
    store.saveNow();
    res.status(201).json({ ok: true, member: sanitizeAdmin(member) });
  });

  router.patch('/team/:id', requireRole('owner'), (req, res) => {
    const member = store.data.admins.find((a) => a.id === req.params.id);
    if (!member) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Member not found.' });
    if (member.role === 'owner') {
      return res.status(400).json({ ok: false, error: 'OWNER_LOCKED', message: 'Cannot downgrade the owner account.' });
    }
    if (req.body?.credits !== undefined && member.role === 'reseller') {
      member.credits = Math.max(0, Math.floor(Number(req.body.credits)));
    }
    if (req.body?.addCredits !== undefined && member.role === 'reseller') {
      member.credits = Math.max(0, Number(member.credits || 0) + Math.floor(Number(req.body.addCredits)));
    }
    if (Array.isArray(req.body?.allowedProjectIds)) {
      member.allowedProjectIds = req.body.allowedProjectIds.map(String);
    }
    store.saveNow();
    res.json({ ok: true, member: sanitizeAdmin(member) });
  });

  router.delete('/team/:id', requireRole('owner'), (req, res) => {
    const idx = store.data.admins.findIndex((a) => a.id === req.params.id);
    if (idx === -1) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Member not found.' });
    if (store.data.admins[idx].role === 'owner') {
      return res.status(400).json({ ok: false, error: 'OWNER_LOCKED', message: 'Cannot delete the owner account.' });
    }
    const [removed] = store.data.admins.splice(idx, 1);
    store.data.sessions = store.data.sessions.filter((s) => s.adminId !== removed.id);
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- Storefront Orders ----
  router.get('/orders', requireRole('owner', 'admin'), (req, res) => {
    res.json({
      ok: true,
      orders: store.data.storeOrders.slice(0, 100),
      webhookSecret: store.data.settings.storeWebhookSecret,
    });
  });

  router.post('/orders/rotate-secret', requireRole('owner'), (req, res) => {
    store.data.settings.storeWebhookSecret = `whs_${randomToken(24)}`;
    store.saveNow();
    res.json({ ok: true, webhookSecret: store.data.settings.storeWebhookSecret });
  });

  // ---- Blacklist ----
  router.get('/blacklist', requireRole('owner', 'admin'), (req, res) => {
    res.json({ ok: true, blacklist: store.data.blacklist });
  });

  router.post('/blacklist', requireRole('owner', 'admin'), (req, res) => {
    const type = ['hwid', 'ip', 'label'].includes(req.body?.type) ? req.body.type : 'hwid';
    const value = String(req.body?.value || '').trim().slice(0, 128);
    if (!value) return res.status(400).json({ ok: false, error: 'MISSING_VALUE', message: 'Enter an HWID, IP, or label value to block.' });

    const entry = {
      id: randomId('blk', 8),
      type,
      value,
      reason: String(req.body?.reason || '').trim().slice(0, 200),
      expiresAt: req.body?.expiresAt ? new Date(req.body.expiresAt).toISOString() : null,
      createdBy: req.admin.name || req.admin.email,
      createdAt: new Date().toISOString(),
    };
    store.data.blacklist.unshift(entry);
    store.addLog({
      type: 'blacklist_hit',
      status: 'warn',
      ip: getClientIp(req),
      message: `Added ${type.toUpperCase()} blacklist rule: ${value}.`,
    });
    store.saveNow();
    res.status(201).json({ ok: true, entry });
  });

  router.delete('/blacklist/:id', requireRole('owner', 'admin'), (req, res) => {
    const idx = store.data.blacklist.findIndex((b) => b.id === req.params.id);
    if (idx === -1) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Blacklist entry not found.' });
    store.data.blacklist.splice(idx, 1);
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- Audit Logs ----
  router.get('/logs', requireRole('owner', 'admin'), (req, res) => {
    const projectMap = new Map(store.data.projects.map((p) => [p.id, p]));
    const type = String(req.query.type || '').trim();
    const status = String(req.query.status || '').trim();
    const search = String(req.query.search || '').trim().toLowerCase();
    const limit = Math.max(10, Math.min(500, Number(req.query.limit || 150)));

    let items = store.data.logs;
    if (type) items = items.filter((l) => l.type === type);
    if (status) items = items.filter((l) => l.status === status);
    if (search) {
      items = items.filter(
        (l) =>
          String(l.message || '').toLowerCase().includes(search) ||
          String(l.keyPreview || '').toLowerCase().includes(search) ||
          String(l.hwid || '').toLowerCase().includes(search) ||
          String(l.ip || '').toLowerCase().includes(search),
      );
    }

    res.json({
      ok: true,
      logs: items.slice(0, limit).map((l) => ({
        ...l,
        projectName: l.projectId ? projectMap.get(l.projectId)?.name || 'Unknown' : 'System',
      })),
      total: items.length,
    });
  });

  router.delete('/logs', requireRole('owner', 'admin'), (req, res) => {
    store.data.logs = [];
    store.addLog({
      type: 'admin_login',
      status: 'info',
      ip: getClientIp(req),
      message: `Audit logs cleared by ${req.admin.email}.`,
    });
    store.saveNow();
    res.json({ ok: true });
  });

  // ---- Settings & Webhook ----
  router.get('/settings', requireRole('owner', 'admin'), (req, res) => {
    res.json({ ok: true, settings: store.data.settings, storageMode: store.storageMode });
  });

  router.patch('/settings', requireRole('owner', 'admin'), (req, res) => {
    const body = req.body || {};
    const s = store.data.settings;
    if (body.siteName !== undefined) s.siteName = String(body.siteName).trim().slice(0, 40) || 'Volt X';
    if (body.maintenanceMode !== undefined) s.maintenanceMode = Boolean(body.maintenanceMode);
    if (body.autoBlacklistOnTamper !== undefined) s.autoBlacklistOnTamper = Boolean(body.autoBlacklistOnTamper);
    if (body.maintenanceMessage !== undefined) s.maintenanceMessage = String(body.maintenanceMessage).trim().slice(0, 280);
    if (body.globalAnnouncement !== undefined) s.globalAnnouncement = String(body.globalAnnouncement).trim().slice(0, 280);
    if (body.defaultKeyPrefix !== undefined) {
      s.defaultKeyPrefix = String(body.defaultKeyPrefix).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'VOLTX';
    }
    if (body.webhookUrl !== undefined) {
      const trimmed = String(body.webhookUrl).trim();
      if (trimmed && !isValidDiscordWebhook(trimmed)) {
        return res.status(400).json({
          ok: false,
          error: 'INVALID_WEBHOOK',
          message: 'Webhook URL must be a valid https://discord.com/api/webhooks/... endpoint.',
        });
      }
      s.webhookUrl = trimmed;
    }
    if (body.webhookEvents && typeof body.webhookEvents === 'object') {
      for (const k of ['authFail', 'hwidMismatch', 'tamperAlert', 'blacklistHit', 'keyCreated', 'storeOrder']) {
        if (body.webhookEvents[k] !== undefined) s.webhookEvents[k] = Boolean(body.webhookEvents[k]);
      }
    }
    store.saveNow();
    res.json({ ok: true, settings: s });
  });

  router.post('/settings/test-webhook', requireRole('owner', 'admin'), async (req, res) => {
    if (!store.data.settings.webhookUrl) {
      return res.status(400).json({ ok: false, error: 'NO_WEBHOOK', message: 'Save a Discord webhook URL first.' });
    }
    const result = await sendDiscordWebhook(store, {
      title: 'Volt X Webhook Connected',
      description: 'Test alert triggered from the Volt X Admin Console.',
      status: 'success',
      fields: [{ name: 'Triggered By', value: req.admin.email, inline: true }],
    });
    if (!result.ok) {
      return res.status(502).json({
        ok: false,
        error: 'WEBHOOK_FAILED',
        message: `Discord returned status ${result.status || result.error || 'error'}.`,
      });
    }
    res.json({ ok: true, message: 'Test webhook delivered to Discord.' });
  });

  // ---- Encrypted Backup & Restore (Owner Only) ----
  router.post('/backup/export', requireRole('owner'), (req, res) => {
    const passphrase = String(req.body?.passphrase || '');
    const snapshot = store.exportSnapshot();
    if (passphrase) {
      const salt = crypto.randomBytes(16).toString('hex');
      const key = derivePassphraseKey(passphrase, salt);
      const cipher = encryptPayload(JSON.stringify(snapshot), key);
      return res.json({
        ok: true,
        encrypted: true,
        backup: {
          format: 'voltx-encrypted-backup-v1',
          createdAt: new Date().toISOString(),
          salt,
          cipher,
        },
      });
    }
    res.json({
      ok: true,
      encrypted: false,
      backup: {
        format: 'voltx-backup-v1',
        createdAt: new Date().toISOString(),
        data: snapshot,
      },
    });
  });

  router.post('/backup/restore', requireRole('owner'), (req, res) => {
    const backup = req.body?.backup;
    const passphrase = String(req.body?.passphrase || '');
    if (!backup || typeof backup !== 'object') {
      return res.status(400).json({ ok: false, error: 'INVALID_BACKUP', message: 'Provide a valid Volt X backup JSON object.' });
    }

    let snapshot = null;
    try {
      if (backup.format === 'voltx-encrypted-backup-v1') {
        if (!passphrase) {
          return res.status(400).json({ ok: false, error: 'PASSPHRASE_REQUIRED', message: 'Enter the backup passphrase to decrypt.' });
        }
        const key = derivePassphraseKey(passphrase, backup.salt);
        snapshot = JSON.parse(decryptPayload(backup.cipher, key));
      } else if (backup.format === 'voltx-backup-v1' && backup.data) {
        snapshot = backup.data;
      } else {
        throw new Error('Unrecognized backup format.');
      }
    } catch {
      return res.status(400).json({ ok: false, error: 'RESTORE_FAILED', message: 'Could not decrypt or parse backup file.' });
    }

    store.restoreSnapshot(snapshot);
    res.json({ ok: true, message: 'Backup restored successfully.' });
  });

  // ---- Interactive HMAC Sign Helper for API Simulator ----
  router.post('/simulator/sign', requireRole('owner', 'admin'), (req, res) => {
    const { projectId, key = '', hwid = '', nonce = '', timestamp = '' } = req.body || {};
    const project = store.data.projects.find((p) => p.id === projectId);
    if (!project) return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Project not found.' });
    const canonical = canonicalVerifyMessage({ appId: project.appId, key, hwid, nonce, timestamp });
    const signature = hmacSha256(project.appSecret, canonical);
    res.json({ ok: true, canonical, signature, appId: project.appId });
  });

  return router;
}

module.exports = { createAdminRouter };
