// commands/utility/battleEngine.js  (same folder as game.js)
// Faction battles: start, damage, healing, finishing, rewards, and all the embeds.
const db = require('../../database');
const { FACTIONS, addXp, getMember } = require('./game');
const { MARVEL_RED, DIVIDER, baseEmbed, fmt, bar, pct, medal } = require('./theme');

// ===========================================================================
// CONFIG - tweak freely
// ===========================================================================
const BATTLE_DURATION_HOURS = 24;     // a battle ends after this long (or earlier on a knockout)
const CHALLENGE_COOLDOWN_HOURS = 6;   // a faction can only START a battle this often
const SHIELD_HOURS = 12;              // after a battle, a faction can't be challenged for this long
const BATTLE_CHANNEL_ID = null;       // results are posted here (null = the channel the battle was started in)
const PING_DEFENDERS = true;          // ping the challenged faction's role when a battle starts

// ---- Fairness: every faction has the same health pool, and damage/healing is scaled by faction size ----
//   weight = (REFERENCE_SIZE / faction size) ^ SIZE_EXPONENT
// So 12 Avengers each do ~0.4x damage, a lone TVA member does 5x. A faction that is fully active deals the
// same damage relative to its size, whatever its size. Exponent 1 = exactly per person; 0 = no scaling.
const BASE_HP = 6000;
const REFERENCE_SIZE = 5;
const SIZE_EXPONENT = 1;
const MIN_WEIGHT = 0.1;
const MAX_WEIGHT = 8;

// ---- Damage sources (before the size weight) ----
const MESSAGE_DAMAGE = 10; // passive: every XP-eligible chat message during a battle
const ATTACK = { base: 150, perLevel: 8, maxLevel: 50, cooldownMin: 30, critChance: 0.1 }; // /battle attack
const DEFEND = { base: 120, perLevel: 6, maxLevel: 50, cooldownMin: 60 };                  // /battle defend (heals)

// ---- Rewards (XP, paid to everyone who dealt damage or healed). x1 to x2 depending on participation. ----
const REWARD_WIN_XP = 200;
const REWARD_DRAW_XP = 100;
const REWARD_LOSS_XP = 50;

// ===========================================================================
// Helpers
// ===========================================================================
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const ts = (date) => Math.floor(new Date(date).getTime() / 1000);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const weightFor = (size) => clamp(Math.pow(REFERENCE_SIZE / Math.max(1, size), SIZE_EXPONENT), MIN_WEIGHT, MAX_WEIGHT);
const sideOf = (battle, factionKey) => (battle.attacker === factionKey ? 'attacker' : 'defender');
const enemySide = (side) => (side === 'attacker' ? 'defender' : 'attacker');

function hpField(battle, side) {
  const f = FACTIONS[battle[side]];
  const hp = battle[`${side}_hp`];
  const size = battle[`${side}_size`];
  return {
    name: `${f.emoji}  ${f.name.toUpperCase()}`,
    value:
      `${bar(hp, battle.max_hp, 14)}  **${pct(hp, battle.max_hp)}%**\n` +
      `\`${fmt(hp)} / ${fmt(battle.max_hp)} HP\`  •  ${size} operative${size === 1 ? '' : 's'}`,
  };
}

// ===========================================================================
// Battle lookup / lifecycle
// ===========================================================================
async function getActiveBattle(client, factionKey) {
  const [rows] = await db.query(
    "SELECT * FROM battles WHERE status = 'active' AND (attacker = ? OR defender = ?) ORDER BY id DESC LIMIT 1",
    [factionKey, factionKey],
  );
  const battle = rows[0];
  if (!battle) return null;
  if (new Date(battle.ends_at) <= new Date()) {
    await finishBattle(client, battle.id); // time ran out
    return null;
  }
  return battle;
}

async function finishExpiredBattles(client) {
  const [rows] = await db.query("SELECT id FROM battles WHERE status = 'active' AND ends_at <= ?", [new Date()]);
  for (const r of rows) await finishBattle(client, r.id);
}

// Checks for expired battles every minute. Call once from your ready event.
function startBattleScheduler(client) {
  setInterval(() => finishExpiredBattles(client).catch((e) => console.error('Battle scheduler error:', e)), MINUTE);
}

