'use strict';

require('dotenv').config();
const { REST, Routes, SlashCommandBuilder } = require('discord.js');

const commands = [
  new SlashCommandBuilder()
    .setName('stats')
    .setDescription('Check live Volt X server health and active stats'),
  new SlashCommandBuilder()
    .setName('keyinfo')
    .setDescription('Look up a Volt X license key status')
    .addStringOption((opt) => opt.setName('key').setDescription('License key').setRequired(true)),
  new SlashCommandBuilder()
    .setName('resethwid')
    .setDescription('Self-service HWID reset for your license key')
    .addStringOption((opt) => opt.setName('key').setDescription('Your license key').setRequired(true)),
  new SlashCommandBuilder()
    .setName('genkey')
    .setDescription('[Admin] Generate new Volt X license keys')
    .addStringOption((opt) => opt.setName('tier').setDescription('standard, premium, lifetime, or trial').setRequired(true)
      .addChoices(
        { name: 'Standard', value: 'standard' },
        { name: 'Premium', value: 'premium' },
        { name: 'Lifetime', value: 'lifetime' },
        { name: 'Trial', value: 'trial' },
      ))
    .addIntegerOption((opt) => opt.setName('days').setDescription('Duration in days (ignored for lifetime)').setMinValue(1).setMaxValue(3650))
    .addIntegerOption((opt) => opt.setName('quantity').setDescription('Number of keys (1-20)').setMinValue(1).setMaxValue(20))
    .addStringOption((opt) => opt.setName('project').setDescription('Optional project ID or slug'))
    .addStringOption((opt) => opt.setName('note').setDescription('Optional buyer/note label')),
  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('[Admin] Ban a license key immediately')
    .addStringOption((opt) => opt.setName('key').setDescription('License key to ban').setRequired(true)),
  new SlashCommandBuilder()
    .setName('unban')
    .setDescription('[Admin] Restore a banned or paused license key')
    .addStringOption((opt) => opt.setName('key').setDescription('License key to restore').setRequired(true)),
].map((c) => c.toJSON());

async function main() {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.DISCORD_CLIENT_ID;
  const guildId = process.env.DISCORD_GUILD_ID;
  if (!token || !clientId) {
    console.error('Set DISCORD_TOKEN and DISCORD_CLIENT_ID in discord/.env');
    process.exit(1);
  }
  const rest = new REST({ version: '10' }).setToken(token);
  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
    console.log(`Registered ${commands.length} guild slash commands for ${guildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body: commands });
    console.log(`Registered ${commands.length} global slash commands.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
