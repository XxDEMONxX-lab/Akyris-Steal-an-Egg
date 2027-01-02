# Volt X — Advanced Lua Auth & Licensing System

**Volt X** is a self-hosted, full-stack Lua & Luau authentication and licensing platform with a public key-checker portal, an obsidian admin console, encrypted script delivery, and a reusable Lua client SDK.

---

## Features

- **Challenge-Nonce Anti-Replay** — Single-use short-lived nonces issued by `/api/v1/challenge` prevent replayed auth packets.
- **HMAC-SHA256 Signing** — Optional per-project enforced request/response signing with constant-time `timingSafeEqual` verification.
- **AES-256-GCM Encrypted Script Vault** — Hosted Lua payloads are encrypted at rest on disk and decrypted only after a valid, HWID-matched `sessionToken`.
- **Multi-Device HWID Binding & Cooldowns** — Configurable bound-device limits per license key plus self-service HWID resets guarded by project cooldown timers.
- **Live Session Heartbeats** — Pausing, banning, or deleting a key revokes connected Lua loaders on their next heartbeat check.
- **Multi-Project Isolation** — Separate `appId`, `appSecret`, keys, encrypted scripts, versions, and announcements per hub.
- **Bulk Key Generator & Exports** — Generate up to 100 keys at once with custom prefix, duration presets, tiers (`standard`, `premium`, `lifetime`, `trial`), bulk actions, and TXT/CSV export.
- **Built-in API Simulator** — Run real signed, unsigned, heartbeat, and tampered-signature tests directly from the dashboard.
- **Blacklist, Rate Limits & Discord Webhooks** — Block HWIDs, IPs, or key labels, inspect filterable audit logs, and receive SSRF-safe Discord webhook alerts.
- **Zero Native Dependencies** — Uses Node.js built-in `crypto` (`scrypt`, `AES-256-GCM`, `HMAC-SHA256`) and atomic JSON persistence so it runs cleanly anywhere with Node.js >= 20.

---

## Quick Start

```bash
npm install
cp .env.example .env
npm start
```

Open:
- **Landing & Key Checker Portal:** `http://localhost:8080`
- **Admin Console:** `http://localhost:8080/dashboard`
- **Lua SDK:** `http://localhost:8080/sdk/voltx.lua`
- **Health Check:** `http://localhost:8080/api/v1/health`

On first launch without `VOLTX_ADMIN_EMAIL` / `VOLTX_ADMIN_PASSWORD`, `/dashboard` presents a **one-time Owner setup screen** (with an option to load realistic sample projects, encrypted scripts, keys, and telemetry). Setup is permanently locked after the first account is created.

---

## Project Structure

```text
Volt-X-Auth-System/
├── server.js               # Express entry point, security headers, static mounts
├── src/
│   ├── config.js           # Env loading & AES-256-GCM master key bootstrapper
│   ├── crypto.js           # scrypt, HMAC-SHA256, AES-256-GCM, key generator
│   ├── store.js            # Atomic JSON store, nonces, execution sessions, seeder
│   ├── middleware.js       # Rate limiter, cookie/bearer auth, URL helpers
│   ├── webhook.js          # SSRF-safe Discord webhook alerts
│   ├── luaGenerator.js     # Dynamic Luau loader & snippet generator
│   └── routes/
│       ├── auth.js         # /api/auth/* (first-run setup, login, logout, password)
│       ├── v1.js           # /api/v1/* (public Lua client auth API)
│       └── admin.js        # /api/admin/* (protected dashboard REST API)
├── sdk/
│   └── voltx.lua           # Official Lua / Luau client SDK
├── examples/
│   └── loader.lua          # Example Roblox/Luau loader script
├── public/
│   ├── index.html          # Public landing page & key status checker
│   ├── dashboard.html      # Admin Console UI
│   ├── css/styles.css      # Industrial obsidian & volt-amber design system
│   └── js/
│       ├── landing.js
│       └── dashboard.js
└── tests/
    └── smoke.test.js       # End-to-end automated verification suite
```

---

## Lua Integration

### Dynamic One-Liner (Roblox / Luau)
```lua
script_key = "VOLTX-XXXX-XXXX-XXXX-XXXX"
loadstring(game:HttpGet("http://localhost:8080/api/v1/loader/YOUR_LOADER_TOKEN"))()
```

### SDK Usage (`sdk/voltx.lua`)
```lua
local VoltX = require("voltx")

local client = VoltX.new({
    baseUrl = "http://localhost:8080",
    appId = "vx_app_your_project_id",
})

local ok, session = client:authenticate("VOLTX-XXXX-XXXX-XXXX-XXXX")
if not ok then
    error("[Volt X] " .. tostring(session))
end

local loaded, chunk = client:loadScript("ldr_your_loader_token")
if loaded then return chunk() end
```

---

## API Overview

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/v1/health` | Service status, maintenance flag, active projects |
| `POST` | `/api/v1/status` | Safe public license lookup (no HWID/IP exposure) |
| `POST` | `/api/v1/challenge` | Single-use anti-replay nonce bound to `appId` |
| `POST` | `/api/v1/verify` | Key, HWID, blacklist, nonce, and HMAC-SHA256 verification |
| `POST` | `/api/v1/heartbeat` | Active session check for live revocation |
| `POST` | `/api/v1/hwid-reset` | Self-service HWID reset respecting cooldown |
| `GET` | `/api/v1/loader/:token` | Serves dynamic Luau bootstrap loader |
| `POST` | `/api/v1/execute/:token` | Decrypts and serves Lua payload with SHA-256 header |

---

## Testing

```bash
npm test
```

Runs `tests/smoke.test.js`, covering first-run setup lock, HMAC-SHA256 signing & tamper rejection, nonce replay protection, HWID binding/mismatch/cooldown reset, AES-256-GCM at-rest encryption verification, payload delivery, revocation heartbeat, and blacklist blocking.

---

## Environment Variables

See [`.env.example`](.env.example) for all options (`PORT`, `PUBLIC_BASE_URL`, `VOLTX_MASTER_KEY`, `VOLTX_ADMIN_EMAIL`, `VOLTX_ADMIN_PASSWORD`, `VOLTX_DATA_DIR`, `SESSION_TTL_HOURS`, `TRUST_PROXY`).

> **Production Note:** Set `NODE_ENV=production`, `TRUST_PROXY=true` (behind a reverse proxy), `COOKIE_SECURE=true` (under HTTPS), and a fixed 64-char hex `VOLTX_MASTER_KEY` so encrypted scripts remain readable across restarts and containers.
