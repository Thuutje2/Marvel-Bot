const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { MARVEL_RED, DIVIDER, baseEmbed } = require('../utility/theme');

// ---------------------------------------------------------------------------
// How this works
// ---------------------------------------------------------------------------
// The help list is built from client.commands, so a new command appears here
// automatically. To control how it shows up, add these optional fields to the
// command's module.exports:
//
//   category: 'Daily Questions',          // groups commands in the list
//   usage: ['!make question <question>'] // string or array, shown in help <name>
//   aliases: ['mq']                       // other names for help <name>
//
// Slash subcommands (/faction info, /admin givexp ...) are read straight from
// the command's `data`, so they are listed automatically too.
// Commands without a category are listed under "Other".
// ---------------------------------------------------------------------------

// Show commands the member can't use (marked with 🔒) instead of hiding them.
// Set to false to hide commands that need permissions the member doesn't have.
const SHOW_LOCKED = true;

// Order of the categories in the overview. Unlisted categories come after
// these (alphabetically), and "Other" always comes last.
const CATEGORY_ORDER = ['Faction War', 'Daily Questions', 'Moderation', 'Info'];
const FALLBACK_CATEGORY = 'Other';

const CATEGORY_ICONS = {
  'Faction War': '⚔️',
  'Daily Questions': '❓',
  Moderation: '🔨',
  Info: 'ℹ️',
  Other: '📦',
};

const PERMISSION_LABELS = {
  Administrator: 'Administrator',
  ManageGuild: 'Manage Server',
  ManageMessages: 'Manage Messages',
  ManageChannels: 'Manage Channels',
  ManageRoles: 'Manage Roles',
  KickMembers: 'Kick Members',
  BanMembers: 'Ban Members',
};

function prettyPermission(name) {
  return PERMISSION_LABELS[name] ?? name.replace(/([a-z])([A-Z])/g, '$1 $2');
}

