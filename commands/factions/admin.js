const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const db = require('../../database');
const { FACTIONS, FACTION_CHOICES, ensureMember, addXp, syncFaction, findFactionKey, resolveUser } = require('../utility/game');

const USAGE =
  'Usage:\n' +
  '`-admin givexp @user <amount>`\n' +
  '`-admin removexp @user <amount>`\n' +
  '`-admin setfaction @user <faction>`\n' +
  '`-admin resetuser @user`\n' +
  '`-admin syncroles`\n' +
  'Factions: ' + Object.values(FACTIONS).map((f) => f.name).join(', ');

const allFactionRoleIds = () => Object.values(FACTIONS).map((f) => f.roleId).filter(Boolean);

// ---------- shared logic (returns the reply text) ----------

async function giveOrRemoveXp(user, amount) {
  const res = await addXp(user.id, amount);
  return `${amount > 0 ? 'Gave' : 'Removed'} **${Math.abs(amount)} XP** ${amount > 0 ? 'to' : 'from'} ${user}. They now have **${res.xp} XP** (level ${res.newLevel}).`;
}

async function setFaction(guild, user, key) {
  const f = FACTIONS[key];
  const gm = await guild.members.fetch(user.id).catch(() => null);
  if (!gm) return 'That user isn\'t in this server.';

  try {
    const toRemove = allFactionRoleIds().filter((id) => id !== f.roleId && gm.roles.cache.has(id));
    if (toRemove.length) await gm.roles.remove(toRemove);
    if (!gm.roles.cache.has(f.roleId)) await gm.roles.add(f.roleId);
  } catch (e) {
    return `Couldn't change roles: ${e.message}. Check the bot has **Manage Roles** and its role sits above the faction roles.`;
  }
  await syncFaction(await gm.fetch());
  return `${user} is now in **${f.emoji} ${f.name}**.`;
}

async function resetUser(user) {
  await ensureMember(user.id);
  await db.query('UPDATE members SET xp = 0, level = 1, messages_sent = 0 WHERE user_id = ?', [user.id]);
  return `Reset ${user}'s XP.`;
}

async function syncAll(guild) {
  const guildMembers = await guild.members.fetch(); // needs the GuildMembers intent
  let synced = 0;
  for (const gm of guildMembers.values()) {
    if (gm.user.bot) continue;
    await syncFaction(gm);
    synced++;
  }
  return `Synced faction roles for **${synced}** members.`;
}

module.exports = {
  name: 'admin',
  permissions: ['Administrator'],
  category: 'Faction War',
  usage: [
    '/admin givexp user:<user> amount:<n>',
    '/admin removexp user:<user> amount:<n>',
    '/admin setfaction user:<user> faction:<faction>',
    '/admin resetuser user:<user>',
    '/admin syncroles',
    '-admin givexp @user <amount>',
    '-admin removexp @user <amount>',
    '-admin setfaction @user <faction>',
    '-admin resetuser @user',
    '-admin syncroles',
  ],
  description: 'Admin tools for the faction game: XP, faction roles and syncing.',

  data: new SlashCommandBuilder()
    .setName('admin')
    .setDescription('Admin tools for the faction game.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) =>
      s.setName('givexp').setDescription('Give XP to a member.')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('XP amount').setRequired(true).setMinValue(1)))
    .addSubcommand((s) =>
      s.setName('removexp').setDescription('Remove XP from a member.')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('XP amount').setRequired(true).setMinValue(1)))
    .addSubcommand((s) =>
      s.setName('setfaction').setDescription('Move a member to a faction (swaps their faction role).')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) => o.setName('faction').setDescription('Faction').setRequired(true).addChoices(...FACTION_CHOICES)))
    .addSubcommand((s) =>
      s.setName('resetuser').setDescription('Reset a member\'s XP, level and messages (faction role is kept).')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)))
    .addSubcommand((s) =>
      s.setName('syncroles').setDescription('Re-scan every member\'s faction role and update the database.')),

  // Prefix: !admin <givexp|removexp|setfaction|resetuser|syncroles> ...
  async execute(message, args) {
    if (!message.guild) return;
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return message.reply('You need the Administrator permission to use this.');
    }

    const sub = (args.shift() || '').toLowerCase();

    if (sub === 'syncroles') {
      const working = await message.reply('Syncing faction roles...');
      return working.edit(await syncAll(message.guild));
    }

    if (!['givexp', 'removexp', 'setfaction', 'resetuser'].includes(sub)) return message.reply(USAGE);

    const user = await resolveUser(message, args[0]);
    if (!user) return message.reply(`Mention a user or give their ID.\n${USAGE}`);
    if (user.bot) return message.reply('Bots can\'t play.');
    const rest = args.slice(1);

    if (sub === 'givexp' || sub === 'removexp') {
      const n = parseInt(rest[0], 10);
      if (!Number.isInteger(n) || n < 1) return message.reply(`Give a positive amount.\n${USAGE}`);
      return message.reply({
        content: await giveOrRemoveXp(user, sub === 'removexp' ? -n : n),
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'setfaction') {
      const key = findFactionKey(rest.join(' '));
      if (!key) return message.reply(`I don't know that faction.\n${USAGE}`);
      return message.reply({ content: await setFaction(message.guild, user, key), allowedMentions: { parse: [] } });
    }

    return message.reply({ content: await resetUser(user), allowedMentions: { parse: [] } });
  },

  // Slash: /admin ...
  async executeSlash(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const sub = interaction.options.getSubcommand();

    if (sub === 'syncroles') return interaction.editReply(await syncAll(interaction.guild));

    const user = interaction.options.getUser('user');
    if (user.bot) return interaction.editReply('Bots can\'t play.');

    if (sub === 'givexp' || sub === 'removexp') {
      const n = interaction.options.getInteger('amount');
      return interaction.editReply({
        content: await giveOrRemoveXp(user, sub === 'removexp' ? -n : n),
        allowedMentions: { parse: [] },
      });
    }
    if (sub === 'setfaction') {
      const key = interaction.options.getString('faction');
      return interaction.editReply({ content: await setFaction(interaction.guild, user, key), allowedMentions: { parse: [] } });
    }
    return interaction.editReply({ content: await resetUser(user), allowedMentions: { parse: [] } });
  },
};