// utils/game.js
const db = require('../../database');

// ---------- Config ----------
// Faction = Discord role. Paste the ID of each faction role you already hand out on join.
// (Discord: Server Settings > Roles > right-click a role > Copy Role ID, with Developer Mode on.)
const FACTIONS = {
  avengers:      { name: 'Avengers',         emoji: '🛡️', color: 0x1e90ff, focus: 'Teamwork, protection, combat',        roleId: '1577356670865113169' },
  tva:           { name: 'TVA',              emoji: '⏳', color: 0xe67e22, focus: 'Time manipulation, intelligence, control', roleId: '1577356883612930178' },
  xmen:          { name: 'X-Men',            emoji: '🧬', color: 0xf1c40f, focus: 'Mutant powers, survival, teamwork',   roleId: '1577356983877636277' },
  hydra:         { name: 'HYDRA',            emoji: '🐙', color: 0x2ecc71, focus: 'Sabotage, infiltration, domination',  roleId: '1577357187850834002' },
  guardians:     { name: 'Guardians of the Galaxy', emoji: '🚀', color: 0x9b59b6, focus: 'Space exploration, smuggling, combat', roleId: '1577357274978979880' },
  youngavengers: { name: 'Young Avengers',   emoji: '💚', color: 0xe91e63, focus: 'Speed, innovation, teamwork',          roleId: '1577357409096302766' },
  wakandans:     { name: 'Wakandans',        emoji: '🐈‍⬛', color: 0x6c3483, focus: 'Technology, defense, resources',       roleId: '1577357483104538775' },
};

const FACTION_CHOICES = Object.entries(FACTIONS).map(([value, f]) => ({ name: f.name, value }));

// XP from chatting
const MESSAGE_XP_MIN = 5;
const MESSAGE_XP_MAX = 15;
const MESSAGE_COOLDOWN_MS = 60 * 1000;

// ---------- Level maths ----------
// Level n needs 100 * (n-1)^2 total XP: L2=100, L3=400, L4=900, L5=1600 ...
const levelFromXp = (xp) => Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1;
const xpForLevel = (level) => 100 * (level - 1) ** 2;

function progressBar(current, total, size = 10) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
  const filled = Math.round(ratio * size);
  return '▰'.repeat(filled) + '▱'.repeat(size - filled);
}

// ---------- DB helpers ----------
async function ensureMember(userId) {
  await db.query('INSERT IGNORE INTO members (user_id) VALUES (?)', [userId]);
}

async function getMember(userId) {
  await ensureMember(userId);
  const [rows] = await db.query('SELECT * FROM members WHERE user_id = ?', [userId]);
  return rows[0];
}

/**
 * Add (or remove, with a negative amount) XP. Returns { xp, oldLevel, newLevel }.
 * Pass messageInc = 1 when the XP came from a chat message.
 */
async function addXp(userId, amount, messageInc = 0) {
  await ensureMember(userId);
  const [before] = await db.query('SELECT level FROM members WHERE user_id = ?', [userId]);
  const oldLevel = before[0].level;

  await db.query(
    'UPDATE members SET xp = GREATEST(0, xp + ?), messages_sent = messages_sent + ? WHERE user_id = ?',
    [amount, messageInc, userId],
  );
  const [after] = await db.query('SELECT xp FROM members WHERE user_id = ?', [userId]);
  const xp = after[0].xp;
  const newLevel = levelFromXp(xp);

  if (newLevel !== oldLevel) {
    await db.query('UPDATE members SET level = ? WHERE user_id = ?', [newLevel, userId]);
  }
  return { xp, oldLevel, newLevel };
}

// ---------- Role-based factions ----------
// Which faction does this guild member belong to, based on their roles? (null = none)
function factionKeyFromRoles(member) {
  for (const [key, f] of Object.entries(FACTIONS)) {
    if (f.roleId && member.roles.cache.has(f.roleId)) return key;
  }
  return null;
}

// Make the DB match the member's current faction role. Returns the faction key (or null).
async function syncFaction(member) {
  const key = factionKeyFromRoles(member);
  await ensureMember(member.id);
  const [rows] = await db.query('SELECT faction FROM members WHERE user_id = ?', [member.id]);
  if ((rows[0].faction ?? null) !== key) {
    await db.query(
      'UPDATE members SET faction = ?, faction_joined_at = ? WHERE user_id = ?',
      [key, key ? new Date() : null, member.id],
    );
  }
  return key;
}

// ---------- Prefix-command helpers ----------
// "avengers", "X-Men", "young avengers", "Guardians of the Galaxy" -> faction key (or null)
function findFactionKey(text) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const wanted = norm(text || '');
  if (!wanted) return null;
  for (const [key, f] of Object.entries(FACTIONS)) {
    if (norm(key) === wanted || norm(f.name) === wanted) return key;
  }
  return null;
}

// @mention or raw user ID -> User (or null)
async function resolveUser(message, arg) {
  const mentioned = message.mentions.users.first();
  if (mentioned) return mentioned;
  if (arg && /^\d{15,20}$/.test(arg)) return message.client.users.fetch(arg).catch(() => null);
  return null;
}

module.exports = {
  findFactionKey,
  resolveUser,
  FACTIONS,
  FACTION_CHOICES,
  MESSAGE_XP_MIN,
  MESSAGE_XP_MAX,
  MESSAGE_COOLDOWN_MS,
  levelFromXp,
  xpForLevel,
  progressBar,
  ensureMember,
  getMember,
  addXp,
  factionKeyFromRoles,
  syncFaction,
};