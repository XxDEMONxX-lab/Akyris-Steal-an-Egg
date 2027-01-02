'use strict';

require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, PermissionFlagsBits } = require('discord.js');

const BASE_URL = (process.env.VOLTX_BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
const ADMIN_ROLE_ID = process.env.DISCORD_ADMIN_ROLE_ID || '';

let cachedToken = '';
let cachedTokenExp = 0;

async function voltxFetch(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  const res = await fetch(`${BASE_URL}${path}`, {
    ...opts,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function getAdminToken() {
  if (cachedToken && Date.now() < cachedTokenExp - 60_000) return cachedToken;
  const email = process.env.VOLTX_ADMIN_EMAIL;
  const password = process.env.VOLTX_ADMIN_PASSWORD;
  if (!email || !password) throw new Error('VOLTX_ADMIN_EMAIL / VOLTX_ADMIN_PASSWORD not configured.');
  const res = await voltxFetch('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  if (!res.ok || !res.data.token) {
    throw new Error(res.data.message || 'Volt X admin login failed.');
  }
  cachedToken = res.data.token;
  cachedTokenExp = new Date(res.data.expiresAt).getTime();
  return cachedToken;
}

async function adminFetch(path, opts = {}) {
  const token = await getAdminToken();
  return voltxFetch(path, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
  });
}

function isBotAdmin(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (ADMIN_ROLE_ID && interaction.member?.roles?.cache?.has(ADMIN_ROLE_ID)) return true;
  return false;
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once('ready', () => {
  console.log(`⚡ Volt X Discord bot logged in as ${client.user.tag}`);
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'stats') {
      await interaction.deferReply({ ephemeral: true });
      const res = await voltxFetch('/api/v1/health');
      const embed = new EmbedBuilder()
        .setTitle('Volt X Status')
        .setColor(res.data.maintenanceMode ? 0xf59e0b : 0xf5b800)
        .addFields(
          { name: 'Status', value: String(res.data.status || 'offline'), inline: true },
          { name: 'Version', value: String(res.data.version || '—'), inline: true },
          { name: 'Projects', value: String(res.data.activeProjects ?? 0), inline: true },
          { name: 'Live Sessions', value: String(res.data.activeSessions ?? 0), inline: true },
        );
      return interaction.editReply({ embeds: [embed] });
    }

    if (interaction.commandName === 'keyinfo') {
      await interaction.deferReply({ ephemeral: true });
      const key = interaction.options.getString('key', true);
      const res = await voltxFetch('/api/v1/status', { method: 'POST', body: { key } });
      if (!res.ok) return interaction.editReply(res.data.message || 'Key not found.');
      const embed = new EmbedBuilder()
        .setTitle(`License: ${res.data.keyPreview}`)
        .setColor(res.data.status === 'active' ? 0x22c55e : 0xef4444)
        .addFields(
          { name: 'Project', value: res.data.projectName, inline: true },
          { name: 'Tier', value: res.data.tier, inline: true },
          { name: 'Status', value: res.data.status, inline: true },
          { name: 'Devices', value: `${res.data.devicesBound}/${res.data.maxDevices}`, inline: true },
          { name: 'Expires', value: res.data.expiresAt ? new Date(res.data.expiresAt).toUTCString() : 'Lifetime', inline: false },
        );
      return interaction.editReply({ embeds: [embed] });
    }

    if (interaction.commandName === 'resethwid') {
      await interaction.deferReply({ ephemeral: true });
      const key = interaction.options.getString('key', true);
      const res = await voltxFetch('/api/v1/hwid-reset', { method: 'POST', body: { key } });
      return interaction.editReply(res.ok ? `✅ ${res.data.message}` : `❌ ${res.data.message}`);
    }

    if (['genkey', 'ban', 'unban'].includes(interaction.commandName)) {
      if (!isBotAdmin(interaction)) {
        return interaction.reply({ content: '❌ Admin permissions required.', ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });

      if (interaction.commandName === 'genkey') {
        const tier = interaction.options.getString('tier', true);
        const days = interaction.options.getInteger('days') || (tier === 'trial' ? 1 : 30);
        const quantity = interaction.options.getInteger('quantity') || 1;
        const label = interaction.options.getString('note') || `Discord: ${interaction.user.tag}`;
        const projHint = interaction.options.getString('project');

        const projRes = await adminFetch('/api/admin/projects');
        const projects = projRes.data.projects || [];
        const target = projHint
          ? projects.find((p) => p.id === projHint || p.slug === projHint)
          : projects[0];
        if (!target) return interaction.editReply('❌ No matching Volt X project found.');

        const res = await adminFetch('/api/admin/keys', {
          method: 'POST',
          body: {
            projectId: target.id,
            tier,
            quantity,
            durationDays: tier === 'lifetime' ? null : days,
            label,
          },
        });
        if (!res.ok) return interaction.editReply(`❌ ${res.data.message}`);
        return interaction.editReply(`✅ Generated **${res.data.rawKeys.length}** ${tier} key(s) for **${target.name}**:\n\`\`\`\n${res.data.rawKeys.join('\n')}\n\`\`\``);
      }

      const keyInput = interaction.options.getString('key', true).trim().toUpperCase();
      const listRes = await adminFetch(`/api/admin/keys?search=${encodeURIComponent(keyInput)}`);
      const match = (listRes.data.keys || []).find((k) => k.key.toUpperCase() === keyInput);
      if (!match) return interaction.editReply('❌ License key not found.');

      const nextStatus = interaction.commandName === 'ban' ? 'banned' : 'active';
      const patch = await adminFetch(`/api/admin/keys/${match.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      return interaction.editReply(patch.ok ? `✅ Key \`${match.key}\` is now **${nextStatus}**.` : `❌ ${patch.data.message}`);
    }
  } catch (err) {
    const msg = `❌ Error: ${err.message}`;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(msg).catch(() => {});
    } else {
      await interaction.reply({ content: msg, ephemeral: true }).catch(() => {});
    }
  }
});

client.login(process.env.DISCORD_TOKEN);
