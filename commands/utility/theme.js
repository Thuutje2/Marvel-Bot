// commands/utility/theme.js  (same folder as game.js)
// Shared look for every embed: Marvel red, uppercase headers, stat panels, progress bars.
const { EmbedBuilder } = require('discord.js');

const MARVEL_RED = 0xed1d24;
const SEASON_LABEL = 'SEASON 1'; // change this when you start a new season
const DIVIDER = '▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬';

// Every embed starts from this: colour + branded footer + timestamp
function baseEmbed(color = MARVEL_RED) {
  return new EmbedBuilder()
    .setColor(color)
    .setFooter({ text: `MARVEL FACTION WAR  •  ${SEASON_LABEL}` })
    .setTimestamp();
}

const fmt = (n) => Number(n).toLocaleString('en-US');

// ▰▰▰▰▱▱▱▱ progress bar from a 0-1 ratio
function bar(current, total, size = 12) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
  const filled = Math.round(ratio * size);
  return '▰'.repeat(filled) + '▱'.repeat(size - filled);
}

const pct = (current, total) => (total > 0 ? Math.round((Math.min(current, total) / total) * 100) : 0);

// 🥇 🥈 🥉 then `#4`, `#5` ...
const medal = (i) => ['🥇', '🥈', '🥉'][i] ?? `\`#${i + 1}\``;

// Aligned label/value block rendered as a code panel
function panel(rows) {
  const w = Math.max(...rows.map(([label]) => label.length));
  return '```\n' + rows.map(([label, value]) => `${label.padEnd(w)}  ${value}`).join('\n') + '\n```';
}

module.exports = { MARVEL_RED, DIVIDER, baseEmbed, fmt, bar, pct, medal, panel };