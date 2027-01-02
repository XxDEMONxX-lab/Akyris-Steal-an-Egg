'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Optional SQLite persistence adapter using Node.js 22+ built-in `node:sqlite`.
 * Activated by setting VOLTX_STORAGE=sqlite (zero native npm dependencies).
 * Falls back cleanly with a clear error message if Node lacks `node:sqlite`.
 */
class SqliteSnapshotAdapter {
  constructor(dbPath) {
    let sqlite;
    try {
      sqlite = require('node:sqlite');
    } catch {
      throw new Error('VOLTX_STORAGE=sqlite requires Node.js 22.5+ with built-in node:sqlite support.');
    }
    this.dbPath = dbPath;
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.db = new sqlite.DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vx_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vx_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  read() {
    const row = this.db.prepare('SELECT payload FROM vx_state WHERE id = 1').get();
    if (!row || !row.payload) return null;
    return JSON.parse(row.payload);
  }

  write(state) {
    const serialized = JSON.stringify(state);
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO vx_state (id, payload, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
    `).run(serialized, now);
  }

  createSnapshot(state, label = 'manual') {
    const serialized = JSON.stringify(state);
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO vx_snapshots (label, payload, created_at) VALUES (?, ?, ?)').run(label, serialized, now);
    // Keep last 20 snapshots
    this.db.exec(`
      DELETE FROM vx_snapshots WHERE id NOT IN (
        SELECT id FROM vx_snapshots ORDER BY id DESC LIMIT 20
      );
    `);
  }

  close() {
    try { this.db.close(); } catch { /* ignore */ }
  }
}

module.exports = { SqliteSnapshotAdapter };
