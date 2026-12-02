const { Events } = require('discord.js');
const { handleMessageXp } = require('../commands/utility/xp');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    handleMessageXp(message).catch((e) => console.error('XP error:', e));
  },
};