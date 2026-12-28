// commands/profiles/card.js  (discord.js v14, Node 18+)
const {
  SlashCommandBuilder, AttachmentBuilder, MessageFlags,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { createCanvas } = require('@napi-rs/canvas');
const { drawCard, loadImage } = require('../../utils/cardImage');
const db = require('../../database');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const PICTURE_SLOTS = ['icon', 'picture1', 'picture2', 'picture3', 'picture4'];
const DEFAULT_COLOR = '#E23636';

// The text boxes people get for each section: [key, label, max length, big box?]
const FORMS = {
  about: {
    title: 'About you',
    fields: [
      ['name', 'Name on your card', 50],
      ['pronouns', 'Pronouns', 30],
      ['bio', 'About me', 500, true],
    ],
  },
  yn: {
    title: 'Your Y/N',
    fields: [
      ['ynName', 'Y/N name', 50],
      ['ynInfo', 'About your Y/N', 500, true],
      ['ynLink', 'Link (starts with https://)', 300],
    ],
  },
  marvel: {
    title: 'Marvel favorites',
    fields: [
      ['movie', 'Favorite movie', 100],
      ['series', 'Favorite series', 100],
      ['character', 'Favorite character', 100],
    ],
  },
};

// ---------- storage (MySQL) ----------
async function getFields(userId) {
  const [rows] = await db.query('SELECT * FROM card_profiles WHERE user_id = ?', [userId]);
  const { user_id, ...fields } = rows[0] ?? {};
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}

// Text answers plus the pictures
async function getProfile(userId) {
  const profile = await getFields(userId);
  const [images] = await db.query('SELECT slot, image FROM card_images WHERE user_id = ?', [userId]);
  for (const { slot, image } of images) profile[slot] = image;
  return profile;
}

// Only the keys passed in are changed; an empty value removes that answer.
// The keys always come from this file, never from what a user typed.
async function saveProfile(userId, changes) {
  const keys = Object.keys(changes);
  const columns = keys.map((key) => `\`${key}\``);
  await db.query(
    `INSERT INTO card_profiles (user_id, ${columns.join(', ')})
     VALUES (?, ${keys.map(() => '?').join(', ')})
     ON DUPLICATE KEY UPDATE ${columns.map((c) => `${c} = VALUES(${c})`).join(', ')}`,
    [userId, ...keys.map((key) => changes[key] || null)],
  );
}

// Pictures are made smaller first, so the database stays light
async function savePicture(userId, slot, data) {
  const picture = await loadImage(data);
  const scale = Math.min(1, 800 / Math.max(picture.width, picture.height));
  const canvas = createCanvas(Math.round(picture.width * scale), Math.round(picture.height * scale));
  canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
  await db.query(
    'REPLACE INTO card_images (user_id, slot, image) VALUES (?, ?, ?)',
    [userId, slot, await canvas.encode('webp', 85)],
  );
}

// ---------- helpers ----------
const privately = (content) => ({ content, flags: MessageFlags.Ephemeral });

function isWebLink(text) {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

async function buildCard(user, p) {
  // A broken picture is skipped instead of breaking the card
  const open = (data) => (data ? loadImage(data).catch(() => null) : null);
  const avatar = async () => {
    try {
      const response = await fetch(user.displayAvatarURL({ extension: 'png', size: 512 }));
      return await loadImage(Buffer.from(await response.arrayBuffer()));
    } catch {
      return null;
    }
  };

  const image = await drawCard(p, {
    username: user.username,
    displayName: user.displayName,
    color: p.color ?? DEFAULT_COLOR,
    icon: (await open(p.icon)) ?? (await avatar()),
    pictures: (await Promise.all(PICTURE_SLOTS.slice(1).map((slot) => open(p[slot])))).filter(Boolean),
  });

  const components = p.ynLink
    ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Open my link').setEmoji('🔗').setStyle(ButtonStyle.Link).setURL(p.ynLink),
      )]
    : [];

  return { files: [new AttachmentBuilder(image, { name: 'card.png' })], components };
}

