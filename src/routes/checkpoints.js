'use strict';

const express = require('express');
const { randomId, randomToken, generateLicenseKey, maskKey } = require('../crypto');
const { getClientIp, createRateLimiter } = require('../middleware');

function createCheckpointsRouter(store) {
  const router = express.Router();
  const limiter = createRateLimiter({ windowMs: 60 * 1000, max: 40, keyPrefix: 'checkpoints' });

  // Public list of projects that have checkpoint free-key enabled
  router.get('/projects', (req, res) => {
    const items = store.data.projects
      .filter((p) => p.status === 'active' && p.checkpoints && p.checkpoints.enabled)
      .map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
        description: p.description,
        steps: Math.max(1, Math.min(5, Number(p.checkpoints.steps || 2))),
        minSecondsPerStep: Math.max(3, Math.min(120, Number(p.checkpoints.minSecondsPerStep || 5))),
        keyDurationHours: Math.max(1, Math.min(720, Number(p.checkpoints.keyDurationHours || 24))),
        keyTier: p.checkpoints.keyTier || 'trial',
        externalUrls: Array.isArray(p.checkpoints.externalUrls) ? p.checkpoints.externalUrls : [],
      }));
    res.json({ ok: true, projects: items });
  });

  // Start an anti-bypass checkpoint session
  router.post('/start', limiter, (req, res) => {
    const projectId = String(req.body?.projectId || '').trim();
    const project = store.data.projects.find((p) => p.id === projectId || p.slug === projectId);
    if (!project || project.status !== 'active' || !project.checkpoints?.enabled) {
      return res.status(404).json({ ok: false, error: 'CHECKPOINT_UNAVAILABLE', message: 'Key system is not enabled for this project.' });
    }

    const totalSteps = Math.max(1, Math.min(5, Number(project.checkpoints.steps || 2)));
    const minSeconds = Math.max(3, Math.min(120, Number(project.checkpoints.minSecondsPerStep || 5)));
    const now = Date.now();
    const token = `vx_cp_${randomToken(20)}`;
    const session = {
      projectId: project.id,
      stepIndex: 1,
      totalSteps,
      minSeconds,
      stepReadyAt: now + minSeconds * 1000,
      createdAt: now,
      expiresAt: now + 20 * 60 * 1000,
      ip: getClientIp(req),
      completed: false,
      issuedKey: null,
    };
    store.checkpointSessions.set(token, session);

    const extUrls = Array.isArray(project.checkpoints.externalUrls) ? project.checkpoints.externalUrls : [];
    res.json({
      ok: true,
      token,
      projectName: project.name,
      currentStep: session.stepIndex,
      totalSteps: session.totalSteps,
      waitSeconds: minSeconds,
      readyAt: new Date(session.stepReadyAt).toISOString(),
      externalUrl: extUrls[0] || null,
    });
  });

  // Advance step after server-verified wait time; mint key on final step
  router.post('/advance', limiter, (req, res) => {
    const token = String(req.body?.token || '').trim();
    const session = store.checkpointSessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
      store.checkpointSessions.delete(token);
      return res.status(401).json({ ok: false, error: 'SESSION_EXPIRED', message: 'Checkpoint session expired. Please start again.' });
    }
    if (session.completed) {
      return res.json({ ok: true, completed: true, key: session.issuedKey });
    }
    const now = Date.now();
    if (now < session.stepReadyAt) {
      const wait = Math.ceil((session.stepReadyAt - now) / 1000);
      return res.status(429).json({
        ok: false,
        error: 'TOO_FAST',
        message: `Anti-bypass guard active. Wait ${wait} more second(s) before continuing.`,
        remainingSeconds: wait,
      });
    }

    const project = store.data.projects.find((p) => p.id === session.projectId);
    if (!project || project.status !== 'active') {
      store.checkpointSessions.delete(token);
      return res.status(404).json({ ok: false, error: 'PROJECT_UNAVAILABLE', message: 'Project is no longer active.' });
    }

    if (session.stepIndex < session.totalSteps) {
      session.stepIndex += 1;
      session.stepReadyAt = now + session.minSeconds * 1000;
      const extUrls = Array.isArray(project.checkpoints.externalUrls) ? project.checkpoints.externalUrls : [];
      return res.json({
        ok: true,
        completed: false,
        currentStep: session.stepIndex,
        totalSteps: session.totalSteps,
        waitSeconds: session.minSeconds,
        readyAt: new Date(session.stepReadyAt).toISOString(),
        externalUrl: extUrls[session.stepIndex - 1] || null,
      });
    }

    // Completed all steps — mint temporary key
    const durationHours = Math.max(1, Math.min(720, Number(project.checkpoints.keyDurationHours || 24)));
    const keyTier = ['trial', 'standard', 'premium'].includes(project.checkpoints.keyTier) ? project.checkpoints.keyTier : 'trial';
    const keyVal = generateLicenseKey(store.data.settings.defaultKeyPrefix || 'VOLTX');
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(now + durationHours * 3600 * 1000).toISOString();

    const record = {
      id: randomId('key', 8),
      key: keyVal,
      projectId: project.id,
      label: `Checkpoint (${durationHours}h)`,
      tier: keyTier,
      status: 'active',
      hwid: null,
      boundDevices: [],
      maxDevices: 1,
      ip: session.ip,
      executionCount: 0,
      expiresAt,
      lastUsedAt: null,
      lastHwidResetAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.data.keys.unshift(record);
    session.completed = true;
    session.issuedKey = keyVal;

    store.addLog({
      type: 'key_created',
      status: 'success',
      projectId: project.id,
      keyPreview: maskKey(keyVal),
      ip: getClientIp(req),
      message: `Checkpoint key minted (${durationHours}h ${keyTier}).`,
    });
    store.scheduleSave();

    res.json({
      ok: true,
      completed: true,
      key: keyVal,
      projectName: project.name,
      tier: keyTier,
      expiresAt,
      durationHours,
    });
  });

  return router;
}

module.exports = { createCheckpointsRouter };