async function startBattle({ client, attackerKey, defenderKey, channelId, userId, isAdmin }) {
  if (attackerKey === defenderKey) return 'You can\'t start a battle against your own faction.';
  const A = FACTIONS[attackerKey];
  const D = FACTIONS[defenderKey];

  const [[a]] = await db.query('SELECT COUNT(*) AS n FROM members WHERE faction = ?', [attackerKey]);
  const [[d]] = await db.query('SELECT COUNT(*) AS n FROM members WHERE faction = ?', [defenderKey]);
  if (Number(d.n) < 1) return `Nobody has joined the ${D.name} yet, so there's no one to fight.`;

  if (await getActiveBattle(client, attackerKey)) return 'Your faction is already in a battle. Use `/battle status`.';
  if (await getActiveBattle(client, defenderKey)) return `The ${D.name} are already in a battle.`;

  if (!isAdmin) {
    const [started] = await db.query('SELECT started_at FROM battles WHERE attacker = ? ORDER BY id DESC LIMIT 1', [attackerKey]);
    if (started[0]) {
      const readyAt = new Date(started[0].started_at).getTime() + CHALLENGE_COOLDOWN_HOURS * HOUR;
      if (readyAt > Date.now()) return `Your faction can start another battle <t:${ts(readyAt)}:R>.`;
    }
    const [ended] = await db.query(
      "SELECT finished_at FROM battles WHERE status = 'finished' AND (attacker = ? OR defender = ?) ORDER BY id DESC LIMIT 1",
      [defenderKey, defenderKey],
    );
    if (ended[0]?.finished_at) {
      const readyAt = new Date(ended[0].finished_at).getTime() + SHIELD_HOURS * HOUR;
      if (readyAt > Date.now()) return `The ${D.name} just finished a battle and are recovering. They can be challenged <t:${ts(readyAt)}:R>.`;
    }
  }

  const now = new Date();
  const [res] = await db.query(
    `INSERT INTO battles (attacker, defender, challenger_id, channel_id, attacker_hp, defender_hp, max_hp,
                          attacker_size, defender_size, started_at, ends_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      attackerKey, defenderKey, userId, channelId, BASE_HP, BASE_HP, BASE_HP,
      Math.max(1, Number(a.n)), Math.max(1, Number(d.n)), now, new Date(now.getTime() + BATTLE_DURATION_HOURS * HOUR),
    ],
  );
  const [rows] = await db.query('SELECT * FROM battles WHERE id = ?', [res.insertId]);
  return rows[0];
}

async function finishBattle(client, battleId) {
  const [rows] = await db.query('SELECT * FROM battles WHERE id = ?', [battleId]);
  const b = rows[0];
  if (!b || b.status !== 'active') return null;

  let winner = null; // null = draw
  if (b.attacker_hp > b.defender_hp) winner = b.attacker;
  else if (b.defender_hp > b.attacker_hp) winner = b.defender;

  // Only one caller gets to finish it (a knockout and the timer could race)
  const [res] = await db.query(
    "UPDATE battles SET status = 'finished', winner = ?, finished_at = ? WHERE id = ? AND status = 'active'",
    [winner, new Date(), b.id],
  );
  if (res.affectedRows !== 1) return null;

  // Rewards + stats for everyone who took part
  const [contribs] = await db.query(
    'SELECT * FROM battle_contrib WHERE battle_id = ? AND (damage > 0 OR healing > 0) ORDER BY damage DESC',
    [b.id],
  );
  const payouts = {};
  for (const key of [b.attacker, b.defender]) {
    const side = sideOf(b, key);
    const count = contribs.filter((c) => c.faction === key).length;
    const base = winner === null ? REWARD_DRAW_XP : winner === key ? REWARD_WIN_XP : REWARD_LOSS_XP;
    payouts[key] = Math.round(base * (1 + Math.min(1, count / b[`${side}_size`])));
  }
  for (const c of contribs) {
    await addXp(c.user_id, payouts[c.faction]);
    await db.query(
      'INSERT INTO battle_stats (user_id, battles, wins) VALUES (?, 1, ?) ON DUPLICATE KEY UPDATE battles = battles + 1, wins = wins + VALUES(wins)',
      [c.user_id, winner === c.faction ? 1 : 0],
    );
  }

  // Announce
  const finished = { ...b, status: 'finished', winner };
  const channelId = BATTLE_CHANNEL_ID ?? b.channel_id;
  const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
  if (channel) channel.send({ embeds: [finishEmbed(finished, contribs, payouts)] }).catch(() => {});
  return finished;
}

// ===========================================================================
// Damage / healing
// ===========================================================================
async function ensureContrib(battleId, userId, factionKey) {
  await db.query('INSERT IGNORE INTO battle_contrib (battle_id, user_id, faction) VALUES (?, ?, ?)', [battleId, userId, factionKey]);
  const [[row]] = await db.query('SELECT * FROM battle_contrib WHERE battle_id = ? AND user_id = ?', [battleId, userId]);
  return row;
}

// Returns the enemy's HP after the hit; finishes the battle on a knockout
async function applyDamage(client, battle, factionKey, userId, damage, isAttack) {
  const side = sideOf(battle, factionKey);
  const enemyCol = `${enemySide(side)}_hp`;

  await db.query(`UPDATE battles SET ${enemyCol} = GREATEST(0, ${enemyCol} - ?) WHERE id = ? AND status = 'active'`, [damage, battle.id]);
  await db.query(
    `INSERT INTO battle_contrib (battle_id, user_id, faction, damage, attacks) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE damage = damage + VALUES(damage), attacks = attacks + VALUES(attacks)`,
    [battle.id, userId, factionKey, damage, isAttack ? 1 : 0],
  );
  await db.query(
    `INSERT INTO battle_stats (user_id, total_damage, attacks, best_hit) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE total_damage = total_damage + VALUES(total_damage), attacks = attacks + VALUES(attacks),
                             best_hit = GREATEST(best_hit, VALUES(best_hit))`,
    [userId, damage, isAttack ? 1 : 0, isAttack ? damage : 0],
  );

  const [[row]] = await db.query(`SELECT ${enemyCol} AS hp FROM battles WHERE id = ?`, [battle.id]);
  if (row.hp <= 0) await finishBattle(client, battle.id);
  return row.hp;
}

// Passive damage from chatting. Called from xp.js for every XP-eligible message. Never throws.
async function trackBattleMessage(message, factionKey) {
  try {
    const battle = await getActiveBattle(message.client, factionKey);
    if (!battle) return;
    const weight = weightFor(battle[`${sideOf(battle, factionKey)}_size`]);
    const damage = Math.max(1, Math.round(MESSAGE_DAMAGE * weight));
    await applyDamage(message.client, battle, factionKey, message.author.id, damage, false);
  } catch (e) {
    console.error('Battle tracking error:', e);
  }
}

async function attack(client, user, member) {
  const factionKey = member.faction;
  const battle = await getActiveBattle(client, factionKey);
  if (!battle) return 'Your faction isn\'t in a battle. Use `/battle challenge` to start one.';

  const contrib = await ensureContrib(battle.id, user.id, factionKey);
  if (contrib.last_attack_at) {
    const readyAt = new Date(contrib.last_attack_at).getTime() + ATTACK.cooldownMin * MINUTE;
    if (readyAt > Date.now()) return `You're still recovering. You can attack again <t:${ts(readyAt)}:R>.`;
  }

  const side = sideOf(battle, factionKey);
  const power = ATTACK.base + Math.min(member.level, ATTACK.maxLevel) * ATTACK.perLevel;
  const crit = Math.random() < ATTACK.critChance;
  const roll = 0.85 + Math.random() * 0.3; // 85% - 115%
  const damage = Math.max(1, Math.round(power * roll * (crit ? 2 : 1) * weightFor(battle[`${side}_size`])));

  await db.query('UPDATE battle_contrib SET last_attack_at = ? WHERE battle_id = ? AND user_id = ?', [new Date(), battle.id, user.id]);
  const enemyHp = await applyDamage(client, battle, factionKey, user.id, damage, true);

  const f = FACTIONS[factionKey];
  const enemy = FACTIONS[battle[enemySide(side)]];
  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'STRIKE', iconURL: user.displayAvatarURL() })
    .setDescription(
      `### 💥 ${fmt(damage)} damage${crit ? '  •  CRITICAL HIT!' : ''}\n` +
        `${user} hit the **${enemy.name}**!` +
        (enemyHp <= 0 ? `\n### 🏁 KNOCKOUT - the ${f.name} win!` : ''),
    )
    .addFields({
      name: `${enemy.emoji}  ${enemy.name.toUpperCase()}`,
      value: `${bar(enemyHp, battle.max_hp, 14)}  **${pct(enemyHp, battle.max_hp)}%**\n\`${fmt(enemyHp)} / ${fmt(battle.max_hp)} HP\``,
    })
    .addFields({ name: '\u200b', value: `-# Next attack <t:${ts(Date.now() + ATTACK.cooldownMin * MINUTE)}:R>` });
  return { embeds: [embed] };
}

