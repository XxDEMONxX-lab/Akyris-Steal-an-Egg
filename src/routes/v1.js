'use strict';

const express = require('express');
const {
  randomId,
  sha256,
  hmacSha256,
  safeEqual,
  decryptPayload,
  generateLicenseKey,
  maskKey,
  canonicalVerifyMessage,
  canonicalResponseMessage,
} = require('../crypto');
const { getClientIp, createRateLimiter, getBaseUrl } = require('../middleware');
const { sendDiscordWebhook } = require('../webhook');
const { generateLuauLoader } = require('../luaGenerator');
const { createTraceId, protectLuaPayload } = require('../luaProtect');

function checkBlacklist(store, { hwid, ip, label }) {
  const now = Date.now();
  for (const entry of store.data.blacklist) {
    if (entry.expiresAt && new Date(entry.expiresAt).getTime() <= now) continue;
    const val = String(entry.value || '').toLowerCase();
    if (!val) continue;
    if (entry.type === 'hwid' && hwid && String(hwid).toLowerCase() === val) return entry;
    if (entry.type === 'ip' && ip && String(ip).toLowerCase() === val) return entry;
    if (entry.type === 'label' && label && String(label).toLowerCase().includes(val)) return entry;
  }
  return null;
}

function getEffectiveStatus(keyRecord) {
  if (keyRecord.status === 'banned') return 'banned';
  if (keyRecord.status === 'paused') return 'paused';
  if (keyRecord.expiresAt && new Date(keyRecord.expiresAt).getTime() <= Date.now()) {
    return 'expired';
  }
  return 'active';
}

