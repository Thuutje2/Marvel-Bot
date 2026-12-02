const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const db = require('../../database');
const { FACTIONS, FACTION_CHOICES, getMember, syncFaction, findFactionKey } = require('../utility/game');
const { MARVEL_RED, DIVIDER, baseEmbed, fmt, bar, pct, medal, panel } = require('../utility/theme');

const SUBS = ['info', 'members', 'leaderboard'];
const USAGE =
  'Usage:\n' +
  '`-faction info [faction]`\n' +
  '`-faction members [faction]`\n' +
  '`-faction leaderboard [total|average]`\n' +
  'Factions: ' + Object.values(FACTIONS).map((f) => f.name).join(', ');

// ---------- shared logic (each returns a string = error, or a reply payload) ----------

// No faction given -> use the caller's own
async function resolveKey(userId, key) {
  if (key) return key;
  const m = await getMember(userId);
  return m.faction ?? null;
}
const NO_FACTION = 'You don\'t have a faction role yet. Pick a faction in the roles channel, or name one in the command.';

async function infoView(userId, key) {
  key = await resolveKey(userId, key);
  if (!key) return NO_FACTION;
  const f = FACTIONS[key];

  const [[stats]] = await db.query(
    'SELECT COUNT(*) AS members, COALESCE(SUM(xp), 0) AS total_xp, COALESCE(AVG(xp), 0) AS avg_xp FROM members WHERE faction = ?',
    [key],
  );
  const [top] = await db.query('SELECT user_id, xp FROM members WHERE faction = ? ORDER BY xp DESC LIMIT 3', [key]);
  const [all] = await db.query(
    'SELECT faction, SUM(xp) AS total_xp FROM members WHERE faction IS NOT NULL GROUP BY faction ORDER BY total_xp DESC',
  );
  const idx = all.findIndex((r) => r.faction === key);
  const warTotal = all.reduce((sum, r) => sum + Number(r.total_xp), 0);
  const total = Number(stats.total_xp);

  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'FACTION DOSSIER' })
    .setTitle(`${f.emoji}  ${f.name.toUpperCase()}`)
    .setDescription(`*${f.focus}*\n${DIVIDER}`)
    .addFields(
      {
        name: '📊  STANDING',
        value: panel([
          ['RANK', idx === -1 ? '-' : `#${idx + 1} of ${Object.keys(FACTIONS).length}`],
          ['OPERATIVES', fmt(stats.members)],
          ['TOTAL XP', fmt(total)],
          ['AVG XP', fmt(Math.round(stats.avg_xp))],
        ]),
      },
      {
        name: '🌐  SHARE OF WAR XP',
        value: `${bar(total, warTotal, 14)}  **${pct(total, warTotal)}%**`,
      },
      {
        name: '⭐  TOP OPERATIVES',
        value: top.length
          ? top.map((r, i) => `${medal(i)} <@${r.user_id}>  •  **${fmt(r.xp)}** XP`).join('\n')
          : '*No operatives yet.*',
      },
    );
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

async function membersView(userId, key) {
  key = await resolveKey(userId, key);
  if (!key) return NO_FACTION;
  const f = FACTIONS[key];

  const [rows] = await db.query(
    'SELECT user_id, xp, level FROM members WHERE faction = ? ORDER BY xp DESC LIMIT 20',
    [key],
  );
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM members WHERE faction = ?', [key]);

  const list = rows.length
    ? rows.map((r, i) => `${medal(i)} <@${r.user_id}>  \`Lv ${r.level}\`  •  **${fmt(r.xp)}** XP`).join('\n')
    : '*No operatives yet.*';

  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'FACTION ROSTER' })
    .setTitle(`${f.emoji}  ${f.name.toUpperCase()}`)
    .setDescription(`*${fmt(total)} operatives enlisted*\n${DIVIDER}\n${list}`);
  if (total > rows.length) embed.addFields({ name: '\u200b', value: `-# Showing the top ${rows.length} of ${fmt(total)}` });
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