async function defend(client, user, member) {
  const factionKey = member.faction;
  const battle = await getActiveBattle(client, factionKey);
  if (!battle) return 'Your faction isn\'t in a battle.';

  const side = sideOf(battle, factionKey);
  const hpCol = `${side}_hp`;
  if (battle[hpCol] >= battle.max_hp) return 'Your faction is at full health - nothing to repair yet.';

  const contrib = await ensureContrib(battle.id, user.id, factionKey);
  if (contrib.last_defend_at) {
    const readyAt = new Date(contrib.last_defend_at).getTime() + DEFEND.cooldownMin * MINUTE;
    if (readyAt > Date.now()) return `You can defend again <t:${ts(readyAt)}:R>.`;
  }

  const power = DEFEND.base + Math.min(member.level, DEFEND.maxLevel) * DEFEND.perLevel;
  const heal = Math.max(1, Math.round(power * weightFor(battle[`${side}_size`])));

  await db.query(`UPDATE battles SET ${hpCol} = LEAST(max_hp, ${hpCol} + ?) WHERE id = ? AND status = 'active'`, [heal, battle.id]);
  await db.query(
    'UPDATE battle_contrib SET healing = healing + ?, defends = defends + 1, last_defend_at = ? WHERE battle_id = ? AND user_id = ?',
    [heal, new Date(), battle.id, user.id],
  );
  await db.query(
    `INSERT INTO battle_stats (user_id, total_healing, defends) VALUES (?, ?, 1)
     ON DUPLICATE KEY UPDATE total_healing = total_healing + VALUES(total_healing), defends = defends + 1`,
    [user.id, heal],
  );

  const [[row]] = await db.query(`SELECT ${hpCol} AS hp FROM battles WHERE id = ?`, [battle.id]);
  const f = FACTIONS[factionKey];
  const embed = baseEmbed(f.color)
    .setAuthor({ name: 'DEFENSE', iconURL: user.displayAvatarURL() })
    .setDescription(`### 🛡️ +${fmt(heal)} HP\n${user} rallied the **${f.name}**.`)
    .addFields({
      name: `${f.emoji}  ${f.name.toUpperCase()}`,
      value: `${bar(row.hp, battle.max_hp, 14)}  **${pct(row.hp, battle.max_hp)}%**\n\`${fmt(row.hp)} / ${fmt(battle.max_hp)} HP\``,
    })
    .addFields({ name: '\u200b', value: `-# Next defend <t:${ts(Date.now() + DEFEND.cooldownMin * MINUTE)}:R>` });
  return { embeds: [embed] };
}

