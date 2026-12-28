// commands/utility/missionEngine.js  (same folder as game.js)
// All the mission logic: config, daily rotation, progress tracking, rewards.
// Progress is tracked automatically from chat activity (see xp.js) - nobody has to "claim" anything.
const db = require('../../database');
const { FACTIONS, addXp } = require('./game');
const { baseEmbed, fmt, bar, medal, DIVIDER } = require('./theme');
const { announce, hasAnnounceChannel, PING_DAILY_MISSION } = require('./announce');

// ===========================================================================
// CONFIG - tweak freely
// ===========================================================================
const TIMEZONE = 'Europe/Amsterdam'; // daily missions reset at midnight here, weekly ones on Monday
const DAILY_COUNT = 3;               // how many daily missions each day

// Finished missions are posted in the announcements channel set in announce.js

// What a mission can track (all counted from XP-eligible chat messages, so spamming doesn't help):
//   messages        - messages sent
//   xp              - XP earned from chatting
//   faction_replies - replies to a member of your own faction (teamwork!)
const METRIC_TEXT = {
  messages: (n) => `Send ${fmt(n)} messages`,
  xp: (n) => `Earn ${fmt(n)} XP from chatting`,
  faction_replies: (n) => `Reply to faction mates ${fmt(n)} times`,
};

// Pool the daily missions are drawn from (same set for everyone, a new mix every day)
const DAILY_POOL = [
  { key: 'patrol',    name: 'Patrol the City',        metric: 'messages',        target: 15,  xp: 50 },
  { key: 'rapid',     name: 'Rapid Response',         metric: 'messages',        target: 30,  xp: 120 },
  { key: 'intel',     name: 'Intelligence Gathering', metric: 'xp',              target: 100, xp: 60 },
  { key: 'deepcover', name: 'Deep Cover',             metric: 'xp',              target: 250, xp: 130 },
  { key: 'teamwork',  name: 'Teamwork',               metric: 'faction_replies', target: 3,   xp: 100 },
  { key: 'alliance',  name: 'Strong Alliance',        metric: 'faction_replies', target: 6,   xp: 200 },
];

// Daily reward bonuses
const STREAK_BONUS_PER_DAY = 0.1;  // +10% per streak day...
const STREAK_BONUS_MAX_DAYS = 5;   // ...up to +50%
const FACTION_DAILY_BONUS = { youngavengers: 0.25 }; // Young Avengers: extra rewards for dailies/streaks. Add more factions if you like.

// Weekly faction missions. Flavour is themed, the tracked metric is one of the above.
// target = perMember x number of active members, so big factions don't automatically win.
const FACTION_MISSIONS = {
  avengers:      { title: 'Avengers Assemble',   flavor: 'Rally the team and hold the line.',             metric: 'messages',        perMember: 25 },
  tva:           { title: 'Prune the Timeline',  flavor: 'Repair the anomalies before they spread.',      metric: 'xp',              perMember: 200 },
  xmen:          { title: 'Mutant Rescue',       flavor: 'Stand together and protect mutantkind.',        metric: 'faction_replies', perMember: 5 },
  hydra:         { title: 'Operation: Infiltrate', flavor: 'Quietly take over every conversation.',       metric: 'messages',        perMember: 25 },
  guardians:     { title: 'Galactic Run',        flavor: 'A job, a ship and a very bad plan.',            metric: 'xp',              perMember: 200 },
  youngavengers: { title: 'Training Montage',    flavor: 'Faster, stronger, together.',                   metric: 'faction_replies', perMember: 5 },
  wakandans:     { title: 'Vibranium Harvest',   flavor: 'Gather every last scrap for the kingdom.',      metric: 'xp',              perMember: 200 },
};
const FACTION_MISSION_BASE_XP = 250; // paid to every contributor; doubles at 100% participation

// ---- Fairness / difficulty --------------------------------------------------
// Weekly target = perMember x FACTION_DIFFICULTY x (number of members with the faction role) ^ FACTION_SIZE_EXPONENT
//   FACTION_DIFFICULTY    - overall difficulty. 1 = the perMember numbers above, 3 = three times as hard.
//   FACTION_SIZE_EXPONENT - 1 = exactly fair per person (12 members need 12x what 1 member needs).
//                           Above 1 (e.g. 1.15) makes big factions slightly harder per person, below 1 easier.
// The target follows the live role count: people join or leave, the target moves with them.
const FACTION_DIFFICULTY = 3;
const FACTION_SIZE_EXPONENT = 1;
const FACTION_MIN_TARGET = 10;

