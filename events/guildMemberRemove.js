// events/guildMemberRemove.js
// When someone leaves the server they stop counting towards their faction's size (and mission targets).
// Their XP and stats are kept in case they come back.
const { Events } = require('discord.js');
const db = require('../database');

module.exports = {
  name: Events.GuildMemberRemove,
  async execute(member) {
    if (member.user?.bot) return;
    await db.query('UPDATE members SET faction = NULL, faction_joined_at = NULL WHERE user_id = ?', [member.id]);
  },
};