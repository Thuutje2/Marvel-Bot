const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../../database');
const { FACTIONS } = require('../utility/game');
const { MARVEL_RED, DIVIDER, baseEmbed, fmt, medal } = require('../utility/theme');

// Shared logic for /leaderboard and -leaderboard. Returns a string (error) or a reply payload.
async function leaderboardView(page) {
  const perPage = 10;
  const offset = (page - 1) * perPage;

  const [rows] = await db.query(
    'SELECT user_id, faction, xp, level FROM members WHERE xp > 0 ORDER BY xp DESC, user_id ASC LIMIT ? OFFSET ?',
    [perPage, offset],
  );
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM members WHERE xp > 0');
  const pages = Math.max(1, Math.ceil(total / perPage));

  if (!rows.length) return 'Nobody on this page yet.';

  const lines = rows.map((r, i) => {
    const f = r.faction ? FACTIONS[r.faction] : null;
    return `${medal(offset + i)} **<@${r.user_id}>** ${f ? f.emoji : ''}\n-# Level ${r.level}  •  ${fmt(r.xp)} XP${f ? `  •  ${f.name}` : ''}`;
  });

  const embed = baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'SERVER RANKINGS' })
    .setTitle('🏆  TOP OPERATIVES')
    .setDescription(`*Ranked by total XP*\n${DIVIDER}\n\n${lines.join('\n\n')}`)
    .addFields({ name: '\u200b', value: `-# Page ${page} of ${pages}  •  ${fmt(total)} ranked operatives` });

  return { embeds: [embed], allowedMentions: { parse: [] } };
}

module.exports = {
  name: 'leaderboard',
  category: 'Faction War',
  usage: ['/leaderboard [page]', '-leaderboard [page]'],
  description: 'Top players by XP.',

  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Top players by XP.')
    .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),

  // Prefix: -leaderboard [page]
  async execute(message, args) {
    if (!message.guild) return;
    const page = Math.max(1, parseInt(args[0], 10) || 1);
    return message.reply(await leaderboardView(page));
  },

  // Slash: /leaderboard
  async executeSlash(interaction) {
    const page = interaction.options.getInteger('page') ?? 1;
    const out = await leaderboardView(page);
    if (typeof out === 'string') return interaction.reply({ content: out, flags: MessageFlags.Ephemeral });
    return interaction.reply(out);
  },
};