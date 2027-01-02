'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  randomId,
  randomToken,
  sha256,
  hashPassword,
  generateLicenseKey,
  encryptPayload,
  slugify,
} = require('./crypto');
const { SqliteSnapshotAdapter } = require('./sqliteStore');

const MAX_LOGS = 5000;
const MAX_TRACES = 2500;
const MAX_ORDERS = 1000;

function createEmptyState() {
  return {
    meta: {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
    },
    settings: {
      siteName: 'Volt X',
      maintenanceMode: false,
      maintenanceMessage: 'Volt X authentication services are temporarily undergoing maintenance.',
      globalAnnouncement: '',
      defaultKeyPrefix: 'VOLTX',
      webhookUrl: '',
      autoBlacklistOnTamper: false,
      storeWebhookSecret: `whs_${randomToken(24)}`,
      webhookEvents: {
        authFail: true,
        hwidMismatch: true,
        tamperAlert: true,
        blacklistHit: true,
        keyCreated: false,
        storeOrder: true,
      },
    },
    admins: [],
    sessions: [],
    projects: [],
    keys: [],
    scripts: [],
    variables: [],
    traces: [],
    storeOrders: [],
    blacklist: [],
    logs: [],
  };
}

class VoltStore extends EventEmitter {
  constructor(config) {
    super();
    this.setMaxListeners(100);
    this.config = config;
    this.filePath = config.storeFile;
    this.storageMode = config.storageMode === 'sqlite' ? 'sqlite' : 'json';
    this.sqlite = null;
    if (this.storageMode === 'sqlite') {
      this.sqlite = new SqliteSnapshotAdapter(config.sqliteFile);
    }

    this.data = this._load();
    this.nonces = new Map(); // nonce -> { appId, createdAt, expiresAt }
    this.execSessions = new Map(); // sessionTokenHash -> { keyId, keyPreview, projectId, hwid, ip, createdAt, expiresAt, lastHeartbeatAt }
    this.checkpointSessions = new Map(); // cpToken -> { projectId, stepIndex, totalSteps, stepReadyAt, createdAt, expiresAt, ip, completed, issuedKey }

    this._saveTimer = null;
    this._writing = false;
    this._pendingWrite = false;
    this._seedEnvAdminIfNeeded();
    this._cleanupInterval = setInterval(() => this.pruneEphemeral(), 60 * 1000);
    if (this._cleanupInterval.unref) this._cleanupInterval.unref();
  }

  _normalizeState(parsed) {
    const base = createEmptyState();
    const mergedSettings = {
      ...base.settings,
      ...(parsed.settings || {}),
      webhookEvents: {
        ...base.settings.webhookEvents,
        ...((parsed.settings && parsed.settings.webhookEvents) || {}),
      },
    };
    if (!mergedSettings.storeWebhookSecret) {
      mergedSettings.storeWebhookSecret = `whs_${randomToken(24)}`;
    }
    return {
      ...base,
      ...parsed,
      settings: mergedSettings,
      admins: Array.isArray(parsed.admins) ? parsed.admins : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      scripts: Array.isArray(parsed.scripts) ? parsed.scripts : [],
      variables: Array.isArray(parsed.variables) ? parsed.variables : [],
      traces: Array.isArray(parsed.traces) ? parsed.traces : [],
      storeOrders: Array.isArray(parsed.storeOrders) ? parsed.storeOrders : [],
      blacklist: Array.isArray(parsed.blacklist) ? parsed.blacklist : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
    };
  }

