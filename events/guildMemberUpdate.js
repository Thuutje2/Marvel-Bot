// events/guildMemberUpdate.js
// Keeps the database in sync when someone gets, loses or swaps a faction role.
// Needs the GuildMembers intent (privileged - enable it in the Developer Portal too).
const { Events } = require('discord.js');
const { factionKeyFromRoles, syncFaction } = require('../commands/utility/game');

module.exports = {
  name: Events.GuildMemberUpdate,
  async execute(oldMember, newMember) {
    if (newMember.user.bot) return;
    if (factionKeyFromRoles(oldMember) === factionKeyFromRoles(newMember)) return;
    await syncFaction(newMember);
  },
};