// ===========================================================================
// Embeds
// ===========================================================================
function startEmbed(battle, user) {
  const A = FACTIONS[battle.attacker];
  const D = FACTIONS[battle.defender];
  return baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'BATTLE DECLARED', iconURL: user.displayAvatarURL() })
    .setTitle(`⚔️  ${A.name.toUpperCase()}  VS  ${D.name.toUpperCase()}`)
    .setDescription(`${user} has declared war on the **${D.name}**!\n${DIVIDER}`)
    .addFields(
      hpField(battle, 'attacker'),
      hpField(battle, 'defender'),
      { name: '🕒  ENDS', value: `<t:${ts(battle.ends_at)}:R>`, inline: true },
      { name: '🏆  WINNER', value: 'Knockout, or the most health left when time runs out', inline: true },
      {
        name: '📜  HOW TO FIGHT',
        value:
          '• **Chat** normally - every message deals passive damage\n' +
          '• `/battle attack` - strike the enemy (every 30 min)\n' +
          '• `/battle defend` - repair your faction (every 60 min)\n' +
          '-# Damage is scaled to faction size, so small factions stand a fair chance.',
      },
    );
}

async function statusEmbed(battle, viewerId) {
  const A = FACTIONS[battle.attacker];
  const D = FACTIONS[battle.defender];
  const [top] = await db.query(
    'SELECT user_id, faction, damage, healing FROM battle_contrib WHERE battle_id = ? AND (damage > 0 OR healing > 0) ORDER BY damage DESC LIMIT 5',
    [battle.id],
  );
  const mine = await db.query('SELECT damage, healing, attacks, defends FROM battle_contrib WHERE battle_id = ? AND user_id = ?', [battle.id, viewerId]);

  const embed = baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'BATTLE STATUS' })
    .setTitle(`⚔️  ${A.name.toUpperCase()}  VS  ${D.name.toUpperCase()}`)
    .setDescription(`${A.emoji} vs ${D.emoji}  •  ends <t:${ts(battle.ends_at)}:R>\n${DIVIDER}`)
    .addFields(
      hpField(battle, 'attacker'),
      hpField(battle, 'defender'),
      {
        name: '🔥  TOP FIGHTERS',
        value: top.length
          ? top.map((r, i) => `${medal(i)} ${FACTIONS[r.faction].emoji} <@${r.user_id}>  •  **${fmt(r.damage)}** dmg${r.healing ? `  •  ${fmt(r.healing)} healed` : ''}`).join('\n')
          : '*No hits yet - be the first!*',
      },
    );
  const m = mine[0][0];
  if (m) {
    embed.addFields({
      name: '🎯  YOUR RECORD',
      value: `**${fmt(m.damage)}** damage  •  **${fmt(m.healing)}** healed  •  ${m.attacks} attacks  •  ${m.defends} defends`,
    });
  }
  embed.addFields({ name: '\u200b', value: '-# Chat = passive damage  •  /battle attack  •  /battle defend' });
  return embed;
}