  _load() {
    if (this.sqlite) {
      try {
        const loaded = this.sqlite.read();
        if (loaded) return this._normalizeState(loaded);
      } catch (err) {
        console.error('[VoltX Store] Failed to read SQLite state:', err.message);
      }
      const fresh = createEmptyState();
      this.sqlite.write(fresh);
      return fresh;
    }

    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        return this._normalizeState(parsed);
      }
    } catch (err) {
      console.error('[VoltX Store] Failed to read store file, creating backup:', err.message);
      try {
        if (fs.existsSync(this.filePath)) {
          fs.copyFileSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
        }
      } catch {
        // Ignore backup error
      }
    }
    const fresh = createEmptyState();
    this._writeSync(fresh);
    return fresh;
  }

  _writeSync(snapshot) {
    if (this.sqlite) {
      this.sqlite.write(snapshot);
      return;
    }
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  saveNow() {
    this._writeSync(this.data);
  }

  scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush();
    }, 60);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  flush() {
    if (this._writing) {
      this._pendingWrite = true;
      return;
    }
    this._writing = true;
    try {
      this._writeSync(this.data);
    } catch (err) {
      console.error('[VoltX Store] Persist failed:', err.message);
    } finally {
      this._writing = false;
      if (this._pendingWrite) {
        this._pendingWrite = false;
        this.flush();
      }
    }
  }

  exportSnapshot() {
    return JSON.parse(JSON.stringify(this.data));
  }

  restoreSnapshot(snapshot) {
    const normalized = this._normalizeState(snapshot);
    this.data = normalized;
    this.saveNow();
    if (this.sqlite) {
      this.sqlite.createSnapshot(this.data, 'restore');
    }
    this.emit('restore', { at: new Date().toISOString() });
  }

  _seedEnvAdminIfNeeded() {
    if (this.data.admins.length > 0) return;
    if (this.config.adminEmail && this.config.adminPassword) {
      this.data.admins.push({
        id: randomId('adm', 8),
        name: this.config.adminName || 'Owner',
        email: this.config.adminEmail,
        role: 'owner',
        credits: null,
        allowedProjectIds: [],
        passwordHash: hashPassword(this.config.adminPassword),
        totpEnabled: false,
        totpSecret: null,
        recoveryCodeHashes: [],
        createdAt: new Date().toISOString(),
        lastLoginAt: null,
      });
      this.saveNow();
      console.log(`[VoltX] Seeded initial owner account: ${this.config.adminEmail}`);
    }
  }

  pruneEphemeral() {
    const now = Date.now();
    for (const [nonce, info] of this.nonces.entries()) {
      if (info.expiresAt <= now) this.nonces.delete(nonce);
    }
    let removedSessions = false;
    for (const [hash, sess] of this.execSessions.entries()) {
      if (sess.expiresAt <= now) {
        this.execSessions.delete(hash);
        removedSessions = true;
      }
    }
    if (removedSessions) {
      this.emit('sessions', { count: this.execSessions.size });
    }
    for (const [cpToken, cp] of this.checkpointSessions.entries()) {
      if (cp.expiresAt <= now) this.checkpointSessions.delete(cpToken);
    }
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
    if (this.data.sessions.length !== before) {
      this.scheduleSave();
    }
  }

  destroy() {
    if (this._cleanupInterval) clearInterval(this._cleanupInterval);
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this.saveNow();
    if (this.sqlite) {
      this.sqlite.close();
      this.sqlite = null;
    }
  }

  // ---- Logging & Real-Time SSE Events ----
  addLog({
    type,
    status = 'info',
    projectId = null,
    keyPreview = null,
    hwid = null,
    ip = null,
    message = '',
    meta = null,
  }) {
    const entry = {
      id: randomId('log', 8),
      type: String(type || 'event'),
      status: String(status || 'info'), // success | warn | error | info
      projectId,
      keyPreview,
      hwid: hwid ? String(hwid).slice(0, 96) : null,
      ip: ip ? String(ip).slice(0, 64) : null,
      message: String(message || '').slice(0, 400),
      meta: meta || undefined,
      createdAt: new Date().toISOString(),
    };
    this.data.logs.unshift(entry);
    if (this.data.logs.length > MAX_LOGS) {
      this.data.logs.length = MAX_LOGS;
    }
    this.scheduleSave();
    const project = projectId ? this.data.projects.find((p) => p.id === projectId) : null;
    this.emit('log', { ...entry, projectName: project?.name || 'System' });
    return entry;
  }

  // ---- Anti-Leak Trace Registry ----
  recordTrace({ traceId, projectId, scriptId, keyId, keyPreview, hwid, ip }) {
    const record = {
      traceId,
      projectId,
      scriptId,
      keyId: keyId || null,
      keyPreview: keyPreview || 'KEYLESS',
      hwid: hwid || null,
      ip: ip || null,
      createdAt: new Date().toISOString(),
    };
    this.data.traces.unshift(record);
    if (this.data.traces.length > MAX_TRACES) {
      this.data.traces.length = MAX_TRACES;
    }
    this.scheduleSave();
    return record;
  }

  // ---- Storefront Orders ----
  recordOrder(order) {
    const entry = {
      id: randomId('ord', 8),
      createdAt: new Date().toISOString(),
      ...order,
    };
    this.data.storeOrders.unshift(entry);
    if (this.data.storeOrders.length > MAX_ORDERS) {
      this.data.storeOrders.length = MAX_ORDERS;
    }
    this.scheduleSave();
    return entry;
  }

  // ---- Challenge Nonces (Anti-replay) ----
  issueNonce(appId) {
    const nonce = randomToken(24);
    const now = Date.now();
    const expiresAt = now + this.config.nonceTtlMs;
    this.nonces.set(nonce, { appId, createdAt: now, expiresAt });
    return {
      nonce,
      serverTime: Math.floor(now / 1000),
      expiresIn: Math.floor(this.config.nonceTtlMs / 1000),
    };
  }

  consumeNonce(nonce, appId) {
    if (!nonce || typeof nonce !== 'string') return { ok: false, reason: 'missing' };
    const record = this.nonces.get(nonce);
    if (!record) return { ok: false, reason: 'invalid' };
    this.nonces.delete(nonce); // single-use
    if (record.expiresAt <= Date.now()) return { ok: false, reason: 'expired' };
    if (record.appId !== appId) return { ok: false, reason: 'app_mismatch' };
    return { ok: true };
  }

  // ---- Execution Sessions (Lua runtime heartbeat / live session manager) ----
  createExecutionSession({ keyId, keyPreview = null, projectId, hwid, ip, ttlMs = 60 * 60 * 1000 }) {
    const rawToken = `vx_${randomToken(32)}`;
    const hash = sha256(rawToken);
    const now = Date.now();
    this.execSessions.set(hash, {
      id: `es_${hash.slice(0, 12)}`,
      keyId,
      keyPreview: keyPreview || 'KEYLESS',
      projectId,
      hwid: hwid || null,
      ip: ip || null,
      createdAt: now,
      lastHeartbeatAt: now,
      expiresAt: now + ttlMs,
    });
    this.emit('sessions', { count: this.execSessions.size });
    return {
      sessionToken: rawToken,
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
  }

  getExecutionSession(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const hash = sha256(rawToken);
    const sess = this.execSessions.get(hash);
    if (!sess) return null;
    if (sess.expiresAt <= Date.now()) {
      this.execSessions.delete(hash);
      this.emit('sessions', { count: this.execSessions.size });
      return null;
    }
    return { hash, ...sess };
  }

  touchExecutionSession(hash) {
    const sess = this.execSessions.get(hash);
    if (sess) {
      sess.lastHeartbeatAt = Date.now();
    }
  }

  listExecutionSessions() {
    this.pruneEphemeral();
    const projectMap = new Map(this.data.projects.map((p) => [p.id, p]));
    const items = [];
    for (const [hash, s] of this.execSessions.entries()) {
      items.push({
        id: s.id || `es_${hash.slice(0, 12)}`,
        projectId: s.projectId,
        projectName: projectMap.get(s.projectId)?.name || 'Unknown',
        keyId: s.keyId,
        keyPreview: s.keyPreview || 'KEYLESS',
        hwid: s.hwid || '—',
        ip: s.ip || '—',
        createdAt: new Date(s.createdAt).toISOString(),
        lastHeartbeatAt: new Date(s.lastHeartbeatAt).toISOString(),
        expiresAt: new Date(s.expiresAt).toISOString(),
      });
    }
    return items.sort((a, b) => new Date(b.lastHeartbeatAt) - new Date(a.lastHeartbeatAt));
  }

  killExecutionSessionById(sessionId) {
    for (const [hash, s] of this.execSessions.entries()) {
      const id = s.id || `es_${hash.slice(0, 12)}`;
      if (id === sessionId) {
        this.execSessions.delete(hash);
        this.emit('sessions', { count: this.execSessions.size });
        return s;
      }
    }
    return null;
  }

  // ---- Admin Sessions ----
  createSession(adminId, { ip, userAgent } = {}) {
    const token = randomToken(36);
    const tokenHash = sha256(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.sessionTtlMs);
    this.data.sessions.push({
      id: randomId('ses', 8),
      adminId,
      tokenHash,
      ip: ip || null,
      userAgent: String(userAgent || '').slice(0, 200),
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });
    this.scheduleSave();
    return { token, expiresAt: expiresAt.toISOString() };
  }

  findSessionByToken(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const hash = sha256(rawToken);
    const now = Date.now();
    const session = this.data.sessions.find((s) => s.tokenHash === hash);
    if (!session) return null;
    if (new Date(session.expiresAt).getTime() <= now) {
      this.data.sessions = this.data.sessions.filter((s) => s.id !== session.id);
      this.scheduleSave();
      return null;
    }
    const admin = this.data.admins.find((a) => a.id === session.adminId);
    if (!admin) return null;
    return { session, admin };
  }

  deleteSessionByToken(rawToken) {
    if (!rawToken) return;
    const hash = sha256(rawToken);
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== hash);
    this.scheduleSave();
  }

  // ---- Sample Data Seeder ----
  seedSampleData() {
    if (this.data.projects.length > 0) {
      return { seeded: false, message: 'Sample data skipped because projects already exist.' };
    }

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    const projectA = {
      id: randomId('prj', 8),
      name: 'Volt Hub Core',
      slug: slugify('Volt Hub Core'),
      description: 'Primary Luau automation hub with strict HWID lock and HMAC signing.',
      appId: `vx_app_${randomToken(9).replace(/[^a-zA-Z0-9]/g, '').slice(0, 14).toLowerCase()}`,
      appSecret: randomToken(32),
      status: 'active',
      requireHwid: true,
      requireSignature: false,
      allowKeyless: false,
      hwidResetCooldownHours: 24,
      maxExecutionsPerHour: 120,
      scriptVersion: '2.5.0',
      announcement: 'v2.5.0 live — anti-leak watermarking, remote vars, and live session kill.',
      checkpoints: {
        enabled: true,
        steps: 2,
        minSecondsPerStep: 5,
        keyDurationHours: 24,
        keyTier: 'trial',
        externalUrls: [],
      },
      createdAt: new Date(now - 14 * dayMs).toISOString(),
      updatedAt: new Date(now - dayMs).toISOString(),
    };

    const projectB = {
      id: randomId('prj', 8),
      name: 'Blade Suite CLI',
      slug: slugify('Blade Suite CLI'),
      description: 'Standalone Lua 5.4 toolkit licensed per machine fingerprint.',
      appId: `vx_app_${randomToken(9).replace(/[^a-zA-Z0-9]/g, '').slice(0, 14).toLowerCase()}`,
      appSecret: randomToken(32),
      status: 'active',
      requireHwid: true,
      requireSignature: true,
      allowKeyless: false,
      hwidResetCooldownHours: 48,
      maxExecutionsPerHour: 60,
      scriptVersion: '1.1.0',
      announcement: 'HMAC-SHA256 request signing enforced on Blade Suite.',
      checkpoints: {
        enabled: false,
        steps: 2,
        minSecondsPerStep: 10,
        keyDurationHours: 12,
        keyTier: 'trial',
        externalUrls: [],
      },
      createdAt: new Date(now - 9 * dayMs).toISOString(),
      updatedAt: new Date(now - 2 * dayMs).toISOString(),
    };

    this.data.projects.push(projectA, projectB);

    const samplePayload = [
      '-- Volt Hub Core v2.5.0 (Protected Payload)',
      'local ENV = _G.__VOLTX_SESSION or {}',
      'print(string.format("[Volt X] Authenticated (%s) | Tier: %s", tostring(ENV.project or "Volt Hub Core"), tostring(ENV.tier or "standard")))',
      '',
      'return {',
      '    status = "loaded",',
      '    version = "2.5.0",',
      '    timestamp = os.time(),',
      '}',
    ].join('\n');

    this.data.scripts.push({
      id: randomId('scr', 8),
      projectId: projectA.id,
      name: 'Main Loader Payload',
      version: '2.5.0',
      description: 'Decrypted & streamed only after valid sessionToken verification.',
      encryptedPayload: encryptPayload(samplePayload, this.config.masterKey),
      sha256Hash: sha256(samplePayload),
      sizeBytes: Buffer.byteLength(samplePayload, 'utf8'),
      loaderToken: `ldr_${randomToken(18)}`,
      isLoaderEnabled: true,
      protection: {
        minify: false,
        encodeStrings: false,
        watermark: true,
        antiTamper: true,
      },
      executionCount: 148,
      createdAt: new Date(now - 12 * dayMs).toISOString(),
      updatedAt: new Date(now - dayMs).toISOString(),
    });

    const cliPayload = [
      '-- Blade Suite CLI v1.1.0',
      'print("[Volt X] Blade Suite verified and ready.")',
      'return { ok = true, module = "blade-suite" }',
    ].join('\n');

    this.data.scripts.push({
      id: randomId('scr', 8),
      projectId: projectB.id,
      name: 'CLI Core Module',
      version: '1.1.0',
      description: 'Signed-request-only Lua module payload.',
      encryptedPayload: encryptPayload(cliPayload, this.config.masterKey),
      sha256Hash: sha256(cliPayload),
      sizeBytes: Buffer.byteLength(cliPayload, 'utf8'),
      loaderToken: `ldr_${randomToken(18)}`,
      isLoaderEnabled: true,
      protection: {
        minify: true,
        encodeStrings: false,
        watermark: true,
        antiTamper: false,
      },
      executionCount: 41,
      createdAt: new Date(now - 8 * dayMs).toISOString(),
      updatedAt: new Date(now - 2 * dayMs).toISOString(),
    });

    // Sample remote server-side variables
    this.data.variables.push(
      {
        id: randomId('var', 8),
        projectId: projectA.id,
        name: 'API_FEATURE_FLAGS',
        value: JSON.stringify({ autoFarm: true, safeMode: true, maxThreads: 4 }),
        isSecret: false,
        encryptedValue: null,
        createdAt: new Date(now - 5 * dayMs).toISOString(),
        updatedAt: new Date(now - dayMs).toISOString(),
      },
      {
        id: randomId('var', 8),
        projectId: projectA.id,
        name: 'OFFSET_TABLE_SEED',
        value: null,
        isSecret: true,
        encryptedValue: encryptPayload('0xA4F9C2_V250', this.config.masterKey),
        createdAt: new Date(now - 4 * dayMs).toISOString(),
        updatedAt: new Date(now - dayMs).toISOString(),
      },
    );

    const tiers = [
      { tier: 'lifetime', note: 'Founder VIP', status: 'active', expiresAt: null, execs: 84, bound: ['HWID-9F3A-88C1-B02D'] },
      { tier: 'premium', note: 'Discord: @kaizen', status: 'active', expiresAt: new Date(now + 26 * dayMs).toISOString(), execs: 39, bound: ['HWID-2D10-77AE-4410'] },
      { tier: 'premium', note: 'Discord: @novak', status: 'active', expiresAt: new Date(now + 12 * dayMs).toISOString(), execs: 19, bound: ['HWID-5B90-112C-9E88'] },
      { tier: 'standard', note: 'Batch #12 - Buyer', status: 'active', expiresAt: new Date(now + 30 * dayMs).toISOString(), execs: 0, bound: [] },
      { tier: 'trial', note: '24H Preview Key', status: 'active', expiresAt: new Date(now + dayMs).toISOString(), execs: 3, bound: [] },
      { tier: 'standard', note: 'Paused for dispute', status: 'paused', expiresAt: new Date(now + 18 * dayMs).toISOString(), execs: 6, bound: ['HWID-7C41-009A-FE12'] },
      { tier: 'standard', note: 'Leaked on forum', status: 'banned', expiresAt: new Date(now + 20 * dayMs).toISOString(), execs: 12, bound: ['HWID-DEAD-BEEF-0001'] },
    ];

    tiers.forEach((item, idx) => {
      const project = idx >= 5 ? projectB : projectA;
      this.data.keys.push({
        id: randomId('key', 8),
        key: generateLicenseKey('VOLTX'),
        projectId: project.id,
        label: item.note,
        tier: item.tier,
        status: item.status,
        hwid: item.bound[0] || null,
        boundDevices: item.bound,
        maxDevices: item.tier === 'lifetime' ? 2 : 1,
        ip: item.bound.length ? `104.28.${10 + idx}.${44 + idx}` : null,
        executionCount: item.execs,
        expiresAt: item.expiresAt,
        lastUsedAt: item.execs > 0 ? new Date(now - idx * 3 * 3600 * 1000).toISOString() : null,
        lastHwidResetAt: null,
        createdAt: new Date(now - (12 - idx) * dayMs).toISOString(),
        updatedAt: new Date(now - idx * 2 * 3600 * 1000).toISOString(),
      });
    });

    this.data.blacklist.push({
      id: randomId('blk', 8),
      type: 'hwid',
      value: 'HWID-DEAD-BEEF-0001',
      reason: 'Shared leaked license key across multiple IPs',
      expiresAt: null,
      createdBy: 'System',
      createdAt: new Date(now - 3 * dayMs).toISOString(),
    });

    for (let d = 13; d >= 0; d--) {
      const baseTime = now - d * dayMs;
      const okCount = 4 + ((d * 3) % 7);
      const failCount = d % 3 === 0 ? 2 : 1;
      for (let i = 0; i < okCount; i++) {
        this.data.logs.push({
          id: randomId('log', 8),
          type: 'auth_success',
          status: 'success',
          projectId: i % 4 === 0 ? projectB.id : projectA.id,
          keyPreview: this.data.keys[i % 3].key.slice(0, 10) + '••••' + this.data.keys[i % 3].key.slice(-4),
          hwid: this.data.keys[i % 3].hwid || 'HWID-SAMPLE',
          ip: `172.64.${20 + d}.${10 + i}`,
          message: 'License verified and session token issued.',
          createdAt: new Date(baseTime + i * 2700 * 1000).toISOString(),
        });
      }
      for (let j = 0; j < failCount; j++) {
        const isHwid = (d + j) % 2 === 0;
        this.data.logs.push({
          id: randomId('log', 8),
          type: isHwid ? 'hwid_mismatch' : 'auth_fail',
          status: isHwid ? 'warn' : 'error',
          projectId: projectA.id,
          keyPreview: isHwid ? 'VOLTX-9K2M••••R4T1' : 'VOLTX-INVALID',
          hwid: 'HWID-UNKN-4812-FF90',
          ip: `185.220.${10 + j}.${80 + d}`,
          message: isHwid ? 'HWID mismatch rejected against bound device.' : 'Rejected unknown or banned license key.',
          createdAt: new Date(baseTime + (j + 1) * 4100 * 1000).toISOString(),
        });
      }
    }

    this.data.logs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    this.saveNow();

    return {
      seeded: true,
      message: 'Sample projects, scripts, remote variables, license keys, checkpoint config, and logs loaded.',
    };
  }
}

module.exports = { VoltStore };
