# Volt X Discord Bot

Standalone Discord slash-command bot connected to your Volt X server REST API.

## Commands
- `/stats` — Live Volt X server health, version, active projects, and live sessions
- `/keyinfo <key>` — Safe lookup of tier, status, device slots, and expiry
- `/resethwid <key>` — Self-service HWID reset respecting project cooldown
- `/genkey` — *(Admin)* Generate 1–20 license keys for any project
- `/ban <key>` / `/unban <key>` — *(Admin)* Instantly revoke or restore a license key

## Setup
```bash
cd discord
npm install
cp .env.example .env
# Fill DISCORD_TOKEN, DISCORD_CLIENT_ID, VOLTX_BASE_URL, VOLTX_ADMIN_EMAIL, VOLTX_ADMIN_PASSWORD
npm run deploy-commands
npm start
```

> Use a dedicated **admin** or **reseller** account (without TOTP 2FA enabled on that service account) for `VOLTX_ADMIN_EMAIL` / `VOLTX_ADMIN_PASSWORD`.
