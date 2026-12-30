// commands/utility/announce.js  (same folder as game.js)
// One place to post level-ups and finished missions.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { baseEmbed } = require('./theme');

// ID of your announcements channel (right-click the channel > Copy Channel ID, Developer Mode on).
// Leave it null to post where it happened instead.
<<<<<<< Updated upstream
const ANNOUNCE_CHANNEL_ID = "1577384795632177233";
=======
const ANNOUNCE_CHANNEL_ID = '1577384795632177233';
>>>>>>> Stashed changes

// In a dedicated channel nobody sees a plain mention-free embed unless they look, so you can ping the person:
const PING_LEVEL_UP = true;       // ping the member when they level up
const PING_DAILY_MISSION = false; // ping the member for every finished daily mission (can get noisy)

// What if the announcements channel can't be used (wrong ID, bot is missing a permission...)?
//   false = skip the announcement and print the reason in the console, so nothing leaks into your chat channels
//   true  = post it in the channel the member was chatting in instead
const FALLBACK_TO_ORIGINAL_CHANNEL = false;

const hasAnnounceChannel = () => Boolean(ANNOUNCE_CHANNEL_ID);

// Finds the announcements channel and checks the bot can actually post there.
// Returns { channel } or { error: 'what is wrong' }.
async function resolveChannel(guild) {
  const id = ANNOUNCE_CHANNEL_ID;
  if (!id) return { error: 'ANNOUNCE_CHANNEL_ID is empty in announce.js.' };

  let channel;
  try {
    channel = await guild.channels.fetch(id);
  } catch (e) {
    return { error: `Discord said "${e.message}" for channel ${id}. The ID is wrong (or from another server), or the bot can't see that channel.` };
  }
  if (!channel) return { error: `Channel ${id} wasn't found in this server. Is the ID from another server?` };
  if (!channel.isTextBased()) {
    return { error: `#${channel.name} is a ${ChannelType[channel.type] ?? 'non-text'} channel, not a text channel.` };
  }

  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  const perms = me ? channel.permissionsFor(me) : null;
  if (perms) {
    const needed = [
      [PermissionFlagsBits.ViewChannel, 'View Channel'],
      [channel.isThread() ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages, 'Send Messages'],
      [PermissionFlagsBits.EmbedLinks, 'Embed Links'],
    ];
    const missing = needed.filter(([flag]) => !perms.has(flag)).map(([, name]) => name);
    if (missing.length) {
      return { error: `The bot is missing ${missing.join(', ')} in #${channel.name}. Check the channel's permissions for the bot's role.` };
    }
  }
  return { channel };
}

let lastLogged = { text: null, at: 0 };
function logProblem(text) {
  // The same problem is only printed once a minute so a busy chat doesn't flood the console
  if (lastLogged.text === text && Date.now() - lastLogged.at < 60 * 1000) return;
  lastLogged = { text, at: Date.now() };
  console.warn(`[announce] Can't use the announcements channel: ${text}`);
}

/**
 * Post an announcement about the author of `message`.
 * payload = { embeds: [...] }. Pass { ping: true } to mention the author.
 * Returns true when it was posted.
 */
async function announce(message, payload, { ping = false } = {}) {
  const { channel, error } = await resolveChannel(message.guild);

  let target = channel;
  if (!target) {
    logProblem(error);
    if (!FALLBACK_TO_ORIGINAL_CHANNEL) return false;
    target = message.channel;
  }

  // Posting somewhere else? Say where it came from.
  if (target.id !== message.channel.id) {
    for (const embed of payload.embeds ?? []) {
      embed.addFields({ name: '\u200b', value: `-# From <#${message.channel.id}>` });
    }
  }

  try {
    await target.send({
      ...payload,
      content: ping ? `<@${message.author.id}>` : undefined,
      allowedMentions: { users: ping ? [message.author.id] : [] },
    });
    return true;
  } catch (e) {
    console.error(`[announce] Sending to #${target.name ?? target.id} failed:`, e.message);
    return false;
  }
}

<<<<<<< Updated upstream
module.exports = { ANNOUNCE_CHANNEL_ID, PING_LEVEL_UP, PING_DAILY_MISSION, hasAnnounceChannel, announce };
=======
// Used by /testannounce: posts a test message and says exactly what is wrong if it fails.
async function testAnnounce(guild, user) {
  const { channel, error } = await resolveChannel(guild);
  if (!channel) return `❌ ${error}`;

  try {
    await channel.send({
      embeds: [
        baseEmbed()
          .setAuthor({ name: 'ANNOUNCEMENT TEST' })
          .setDescription(`${user} ran a test. If you can see this, level-ups and finished missions will be posted here.`),
      ],
      allowedMentions: { parse: [] },
    });
  } catch (e) {
    return `❌ Sending to #${channel.name} failed: ${e.message}`;
  }
  return (
    `✅ Test message sent to <#${channel.id}>.\n` +
    'If a finished mission still shows up in another channel, the bot is running an old copy of the files. Restart it.'
  );
}

module.exports = {
  ANNOUNCE_CHANNEL_ID,
  PING_LEVEL_UP,
  PING_DAILY_MISSION,
  hasAnnounceChannel,
  announce,
  testAnnounce,
};
>>>>>>> Stashed changes
