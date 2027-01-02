'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

require('dotenv').config();

function resolveDataDir() {
  const configured = process.env.VOLTX_DATA_DIR || './data';
  return path.resolve(process.cwd(), configured);
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function loadOrCreateMasterKey(dataDir) {
  const envKey = (process.env.VOLTX_MASTER_KEY || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
    return Buffer.from(envKey, 'hex');
  }
  if (envKey.length > 0) {
    return crypto.createHash('sha256').update(envKey).digest();
  }

  ensureDir(dataDir);
  const keyFile = path.join(dataDir, '.master.key');
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex') + '\n', { mode: 0o600 });
  return generated;
}

function createConfig() {
  const dataDir = resolveDataDir();
  ensureDir(dataDir);

  return {
    port: Number(process.env.PORT || 8080),
    host: process.env.HOST || '0.0.0.0',
    nodeEnv: process.env.NODE_ENV || 'development',
    isProduction: process.env.NODE_ENV === 'production',
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
    dataDir,
    storageMode: (process.env.VOLTX_STORAGE || 'json').trim().toLowerCase(),
    storeFile: path.join(dataDir, 'voltx.json'),
    sqliteFile: path.join(dataDir, 'voltx.db'),
    masterKey: loadOrCreateMasterKey(dataDir),
    adminEmail: (process.env.VOLTX_ADMIN_EMAIL || '').trim().toLowerCase(),
    adminPassword: process.env.VOLTX_ADMIN_PASSWORD || '',
    adminName: (process.env.VOLTX_ADMIN_NAME || 'Owner').trim(),
    sessionTtlMs: Math.max(1, Number(process.env.SESSION_TTL_HOURS || 24)) * 60 * 60 * 1000,
    nonceTtlMs: Math.max(30, Number(process.env.NONCE_TTL_SECONDS || 120)) * 1000,
    corsOrigin: process.env.CORS_ORIGIN || '*',
    trustProxy: process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1',
    sessionCookieName: 'voltx_session',
    version: '2.5.0',
  };
}

module.exports = {
  createConfig,
  ensureDir,
};