// ---------- subcommands ----------
async function editSection(interaction, section) {
  const form = FORMS[section];
  const current = await getFields(interaction.user.id);
  const customId = `card-${section}-${interaction.id}`;

  const modal = new ModalBuilder().setCustomId(customId).setTitle(form.title);
  for (const [key, label, max, big] of form.fields) {
    const input = new TextInputBuilder()
      .setCustomId(key)
      .setLabel(label)
      .setMaxLength(max)
      .setStyle(big ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(false);
    if (current[key]) input.setValue(current[key]);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  await interaction.showModal(modal);

  // Wait for the answer here, so your interaction handler needs no changes
  const submit = await interaction
    .awaitModalSubmit({ time: 10 * 60_000, filter: (i) => i.customId === customId })
    .catch(() => null);
  if (!submit) return;

  const changes = {};
  for (const [key] of form.fields) changes[key] = submit.fields.getTextInputValue(key).trim();

  if (changes.ynLink && !isWebLink(changes.ynLink)) {
    delete changes.ynLink;
    await saveProfile(interaction.user.id, changes);
    return submit.reply(privately('⚠️ Saved, except the link. It has to start with `https://`. Run `/card yn` to try again.'));
  }
  if (changes.ynLink) changes.ynLink = new URL(changes.ynLink).href;

  await saveProfile(interaction.user.id, changes);
  return submit.reply(privately('✅ Saved! Use `/card view` to see your card.'));
}

async function setPictures(interaction) {
  const chosen = PICTURE_SLOTS
    .map((slot) => [slot, interaction.options.getAttachment(slot)])
    .filter(([, file]) => file);

  if (!chosen.length) {
    return interaction.reply(privately('Pick at least one picture: `icon` or `picture1` to `picture4`.'));
  }
  const bad = chosen.find(([, f]) => !IMAGE_TYPES[f.contentType] || f.size > MAX_IMAGE_BYTES);
  if (bad) {
    return interaction.reply(privately(`⚠️ \`${bad[0]}\` must be a PNG, JPG, GIF or WEBP of at most 5 MB.`));
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Discord upload links expire, so we keep our own copy of each picture
  for (const [slot, file] of chosen) {
    try {
      const response = await fetch(file.url);
      if (!response.ok) throw new Error(`Download failed: ${response.status}`);
      await savePicture(interaction.user.id, slot, Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      return interaction.editReply(`⚠️ I could not save \`${slot}\`, please try again.`);
    }
  }
  return interaction.editReply('✅ Pictures saved! Use `/card view` to see your card.');
}

async function viewCard(interaction) {
  const user = interaction.options.getUser('user') ?? interaction.user;
  const profile = await getProfile(user.id);

  if (!Object.keys(profile).length) {
    return interaction.reply(privately(
      user.id === interaction.user.id
        ? "You don't have a card yet! Start with `/card help`."
        : `${user.displayName} hasn't made a card yet.`,
    ));
  }
  await interaction.deferReply();
  return interaction.editReply(await buildCard(user, profile));
}

async function reset(interaction) {
  const part = interaction.options.getString('part');
  const keys = {
    about: ['name', 'pronouns', 'bio'],
    yn: ['ynName', 'ynInfo', 'ynLink'],
    marvel: ['movie', 'series', 'character'],
    color: ['color'],
  };
  const userId = interaction.user.id;
  const fields = part === 'everything' ? Object.values(keys).flat() : keys[part];

  if (fields) await saveProfile(userId, Object.fromEntries(fields.map((key) => [key, null])));
  if (part === 'pictures' || part === 'everything') {
    await db.query('DELETE FROM card_images WHERE user_id = ?', [userId]);
  }
  return interaction.reply(privately(`🗑️ Removed: **${part}**.`));
}

const HELP = [
  '**Make your own card** 💫',
  '`/card about` – your name, pronouns and bio',
  '`/card yn` – your Y/N and your link',
  '`/card marvel` – favorite movie, series and character',
  '`/card pictures` – upload an icon and up to 4 pictures',
  '`/card color` – pick the color of your card',
  '`/card view` – show your card (or someone else\'s)',
  '`/card reset` – remove part or all of your card',
  '',
  'Everything is optional. To change something, run the command again. Empty a box to remove it.',
].join('\n');

// ---------- the command ----------
module.exports = {
  name: 'card',
  description: 'Your own custom card',
  data: new SlashCommandBuilder()
    .setName('card')
    .setDescription('Your own custom card')
    .addSubcommand((s) => s.setName('help').setDescription('How to make your card'))
    .addSubcommand((s) => s.setName('view').setDescription('Show a card')
      .addUserOption((o) => o.setName('user').setDescription('Whose card? Empty = yours')))
    .addSubcommand((s) => s.setName('about').setDescription('Set your name, pronouns and bio'))
    .addSubcommand((s) => s.setName('yn').setDescription('Set your Y/N and link'))
    .addSubcommand((s) => s.setName('marvel').setDescription('Set your Marvel favorites'))
    .addSubcommand((s) => {
      s.setName('pictures').setDescription('Add pictures to your card');
      for (const slot of PICTURE_SLOTS) {
        s.addAttachmentOption((o) => o.setName(slot)
          .setDescription(slot === 'icon' ? 'Small picture in the corner' : 'Big picture on your card'));
      }
      return s;
    })
    .addSubcommand((s) => s.setName('color').setDescription('Change the color of your card')
      .addStringOption((o) => o.setName('color').setDescription('A color name (pink, blue...) or a hex code like #FF66AA')
        .setRequired(true)))
    .addSubcommand((s) => s.setName('reset').setDescription('Remove things from your card')
      .addStringOption((o) => o.setName('part').setDescription('What to remove').setRequired(true)
        .addChoices(...['about', 'yn', 'marvel', 'pictures', 'color', 'everything']
          .map((v) => ({ name: v, value: v }))))),

  // Prefix version: "!card" or "!card @someone" shows a card
  async execute(...args) {
    const message = args.find((a) => a?.author && typeof a.reply === 'function');
    if (!message) return;
    const user = message.mentions.users.first() ?? message.author;
    const profile = await getProfile(user.id);
    if (!Object.keys(profile).length) {
      return message.reply(user.id === message.author.id
        ? "You don't have a card yet! Type `/card help` to make one."
        : `${user.displayName} hasn't made a card yet.`);
    }
    return message.reply(await buildCard(user, profile));
  },

  // Slash version: /card ...
  async executeSlash(...args) {
    const interaction = args.find((a) => a?.commandName && a.options);
    if (!interaction) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'help') return interaction.reply(privately(HELP));
    if (sub === 'view') return viewCard(interaction);
    if (sub === 'pictures') return setPictures(interaction);
    if (sub === 'reset') return reset(interaction);
    if (sub === 'color') {
      const names = { red: '#E23636', blue: '#3B82F6', green: '#22C55E', purple: '#A855F7', pink: '#FF66AA', black: '#111111', white: '#FFFFFF', gold: '#F5C542' };
      const input = interaction.options.getString('color').trim().toLowerCase();
      const hex = names[input] ?? (/^#?[0-9a-f]{6}$/.test(input) ? `#${input.replace('#', '')}` : null);
      if (!hex) {
        return interaction.reply(privately(`Use a hex code like \`#FF66AA\` or one of: ${Object.keys(names).join(', ')}.`));
      }
      await saveProfile(interaction.user.id, { color: hex });
      return interaction.reply(privately(`🎨 Color set to \`${hex}\`.`));
    }
    return editSection(interaction, sub);
  },
};