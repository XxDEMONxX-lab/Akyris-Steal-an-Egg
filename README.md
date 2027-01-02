# Volt X — Advanced Lua Auth & Licensing System (v2.5)

**Volt X** is a self-hosted, full-stack Lua & Luau authentication and licensing platform with a public key-checker portal, anti-bypass checkpoint free-key system (`/getkey`), real-time obsidian admin console, encrypted Lua script delivery, remote variables, leak tracing, reseller roles, TOTP 2FA, Discord bot integration, and pluggable JSON/SQLite storage.

---

## Key Features

### Security & Anti-Crack
- **Challenge-Nonce Anti-Replay** — Single-use short-lived nonces from `/api/v1/challenge`.
- **Pure-Lua HMAC-SHA256 SDK (`sdk/voltx.lua`)** — Built-in pure-Lua SHA-256 & HMAC-SHA256 engine works on Luau and Lua 5.1–5.4 even without native `crypt.hmac`.
- **AES-256-GCM Encrypted Script Vault** — Payloads remain encrypted at rest and are decrypted only for verified, HWID-matched `sessionToken`s.
- **Script Protection Pipeline** — Per-script toggles for **comment-safe minification**, **string byte encoding**, **anti-leak trace watermarking** (`VX_TRACE_...` reverse-lookup inside the Console), and **anti-HTTP-spy / tamper guard** (reports to `/api/v1/tamper` with optional auto-blacklist).
- **Remote Server Variables** — Encrypted per-project variables fetched only by verified Lua clients via `client:getVar(name)` or `POST /api/v1/vars`.
- **Admin TOTP 2FA** — Zero-dependency RFC 6238 authenticator-app 2FA with 8 one-time recovery codes.

### Monetization, Keys & Community
- **Checkpoint Free-Key System (`/getkey`)** — Anti-bypass server-timed multi-step checkpoints (with optional Linkvertise / Work.ink / LootLabs URLs) that automatically mint temporary keys.
- **Storefront Auto-Delivery Webhook** — Sellix, Sellpass, Payhip, Stripe, or custom bot listener at `/api/v1/webhooks/store/:secret`.
- **Team & Reseller Roles** — `owner`, `admin`, and credit-limited `reseller` accounts scoped to specific projects.
- **Discord Bot (`discord/`)** — Slash commands: `/stats`, `/keyinfo`, `/resethwid`, `/genkey`, `/ban`, `/unban`.

### Operations & Persistence
- **Real-Time SSE Event Stream** — Live logs & session updates push straight into `/dashboard`.
- **Live Active Sessions Manager** — View connected Lua loaders and click **Kill** to revoke immediately.
- **Encrypted Backup & Restore** — Export/restore full snapshots with optional AES-256-GCM passphrase encryption.
- **Pluggable Storage (`json` or `sqlite`)** — Atomic JSON file by default, or built-in Node 22 `node:sqlite` (`VOLTX_STORAGE=sqlite`) with zero native npm dependencies.
- **1-Click Deploy & CI** — Includes `Dockerfile`, `docker-compose.yml`, `render.yaml`, `railway.json`, and `.github/workflows/ci.yml`.

---

## Quick Start

```bash
npm install
cp .env.example .env
npm start
```

Open:
- **Landing & Key Checker Portal:** `http://localhost:8080`
- **Checkpoint Key System:** `http://localhost:8080/getkey`
- **Admin Console:** `http://localhost:8080/dashboard`
- **Official Lua SDK:** `http://localhost:8080/sdk/voltx.lua`
- **Health Check:** `http://localhost:8080/api/v1/health`

Run automated tests:
```bash
npm test
```

## Docker Deployment

```bash
docker compose up -d --build
```

## Discord Bot Setup

See [`discord/README.md`](discord/README.md).