function createV1Router(store, config) {
  const router = express.Router();
  const apiLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 90, keyPrefix: 'v1_api' });
  const statusLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, keyPrefix: 'v1_status' });
  const resetLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 10, keyPrefix: 'v1_reset' });

  router.get('/health', (req, res) => {
    const activeProjects = store.data.projects.filter((p) => p.status === 'active').length;
    res.json({
      ok: true,
      service: 'Volt X Auth System',
      version: config.version,
      storage: store.storageMode,
      status: store.data.settings.maintenanceMode ? 'maintenance' : 'operational',
      maintenanceMode: Boolean(store.data.settings.maintenanceMode),
      activeProjects,
      activeSessions: store.execSessions.size,
      serverTime: Math.floor(Date.now() / 1000),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  // Safe public lookup for landing page Key Checker (never exposes HWID, IP, or secrets)
  router.post('/status', statusLimiter, (req, res) => {
    const keyInput = String(req.body?.key || '').trim();
    if (!keyInput || keyInput.length < 4) {
      return res.status(400).json({ ok: false, error: 'INVALID_INPUT', message: 'Enter a valid license key.' });
    }

    const record = store.data.keys.find((k) => k.key.toUpperCase() === keyInput.toUpperCase());
    if (!record) {
      return res.status(404).json({ ok: false, valid: false, status: 'not_found', message: 'License key not found.' });
    }

    const project = store.data.projects.find((p) => p.id === record.projectId);
    const effectiveStatus = getEffectiveStatus(record);
    const remainingSeconds = record.expiresAt
      ? Math.max(0, Math.floor((new Date(record.expiresAt).getTime() - Date.now()) / 1000))
      : null;

    let hwidResetAvailableAt = null;
    if (project && record.lastHwidResetAt && project.hwidResetCooldownHours > 0) {
      const readyMs = new Date(record.lastHwidResetAt).getTime() + project.hwidResetCooldownHours * 3600 * 1000;
      if (readyMs > Date.now()) hwidResetAvailableAt = new Date(readyMs).toISOString();
    }

    res.json({
      ok: true,
      valid: effectiveStatus === 'active',
      status: effectiveStatus,
      projectName: project ? project.name : 'Unknown Project',
      tier: record.tier,
      expiresAt: record.expiresAt,
      remainingSeconds,
      devicesBound: Array.isArray(record.boundDevices) ? record.boundDevices.length : (record.hwid ? 1 : 0),
      maxDevices: record.maxDevices || 1,
      hwidResetAvailableAt,
      keyPreview: maskKey(record.key),
    });
  });

  // Step 1: Single-use anti-replay challenge nonce
  router.post('/challenge', apiLimiter, (req, res) => {
    const appId = String(req.body?.appId || req.headers['x-voltx-app'] || '').trim();
    if (!appId) {
      return res.status(400).json({ ok: false, error: 'MISSING_APP_ID', message: 'appId is required.' });
    }
    const project = store.data.projects.find((p) => p.appId === appId);
    if (!project) {
      return res.status(404).json({ ok: false, error: 'PROJECT_NOT_FOUND', message: 'Unknown project appId.' });
    }
    if (project.status !== 'active') {
      return res.status(403).json({ ok: false, error: 'PROJECT_DISABLED', message: 'This project is currently disabled.' });
    }

    const challenge = store.issueNonce(project.appId);
    res.json({
      ok: true,
      appId: project.appId,
      nonce: challenge.nonce,
      serverTime: challenge.serverTime,
      expiresIn: challenge.expiresIn,
      requireSignature: Boolean(project.requireSignature),
      requireHwid: Boolean(project.requireHwid),
    });
  });

  // Step 2: License verification + HWID binding + HMAC-SHA256 signature verification
  router.post('/verify', apiLimiter, (req, res) => {
    const ip = getClientIp(req);
    const appId = String(req.body?.appId || req.headers['x-voltx-app'] || '').trim();
    const keyInput = String(req.body?.key || '').trim();
    const hwid = String(req.body?.hwid || '').trim().slice(0, 128);
    const nonce = String(req.body?.nonce || '').trim();
    const timestamp = req.body?.timestamp;
    const clientSignature = String(req.body?.signature || req.headers['x-voltx-signature'] || '').trim();
    const serverTime = Math.floor(Date.now() / 1000);

    if (store.data.settings.maintenanceMode) {
      return res.status(503).json({
        ok: false,
        valid: false,
        status: 'maintenance',
        message: store.data.settings.maintenanceMessage || 'Service under maintenance.',
        serverTime,
      });
    }

    if (!appId) {
      return res.status(400).json({ ok: false, valid: false, status: 'missing_app_id', message: 'appId is required.' });
    }

    const project = store.data.projects.find((p) => p.appId === appId);
    if (!project) {
      store.addLog({
        type: 'auth_fail',
        status: 'error',
        ip,
        hwid: hwid || null,
        message: `Verify rejected: unknown appId "${appId.slice(0, 32)}".`,
      });
      return res.status(404).json({ ok: false, valid: false, status: 'project_not_found', message: 'Unknown project appId.' });
    }

    if (project.status !== 'active') {
      return res.status(403).json({ ok: false, valid: false, status: 'project_disabled', message: 'Project authentication is disabled.' });
    }

    const blk = checkBlacklist(store, { hwid, ip });
    if (blk) {
      store.addLog({
        type: 'blacklist_hit',
        status: 'error',
        projectId: project.id,
        keyPreview: keyInput ? maskKey(keyInput) : null,
        hwid: hwid || null,
        ip,
        message: `Blocked blacklisted ${blk.type.toUpperCase()} (${blk.reason || 'Banned'}).`,
      });
      if (store.data.settings.webhookEvents.blacklistHit) {
        sendDiscordWebhook(store, {
          title: 'Blacklist Triggered',
          description: `A blacklisted ${blk.type.toUpperCase()} attempted authentication.`,
          status: 'error',
          fields: [
            { name: 'Project', value: project.name, inline: true },
            { name: 'IP', value: ip, inline: true },
            { name: 'Reason', value: blk.reason || 'None provided', inline: false },
          ],
        }).catch(() => {});
      }
      return res.status(403).json({
        ok: false,
        valid: false,
        status: 'blacklisted',
        message: `Access denied: ${blk.reason || 'Your device or IP is blacklisted.'}`,
        serverTime,
      });
    }

    if (project.requireSignature || nonce) {
      if (!nonce) {
        return res.status(400).json({
          ok: false,
          valid: false,
          status: 'missing_nonce',
          message: 'A challenge nonce from /api/v1/challenge is required.',
          serverTime,
        });
      }
      const nonceCheck = store.consumeNonce(nonce, project.appId);
      if (!nonceCheck.ok) {
        store.addLog({
          type: 'tamper_alert',
          status: 'warn',
          projectId: project.id,
          keyPreview: keyInput ? maskKey(keyInput) : null,
          hwid: hwid || null,
          ip,
          message: `Anti-replay nonce rejected (${nonceCheck.reason}).`,
        });
        return res.status(401).json({
          ok: false,
          valid: false,
          status: 'invalid_nonce',
          message: `Challenge nonce rejected (${nonceCheck.reason}). Request a fresh nonce.`,
          serverTime,
        });
      }
    }

    if (project.requireSignature || clientSignature) {
      const tsNum = Number(timestamp);
      if (!Number.isFinite(tsNum) || Math.abs(serverTime - tsNum) > 180) {
        store.addLog({
          type: 'tamper_alert',
          status: 'warn',
          projectId: project.id,
          keyPreview: keyInput ? maskKey(keyInput) : null,
          hwid: hwid || null,
          ip,
          message: 'Timestamp skew exceeded 180s window on signed request.',
        });
        return res.status(401).json({
          ok: false,
          valid: false,
          status: 'timestamp_expired',
          message: 'Request timestamp outside allowed 180s clock window.',
          serverTime,
        });
      }

      const canonical = canonicalVerifyMessage({
        appId: project.appId,
        key: keyInput,
        hwid,
        nonce,
        timestamp: tsNum,
      });
      const expectedSig = hmacSha256(project.appSecret, canonical);
      if (!safeEqual(clientSignature, expectedSig)) {
        store.addLog({
          type: 'tamper_alert',
          status: 'error',
          projectId: project.id,
          keyPreview: keyInput ? maskKey(keyInput) : null,
          hwid: hwid || null,
          ip,
          message: 'HMAC-SHA256 signature verification failed (possible request tampering).',
        });
        if (store.data.settings.webhookEvents.tamperAlert) {
          sendDiscordWebhook(store, {
            title: 'Tamper Alert — Invalid Signature',
            description: 'HMAC-SHA256 verification failed on a Lua auth request.',
            status: 'error',
            fields: [
              { name: 'Project', value: project.name, inline: true },
              { name: 'IP', value: ip, inline: true },
              { name: 'Key', value: maskKey(keyInput), inline: true },
            ],
          }).catch(() => {});
        }
        return res.status(401).json({
          ok: false,
          valid: false,
          status: 'invalid_signature',
          message: 'Request signature verification failed.',
          serverTime,
        });
      }
    }

    if (project.allowKeyless && !keyInput) {
      const execSess = store.createExecutionSession({
        keyId: null,
        keyPreview: 'KEYLESS',
        projectId: project.id,
        hwid: hwid || null,
        ip,
      });
      const keyHash = sha256('keyless');
      const signature = hmacSha256(
        project.appSecret,
        canonicalResponseMessage({
          valid: true,
          status: 'active',
          keyHash,
          nonce,
          serverTime,
          sessionToken: execSess.sessionToken,
        }),
      );
      store.addLog({
        type: 'auth_success',
        status: 'success',
        projectId: project.id,
        keyPreview: 'KEYLESS',
        hwid: hwid || null,
        ip,
        message: 'Keyless access granted for project.',
      });
      return res.json({
        ok: true,
        valid: true,
        status: 'active',
        tier: 'keyless',
        expiresAt: null,
        remainingSeconds: null,
        sessionToken: execSess.sessionToken,
        sessionExpiresAt: execSess.expiresAt,
        scriptVersion: project.scriptVersion,
        announcement: project.announcement || store.data.settings.globalAnnouncement || '',
        serverTime,
        nonce: nonce || null,
        signature,
      });
    }

    if (!keyInput) {
      return res.status(400).json({ ok: false, valid: false, status: 'missing_key', message: 'License key is required.' });
    }

    const keyRecord = store.data.keys.find(
      (k) => k.projectId === project.id && k.key.toUpperCase() === keyInput.toUpperCase(),
    );
    if (!keyRecord) {
      store.addLog({
        type: 'auth_fail',
        status: 'error',
        projectId: project.id,
        keyPreview: maskKey(keyInput),
        hwid: hwid || null,
        ip,
        message: 'License key not found for this project.',
      });
      if (store.data.settings.webhookEvents.authFail) {
        sendDiscordWebhook(store, {
          title: 'Failed Key Verification',
          description: `Unknown key submitted to **${project.name}**.`,
          status: 'warn',
          fields: [
            { name: 'Key', value: maskKey(keyInput), inline: true },
            { name: 'IP', value: ip, inline: true },
          ],
        }).catch(() => {});
      }
      return res.status(401).json({
        ok: false,
        valid: false,
        status: 'invalid_key',
        message: 'Invalid license key for this project.',
        serverTime,
      });
    }

    const labelBlk = checkBlacklist(store, { label: keyRecord.label });
    if (labelBlk) {
      store.addLog({
        type: 'blacklist_hit',
        status: 'error',
        projectId: project.id,
        keyPreview: maskKey(keyRecord.key),
        hwid: hwid || null,
        ip,
        message: `Blocked by label blacklist rule (${labelBlk.reason || 'Banned'}).`,
      });
      return res.status(403).json({
        ok: false,
        valid: false,
        status: 'blacklisted',
        message: 'Access denied by policy.',
        serverTime,
      });
    }

    const effectiveStatus = getEffectiveStatus(keyRecord);
    if (effectiveStatus !== 'active') {
      store.addLog({
        type: 'auth_fail',
        status: effectiveStatus === 'banned' ? 'error' : 'warn',
        projectId: project.id,
        keyPreview: maskKey(keyRecord.key),
        hwid: hwid || null,
        ip,
        message: `License rejected: status is ${effectiveStatus}.`,
      });
      return res.status(403).json({
        ok: false,
        valid: false,
        status: effectiveStatus,
        message:
          effectiveStatus === 'expired'
            ? 'Your license key has expired.'
            : effectiveStatus === 'paused'
              ? 'Your license key is currently paused.'
              : 'Your license key has been banned.',
        expiresAt: keyRecord.expiresAt,
        serverTime,
      });
    }

    if (project.requireHwid) {
      if (!hwid) {
        return res.status(400).json({
          ok: false,
          valid: false,
          status: 'missing_hwid',
          message: 'A hardware identifier (hwid) is required by this project.',
          serverTime,
        });
      }
      const devices = Array.isArray(keyRecord.boundDevices)
        ? keyRecord.boundDevices
        : keyRecord.hwid
          ? [keyRecord.hwid]
          : [];
      const maxDevices = Math.max(1, Number(keyRecord.maxDevices || 1));
      if (!devices.includes(hwid)) {
        if (devices.length >= maxDevices) {
          store.addLog({
            type: 'hwid_mismatch',
            status: 'warn',
            projectId: project.id,
            keyPreview: maskKey(keyRecord.key),
            hwid,
            ip,
            message: `HWID mismatch: key already bound to ${devices.length}/${maxDevices} device(s).`,
          });
          if (store.data.settings.webhookEvents.hwidMismatch) {
            sendDiscordWebhook(store, {
              title: 'HWID Mismatch Blocked',
              description: `A different device tried to use a bound key on **${project.name}**.`,
              status: 'warn',
              fields: [
                { name: 'Key', value: maskKey(keyRecord.key), inline: true },
                { name: 'Incoming HWID', value: hwid.slice(0, 64), inline: true },
                { name: 'IP', value: ip, inline: true },
              ],
            }).catch(() => {});
          }
          return res.status(403).json({
            ok: false,
            valid: false,
            status: 'hwid_mismatch',
            message: `HWID mismatch. Maximum ${maxDevices} bound device(s) reached. Request an HWID reset.`,
            serverTime,
          });
        }
        devices.push(hwid);
        keyRecord.boundDevices = devices;
        if (!keyRecord.hwid) keyRecord.hwid = hwid;
      }
    } else if (hwid && !keyRecord.hwid) {
      keyRecord.hwid = hwid;
      keyRecord.boundDevices = [hwid];
    }

    keyRecord.executionCount = (keyRecord.executionCount || 0) + 1;
    keyRecord.lastUsedAt = new Date().toISOString();
    keyRecord.ip = ip;
    keyRecord.updatedAt = new Date().toISOString();

    const execSess = store.createExecutionSession({
      keyId: keyRecord.id,
      keyPreview: maskKey(keyRecord.key),
      projectId: project.id,
      hwid: hwid || null,
      ip,
    });

    const keyHash = sha256(keyRecord.key);
    const signature = hmacSha256(
      project.appSecret,
      canonicalResponseMessage({
        valid: true,
        status: 'active',
        keyHash,
        nonce,
        serverTime,
        sessionToken: execSess.sessionToken,
      }),
    );

    const remainingSeconds = keyRecord.expiresAt
      ? Math.max(0, Math.floor((new Date(keyRecord.expiresAt).getTime() - Date.now()) / 1000))
      : null;

    store.addLog({
      type: 'auth_success',
      status: 'success',
      projectId: project.id,
      keyPreview: maskKey(keyRecord.key),
      hwid: hwid || null,
      ip,
      message: `Authenticated (${keyRecord.tier}) — execution #${keyRecord.executionCount}.`,
    });
    store.scheduleSave();

    res.json({
      ok: true,
      valid: true,
      status: 'active',
      tier: keyRecord.tier,
      label: keyRecord.label || null,
      expiresAt: keyRecord.expiresAt,
      remainingSeconds,
      executionCount: keyRecord.executionCount,
      devicesBound: (keyRecord.boundDevices || []).length,
      maxDevices: keyRecord.maxDevices || 1,
      sessionToken: execSess.sessionToken,
      sessionExpiresAt: execSess.expiresAt,
      scriptVersion: project.scriptVersion,
      announcement: project.announcement || store.data.settings.globalAnnouncement || '',
      serverTime,
      nonce: nonce || null,
      signature,
    });
  });

  // Live session heartbeat
  router.post('/heartbeat', apiLimiter, (req, res) => {
    const sessionToken = String(req.body?.sessionToken || '').trim();
    const hwid = String(req.body?.hwid || '').trim();
    const sess = store.getExecutionSession(sessionToken);
    if (!sess) {
      return res.status(401).json({ ok: false, valid: false, status: 'session_expired', message: 'Session expired or revoked.' });
    }
    if (sess.hwid && hwid && sess.hwid !== hwid) {
      return res.status(403).json({ ok: false, valid: false, status: 'hwid_mismatch', message: 'Session HWID mismatch.' });
    }
    if (sess.keyId) {
      const keyRecord = store.data.keys.find((k) => k.id === sess.keyId);
      if (!keyRecord) {
        return res.status(403).json({ ok: false, valid: false, status: 'key_deleted', message: 'License key no longer exists.' });
      }
      const eff = getEffectiveStatus(keyRecord);
      if (eff !== 'active') {
        return res.status(403).json({ ok: false, valid: false, status: eff, message: `License key is ${eff}.` });
      }
    }
    store.touchExecutionSession(sess.hash);
    res.json({ ok: true, valid: true, status: 'active', serverTime: Math.floor(Date.now() / 1000) });
  });

  // Server-side remote variables (accessible only with an active sessionToken)
  router.post('/vars', apiLimiter, (req, res) => {
    const sessionToken = String(req.body?.sessionToken || '').trim();
    const names = Array.isArray(req.body?.names) ? req.body.names.map((n) => String(n)) : null;
    const sess = store.getExecutionSession(sessionToken);
    if (!sess) {
      return res.status(401).json({ ok: false, error: 'INVALID_SESSION', message: 'Valid sessionToken required.' });
    }

    const vars = {};
    for (const v of store.data.variables) {
      if (v.projectId !== sess.projectId) continue;
      if (names && !names.includes(v.name)) continue;
      try {
        vars[v.name] = v.isSecret && v.encryptedValue
          ? decryptPayload(v.encryptedValue, config.masterKey)
          : v.value;
      } catch {
        vars[v.name] = null;
      }
    }
    res.json({ ok: true, variables: vars });
  });

  // Anti-HTTP-spy / tamper alert reporting from protected Lua loaders
  router.post('/tamper', apiLimiter, (req, res) => {
    const ip = getClientIp(req);
    const reason = String(req.body?.reason || 'unknown_tamper').trim().slice(0, 120);
    const sessionToken = String(req.body?.sessionToken || '').trim();
    const appId = String(req.body?.appId || req.headers['x-voltx-app'] || '').trim();
    const hwid = String(req.body?.hwid || '').trim().slice(0, 128);
    const sess = sessionToken ? store.getExecutionSession(sessionToken) : null;
    const project = sess
      ? store.data.projects.find((p) => p.id === sess.projectId)
      : store.data.projects.find((p) => p.appId === appId);

    const targetHwid = hwid || sess?.hwid || null;
    store.addLog({
      type: 'tamper_alert',
      status: 'error',
      projectId: project?.id || null,
      keyPreview: sess?.keyPreview || null,
      hwid: targetHwid,
      ip,
      message: `Client anti-tamper triggered: ${reason}.`,
    });

    if (store.data.settings.autoBlacklistOnTamper && targetHwid) {
      const exists = store.data.blacklist.some((b) => b.type === 'hwid' && b.value === targetHwid);
      if (!exists) {
        store.data.blacklist.unshift({
          id: randomId('blk', 8),
          type: 'hwid',
          value: targetHwid,
          reason: `Auto-banned by anti-tamper (${reason})`,
          expiresAt: null,
          createdBy: 'Anti-Tamper',
          createdAt: new Date().toISOString(),
        });
      }
    }

    if (store.data.settings.webhookEvents.tamperAlert) {
      sendDiscordWebhook(store, {
        title: 'Client Anti-Tamper Alert',
        description: `Detected tampering attempt: \`${reason}\``,
        status: 'error',
        fields: [
          { name: 'Project', value: project?.name || 'Unknown', inline: true },
          { name: 'HWID', value: targetHwid || 'Unknown', inline: true },
          { name: 'IP', value: ip, inline: true },
        ],
      }).catch(() => {});
    }

    if (sess) {
      store.killExecutionSessionById(sess.id);
    }

    res.json({ ok: true, recorded: true });
  });

  // Self-service HWID reset respecting project cooldown
  router.post('/hwid-reset', resetLimiter, (req, res) => {
    const ip = getClientIp(req);
    const keyInput = String(req.body?.key || '').trim();
    if (!keyInput) {
      return res.status(400).json({ ok: false, error: 'MISSING_KEY', message: 'License key is required.' });
    }
    const keyRecord = store.data.keys.find((k) => k.key.toUpperCase() === keyInput.toUpperCase());
    if (!keyRecord) {
      return res.status(404).json({ ok: false, error: 'KEY_NOT_FOUND', message: 'License key not found.' });
    }
    const project = store.data.projects.find((p) => p.id === keyRecord.projectId);
    const eff = getEffectiveStatus(keyRecord);
    if (eff !== 'active') {
      return res.status(403).json({ ok: false, error: eff.toUpperCase(), message: `Cannot reset HWID while key status is ${eff}.` });
    }
    const cooldownHours = project ? Number(project.hwidResetCooldownHours ?? 24) : 24;
    if (keyRecord.lastHwidResetAt && cooldownHours > 0) {
      const nextAllowed = new Date(keyRecord.lastHwidResetAt).getTime() + cooldownHours * 3600 * 1000;
      if (nextAllowed > Date.now()) {
        const minsLeft = Math.ceil((nextAllowed - Date.now()) / 60000);
        return res.status(429).json({
          ok: false,
          error: 'COOLDOWN_ACTIVE',
          message: `HWID reset cooldown active. Try again in ${minsLeft} minute(s).`,
          nextAllowedAt: new Date(nextAllowed).toISOString(),
        });
      }
    }

    keyRecord.hwid = null;
    keyRecord.boundDevices = [];
    keyRecord.lastHwidResetAt = new Date().toISOString();
    keyRecord.updatedAt = new Date().toISOString();
    store.addLog({
      type: 'hwid_reset',
      status: 'info',
      projectId: keyRecord.projectId,
      keyPreview: maskKey(keyRecord.key),
      ip,
      message: 'Self-service HWID reset completed.',
    });
    store.scheduleSave();

    res.json({
      ok: true,
      message: 'HWID binding cleared. Your next launch will bind your current device.',
      nextAllowedAt: cooldownHours > 0 ? new Date(Date.now() + cooldownHours * 3600 * 1000).toISOString() : null,
    });
  });

  // Storefront webhook listener (Sellix / Sellpass / Payhip / Stripe / Generic)
  router.post('/webhooks/store/:secret', apiLimiter, (req, res) => {
    const providedSecret = String(req.params.secret || '');
    const expectedSecret = store.data.settings.storeWebhookSecret || '';
    if (!expectedSecret || !safeEqual(providedSecret, expectedSecret)) {
      return res.status(401).json({ ok: false, error: 'INVALID_WEBHOOK_SECRET', message: 'Invalid storefront webhook secret.' });
    }

    const body = req.body || {};
    const projectId = String(body.projectId || req.query.projectId || '').trim();
    const project = store.data.projects.find((p) => p.id === projectId || p.slug === projectId) || store.data.projects[0];
    if (!project) {
      return res.status(400).json({ ok: false, error: 'NO_PROJECT', message: 'No active project available to mint key.' });
    }

    const provider = String(body.provider || body.event || 'generic').slice(0, 40);
    const buyer = String(body.email || body.customer_email || body.buyer || body.data?.customer_email || 'Store Buyer').slice(0, 100);
    const tierRaw = String(body.tier || req.query.tier || 'premium').toLowerCase();
    const tier = ['standard', 'premium', 'lifetime', 'trial'].includes(tierRaw) ? tierRaw : 'premium';
    const days = Number(body.durationDays || req.query.days || (tier === 'lifetime' ? 0 : 30));
    const quantity = Math.max(1, Math.min(20, Number(body.quantity || 1)));
    const expiresAt = tier === 'lifetime' || days <= 0 ? null : new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();

    const minted = [];
    const nowIso = new Date().toISOString();
    for (let i = 0; i < quantity; i++) {
      const keyVal = generateLicenseKey(store.data.settings.defaultKeyPrefix || 'VOLTX');
      store.data.keys.unshift({
        id: randomId('key', 8),
        key: keyVal,
        projectId: project.id,
        label: `Order: ${buyer}`,
        tier,
        status: 'active',
        hwid: null,
        boundDevices: [],
        maxDevices: tier === 'lifetime' ? 2 : 1,
        ip: null,
        executionCount: 0,
        expiresAt,
        lastUsedAt: null,
        lastHwidResetAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      minted.push(keyVal);
    }

    store.recordOrder({
      provider,
      buyer,
      projectId: project.id,
      projectName: project.name,
      tier,
      quantity,
      keys: minted.map(maskKey),
    });

    store.addLog({
      type: 'key_created',
      status: 'success',
      projectId: project.id,
      keyPreview: minted.length === 1 ? maskKey(minted[0]) : `${minted.length} keys`,
      ip: getClientIp(req),
      message: `Storefront webhook (${provider}) minted ${minted.length} ${tier} key(s) for ${buyer}.`,
    });

    if (store.data.settings.webhookEvents.storeOrder) {
      sendDiscordWebhook(store, {
        title: 'Storefront Order Fulfilled',
        description: `Auto-minted **${minted.length}** ${tier} key(s) for **${project.name}**.`,
        status: 'success',
        fields: [
          { name: 'Provider', value: provider, inline: true },
          { name: 'Buyer', value: buyer, inline: true },
        ],
      }).catch(() => {});
    }

    store.saveNow();
    res.status(201).json({ ok: true, keys: minted, project: project.name, tier, expiresAt });
  });

  // Serves dynamic Luau bootstrap loader for a given script loaderToken
  router.get('/loader/:loaderToken', apiLimiter, (req, res) => {
    const token = String(req.params.loaderToken || '').trim();
    const script = store.data.scripts.find((s) => s.loaderToken === token);
    if (!script || !script.isLoaderEnabled) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(404).send('warn("[Volt X] Loader not found or disabled.")');
    }
    const project = store.data.projects.find((p) => p.id === script.projectId);
    if (!project || project.status !== 'active') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(403).send('warn("[Volt X] Project is currently disabled.")');
    }
    const baseUrl = getBaseUrl(req, config);
    const loaderCode = generateLuauLoader({ baseUrl, project, script });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(loaderCode);
  });

  // Delivers decrypted + protected Lua payload (minify, string-encode, watermark, anti-tamper)
  router.post('/execute/:loaderToken', apiLimiter, (req, res) => {
    const ip = getClientIp(req);
    const token = String(req.params.loaderToken || '').trim();
    const sessionToken = String(req.body?.sessionToken || '').trim();
    const hwid = String(req.body?.hwid || '').trim();

    const script = store.data.scripts.find((s) => s.loaderToken === token);
    if (!script || !script.isLoaderEnabled) {
      return res.status(404).json({ ok: false, error: 'SCRIPT_NOT_FOUND', message: 'Script loader not found or disabled.' });
    }
    const sess = store.getExecutionSession(sessionToken);
    if (!sess) {
      return res.status(401).json({ ok: false, error: 'INVALID_SESSION', message: 'Valid sessionToken required to retrieve script payload.' });
    }
    if (sess.projectId !== script.projectId) {
      return res.status(403).json({ ok: false, error: 'PROJECT_MISMATCH', message: 'Session token does not belong to this script project.' });
    }
    if (sess.hwid && hwid && sess.hwid !== hwid) {
      return res.status(403).json({ ok: false, error: 'HWID_MISMATCH', message: 'HWID mismatch during payload delivery.' });
    }

    const project = store.data.projects.find((p) => p.id === script.projectId);
    let rawCode = '';
    try {
      rawCode = decryptPayload(script.encryptedPayload, config.masterKey);
    } catch {
      return res.status(500).json({ ok: false, error: 'DECRYPT_FAILED', message: 'Failed to decrypt stored script payload.' });
    }

    const prot = script.protection || { watermark: true, minify: false, encodeStrings: false, antiTamper: false };
    let traceId = null;
    if (prot.watermark) {
      traceId = createTraceId(config.masterKey, {
        keyId: sess.keyId,
        projectId: script.projectId,
        hwid: hwid || sess.hwid || '',
        issuedAt: Date.now(),
      });
      store.recordTrace({
        traceId,
        projectId: script.projectId,
        scriptId: script.id,
        keyId: sess.keyId,
        keyPreview: sess.keyPreview,
        hwid: hwid || sess.hwid || null,
        ip,
      });
    }

    const finalCode = protectLuaPayload(rawCode, {
      minify: Boolean(prot.minify),
      encodeStrings: Boolean(prot.encodeStrings),
      watermark: Boolean(prot.watermark),
      antiTamper: Boolean(prot.antiTamper),
      traceId,
      baseUrl: getBaseUrl(req, config),
      appId: project?.appId || '',
      sessionToken,
      hwid: hwid || sess.hwid || '',
    });

    script.executionCount = (script.executionCount || 0) + 1;
    script.updatedAt = new Date().toISOString();
    store.addLog({
      type: 'script_loaded',
      status: 'success',
      projectId: script.projectId,
      keyPreview: sess.keyPreview || null,
      hwid: hwid || sess.hwid || null,
      ip,
      message: `Delivered "${script.name}" v${script.version}${traceId ? ` [${traceId}]` : ''}.`,
    });
    store.scheduleSave();

    res.setHeader('X-VoltX-SHA256', sha256(finalCode));
    if (traceId) res.setHeader('X-VoltX-Trace', traceId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      name: script.name,
      version: script.version,
      sha256: sha256(finalCode),
      traceId,
      code: finalCode,
    });
  });

  return router;
}

module.exports = { createV1Router, getEffectiveStatus };