function getPrefix() {
  return process.env.PREFIX || '!';
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function canUse(member, command) {
  const perms = command.permissions;
  if (!perms || perms.length === 0) return true;
  if (!member) return false; // DMs: only commands without requirements are usable
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  return perms.some(
    (p) => PermissionFlagsBits[p] !== undefined && member.permissions.has(PermissionFlagsBits[p])
  );
}

// Unique commands from client.commands (optionally only the ones this member may use)
function listCommands(client, member) {
  const seen = new Set();
  const list = [];
  for (const command of client.commands.values()) {
    if (!command?.name || seen.has(command.name)) continue;
    seen.add(command.name);
    if (SHOW_LOCKED || canUse(member, command)) list.push(command);
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

function findCommand(client, input) {
  const name = input
    .trim()
    .toLowerCase()
    .replace(/^[!/]/, '')
    .replace(new RegExp(`^${escapeRegex(getPrefix())}`), '');
  return (
    client.commands.get(name) ||
    [...client.commands.values()].find((c) => c.aliases?.includes(name)) ||
    null
  );
}

// Slash subcommands, read from the command's builder
function subcommands(command) {
  try {
    return (command.data?.toJSON().options ?? [])
      .filter((o) => o.type === 1) // 1 = SUB_COMMAND
      .map((o) => ({ name: o.name, description: o.description }));
  } catch {
    return [];
  }
}

// "/name -name" depending on what the command supports
function invocation(command, prefix) {
  const tags = [];
  if (command.data) tags.push(`\`/${command.name}\``);
  if (command.execute) tags.push(`\`${prefix}${command.name}\``);
  return tags.join(' ');
}

function categoryRank(category) {
  if (category === FALLBACK_CATEGORY) return 1000;
  const index = CATEGORY_ORDER.indexOf(category);
  return index === -1 ? 500 : index;
}

// Split lines into chunks that fit in an embed field (1024 chars max)
function chunkLines(lines, limit = 1000) {
  const chunks = [];
  let current = '';
  for (const line of lines) {
    if (current && current.length + line.length + 1 > limit) {
      chunks.push(current);
      current = '';
    }
    current += (current ? '\n' : '') + line;
  }
  if (current) chunks.push(current);
  return chunks;
}

function buildOverview(client, member) {
  const prefix = getPrefix();
  const commands = listCommands(client, member);

  const groups = new Map();
  for (const command of commands) {
    const category = command.category || FALLBACK_CATEGORY;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(command);
  }

  const embed = baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'HELP' })
    .setTitle('📖  COMMAND CENTER')
    .setDescription(
      `Use \`/\` or \`${prefix}\` before a command.\n` +
        `Details: \`/help command:<name>\` or \`${prefix}help <name>\`\n${DIVIDER}`
    );

  const sortedCategories = [...groups.keys()].sort(
    (a, b) => categoryRank(a) - categoryRank(b) || a.localeCompare(b)
  );

  let anyLocked = false;
  for (const category of sortedCategories) {
    const lines = [];
    for (const command of groups.get(category)) {
      const locked = !canUse(member, command);
      if (locked) anyLocked = true;

      const subs = subcommands(command);
      const entry = [
        `${locked ? '🔒 ' : ''}${invocation(command, prefix)}`,
        command.description || 'No description.',
      ];
      if (subs.length) entry.push(`-# ↳ ${subs.map((s) => s.name).join('  •  ')}`);
      lines.push(entry.join('\n'), ''); // blank line between commands
    }
    lines.pop();

    const icon = CATEGORY_ICONS[category] ?? '▪️';
    chunkLines(lines).forEach((chunk, i) => {
      embed.addFields({
        name: i === 0 ? `${icon}  ${category.toUpperCase()}` : `${icon}  ${category.toUpperCase()} (CONTINUED)`,
        value: chunk,
      });
    });
  }

  if (groups.size === 0) {
    embed.addFields({ name: 'No commands', value: 'There are no commands available.' });
  } else if (anyLocked) {
    embed.addFields({ name: '\u200b', value: '-# 🔒 = needs extra permissions' });
  }

  return embed;
}

function buildDetails(command, member) {
  const prefix = getPrefix();
  const embed = baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'COMMAND FILE' })
    .setTitle(`${command.name.toUpperCase()}`)
    .setDescription(`${command.description || 'No description.'}\n${DIVIDER}`);

  const usage = [command.usage].flat().filter(Boolean);
  const fallbackUsage = [];
  if (command.data) fallbackUsage.push(`/${command.name}`);
  if (command.execute) fallbackUsage.push(`${prefix}${command.name}`);

  embed.addFields({
    name: '📝  USAGE',
    value: '```\n' + (usage.length ? usage : fallbackUsage).join('\n') + '\n```',
  });

  const subs = subcommands(command);
  if (subs.length) {
    embed.addFields({
      name: '🧩  SUBCOMMANDS',
      value: chunkLines(subs.map((s) => `\`${s.name}\` - ${s.description}`))[0],
    });
  }

  embed.addFields({ name: '🔗  AVAILABLE AS', value: invocation(command, prefix) || 'Unknown', inline: true });

  if (command.category) {
    embed.addFields({ name: '📂  CATEGORY', value: command.category, inline: true });
  }

  const perms = command.permissions?.length
    ? command.permissions.map(prettyPermission).join(' or ')
    : 'Everyone';
  const locked = !canUse(member, command);
  embed.addFields({
    name: locked ? '🔒  WHO CAN USE IT' : '🔓  WHO CAN USE IT',
    value: perms,
    inline: true,
  });

  if (command.aliases?.length) {
    embed.addFields({
      name: '🏷️  ALIASES',
      value: command.aliases.map((a) => `\`${prefix}${a}\``).join(', '),
    });
  }

  return embed;
}

// Returns the embed to show, or an error string
function answer(client, member, query) {
  if (!query) return { embed: buildOverview(client, member) };

  const command = findCommand(client, query);
  if (!command || (!SHOW_LOCKED && !canUse(member, command))) {
    return { error: `I don't know a command called \`${query}\`. Use \`${getPrefix()}help\` to see the list.` };
  }
  return { embed: buildDetails(command, member) };
}

module.exports = {
  name: 'help',
  category: 'Info',
  aliases: ['commands'],
  usage: ['/help', '/help command:<name>', '!help', '!help <name>'],
  description: 'Show all commands, or details about one command.',

  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show all commands, or details about one command.')
    .addStringOption((o) =>
      o.setName('command').setDescription('Command to get details about, e.g. faction')
    ),

  // Prefix command: help or help <command>
  async execute(message, args) {
    const result = answer(message.client, message.member, args[0]);
    if (result.error) return message.reply(result.error);
    return message.reply({ embeds: [result.embed], allowedMentions: { repliedUser: false } });
  },

  // Slash command: /help or /help command:<name>
  async executeSlash(interaction) {
    const query = interaction.options.getString('command');
    const result = answer(interaction.client, interaction.member, query);
    if (result.error) {
      return interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
    }
    return interaction.reply({ embeds: [result.embed], flags: MessageFlags.Ephemeral });
  },
};