function finishEmbed(battle, contribs, payouts) {
  const A = FACTIONS[battle.attacker];
  const D = FACTIONS[battle.defender];
  const W = battle.winner ? FACTIONS[battle.winner] : null;
  const knockout = battle.attacker_hp <= 0 || battle.defender_hp <= 0;

  const embed = baseEmbed(W?.color ?? MARVEL_RED)
    .setAuthor({ name: 'BATTLE OVER' })
    .setTitle(`⚔️  ${A.name.toUpperCase()}  VS  ${D.name.toUpperCase()}`)
    .setDescription(
      (W ? `### 🏆 ${W.emoji} ${W.name} wins!` : '### 🤝 It\'s a draw!') +
        `\n*${knockout ? 'Knockout!' : 'Time ran out.'}*\n${DIVIDER}`,
    )
    .addFields(hpField(battle, 'attacker'), hpField(battle, 'defender'));

  const top = contribs.slice(0, 3);
  if (top.length) {
    embed.addFields({
      name: '⭐  MVPs',
      value: top.map((r, i) => `${medal(i)} ${FACTIONS[r.faction].emoji} <@${r.user_id}>  •  **${fmt(r.damage)}** dmg`).join('\n'),
    });
  }
  embed.addFields({
    name: '🎁  REWARDS',
    value: [battle.attacker, battle.defender]
      .map((k) => `${FACTIONS[k].emoji} **+${fmt(payouts[k])} XP** to each ${FACTIONS[k].name} fighter`)
      .join('\n'),
  });
  return embed;
}

