'use strict';

const crypto = require('node:crypto');

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomId(prefix = '', bytes = 12) {
  const hex = crypto.randomBytes(bytes).toString('hex');
  return prefix ? `${prefix}_${hex}` : hex;
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

function hmacSha256(secret, message) {
  return crypto.createHmac('sha256', String(secret)).update(String(message)).digest('hex');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) {
    // Still run a dummy comparison to keep timing behavior flatter
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
  }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
  }).toString('hex');
  return safeEqual(derived, expectedHex);
}

function generateLicenseKey(prefix = 'VOLTX', segments = 4, segmentLength = 4) {
  const cleanPrefix = String(prefix || 'VOLTX')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10) || 'VOLTX';

  const parts = [cleanPrefix];
  for (let s = 0; s < segments; s++) {
    let seg = '';
    const bytes = crypto.randomBytes(segmentLength);
    for (let i = 0; i < segmentLength; i++) {
      seg += KEY_ALPHABET[bytes[i] % KEY_ALPHABET.length];
    }
    parts.push(seg);
  }
  return parts.join('-');
}

function encryptPayload(plaintext, masterKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  const encrypted = Buffer.concat([
    cipher.update(String(plaintext), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptPayload(ciphertext, masterKey) {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

function maskKey(key) {
  if (!key || typeof key !== 'string') return '—';
  if (key.length <= 10) return `${key.slice(0, 3)}***${key.slice(-2)}`;
  return `${key.slice(0, 10)}••••${key.slice(-4)}`;
}

function canonicalVerifyMessage({ appId, key, hwid, nonce, timestamp }) {
  return [appId, key, hwid || '', nonce || '', String(timestamp || '')].join('|');
}

function canonicalResponseMessage({ valid, status, keyHash, nonce, serverTime, sessionToken }) {
  return [valid ? '1' : '0', status || '', keyHash || '', nonce || '', String(serverTime || ''), sessionToken || ''].join('|');
}

function slugify(input) {
  return String(input || 'project')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'project';
}

module.exports = {
  randomId,
  randomToken,
  sha256,
  hmacSha256,
  safeEqual,
  hashPassword,
  verifyPassword,
  generateLicenseKey,
  encryptPayload,
  decryptPayload,
  maskKey,
  canonicalVerifyMessage,
  canonicalResponseMessage,
  slugify,
};
