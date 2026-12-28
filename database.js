const mysql = require('mysql2/promise');

// Connection settings come from your .env file
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 5, // hosting plans only allow a few connections per user
  enableKeepAlive: true,
  charset: 'utf8mb4',
});

// Created automatically when the bot starts (nothing happens if they exist).
// If your hosting user is not allowed to create tables, paste these
// statements into phpMyAdmin once.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS daily_config (
    guild_id   VARCHAR(32) NOT NULL,
    channel_id VARCHAR(32) NULL,
    PRIMARY KEY (guild_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS game_users (
    guild_id             VARCHAR(32) NOT NULL,
    user_id              VARCHAR(32) NOT NULL,
    points               INT NOT NULL DEFAULT 0,
    correct              INT NOT NULL DEFAULT 0,
    streak               INT NOT NULL DEFAULT 0,
    best_streak          INT NOT NULL DEFAULT 0,
    current_character_id INT NULL,
    wrong_attempts       INT NOT NULL DEFAULT 0,
    cooldown_until       BIGINT NULL,
    recent_ids           TEXT NULL,
    guessed_counts       TEXT NULL,
    PRIMARY KEY (guild_id, user_id),
    INDEX idx_guild_points (guild_id, points)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ---------- Marvel Faction War: V1 ----------
  // (the V2 columns at the bottom are for fresh installs; existing tables get them from COLUMN_MIGRATIONS below)
  `CREATE TABLE IF NOT EXISTS members (
    user_id            VARCHAR(20) NOT NULL PRIMARY KEY,
    faction            VARCHAR(32) NULL,
    xp                 INT         NOT NULL DEFAULT 0,
    level              INT         NOT NULL DEFAULT 1,
    messages_sent      INT         NOT NULL DEFAULT 0,
    faction_joined_at  DATETIME    NULL,
    created_at         TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    daily_streak       INT         NOT NULL DEFAULT 0,
    last_daily_day     CHAR(10)    NULL,
    missions_completed INT         NOT NULL DEFAULT 0,
    INDEX idx_faction (faction),
    INDEX idx_xp (xp)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ---------- Marvel Faction War: V2 (missions) ----------
  // Each member's progress on the daily missions
  `CREATE TABLE IF NOT EXISTS daily_progress (
    user_id     VARCHAR(20) NOT NULL,
    day_key     CHAR(10)    NOT NULL,
    mission_key VARCHAR(32) NOT NULL,
    progress    INT         NOT NULL DEFAULT 0,
    completed   TINYINT(1)  NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day_key, mission_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // One shared mission per faction per week
  `CREATE TABLE IF NOT EXISTS faction_missions (
    id               INT AUTO_INCREMENT PRIMARY KEY,
    faction          VARCHAR(32) NOT NULL,
    week_key         CHAR(10)    NOT NULL,
    target           INT         NOT NULL,
    progress         INT         NOT NULL DEFAULT 0,
    members_at_start INT         NOT NULL,
    status           VARCHAR(16) NOT NULL DEFAULT 'active',
    completed_at     DATETIME    NULL,
    UNIQUE KEY uniq_faction_week (faction, week_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // Who contributed how much to a faction mission
  `CREATE TABLE IF NOT EXISTS faction_mission_contrib (
    mission_id INT         NOT NULL,
    user_id    VARCHAR(20) NOT NULL,
    amount     INT         NOT NULL DEFAULT 0,
    PRIMARY KEY (mission_id, user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  // ---------- Profile cards ----------
  `CREATE TABLE IF NOT EXISTS card_profiles (
    user_id     VARCHAR(20)  NOT NULL PRIMARY KEY,
    \`name\`      VARCHAR(50)  NULL,
    pronouns    VARCHAR(30)  NULL,
    bio         TEXT         NULL,
    ynName      VARCHAR(50)  NULL,
    ynInfo      TEXT         NULL,
    ynLink      TEXT         NULL,
    movie       VARCHAR(100) NULL,
    series      VARCHAR(100) NULL,
    \`character\` VARCHAR(100) NULL,
    color       CHAR(7)      NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS card_images (
    user_id VARCHAR(20) NOT NULL,
    slot    VARCHAR(16) NOT NULL,
    image   MEDIUMBLOB  NOT NULL,
    PRIMARY KEY (user_id, slot)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

// Columns added to tables that already exist. Each one is only added if it is missing,
// so this is safe to run on every start.
const COLUMN_MIGRATIONS = [
  { table: 'members', column: 'daily_streak',       definition: 'INT NOT NULL DEFAULT 0' },
  { table: 'members', column: 'last_daily_day',     definition: 'CHAR(10) NULL' },
  { table: 'members', column: 'missions_completed', definition: 'INT NOT NULL DEFAULT 0' },
];

async function ensureColumn({ table, column, definition }) {
  const [rows] = await pool.query(
    'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [table, column],
  );
  if (rows.length === 0) {
    await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    console.log(`Added column ${table}.${column}`);
  }
}

function hint(error) {
  switch (error.code) {
    case 'ECONNREFUSED':
    case 'ETIMEDOUT':
    case 'ENOTFOUND':
      return 'Cannot reach the database server. Check DB_HOST/DB_PORT, and that your hosting allows remote connections from this computer (Remote MySQL / IP whitelist).';
    case 'ER_ACCESS_DENIED_ERROR':
      return 'Wrong DB_USER or DB_PASSWORD, or this user is not allowed to connect from your IP address.';
    case 'ER_BAD_DB_ERROR':
      return 'The database name in DB_NAME does not exist (hosting often adds a prefix, like user_botdb).';
    case 'ER_DBACCESS_DENIED_ERROR':
      return 'This user has no access to that database. Add the user to the database in your hosting panel.';
    case 'ER_TABLEACCESS_DENIED_ERROR':
      return 'This user is not allowed to create or alter tables. Paste the CREATE TABLE statements from database.js into phpMyAdmin, and add the COLUMN_MIGRATIONS columns with ALTER TABLE.';
    default:
      return null;
  }
}

async function connectToDatabase() {
  const missing = ['DB_HOST', 'DB_USER', 'DB_NAME'].filter((key) => !process.env[key]);
  if (missing.length > 0) {
    console.error(`Missing in your .env file: ${missing.join(', ')}`);
    process.exit(1);
  }

  try {
    await pool.query('SELECT 1');
    for (const statement of SCHEMA) await pool.query(statement);
    for (const migration of COLUMN_MIGRATIONS) await ensureColumn(migration);
    console.log('Connected to MySQL.');
  } catch (error) {
    console.error(`MySQL connection failed: ${error.code ? `${error.code}: ` : ''}${error.message}`);
    const tip = hint(error);
    if (tip) console.error(tip);
    process.exit(1);
  }
}

// require('./database') is the connect function, so index.js only changes its require line.
module.exports = connectToDatabase;
module.exports.pool = pool;
module.exports.query = (sql, params) => pool.query(sql, params);
module.exports.SCHEMA = SCHEMA;
module.exports.COLUMN_MIGRATIONS = COLUMN_MIGRATIONS;