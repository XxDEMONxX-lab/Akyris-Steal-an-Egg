'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createApp } = require('../server');
const { hmacSha256, canonicalVerifyMessage } = require('../src/crypto');
const { generateTotp } = require('../src/totp');
const { minifyLua, obfuscateLuaStrings } = require('../src/luaProtect');

function makeTempConfig(storageMode = 'json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltx-test-'));
  return {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    isProduction: false,
    publicBaseUrl: '',
    dataDir: dir,
    storageMode,
    storeFile: path.join(dir, 'voltx.json'),
    sqliteFile: path.join(dir, 'voltx.db'),
    masterKey: crypto.randomBytes(32),
    adminEmail: '',
    adminPassword: '',
    adminName: 'Owner',
    sessionTtlMs: 3600 * 1000,
    nonceTtlMs: 60 * 1000,
    corsOrigin: '*',
    trustProxy: false,
    sessionCookieName: 'voltx_session',
    version: '2.5.0',
  };
}

test('Volt X v2.5 full-stack test (auth, HMAC, HWID, protect, vars, checkpoints, orders, reseller, 2FA, backup, sessions)', async (t) => {
  const config = makeTempConfig('json');
  const { app, store } = createApp(config);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  t.after(() => {
    store.destroy();
    server.close();
    fs.rmSync(config.dataDir, { recursive: true, force: true });
  });

  async function req(urlPath, { method = 'GET', body, token } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(base + urlPath, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, headers: res.headers, text, json };
  }

  // 1. Health & setup
  const health = await req('/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.version, '2.5.0');

  const setup = await req('/api/auth/setup', {
    method: 'POST',
    body: { name: 'Volt Owner', email: 'owner@voltx.test', password: 'StrongPassword123!', seedSample: false },
  });
  assert.equal(setup.status, 201);
  const adminToken = setup.json.token;

  const setupAgain = await req('/api/auth/setup', {
    method: 'POST',
    body: { name: 'Evil', email: 'evil@voltx.test', password: 'StrongPassword123!' },
  });
  assert.equal(setupAgain.status, 403);

  // 2. Project with HMAC + Checkpoints enabled
  const projRes = await req('/api/admin/projects', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Shield Hub',
      requireHwid: true,
      requireSignature: true,
      hwidResetCooldownHours: 24,
      scriptVersion: '2.5.0',
      checkpoints: {
        enabled: true,
        steps: 1,
        minSecondsPerStep: 3,
        keyDurationHours: 12,
        keyTier: 'trial',
      },
    },
  });
  assert.equal(projRes.status, 201);
  const project = projRes.json.project;

  // 3. Keys + encrypted protected Lua script
  const genRes = await req('/api/admin/keys', {
    method: 'POST',
    token: adminToken,
    body: { projectId: project.id, tier: 'premium', quantity: 2, durationDays: 30 },
  });
  assert.equal(genRes.status, 201);
  const testKey = genRes.json.rawKeys[0];

  const secretMarker = 'SECRET_PAYLOAD_9876';
  const scriptRes = await req('/api/admin/scripts', {
    method: 'POST',
    token: adminToken,
    body: {
      projectId: project.id,
      name: 'Vault Script',
      version: '2.5.0',
      code: `-- comment to strip\nlocal msg = "${secretMarker}"\nprint(msg)`,
      protection: { minify: true, encodeStrings: true, watermark: true, antiTamper: true },
    },
  });
  assert.equal(scriptRes.status, 201);
  const script = scriptRes.json.script;
  store.flush();
  assert.equal(fs.readFileSync(config.storeFile, 'utf8').includes(secretMarker), false);

  // 4. Remote server variable (encrypted at rest)
  const varRes = await req('/api/admin/variables', {
    method: 'POST',
    token: adminToken,
    body: { projectId: project.id, name: 'SECRET_OFFSET', value: '0xDEADBEEF', isSecret: true },
  });
  assert.equal(varRes.status, 201);

  // 5. Challenge + HMAC-SHA256 verify
  const ch1 = await req('/api/v1/challenge', { method: 'POST', body: { appId: project.appId } });
  const sig1 = hmacSha256(
    project.appSecret,
    canonicalVerifyMessage({
      appId: project.appId,
      key: testKey,
      hwid: 'HWID-A',
      nonce: ch1.json.nonce,
      timestamp: ch1.json.serverTime,
    }),
  );
  const okVerify = await req('/api/v1/verify', {
    method: 'POST',
    body: {
      appId: project.appId, key: testKey, hwid: 'HWID-A',
      nonce: ch1.json.nonce, timestamp: ch1.json.serverTime, signature: sig1,
    },
  });
  assert.equal(okVerify.status, 200);
  const sessionToken = okVerify.json.sessionToken;

  // Replay must fail
  const replay = await req('/api/v1/verify', {
    method: 'POST',
    body: {
      appId: project.appId, key: testKey, hwid: 'HWID-A',
      nonce: ch1.json.nonce, timestamp: ch1.json.serverTime, signature: sig1,
    },
  });
  assert.equal(replay.status, 401);

  // 6. Remote vars require valid sessionToken
  const varsNoAuth = await req('/api/v1/vars', { method: 'POST', body: { sessionToken: 'bad' } });
  assert.equal(varsNoAuth.status, 401);
  const varsOk = await req('/api/v1/vars', { method: 'POST', body: { sessionToken, names: ['SECRET_OFFSET'] } });
  assert.equal(varsOk.status, 200);
  assert.equal(varsOk.json.variables.SECRET_OFFSET, '0xDEADBEEF');

  // 7. Protected script delivery injects watermark + anti-tamper + encodes strings + records trace
  const execOk = await req(`/api/v1/execute/${script.loaderToken}`, {
    method: 'POST',
    body: { sessionToken, hwid: 'HWID-A' },
  });
  assert.equal(execOk.status, 200);
  assert.ok(execOk.json.traceId.startsWith('VX_TRACE_'));
  assert.ok(execOk.json.code.includes(execOk.json.traceId));
  assert.ok(execOk.json.code.includes('/api/v1/tamper'));
  assert.equal(execOk.json.code.includes('-- comment to strip'), false);
  assert.equal(execOk.json.code.includes(secretMarker), false, 'String literal should be byte-encoded');

  // Trace lookup identifies the exact leaker HWID
  const traceLookup = await req(`/api/admin/traces?q=${execOk.json.traceId}`, { token: adminToken });
  assert.equal(traceLookup.status, 200);
  assert.equal(traceLookup.json.traces[0].hwid, 'HWID-A');

  // 8. Live sessions viewer & force kill
  const sessList = await req('/api/admin/sessions', { token: adminToken });
  assert.equal(sessList.status, 200);
  assert.equal(sessList.json.sessions.length, 1);
  const activeSessId = sessList.json.sessions[0].id;
  const killRes = await req(`/api/admin/sessions/${activeSessId}`, { method: 'DELETE', token: adminToken });
  assert.equal(killRes.status, 200);
  const hbAfterKill = await req('/api/v1/heartbeat', { method: 'POST', body: { sessionToken, hwid: 'HWID-A' } });
  assert.equal(hbAfterKill.status, 401);

  // 9. Anti-tamper auto-blacklist
  await req('/api/admin/settings', { method: 'PATCH', token: adminToken, body: { autoBlacklistOnTamper: true } });
  const tamperRes = await req('/api/v1/tamper', {
    method: 'POST',
    body: { appId: project.appId, hwid: 'HWID-SPY-1', reason: 'http_spy_detected' },
  });
  assert.equal(tamperRes.status, 200);
  const blkVerify = await req('/api/v1/verify', {
    method: 'POST',
    body: { appId: project.appId, key: testKey, hwid: 'HWID-SPY-1' },
  });
  assert.equal(blkVerify.status, 403);
  assert.equal(blkVerify.json.status, 'blacklisted');

  // 10. Storefront webhook auto-delivery
  const ordMeta = await req('/api/admin/orders', { token: adminToken });
  const whSecret = ordMeta.json.webhookSecret;
  const badWh = await req('/api/v1/webhooks/store/wrong', { method: 'POST', body: { email: 'buyer@test.com' } });
  assert.equal(badWh.status, 401);
  const okWh = await req(`/api/v1/webhooks/store/${whSecret}`, {
    method: 'POST',
    body: { provider: 'sellix', email: 'buyer@test.com', projectId: project.id, tier: 'lifetime', quantity: 1 },
  });
  assert.equal(okWh.status, 201);
  assert.equal(okWh.json.keys.length, 1);

  // 11. Checkpoint free-key anti-bypass flow
  const cpStart = await req('/api/v1/checkpoints/start', { method: 'POST', body: { projectId: project.id } });
  assert.equal(cpStart.status, 200);
  const cpTooFast = await req('/api/v1/checkpoints/advance', { method: 'POST', body: { token: cpStart.json.token } });
  assert.equal(cpTooFast.status, 429);
  // Fast-forward server timer inside unit test to avoid sleeping 3s
  store.checkpointSessions.get(cpStart.json.token).stepReadyAt = Date.now() - 100;
  const cpDone = await req('/api/v1/checkpoints/advance', { method: 'POST', body: { token: cpStart.json.token } });
  assert.equal(cpDone.status, 200);
  assert.equal(cpDone.json.completed, true);
  assert.ok(cpDone.json.key.startsWith('VOLTX-'));

  // 12. Team & Reseller role + credit enforcement
  const memberRes = await req('/api/admin/team', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Reseller Bob',
      email: 'bob@voltx.test',
      password: 'BobPassword123!',
      role: 'reseller',
      credits: 2,
      allowedProjectIds: [project.id],
    },
  });
  assert.equal(memberRes.status, 201);
  const bobLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { email: 'bob@voltx.test', password: 'BobPassword123!' },
  });
  assert.equal(bobLogin.status, 200);
  const bobToken = bobLogin.json.token;

  // Reseller blocked from scripts vault
  const bobScripts = await req('/api/admin/scripts', { token: bobToken });
  assert.equal(bobScripts.status, 403);
  // Reseller mints 2 keys cleanly, 3rd rejected
  const bobMint = await req('/api/admin/keys', { method: 'POST', token: bobToken, body: { projectId: project.id, quantity: 2 } });
  assert.equal(bobMint.status, 201);
  assert.equal(bobMint.json.remainingCredits, 0);
  const bobOver = await req('/api/admin/keys', { method: 'POST', token: bobToken, body: { projectId: project.id, quantity: 1 } });
  assert.equal(bobOver.status, 403);

  // 13. TOTP 2FA setup -> enable -> enforce on login -> recovery code -> disable
  const tSetup = await req('/api/auth/2fa/setup', { method: 'POST', token: adminToken });
  assert.equal(tSetup.status, 200);
  const code = generateTotp(tSetup.json.secret);
  const tEnable = await req('/api/auth/2fa/enable', { method: 'POST', token: adminToken, body: { code } });
  assert.equal(tEnable.status, 200);
  assert.equal(tEnable.json.recoveryCodes.length, 8);

  const loginNo2fa = await req('/api/auth/login', {
    method: 'POST',
    body: { email: 'owner@voltx.test', password: 'StrongPassword123!' },
  });
  assert.equal(loginNo2fa.status, 401);
  assert.equal(loginNo2fa.json.totpRequired, true);

  const loginWithRecovery = await req('/api/auth/login', {
    method: 'POST',
    body: { email: 'owner@voltx.test', password: 'StrongPassword123!', totpCode: tEnable.json.recoveryCodes[0] },
  });
  assert.equal(loginWithRecovery.status, 200);

  const tDisable = await req('/api/auth/2fa/disable', {
    method: 'POST',
    token: adminToken,
    body: { password: 'StrongPassword123!' },
  });
  assert.equal(tDisable.status, 200);

  // 14. Encrypted Backup Export & Restore
  const exported = await req('/api/admin/backup/export', {
    method: 'POST',
    token: adminToken,
    body: { passphrase: 'BackupSecretPassword!' },
  });
  assert.equal(exported.status, 200);
  assert.equal(exported.json.encrypted, true);
  assert.equal(exported.json.backup.format, 'voltx-encrypted-backup-v1');

  const wrongRestore = await req('/api/admin/backup/restore', {
    method: 'POST',
    token: adminToken,
    body: { backup: exported.json.backup, passphrase: 'wrong' },
  });
  assert.equal(wrongRestore.status, 400);

  const okRestore = await req('/api/admin/backup/restore', {
    method: 'POST',
    token: adminToken,
    body: { backup: exported.json.backup, passphrase: 'BackupSecretPassword!' },
  });
  assert.equal(okRestore.status, 200);

  // 15. Unit sanity for luaProtect helpers
  assert.equal(minifyLua('-- hi\nlocal x = 1 -- end\nprint(x)'), 'local x = 1\nprint(x)');
  assert.ok(obfuscateLuaStrings('print("hello")').includes('\\104'));
});

test('SQLite storage adapter persists and reloads state on Node 22+', async (t) => {
  const config = makeTempConfig('sqlite');
  const { store } = createApp(config);
  t.after(() => {
    store.destroy();
    fs.rmSync(config.dataDir, { recursive: true, force: true });
  });
  assert.equal(store.storageMode, 'sqlite');
  store.seedSampleData();
  store.saveNow();
  assert.ok(fs.existsSync(config.sqliteFile));
  store.destroy();

  const reloaded = createApp(config);
  assert.equal(reloaded.store.data.projects.length, 2);
  reloaded.store.destroy();
});