async function leaderboardView(sort) {
  const [rows] = await db.query(
    `SELECT faction, COUNT(*) AS members, COALESCE(SUM(xp), 0) AS total_xp, COALESCE(AVG(xp), 0) AS avg_xp
     FROM members WHERE faction IS NOT NULL GROUP BY faction`,
  );
  const byKey = Object.fromEntries(rows.map((r) => [r.faction, r]));
  const byAverage = sort === 'average';

  const list = Object.entries(FACTIONS).map(([key, f]) => {
    const members = Number(byKey[key]?.members ?? 0);
    const total = Number(byKey[key]?.total_xp ?? 0);
    const avg = Math.round(Number(byKey[key]?.avg_xp ?? 0));
    return { f, members, total, avg, score: byAverage ? avg : total };
  });
  list.sort((a, b) => b.score - a.score);
  const top = list[0]?.score ?? 0;

  const lines = list.map((e, i) =>
    `${medal(i)} ${e.f.emoji} **${e.f.name.toUpperCase()}**\n` +
    `${bar(e.score, top, 12)}  **${fmt(e.score)}** ${byAverage ? 'avg XP' : 'XP'}\n` +
    `-# ${fmt(e.members)} operatives  •  ${fmt(e.total)} total  •  ${fmt(e.avg)} avg`,
  );

  const embed = baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'FACTION WAR' })
    .setTitle('🏆  STANDINGS')
    .setDescription(`*Ranked by ${byAverage ? 'average XP per operative' : 'total XP'}*\n${DIVIDER}\n\n${lines.join('\n\n')}`);
  return { embeds: [embed] };
}

async function run(guildMember, sub, option) {
  if (guildMember) await syncFaction(guildMember); // keep caller's faction in sync with their role
  const userId = guildMember.id;
  if (sub === 'info') return infoView(userId, option);
  if (sub === 'members') return membersView(userId, option);
  return leaderboardView(option === 'average' ? 'average' : 'total');
}

module.exports = {
  name: 'faction',
  category: 'Faction War',
  usage: [
    '/faction info [faction]',
    '/faction members [faction]',
    '/faction leaderboard [sort]',
    '-faction info [faction]',
    '-faction members [faction]',
    '-faction leaderboard [total|average]',
  ],
  description: 'Faction info, members and the faction war leaderboard.',

  data: new SlashCommandBuilder()
    .setName('faction')
    .setDescription('Marvel faction commands.')
    .addSubcommand((s) =>
      s.setName('info').setDescription('View faction info.')
        .addStringOption((o) => o.setName('faction').setDescription('Defaults to your own').addChoices(...FACTION_CHOICES)))
    .addSubcommand((s) =>
      s.setName('members').setDescription('View the top members of a faction.')
        .addStringOption((o) => o.setName('faction').setDescription('Defaults to your own').addChoices(...FACTION_CHOICES)))
    .addSubcommand((s) =>
      s.setName('leaderboard').setDescription('Faction rankings.')
        .addStringOption((o) => o.setName('sort').setDescription('Rank by total XP or by average XP per member')
          .addChoices({ name: 'Total XP', value: 'total' }, { name: 'Average XP per member', value: 'average' }))),

  // Prefix: -faction <info|members|leaderboard> [faction | total|average]
  async execute(message, args) {
    if (!message.guild) return;

    const sub = (args.shift() || '').toLowerCase();
    if (!SUBS.includes(sub)) return message.reply(USAGE);

    let option = null;
    if (sub === 'leaderboard') {
      option = /^avg|^average/i.test(args[0] || '') ? 'average' : 'total';
    } else if (args.length) {
      option = findFactionKey(args.join(' '));
      if (!option) return message.reply(`I don't know that faction.\n${USAGE}`);
    }

    const out = await run(message.member, sub, option);
    return message.reply(out);
  },

  // Slash: /faction <info|members|leaderboard>
  async executeSlash(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();
    const option = sub === 'leaderboard'
      ? interaction.options.getString('sort')
      : interaction.options.getString('faction');

    const out = await run(interaction.member, sub, option);
    if (typeof out === 'string') return interaction.reply({ content: out, flags: MessageFlags.Ephemeral });
    return interaction.reply(out);
  },
};