const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { FACTIONS, FACTION_CHOICES, getMember, syncFaction, findFactionKey } = require('../utility/game');
const engine = require('../utility/missionEngine');
const { DIVIDER, baseEmbed, fmt, bar, pct, medal } = require('../utility/theme');

const SUBS = ['daily', 'faction'];
const USAGE =
  'Usage:\n' +
  '`-missions daily`\n' +
  '`-missions faction [faction]`\n' +
  'Factions: ' + Object.values(FACTIONS).map((f) => f.name).join(', ');
const NO_FACTION = 'You don\'t have a faction role yet. Pick a faction in the roles channel to take part in missions.';

// ---------- shared logic (each returns a string = error, or a reply payload) ----------

async function dailyView(user, factionKey) {
  const f = FACTIONS[factionKey];
  const state = await engine.getDailyState(user.id, factionKey);
  const done = state.missions.filter((m) => m.completed).length;
  const s = state.streak;

  const streakLine = s.doneToday
    ? `🔥 Streak: **${s.current}** day${s.current === 1 ? '' : 's'}  •  secured for today ✅`
    : `🔥 Streak: **${s.current}** day${s.current === 1 ? '' : 's'}  •  complete a mission today to ${s.current ? 'keep it' : 'start one'}`;

  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'MISSION BOARD', iconURL: user.displayAvatarURL() })
    .setTitle(`📋  DAILY MISSIONS  •  ${done}/${state.missions.length}`)
    .setDescription(
      `${f.emoji} **${f.name.toUpperCase()}**  •  resets <t:${engine.nextDailyResetTs()}:R>\n` +
        `${streakLine}\n${DIVIDER}`,
    );

  for (const m of state.missions) {
    const bonus = m.reward.bonusPct ? `  *(+${m.reward.bonusPct}% bonus)*` : '';
    embed.addFields({
      name: `${m.completed ? '✅' : '🔸'}  ${m.name.toUpperCase()}`,
      value:
        `${m.text}\n` +
        `${bar(m.progress, m.target, 12)}  \`${m.progress}/${m.target}\`\n` +
        (m.completed ? '**Completed**' : `**+${fmt(m.reward.xp)} XP**${bonus}`),
    });
  }

  embed.addFields({
    name: '\u200b',
    value: `-# Progress counts from your chat messages (one per minute).  •  ${s.completed} missions completed all-time`,
  });
  return { embeds: [embed] };
}

async function factionView(factionKey, viewerId) {
  const f = FACTIONS[factionKey];
  const mission = await engine.getFactionMission(factionKey);
  if (!mission) return 'That faction has no mission right now.';

  const { rows, total } = await engine.getContributors(mission.id, 5);
  const mine = await engine.getContribution(mission.id, viewerId);
  const progress = Math.min(mission.progress, mission.target);
  const payout = engine.factionPayout(total, mission.members_at_start);

  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'FACTION MISSION' })
    .setTitle(`${f.emoji}  ${mission.def.title.toUpperCase()}`)
    .setDescription(
      `*${mission.def.flavor}*\n${DIVIDER}\n**${mission.text}** - together.\n` +
        `-# Scaled to the ${mission.members_at_start} operative${mission.members_at_start === 1 ? '' : 's'} in the ${f.name}, so every faction gets a fair challenge.`,
    )
    .addFields(
      {
        name: '📈  PROGRESS',
        value: `${bar(progress, mission.target, 16)}  **${pct(progress, mission.target)}%**\n\`${fmt(progress)} / ${fmt(mission.target)}\``,
      },
      {
        name: '🤝  PARTICIPATION',
        value:
          `${bar(total, mission.members_at_start, 12)}  \`${total}/${mission.members_at_start}\` operatives\n` +
          `Every contributor earns **${fmt(payout)} XP** right now - up to **${fmt(engine.FACTION_MISSION_BASE_XP * 2)} XP** at full participation.`,
      },
      {
        name: '⭐  TOP CONTRIBUTORS',
        value: rows.length ? rows.map((r, i) => `${medal(i)} <@${r.user_id}>  •  **${fmt(r.amount)}**`).join('\n') : '*Nobody yet - be the first!*',
      },
    );

  if (mine > 0) embed.addFields({ name: '🎯  YOUR CONTRIBUTION', value: `**${fmt(mine)}**`, inline: true });
  embed.addFields({
    name: '🕒  STATUS',
    value: mission.completed ? '✅ **Completed!**' : `Ends <t:${engine.nextWeeklyResetTs()}:R>`,
    inline: true,
  });
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

async function run(guildMember, sub, factionOption) {
  await syncFaction(guildMember);
  const me = await getMember(guildMember.id);
  if (sub === 'daily') {
    if (!me.faction) return NO_FACTION;
    return dailyView(guildMember.user, me.faction);
  }
  const key = factionOption ?? me.faction;
  if (!key) return NO_FACTION;
  return factionView(key, guildMember.id);
}

module.exports = {
  name: 'missions',
  category: 'Faction War',
  usage: [
    '/missions daily',
    '/missions faction [faction]',
    '-missions daily',
    '-missions faction [faction]',
  ],
  description: 'Daily missions and your faction\'s weekly mission. Earn XP and keep your streak alive.',

  data: new SlashCommandBuilder()
    .setName('missions')
    .setDescription('Daily missions and the weekly faction mission.')
    .addSubcommand((s) => s.setName('daily').setDescription('Your daily missions, progress and streak.'))
    .addSubcommand((s) =>
      s.setName('faction').setDescription('The weekly faction mission and who is contributing.')
        .addStringOption((o) => o.setName('faction').setDescription('Defaults to your own').addChoices(...FACTION_CHOICES))),

  // Prefix: -missions [daily | faction [faction]]
  async execute(message, args) {
    if (!message.guild) return;

    const sub = (args.shift() || 'daily').toLowerCase();
    if (!SUBS.includes(sub)) return message.reply(USAGE);

    let option = null;
    if (sub === 'faction' && args.length) {
      option = findFactionKey(args.join(' '));
      if (!option) return message.reply(`I don't know that faction.\n${USAGE}`);
    }

    const out = await run(message.member, sub, option);
    return message.reply(typeof out === 'string' ? out : { ...out, allowedMentions: { parse: [], repliedUser: false } });
  },

  // Slash: /missions daily | /missions faction
  async executeSlash(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();
    const option = sub === 'faction' ? interaction.options.getString('faction') : null;

    const out = await run(interaction.member, sub, option);
    if (typeof out === 'string') return interaction.reply({ content: out, flags: MessageFlags.Ephemeral });
    return interaction.reply(out);
  },
};