const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../../database');
const { FACTIONS, getMember, syncFaction, xpForLevel, resolveUser } = require('../utility/game');
const { MARVEL_RED, DIVIDER, baseEmbed, fmt, bar, pct, panel } = require('../utility/theme');

// Shared logic for /profile and -profile. Returns a string (error) or a reply payload.
async function profileView(guild, target) {
  if (target.bot) return "Bots don't have profiles.";

  // Make sure their faction matches their current role
  const gm = await guild.members.fetch(target.id).catch(() => null);
  if (gm) await syncFaction(gm);

  const m = await getMember(target.id);
  const faction = m.faction ? FACTIONS[m.faction] : null;

  const [rankRows] = await db.query('SELECT COUNT(*) + 1 AS player_rank FROM members WHERE xp > ?', [m.xp]);
  const rank = rankRows[0].player_rank;

  const floor = xpForLevel(m.level);
  const needed = xpForLevel(m.level + 1) - floor;
  const into = m.xp - floor;

  const header = faction
    ? `### ${faction.emoji} ${faction.name.toUpperCase()}\n*${faction.focus}*`
    : '### ⚪ UNAFFILIATED\n*No faction role yet. Pick a side in the roles channel.*';

  const embed = baseEmbed(faction?.color ?? MARVEL_RED)
    .setAuthor({ name: 'OPERATIVE FILE', iconURL: target.displayAvatarURL() })
    .setTitle((target.globalName ?? target.username).toUpperCase())
    .setThumbnail(target.displayAvatarURL({ size: 256 }))
    .setDescription(`${header}\n${DIVIDER}`)
    .addFields(
      {
        name: '⚔️  STATS',
        value: panel([
          ['LEVEL', String(m.level)],
          ['TOTAL XP', fmt(m.xp)],
          ['RANK', `#${rank}`],
          ['MESSAGES', fmt(m.messages_sent)],
          ['MISSIONS', fmt(m.missions_completed ?? 0)],
          ['STREAK', `${m.daily_streak ?? 0} day${(m.daily_streak ?? 0) === 1 ? '' : 's'}`],
        ]),
      },
      {
        name: `📈  PROGRESS TO LEVEL ${m.level + 1}`,
        value: `${bar(into, needed, 14)}  **${pct(into, needed)}%**\n\`${fmt(into)} / ${fmt(needed)} XP\``,
      },
    );

  if (m.faction_joined_at) {
    const ts = Math.floor(new Date(m.faction_joined_at).getTime() / 1000);
    embed.addFields({ name: '🏷️  ENLISTED', value: `<t:${ts}:D>  (<t:${ts}:R>)` });
  }
  return { embeds: [embed] };
}

module.exports = {
  name: 'profile',
  category: 'Faction War',
  usage: ['/profile [user]', '-profile [@user]'],
  description: 'View your faction, level and XP (or someone else\'s).',

  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('View your stats (or someone else\'s).')
    .addUserOption((o) => o.setName('user').setDescription('Whose profile to view')),

  // Prefix: -profile [@user | userId]
  async execute(message, args) {
    if (!message.guild) return;

    let target = message.author;
    if (args[0]) {
      target = await resolveUser(message, args[0]);
      if (!target) return message.reply('I couldn\'t find that user. Usage: `-profile [@user]`');
    }

    const out = await profileView(message.guild, target);
    return message.reply(typeof out === 'string' ? out : { ...out, allowedMentions: { repliedUser: false } });
  },

  // Slash: /profile
  async executeSlash(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
    }
    const target = interaction.options.getUser('user') ?? interaction.user;
    const out = await profileView(interaction.guild, target);
    if (typeof out === 'string') return interaction.reply({ content: out, flags: MessageFlags.Ephemeral });
    return interaction.reply(out);
  },
};