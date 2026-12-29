// commands/utility/announce.js  (same folder as game.js)
// One place to post level-ups and finished missions.

// Paste the ID of your announcements channel here (right-click the channel > Copy Channel ID, Developer Mode on).
// Leave it null to post where it happened instead.
const ANNOUNCE_CHANNEL_ID = "1577384795632177233";

// In a dedicated channel nobody sees a plain mention-free embed unless they look, so you can ping the person:
const PING_LEVEL_UP = true;       // ping the member when they level up
const PING_DAILY_MISSION = false; // ping the member for every finished daily mission (can get noisy)

const hasAnnounceChannel = () => Boolean(ANNOUNCE_CHANNEL_ID);

let warned = false;
async function getChannel(message) {
  if (ANNOUNCE_CHANNEL_ID) {
    const channel = await message.guild.channels.fetch(ANNOUNCE_CHANNEL_ID).catch(() => null);
    if (channel?.isTextBased()) return channel;
    if (!warned) {
      warned = true;
      console.warn(`ANNOUNCE_CHANNEL_ID (${ANNOUNCE_CHANNEL_ID}) isn't a channel I can post in - using the original channel instead.`);
    }
  }
  return message.channel;
}

/**
 * Post an announcement about the author of `message`.
 * payload = { embeds: [...] }. Pass { ping: true } to mention the author.
 */
async function announce(message, payload, { ping = false } = {}) {
  const channel = await getChannel(message);

  // Posting somewhere else? Say where it came from.
  if (channel.id !== message.channel.id) {
    for (const embed of payload.embeds ?? []) {
      embed.addFields({ name: '\u200b', value: `-# From <#${message.channel.id}>` });
    }
  }

  return channel
    .send({
      ...payload,
      content: ping ? `<@${message.author.id}>` : undefined,
      allowedMentions: { users: ping ? [message.author.id] : [] },
    })
    .catch(() => {});
}

module.exports = { ANNOUNCE_CHANNEL_ID, PING_LEVEL_UP, PING_DAILY_MISSION, hasAnnounceChannel, announce };
