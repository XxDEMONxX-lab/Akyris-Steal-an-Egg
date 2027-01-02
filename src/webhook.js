'use strict';

function isValidDiscordWebhook(urlString) {
  if (!urlString || typeof urlString !== 'string') return false;
  try {
    const parsed = new URL(urlString.trim());
    if (parsed.protocol !== 'https:') return false;
    const allowedHosts = new Set([
      'discord.com',
      'ptb.discord.com',
      'canary.discord.com',
      'discordapp.com',
    ]);
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) return false;
    return parsed.pathname.startsWith('/api/webhooks/');
  } catch {
    return false;
  }
}

const COLOR_MAP = {
  success: 0x22c55e,
  warn: 0xf5b700,
  error: 0xef4444,
  info: 0x38bdf8,
};

async function sendDiscordWebhook(store, { title, description, status = 'info', fields = [] }) {
  const webhookUrl = store.data.settings.webhookUrl;
  if (!isValidDiscordWebhook(webhookUrl)) return { ok: false, skipped: true };

  const embed = {
    title: String(title || 'Volt X Event').slice(0, 200),
    description: String(description || '').slice(0, 1000),
    color: COLOR_MAP[status] || COLOR_MAP.info,
    fields: fields
      .filter((f) => f && f.name && f.value !== undefined)
      .slice(0, 8)
      .map((f) => ({
        name: String(f.name).slice(0, 100),
        value: String(f.value).slice(0, 300),
        inline: Boolean(f.inline),
      })),
    footer: { text: 'Volt X Auth System' },
    timestamp: new Date().toISOString(),
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Volt X Security',
        embeds: [embed],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  isValidDiscordWebhook,
  sendDiscordWebhook,
};
