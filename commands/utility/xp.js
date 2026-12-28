// commands/utility/xp.js  (same folder as game.js)
// Call handleMessageXp(message) from your messageCreate event.
// Members earn a little XP for chatting (60s cooldown). Only members with a faction role earn XP.
// Every XP-eligible message also counts towards daily + faction missions.
const {
  FACTIONS, MESSAGE_XP_MIN, MESSAGE_XP_MAX, MESSAGE_COOLDOWN_MS,
  addXp, syncFaction, factionKeyFromRoles,
} = require('./game');
const { baseEmbed, fmt } = require('./theme');
const { trackActivity, getFactionSize, SMALL_FACTION_SIZE } = require('./missionEngine');
const { trackBattleMessage } = require('./battleEngine');
const { announce, PING_LEVEL_UP } = require('./announce');

const cooldowns = new Map(); // userId -> timestamp of last XP gain

// Is this message a reply to someone in the same faction? (counts for teamwork missions)
async function isReplyToFactionMate(message, factionKey) {
  if (!message.reference?.messageId) return false;
  const ref = await message.fetchReference().catch(() => null);
  if (!ref || ref.author.bot || ref.author.id === message.author.id) return false;

  // Tiny factions (e.g. 1 member) have nobody to reply to, so any reply counts for them
  if ((await getFactionSize(factionKey)) < SMALL_FACTION_SIZE) return true;

  const member = ref.member ?? (await message.guild.members.fetch(ref.author.id).catch(() => null));
  return !!member && factionKeyFromRoles(member) === factionKey;
}

async function handleMessageXp(message) {
  if (message.author.bot || !message.guild || !message.member) return;

  const now = Date.now();
  if (now - (cooldowns.get(message.author.id) ?? 0) < MESSAGE_COOLDOWN_MS) return;

  const factionKey = await syncFaction(message.member);
  if (!factionKey) return; // no faction role, no XP

  cooldowns.set(message.author.id, now);

  const amount = Math.floor(Math.random() * (MESSAGE_XP_MAX - MESSAGE_XP_MIN + 1)) + MESSAGE_XP_MIN;
  const { xp, oldLevel, newLevel } = await addXp(message.author.id, amount, 1);

  if (newLevel > oldLevel) {
    const f = FACTIONS[factionKey];
    const embed = baseEmbed(f.color)
      .setAuthor({ name: 'LEVEL UP', iconURL: message.author.displayAvatarURL() })
      .setThumbnail(message.author.displayAvatarURL({ size: 128 }))
      .setDescription(
        `### ${f.emoji} LEVEL ${newLevel}\n` +
        `${message.author} has risen through the ranks of the **${f.name}**.\n` +
        `-# ${fmt(xp)} total XP`,
      );
    // Goes to the announcements channel set in announce.js (or the current channel if none is set)
    await announce(message, { embeds: [embed] }, { ping: PING_LEVEL_UP });
  }

  // Missions (never throws)
  const replied = await isReplyToFactionMate(message, factionKey).catch(() => false);
  await trackActivity(message, factionKey, {
    messages: 1,
    xp: amount,
    faction_replies: replied ? 1 : 0,
  });

  // Passive battle damage, if their faction is currently in a battle (never throws)
  await trackBattleMessage(message, factionKey);
}

module.exports = { handleMessageXp };