async function historyEmbed(factionKey) {
  const where = factionKey ? "AND (attacker = ? OR defender = ?)" : '';
  const params = factionKey ? [factionKey, factionKey] : [];
  const [rows] = await db.query(
    `SELECT * FROM battles WHERE status = 'finished' ${where} ORDER BY id DESC LIMIT 6`,
    params,
  );

  const embed = baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'BATTLE HISTORY' })
    .setTitle(factionKey ? `${FACTIONS[factionKey].emoji}  ${FACTIONS[factionKey].name.toUpperCase()}` : '📜  RECENT BATTLES');

  if (!rows.length) return embed.setDescription(`*No battles fought yet.*`);
  embed.setDescription(
    DIVIDER + '\n' +
      rows.map((b) => {
        const A = FACTIONS[b.attacker];
        const D = FACTIONS[b.defender];
        const result = b.winner ? `🏆 ${FACTIONS[b.winner].name} won` : '🤝 Draw';
        return `**#${b.id}**  ${A.emoji} ${A.name} vs ${D.emoji} ${D.name}\n-# ${result}  •  <t:${ts(b.finished_at)}:R>`;
      }).join('\n\n'),
  );
  return embed;
}

async function leaderboardEmbed() {
  const [rows] = await db.query("SELECT attacker, defender, winner FROM battles WHERE status = 'finished'");
  const rec = Object.fromEntries(Object.keys(FACTIONS).map((k) => [k, { w: 0, l: 0, d: 0 }]));
  for (const b of rows) {
    if (!b.winner) { rec[b.attacker].d++; rec[b.defender].d++; continue; }
    const loser = b.winner === b.attacker ? b.defender : b.attacker;
    rec[b.winner].w++;
    rec[loser].l++;
  }
  const list = Object.entries(rec).sort((a, b) => b[1].w - a[1].w || (b[1].w - b[1].l) - (a[1].w - a[1].l));

  const [fighters] = await db.query('SELECT user_id, total_damage FROM battle_stats WHERE total_damage > 0 ORDER BY total_damage DESC LIMIT 5');

  return baseEmbed(MARVEL_RED)
    .setAuthor({ name: 'BATTLE RANKINGS' })
    .setTitle('🏆  WAR RECORDS')
    .setDescription(
      DIVIDER + '\n' +
        list.map(([k, r], i) => `${medal(i)} ${FACTIONS[k].emoji} **${FACTIONS[k].name.toUpperCase()}**\n-# ${r.w}W  •  ${r.l}L  •  ${r.d}D`).join('\n\n'),
    )
    .addFields({
      name: '🔥  TOP FIGHTERS (ALL TIME)',
      value: fighters.length ? fighters.map((r, i) => `${medal(i)} <@${r.user_id}>  •  **${fmt(r.total_damage)}** dmg`).join('\n') : '*Nobody has fought yet.*',
    });
}

async function statsEmbed(user) {
  const [rows] = await db.query('SELECT * FROM battle_stats WHERE user_id = ?', [user.id]);
  const s = rows[0] ?? { battles: 0, wins: 0, total_damage: 0, total_healing: 0, attacks: 0, defends: 0, best_hit: 0 };
  const m = await getMember(user.id);
  const f = m.faction ? FACTIONS[m.faction] : null;
  const rows2 = [
    ['BATTLES', fmt(s.battles)],
    ['WINS', fmt(s.wins)],
    ['DAMAGE', fmt(s.total_damage)],
    ['HEALING', fmt(s.total_healing)],
    ['ATTACKS', fmt(s.attacks)],
    ['DEFENDS', fmt(s.defends)],
    ['BEST HIT', fmt(s.best_hit)],
  ];
  const w = Math.max(...rows2.map(([l]) => l.length));
  return baseEmbed(f?.color ?? MARVEL_RED)
    .setAuthor({ name: 'COMBAT RECORD', iconURL: user.displayAvatarURL() })
    .setTitle((user.globalName ?? user.username).toUpperCase())
    .setThumbnail(user.displayAvatarURL({ size: 256 }))
    .setDescription(f ? `### ${f.emoji} ${f.name.toUpperCase()}\n${DIVIDER}` : DIVIDER)
    .addFields({ name: '⚔️  BATTLE STATS', value: '```\n' + rows2.map(([l, v]) => `${l.padEnd(w)}  ${v}`).join('\n') + '\n```' });
}

module.exports = {
  PING_DEFENDERS,
  getActiveBattle,
  finishExpiredBattles,
  finishBattle,
  startBattleScheduler,
  startBattle,
  trackBattleMessage,
  attack,
  defend,
  startEmbed,
  statusEmbed,
  historyEmbed,
  leaderboardEmbed,
  statsEmbed,
};