const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { testAnnounce } = require('../utility/announce');

module.exports = {
  name: 'testannounce',
  category: 'Faction War',
  permissions: ['Administrator'],
  usage: ['/testannounce', '-testannounce'],
  description: 'Admins: send a test message to the announcements channel, and see what is wrong if it fails.',

  data: new SlashCommandBuilder()
    .setName('testannounce')
    .setDescription('Admins: test the announcements channel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  // Prefix: -testannounce
  async execute(message) {
    if (!message.guild) return;
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return message.reply('You need the Administrator permission to use this.');
    }
    return message.reply(await testAnnounce(message.guild, message.author));
  },

  // Slash: /testannounce
  async executeSlash(interaction) {
    if (!interaction.guild) {
      return interaction.reply({ content: 'This command only works in a server.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return interaction.editReply(await testAnnounce(interaction.guild, interaction.user));
  },
};