// Tiny factions can't reply to "faction mates" (TVA with 1 member never could), so while a faction
// has fewer than this many members, replies to ANY member count for teamwork progress.
const SMALL_FACTION_SIZE = 4;

// ===========================================================================
// Time helpers (everything is "today in TIMEZONE")
// ===========================================================================
const dayFormatter = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIMEZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

// "2026-12-02" - built from parts so it doesn't depend on the locale data of your Node build
function todayKey(date = new Date()) {
  const p = Object.fromEntries(dayFormatter.formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

function addDays(dayKey, n) {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// Monday of the week containing dayKey
function weekKeyFor(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0
  return addDays(dayKey, -dow);
}

function tzOffsetMs(ms) {
  const p = Object.fromEntries(partsFormatter.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

// The real instant at which dayKey starts in TIMEZONE (handles daylight saving)
function startOfDayMs(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffsetMs(guess);
  t = guess - tzOffsetMs(t);
  return t;
}

const nextDailyResetTs = () => Math.floor(startOfDayMs(addDays(todayKey(), 1)) / 1000);
const nextWeeklyResetTs = () => Math.floor(startOfDayMs(addDays(weekKeyFor(todayKey()), 7)) / 1000);

// ===========================================================================
// Daily missions
// ===========================================================================
function hash(str) {
  let h = 2166136261;
  for (const c of str) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Same mix for everyone, different every day
function dailyMissionsFor(dayKey) {
  return [...DAILY_POOL]
    .sort((a, b) => hash(dayKey + a.key) - hash(dayKey + b.key))
    .slice(0, DAILY_COUNT);
}

async function getStreakInfo(userId, dayKey) {
  const [rows] = await db.query(
    'SELECT daily_streak, last_daily_day, missions_completed FROM members WHERE user_id = ?',
    [userId],
  );
  const r = rows[0] ?? {};
  const streak = r.daily_streak ?? 0;
  const last = r.last_daily_day ?? null;
  const continuing = last === dayKey || last === addDays(dayKey, -1);
  return {
    current: continuing ? streak : 0,                              // streak as it stands today
    projected: last === dayKey ? streak : continuing ? streak + 1 : 1, // streak once they complete one today
    doneToday: last === dayKey,
    completed: r.missions_completed ?? 0,
  };
}

function rewardFor(mission, factionKey, streak) {
  const factionBonus = FACTION_DAILY_BONUS[factionKey] ?? 0;
  const streakBonus = Math.min(streak, STREAK_BONUS_MAX_DAYS) * STREAK_BONUS_PER_DAY;
  return {
    xp: Math.round(mission.xp * (1 + factionBonus + streakBonus)),
    bonusPct: Math.round((factionBonus + streakBonus) * 100),
    factionBonus,
    streakBonus,
  };
}

async function getDailyState(userId, factionKey) {
  const dayKey = todayKey();
  const [rows] = await db.query(
    'SELECT mission_key, progress, completed FROM daily_progress WHERE user_id = ? AND day_key = ?',
    [userId, dayKey],
  );
  const byKey = Object.fromEntries(rows.map((r) => [r.mission_key, r]));
  const streak = await getStreakInfo(userId, dayKey);

  const missions = dailyMissionsFor(dayKey).map((m) => ({
    ...m,
    text: METRIC_TEXT[m.metric](m.target),
    progress: Math.min(m.target, byKey[m.key]?.progress ?? 0),
    completed: !!byKey[m.key]?.completed,
    reward: rewardFor(m, factionKey, streak.projected),
  }));
  return { dayKey, streak, missions };
}

async function bumpStreak(userId, dayKey) {
  const info = await getStreakInfo(userId, dayKey);
  if (!info.doneToday) {
    await db.query('UPDATE members SET daily_streak = ?, last_daily_day = ? WHERE user_id = ?', [info.projected, dayKey, userId]);
  }
  return info.projected;
}

async function completeDaily(user, factionKey, mission, dayKey) {
  const streak = await bumpStreak(user.id, dayKey);
  const reward = rewardFor(mission, factionKey, streak);
  const res = await addXp(user.id, reward.xp);
  await db.query('UPDATE members SET missions_completed = missions_completed + 1 WHERE user_id = ?', [user.id]);

  const f = FACTIONS[factionKey];
  const notes = [];
  if (reward.factionBonus) notes.push(`${f.emoji} ${f.name} bonus  +${Math.round(reward.factionBonus * 100)}%`);
  if (streak > 1) notes.push(`🔥 ${streak}-day streak  +${Math.round(Math.min(streak, STREAK_BONUS_MAX_DAYS) * STREAK_BONUS_PER_DAY * 100)}%`);

  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'MISSION COMPLETE', iconURL: user.displayAvatarURL() })
    .setDescription(`### ✅ ${mission.name.toUpperCase()}\n${user} completed a daily mission.`)
    .addFields({ name: '🎁  REWARD', value: `**+${fmt(reward.xp)} XP**${notes.length ? `\n-# ${notes.join('  •  ')}` : ''}` });
  if (res.newLevel > res.oldLevel) {
    embed.addFields({ name: '\u200b', value: `🎉 **Level ${res.newLevel}!**` });
  }
  return { embed, reply: true };
}

// ===========================================================================
// Faction missions
// ===========================================================================
// How many members hold this faction's role (cached for 30s so chatting doesn't hammer the database)
const sizeCache = new Map();
async function getFactionSize(factionKey) {
  const cached = sizeCache.get(factionKey);
  if (cached && Date.now() - cached.at < 30 * 1000) return cached.size;
  const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM members WHERE faction = ?', [factionKey]);
  const size = Math.max(1, Number(n));
  sizeCache.set(factionKey, { size, at: Date.now() });
  return size;
}

const targetFor = (def, size) =>
  Math.max(FACTION_MIN_TARGET, Math.round(def.perMember * FACTION_DIFFICULTY * Math.pow(size, FACTION_SIZE_EXPONENT)));

async function getFactionMission(factionKey) {
  const def = FACTION_MISSIONS[factionKey];
  if (!def) return null;
  const weekKey = weekKeyFor(todayKey());
  const select = () => db.query('SELECT * FROM faction_missions WHERE faction = ? AND week_key = ?', [factionKey, weekKey]);

  const size = await getFactionSize(factionKey);
  const target = targetFor(def, size);

  let [rows] = await select();
  if (!rows.length) {
    await db.query(
      'INSERT IGNORE INTO faction_missions (faction, week_key, target, members_at_start) VALUES (?, ?, ?, ?)',
      [factionKey, weekKey, target, size],
    );
    [rows] = await select();
  }

  // Keep an active mission in step with the faction's current size
  let m = rows[0];
  if (m.status === 'active' && (m.target !== target || m.members_at_start !== size)) {
    await db.query('UPDATE faction_missions SET target = ?, members_at_start = ? WHERE id = ?', [target, size, m.id]);
    m = { ...m, target, members_at_start: size };
  }
  return { ...m, def, text: METRIC_TEXT[def.metric](m.target), completed: m.status === 'completed' };
}

async function getContributors(missionId, limit = 5) {
  const [rows] = await db.query(
    'SELECT user_id, amount FROM faction_mission_contrib WHERE mission_id = ? ORDER BY amount DESC LIMIT ?',
    [missionId, limit],
  );
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM faction_mission_contrib WHERE mission_id = ?', [missionId]);
  return { rows, total: Number(total) };
}

async function getContribution(missionId, userId) {
  const [rows] = await db.query('SELECT amount FROM faction_mission_contrib WHERE mission_id = ? AND user_id = ?', [missionId, userId]);
  return rows[0]?.amount ?? 0;
}

// Payout per contributor: base, scaling up to double with participation
const factionPayout = (contributors, members) =>
  Math.round(FACTION_MISSION_BASE_XP * (1 + Math.min(1, contributors / Math.max(1, members))));

async function completeFactionMission(mission, factionKey) {
  const f = FACTIONS[factionKey];
  const [contributors] = await db.query(
    'SELECT user_id, amount FROM faction_mission_contrib WHERE mission_id = ? ORDER BY amount DESC',
    [mission.id],
  );
  const payout = factionPayout(contributors.length, mission.members_at_start);
  for (const c of contributors) await addXp(c.user_id, payout);

  const top = contributors.slice(0, 3).map((c, i) => `${medal(i)} <@${c.user_id}>  •  **${fmt(c.amount)}**`).join('\n');
  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'FACTION MISSION COMPLETE' })
    .setTitle(`${f.emoji}  ${mission.def.title.toUpperCase()}`)
    .setDescription(`### ✅ The ${f.name} did it!\n*${mission.def.flavor}*\n${DIVIDER}`)
    .addFields(
      {
        name: '🤝  PARTICIPATION',
        value: `${bar(contributors.length, mission.members_at_start, 10)}  **${contributors.length}/${mission.members_at_start}** operatives`,
      },
      { name: '🎁  REWARD', value: `**+${fmt(payout)} XP** to every contributor` },
      { name: '⭐  TOP CONTRIBUTORS', value: top || '*-*' },
    );
  return { embed, reply: false };
}

async function trackFaction(user, factionKey, deltas) {
  const def = FACTION_MISSIONS[factionKey];
  const delta = def ? deltas[def.metric] ?? 0 : 0;
  if (!delta) return [];

  const mission = await getFactionMission(factionKey);
  if (!mission || mission.completed) return [];

  await db.query("UPDATE faction_missions SET progress = progress + ? WHERE id = ? AND status = 'active'", [delta, mission.id]);
  await db.query(
    'INSERT INTO faction_mission_contrib (mission_id, user_id, amount) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE amount = amount + VALUES(amount)',
    [mission.id, user.id, delta],
  );

  const [[row]] = await db.query('SELECT progress, target FROM faction_missions WHERE id = ?', [mission.id]);
  if (row.progress < row.target) return [];

  // Only one message gets to flip it to completed (guards against two messages finishing it at once)
  const [res] = await db.query(
    "UPDATE faction_missions SET status = 'completed', completed_at = NOW() WHERE id = ? AND status = 'active'",
    [mission.id],
  );
  return res.affectedRows === 1 ? [await completeFactionMission(mission, factionKey)] : [];
}

// ===========================================================================
// Entry point - called from xp.js for every XP-eligible message
// ===========================================================================
async function trackDaily(user, factionKey, deltas) {
  const dayKey = todayKey();
  const out = [];
  for (const mission of dailyMissionsFor(dayKey)) {
    const delta = deltas[mission.metric] ?? 0;
    if (!delta) continue;

    const where = [user.id, dayKey, mission.key];
    await db.query('INSERT IGNORE INTO daily_progress (user_id, day_key, mission_key) VALUES (?, ?, ?)', where);
    await db.query(
      'UPDATE daily_progress SET progress = progress + ? WHERE user_id = ? AND day_key = ? AND mission_key = ? AND completed = 0',
      [delta, ...where],
    );
    const [[row]] = await db.query(
      'SELECT progress FROM daily_progress WHERE user_id = ? AND day_key = ? AND mission_key = ?',
      where,
    );
    if (row.progress >= mission.target) {
      const [res] = await db.query(
        'UPDATE daily_progress SET completed = 1 WHERE user_id = ? AND day_key = ? AND mission_key = ? AND completed = 0',
        where,
      );
      if (res.affectedRows === 1) out.push(await completeDaily(user, factionKey, mission, dayKey));
    }
  }
  return out;
}

/**
 * deltas = { messages: 1, xp: <xp earned>, faction_replies: 0 | 1 }
 * Never throws - mission problems must not break XP.
 */
async function trackActivity(message, factionKey, deltas) {
  let announcements = [];
  try {
    announcements = [
      ...(await trackDaily(message.author, factionKey, deltas)),
      ...(await trackFaction(message.author, factionKey, deltas)),
    ];
  } catch (e) {
    console.error('Mission tracking error:', e);
    return;
  }

  for (const a of announcements) {
    if (a.reply && !hasAnnounceChannel()) {
      // No announcements channel set: answer right under the message that finished the mission
      message.reply({ embeds: [a.embed], allowedMentions: { repliedUser: false } }).catch(() => {});
    } else {
      // Daily missions can ping the member (see announce.js); faction missions never ping one person
      await announce(message, { embeds: [a.embed] }, { ping: a.reply && PING_DAILY_MISSION });
    }
  }
}

module.exports = {
  FACTION_MISSION_BASE_XP,
  STREAK_BONUS_MAX_DAYS,
  todayKey,
  nextDailyResetTs,
  nextWeeklyResetTs,
  getDailyState,
  getStreakInfo,
  SMALL_FACTION_SIZE,
  getFactionSize,
  getFactionMission,
  getContributors,
  getContribution,
  factionPayout,
  trackActivity,
};