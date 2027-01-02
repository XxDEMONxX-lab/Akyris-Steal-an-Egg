'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createApp } = require('../server');
const { hmacSha256, canonicalVerifyMessage } = require('../src/crypto');

function makeTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltx-test-'));
  return {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    isProduction: false,
    publicBaseUrl: '',
    dataDir: dir,
    storeFile: path.join(dir, 'voltx.json'),
    masterKey: crypto.randomBytes(32),
    adminEmail: '',
    adminPassword: '',
    adminName: 'Owner',
    sessionTtlMs: 3600 * 1000,
    nonceTtlMs: 60 * 1000,
    corsOrigin: '*',
    trustProxy: false,
    sessionCookieName: 'voltx_session',
    version: '2.0.0',
  };
}

test('Volt X end-to-end auth, HMAC, HWID, encryption, and revocation flow', async (t) => {
  const config = makeTempConfig();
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

  // 1. Health & setup status
  const health = await req('/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.status, 'operational');

  const initStatus = await req('/api/auth/status');
  assert.equal(initStatus.json.setupRequired, true);

  // 2. First-time setup creates owner & locks setup forever
  const setup = await req('/api/auth/setup', {
    method: 'POST',
    body: { name: 'Volt Owner', email: 'owner@voltx.test', password: 'StrongPassword123!', seedSample: false },
  });
  assert.equal(setup.status, 201);
  assert.ok(setup.json.token);
  const adminToken = setup.json.token;

  const setupAgain = await req('/api/auth/setup', {
    method: 'POST',
    body: { name: 'Hacker', email: 'evil@voltx.test', password: 'StrongPassword123!' },
  });
  assert.equal(setupAgain.status, 403);

  // 3. Protected admin route rejects unauthenticated calls
  const unauth = await req('/api/admin/projects');
  assert.equal(unauth.status, 401);

  // 4. Create project with HWID lock + HMAC signing enforced
  const projRes = await req('/api/admin/projects', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'Shield Test Hub',
      requireHwid: true,
      requireSignature: true,
      hwidResetCooldownHours: 24,
      scriptVersion: '3.0.0',
    },
  });
  assert.equal(projRes.status, 201);
  const project = projRes.json.project;
  assert.ok(project.appId.startsWith('vx_app_'));
  assert.ok(project.appSecret.length >= 20);

  // 5. Generate bulk keys
  const genRes = await req('/api/admin/keys', {
    method: 'POST',
    token: adminToken,
    body: { projectId: project.id, tier: 'premium', quantity: 3, durationDays: 30, prefix: 'VOLTX', maxDevices: 1 },
  });
  assert.equal(genRes.status, 201);
  assert.equal(genRes.json.rawKeys.length, 3);
  const testKey = genRes.json.rawKeys[0];

  // 6. Store an encrypted Lua script and verify plaintext is NOT on disk
  const secretMarker = 'SECRET_PAYLOAD_NEVER_PLAINTEXT_9876';
  const scriptRes = await req('/api/admin/scripts', {
    method: 'POST',
    token: adminToken,
    body: {
      projectId: project.id,
      name: 'Vault Script',
      version: '3.0.0',
      code: `print("${secretMarker}")`,
    },
  });
  assert.equal(scriptRes.status, 201);
  const script = scriptRes.json.script;
  store.flush();
  const rawDisk = fs.readFileSync(config.storeFile, 'utf8');
  assert.equal(rawDisk.includes(secretMarker), false, 'Lua script must be encrypted at rest on disk');

  // 7. Reject unsigned verify when project enforces HMAC
  const unsigned = await req('/api/v1/verify', {
    method: 'POST',
    body: { appId: project.appId, key: testKey, hwid: 'HWID-A' },
  });
  assert.equal(unsigned.status, 400);
  assert.equal(unsigned.json.status, 'missing_nonce');

  // 8. Challenge + valid HMAC-SHA256 verification binds HWID
  const ch1 = await req('/api/v1/challenge', { method: 'POST', body: { appId: project.appId } });
  assert.equal(ch1.status, 200);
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
      appId: project.appId,
      key: testKey,
      hwid: 'HWID-A',
      nonce: ch1.json.nonce,
      timestamp: ch1.json.serverTime,
      signature: sig1,
    },
  });
  assert.equal(okVerify.status, 200);
  assert.equal(okVerify.json.valid, true);
  assert.equal(okVerify.json.tier, 'premium');
  const sessionToken = okVerify.json.sessionToken;

  // 9. Replaying the same nonce MUST fail
  const replay = await req('/api/v1/verify', {
    method: 'POST',
    body: {
      appId: project.appId,
      key: testKey,
      hwid: 'HWID-A',
      nonce: ch1.json.nonce,
      timestamp: ch1.json.serverTime,
      signature: sig1,
    },
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.status, 'invalid_nonce');

  // 10. Different HWID MUST fail with hwid_mismatch
  const ch2 = await req('/api/v1/challenge', { method: 'POST', body: { appId: project.appId } });
  const sig2 = hmacSha256(
    project.appSecret,
    canonicalVerifyMessage({
      appId: project.appId,
      key: testKey,
      hwid: 'HWID-B',
      nonce: ch2.json.nonce,
      timestamp: ch2.json.serverTime,
    }),
  );
  const mismatch = await req('/api/v1/verify', {
    method: 'POST',
    body: {
      appId: project.appId,
      key: testKey,
      hwid: 'HWID-B',
      nonce: ch2.json.nonce,
      timestamp: ch2.json.serverTime,
      signature: sig2,
    },
  });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.json.status, 'hwid_mismatch');

  // 11. Tampered signature MUST fail
  const ch3 = await req('/api/v1/challenge', { method: 'POST', body: { appId: project.appId } });
  const badSig = await req('/api/v1/verify', {
    method: 'POST',
    body: {
      appId: project.appId,
      key: testKey,
      hwid: 'HWID-A',
      nonce: ch3.json.nonce,
      timestamp: ch3.json.serverTime,
      signature: '00'.repeat(32),
    },
  });
  assert.equal(badSig.status, 401);
  assert.equal(badSig.json.status, 'invalid_signature');

  // 12. Encrypted script delivery succeeds with valid sessionToken and fails without it
  const execNoAuth = await req(`/api/v1/execute/${script.loaderToken}`, {
    method: 'POST',
    body: { sessionToken: 'fake_token', hwid: 'HWID-A' },
  });
  assert.equal(execNoAuth.status, 401);

  const execOk = await req(`/api/v1/execute/${script.loaderToken}`, {
    method: 'POST',
    body: { sessionToken, hwid: 'HWID-A' },
  });
  assert.equal(execOk.status, 200);
  assert.ok(execOk.json.code.includes(secretMarker));
  assert.ok(execOk.headers.get('x-voltx-sha256'));

  // 13. Dynamic loader & SDK routes return Lua text
  const loaderRes = await req(`/api/v1/loader/${script.loaderToken}`);
  assert.equal(loaderRes.status, 200);
  assert.ok(loaderRes.text.includes('/api/v1/challenge'));

  const sdkRes = await req('/sdk/voltx.lua');
  assert.equal(sdkRes.status, 200);
  assert.ok(sdkRes.text.includes('VoltX.new'));

  // 14. Public status checker does NOT leak HWID or IP
  const pubStatus = await req('/api/v1/status', { method: 'POST', body: { key: testKey } });
  assert.equal(pubStatus.status, 200);
  assert.equal(pubStatus.json.hwid, undefined);
  assert.equal(pubStatus.json.ip, undefined);
  assert.equal(pubStatus.json.devicesBound, 1);

  // 15. Self-service HWID reset works once, then enforces cooldown
  const reset1 = await req('/api/v1/hwid-reset', { method: 'POST', body: { key: testKey } });
  assert.equal(reset1.status, 200);
  const reset2 = await req('/api/v1/hwid-reset', { method: 'POST', body: { key: testKey } });
  assert.equal(reset2.status, 429);
  assert.equal(reset2.json.error, 'COOLDOWN_ACTIVE');

  // 16. Heartbeat valid while active, immediately revoked after ban
  const hb1 = await req('/api/v1/heartbeat', { method: 'POST', body: { sessionToken, hwid: 'HWID-A' } });
  assert.equal(hb1.status, 200);

  const keyId = genRes.json.keys[0].id;
  await req(`/api/admin/keys/${keyId}`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'banned' },
  });
  const hb2 = await req('/api/v1/heartbeat', { method: 'POST', body: { sessionToken, hwid: 'HWID-A' } });
  assert.equal(hb2.status, 403);
  assert.equal(hb2.json.status, 'banned');

  // 17. Blacklist blocks HWID
  await req('/api/admin/blacklist', {
    method: 'POST',
    token: adminToken,
    body: { type: 'hwid', value: 'HWID-BLOCKED-999', reason: 'Test ban' },
  });
  const blkCheck = await req('/api/v1/verify', {
    method: 'POST',
    body: { appId: project.appId, key: genRes.json.rawKeys[1], hwid: 'HWID-BLOCKED-999' },
  });
  assert.equal(blkCheck.status, 403);
  assert.equal(blkCheck.json.status, 'blacklisted');
});
