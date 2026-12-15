const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');
const { Resvg } = require('@resvg/resvg-js');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_CHAT = process.env.TELEGRAM_CHAT_ID || '';
const X_CLIENT_ID = process.env.X_CLIENT_ID || '';
const X_CLIENT_SECRET = process.env.X_CLIENT_SECRET || '';
const X_OAUTH_ENABLED = !!(X_CLIENT_ID && X_CLIENT_SECRET);

let db;
async function initDb() {
  if (DATABASE_URL) {
    const local = /localhost|127\.0\.0\.1/.test(DATABASE_URL);
    const pool = new Pool({ connectionString: DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
    db = { query: (t, p) => pool.query(t, p) };
  } else if (process.env.USE_PGLITE === '1') {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite(process.env.PGLITE_DIR || undefined);
    db = { query: (t, p) => lite.query(t, p) };
  } else {
    throw new Error('DATABASE_URL is not set');
  }
}

// ---------------- Schema & migrations (all additive / safe) ----------------
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS challenges (id SERIAL PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', type TEXT NOT NULL CHECK (type IN ('lines','tribute','giftcard','x_action','double_spin')), line_text TEXT, repeat_count INTEGER, amount_text TEXT, x_action_kind TEXT, x_text TEXT, weight INTEGER NOT NULL DEFAULT 5 CHECK (weight >= 0), active BOOLEAN NOT NULL DEFAULT TRUE, sort_order INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS players (handle TEXT PRIMARY KEY, telegram TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS spins (id SERIAL PRIMARY KEY, handle TEXT NOT NULL, telegram TEXT, challenge_id INTEGER REFERENCES challenges(id) ON DELETE SET NULL, challenge_title TEXT NOT NULL, challenge_type TEXT NOT NULL, is_bonus BOOLEAN NOT NULL DEFAULT FALSE, bonus_used BOOLEAN NOT NULL DEFAULT FALSE, lines_done INTEGER NOT NULL DEFAULT 0, completed BOOLEAN NOT NULL DEFAULT FALSE, completed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS spins_handle_idx ON spins(handle, created_at)",
  "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL)",
  // v2
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS coins INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS coins_earned INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS rank INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS streak INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS best_streak INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS last_checkin DATE",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS ref_code TEXT",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS referred_by TEXT",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS x_user_id TEXT",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS x_verified BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE players ADD COLUMN IF NOT EXISTS dm_unlocked BOOLEAN NOT NULL DEFAULT FALSE",
  "CREATE UNIQUE INDEX IF NOT EXISTS players_ref_code_idx ON players(ref_code)",
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS wheel TEXT NOT NULL DEFAULT 'soft'",
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS short_label TEXT",
  "ALTER TABLE challenges DROP CONSTRAINT IF EXISTS challenges_type_check",
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS wheel TEXT NOT NULL DEFAULT 'soft'",
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS paid_with TEXT NOT NULL DEFAULT 'free'",
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS share_id TEXT",
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE",
  "CREATE UNIQUE INDEX IF NOT EXISTS spins_share_idx ON spins(share_id)",
  "CREATE TABLE IF NOT EXISTS coin_ledger (id SERIAL PRIMARY KEY, handle TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS coin_ledger_handle_idx ON coin_ledger(handle)",
  "CREATE TABLE IF NOT EXISTS confessions (id SERIAL PRIMARY KEY, handle TEXT NOT NULL, spin_id INTEGER, text TEXT NOT NULL, is_test BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS player_sessions (token_hash TEXT PRIMARY KEY, handle TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '180 days')",
  "CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, verifier TEXT NOT NULL, ref TEXT, adult BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS players_x_user_id_idx ON players(x_user_id)",
  // v4: remember which player rows an X account used under a previous handle (after an X handle change)
  "CREATE TABLE IF NOT EXISTS x_account_handles (x_user_id TEXT NOT NULL, handle TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (x_user_id, handle))",
  "ALTER TABLE player_sessions ADD COLUMN IF NOT EXISTS via_x BOOLEAN NOT NULL DEFAULT FALSE",
  "CREATE TABLE IF NOT EXISTS share_cards (share_id TEXT PRIMARY KEY, png BYTEA NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  // v4: Throne payments, admin unlocks, double or nothing
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS don_result TEXT",
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS don_amount NUMERIC",
  "ALTER TABLE spins ADD COLUMN IF NOT EXISTS don_at TIMESTAMPTZ",
  "CREATE TABLE IF NOT EXISTS spin_unlocks (id SERIAL PRIMARY KEY, handle TEXT NOT NULL, is_test BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS spin_unlocks_handle_idx ON spin_unlocks(handle, created_at)",
  // v5: per-challenge payment link + custom result buttons
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS pay_platform TEXT",
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS pay_url TEXT",
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS btn_url TEXT",
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS btn_label TEXT",
  "ALTER TABLE challenges ADD COLUMN IF NOT EXISTS btn_dm BOOLEAN NOT NULL DEFAULT FALSE",
];

const SEED = [
  // v5 wheel. [title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, short_label, pay_platform, pay_url, btn_url, btn_label, btn_dm]
  ['Age tribute', 'u lost. send as many dollars as ur age on fansend.', 'tribute', null, null, 'As many dollars as your age', null, null, 13, 'Age tribute', 'fansend', 'https://www.fansend.co/doxxss0', null, null, false],
  ['Like, repost, comment', 'like, repost n comment my last 10 posts.', 'x_action', null, null, null, 'follow', null, 13, 'Like+repost', null, null, 'https://x.com/Doxxss0', 'Open @Doxxss0 on X', false],
  ['Wallet check', 'screenshot ur bank balance n dm it to @Doxxss0. i decide what u owe.', 'x_action', null, null, null, 'dm', null, 12, 'Wallet check', null, null, null, null, true],
  ['Thank u sir', "reply 'thank u sir, i deserved that' under my pinned post.", 'x_action', null, null, null, 'follow', null, 12, 'Thank u sir', null, null, 'https://x.com/Doxxss0', 'Open @Doxxss0 on X', false],
  ['Public loss', 'Post on X: "i lost on @Doxxss0\'s wheel. pathetic little paypig." and tag @Doxxss0.', 'x_action', null, null, null, 'post', "i lost on @Doxxss0's wheel. pathetic little paypig.", 10, 'Post', null, null, null, null, false],
  ['Owned bio', 'Put "Owned by @Doxxss0" in your X bio for 24 hours.', 'x_action', null, null, null, 'bio', null, 10, 'Bio', null, null, null, null, false],
  ['Lockscreen', 'set my pic as ur lockscreen for 24h. screenshot it n dm me the proof.', 'x_action', null, null, null, 'dm', null, 7, 'Lockscreen', null, null, 'https://x.com/Doxxss0/photo', 'Get my pic', true],
  ['Photo', 'send me a pic of u on all fours, credit card in ur mouth. dms only.', 'x_action', null, null, null, 'dm', null, 6, 'Photo', null, null, null, null, true],
  ['Coffee tax', 'coffee tax. buy my morning coffee on throne. now.', 'tribute', null, null, '$8.78', null, null, 6, 'Coffee tax', 'Throne', 'https://throne.com/doxxss', null, null, false],
  ['Breakfast', 'u owe me breakfast. send it on throne.', 'tribute', null, null, '$21.95', null, null, 4, 'Breakfast', 'Throne', 'https://throne.com/doxxss', null, null, false],
  ['Uber eats', "dinner's on u. uber eats on throne.", 'tribute', null, null, '$32.93', null, null, 3, 'Uber eats', 'Throne', 'https://throne.com/doxxss', null, null, false],
  ['Fill my tank', 'fill my tank. $50 on fansend.', 'tribute', null, null, '$50', null, null, 2, 'Fill my tank', 'fansend', 'https://www.fansend.co/doxxss0', null, null, false],
  ['Free spin', 'free spin. go again.', 'double_spin', null, null, null, null, null, 2, 'Free spin', null, null, null, null, false],
];

// [wheel, title, short_label, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight]
const SEED_V2 = [
  ['soft', 'Confession', 'Confess', 'Write a confession to Dox. Only Dox will read it.', 'confession', null, null, null, null, null, 2],
  ['hard', 'Hard lines', 'Lines x75', 'Type the line 75 times. One mistake and you start again.', 'lines', 'I am a wallet, not a person', 75, null, null, null, 10],
  ['hard', 'Tribute', 'Tribute $40', 'Send a $40 tribute to @Doxxss0.', 'tribute', null, null, '$40', null, null, 10],
  ['hard', 'Paypig post', 'Post', 'Post on X: "I am a paypig for @Doxxss0" and tag him.', 'x_action', null, null, null, 'post', 'I am a paypig for @Doxxss0', 5],
  ['hard', 'Tribute', 'Tribute $35', 'Send a $35 tribute to @Doxxss0. u lost, send it on fansend.', 'tribute', null, null, '$35', null, null, 5],
  ['hard', 'Wallet tribute', 'Wallet 10%', 'Tribute 10% of what is in your wallet right now. DM @Doxxss0 the proof.', 'tribute', null, null, '10% of your wallet', null, null, 5],
  ['hard', 'Thank Master', 'DM', 'DM @Doxxss0 and thank him for letting you spin the Hard wheel.', 'x_action', null, null, null, 'dm', null, 5],
  ['hard', 'Owned name', 'Name', 'Add "Dox\'s paypig" to your X display name for 24 hours.', 'x_action', null, null, null, 'bio', null, 5],
  ['hard', 'Double spin', 'Double', 'Spin again and do both challenges.', 'double_spin', null, null, null, null, null, 2],
  ['hard', 'Confession', 'Confess', 'Write a confession to Dox. Only Dox will read it.', 'confession', null, null, null, null, null, 2],
  ['ruin', 'Ruin lines', 'Lines x150', 'Type the line 150 times. One mistake and you start again.', 'lines', 'I am nothing without my Master Dox', 150, null, null, null, 10],
  ['ruin', 'Ruin tribute', '$100', 'Send a $100 tribute to @Doxxss0.', 'tribute', null, null, '$100', null, null, 5],
  ['ruin', 'Big tribute', 'Tribute $100', 'Send a $100 tribute to @Doxxss0. u lost, send it on fansend.', 'tribute', null, null, '$100', null, null, 5],
  ['ruin', 'Public ruin', 'Post', 'Post on X: "Dox ruined me on his wheel" and tag @Doxxss0.', 'x_action', null, null, null, 'post', 'Dox ruined me on his wheel @Doxxss0', 5],
  ['ruin', 'Salary tribute', 'Tribute', 'Tribute as many dollars as your age, doubled. DM @Doxxss0.', 'tribute', null, null, 'Twice your age in dollars', null, null, 5],
  ['ruin', 'Owned forever', 'Bio', 'Put "Owned by @Doxxss0" in your X bio and keep it for 7 days.', 'x_action', null, null, null, 'bio', null, 5],
  ['ruin', 'Beg', 'Beg', 'DM @Doxxss0 and beg for your next challenge.', 'x_action', null, null, null, 'dm', null, 5],
  ['ruin', 'Double spin', 'Double', 'Spin again and do both challenges.', 'double_spin', null, null, null, null, null, 2],
  ['ruin', 'Confession', 'Confess', 'Write your darkest confession to Dox. Only Dox will read it.', 'confession', null, null, null, null, null, 3],
];

const SHORT_LABELS = {
  'Lines': 'Lines x30', 'Small tribute': 'Tribute $10', 'Follow': 'Follow', 'Public loss': 'Post', 'Thank you Sir': 'DM',
  'Age tribute': 'Age tribute', 'Owned bio': 'Bio', 'Gift card': 'Gift card', 'Tribute': 'Tribute $25', 'Hard lines': 'Lines x100',
  'Big gift card': '$50 card', 'Tribute $20': 'Tribute $20', 'Big tribute': 'Tribute $50', 'Double spin': 'Double',
};

const DEFAULT_SETTINGS = {
  payment_links: '', spins_per_day: '1', spins_per_batch: '3', cooldown_minutes: '60',
  throne_url: '', throne_links: '', unlock_price: '5', payment_platform_name: 'Throne', show_quick_unlock: '0', quick_unlock_url: '',
};

async function migrate() {
  for (const stmt of SCHEMA) await db.query(stmt);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await db.query('INSERT INTO settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
  const c = await db.query('SELECT count(*)::int AS n FROM challenges');
  if (c.rows[0].n === 0) {
    let i = 0;
    for (const s of SEED) {
      await db.query(
        'INSERT INTO challenges(title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, short_label, pay_platform, pay_url, btn_url, btn_label, btn_dm, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)', [...s, ++i]);
    }
  }
  for (const [title, label] of Object.entries(SHORT_LABELS)) {
    await db.query('UPDATE challenges SET short_label=$2 WHERE title=$1 AND short_label IS NULL AND wheel=$3', [title, label, 'soft']);
  }
  const seeded = await getSetting('seed_v2_done', '');
  if (!seeded) {
    let i = 100;
    for (const s of SEED_V2) {
      const exists = await db.query('SELECT 1 FROM challenges WHERE wheel=$1 AND title=$2', [s[0], s[1]]);
      if (!exists.rows.length) {
        await db.query(
          'INSERT INTO challenges(wheel, title, short_label, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
          [...s, ++i]);
      }
    }
    await db.query("INSERT INTO settings(key, value) VALUES ('seed_v2_done','1') ON CONFLICT (key) DO NOTHING");
  }
  // v4: Amazon gift card challenges become direct Throne tributes (same ids, same amounts). Runs once.
  if (!(await getSetting('giftcards_to_throne_done', ''))) {
    await convertGiftCards();
    await db.query("INSERT INTO settings(key, value) VALUES ('giftcards_to_throne_done','1') ON CONFLICT (key) DO NOTHING");
  }
  await db.query("UPDATE challenges SET short_label = CASE WHEN amount_text IS NOT NULL AND amount_text ~ '^\\$[0-9]' THEN 'Tribute ' || amount_text ELSE 'Tribute' END WHERE short_label IS NULL AND type = 'tribute' AND wheel = 'soft'");
  // v4: share card redesign (brand @Doxxss0 + labelled player) -> drop cached cards once
  if (!(await getSetting('card_v4_done', ''))) {
    await db.query('DELETE FROM share_cards');
    await db.query("INSERT INTO settings(key, value) VALUES ('card_v4_done','1') ON CONFLICT (key) DO NOTHING");
  }
  // v4: tribute descriptions naming Throne -> platform-neutral fansend wording (ids unchanged)
  await db.query("UPDATE challenges SET description = replace(description, ' on Throne.', '. u lost, send it on fansend.'), updated_at=now() WHERE type IN ('tribute','giftcard') AND description LIKE '% on Throne.'");
  // v5: new wheel (13 slices) with per-challenge payment links. Runs once.
  if (!(await getSetting('wheel_v5_done', ''))) {
    await applyWheelV5();
    await db.query("INSERT INTO settings(key, value) VALUES ('wheel_v5_done','1') ON CONFLICT (key) DO NOTHING");
  }
  // v3: share cards no longer show rank / wheel name -> drop cached card images once so they are redrawn
  if (!(await getSetting('card_v3_done', ''))) {
    await db.query('DELETE FROM share_cards');
    await db.query("INSERT INTO settings(key, value) VALUES ('card_v3_done','1') ON CONFLICT (key) DO NOTHING");
  }
}

// v5: replace the soft wheel with the SEED list. Kept slices keep their ids (matched by id);
// every other soft slice is deleted (past spins keep challenge_title).
async function applyWheelV5() {
  const keepIds = [];
  let i = 0;
  for (const s of SEED) {
    i++;
    const [title, description, type, line_text, repeat_count, amount_text, kind, x_text, weight, short, plat, purl, burl, blabel, bdm] = s;
    const keepId = { 'Age tribute': 6, 'Public loss': 4, 'Owned bio': 7, 'Free spin': 12 }[title];
    // Prefer a slice that already has this title (fresh installs are seeded from SEED); else reuse the old id if it still holds the old slice.
    let row = (await db.query("SELECT id FROM challenges WHERE wheel='soft' AND title=$1 ORDER BY id LIMIT 1", [title])).rows[0];
    const oldTitle = { 6: 'Age tribute', 4: 'Public loss', 7: 'Owned bio', 12: 'Double spin' }[keepId];
    if (!row && keepId) row = (await db.query("SELECT id FROM challenges WHERE wheel='soft' AND id=$1 AND title=$2", [keepId, oldTitle])).rows[0];
    if (row && (title === 'Public loss' || title === 'Owned bio')) {
      await db.query('UPDATE challenges SET weight=$2, sort_order=$3, active=TRUE, updated_at=now() WHERE id=$1', [row.id, weight, i]);
    } else if (row) {
      await db.query('UPDATE challenges SET title=$2, description=$3, type=$4, line_text=$5, repeat_count=$6, amount_text=$7, x_action_kind=$8, x_text=$9, weight=$10, short_label=$11, pay_platform=$12, pay_url=$13, btn_url=$14, btn_label=$15, btn_dm=$16, sort_order=$17, active=TRUE, updated_at=now() WHERE id=$1',
        [row.id, title, description, type, line_text, repeat_count, amount_text, kind, x_text, weight, short, plat, purl, burl, blabel, bdm, i]);
    } else {
      const ins = await db.query('INSERT INTO challenges(wheel, title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, short_label, pay_platform, pay_url, btn_url, btn_label, btn_dm, sort_order, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,TRUE) RETURNING id',
        ['soft', title, description, type, line_text, repeat_count, amount_text, kind, x_text, weight, short, plat, purl, burl, blabel, bdm, i]);
      row = ins.rows[0];
    }
    keepIds.push(row.id);
  }
  await db.query("DELETE FROM challenges WHERE wheel='soft' AND NOT (id = ANY($1::int[]))", [keepIds]);
}

// Convert gift card challenges into Throne tributes with the same amount. Returns the changed rows (old -> new).
async function convertGiftCards() {
  const r = await db.query("SELECT id, wheel, title, short_label, description, type, amount_text FROM challenges WHERE type = 'giftcard' OR description ILIKE '%gift card%' OR title ILIKE '%gift card%' ORDER BY id");
  const out = [];
  for (const c of r.rows) {
    const amt = parseAmount(c.amount_text) ?? parseAmount(c.description);
    const big = /big/i.test(c.title || '');
    const title = big ? 'Big tribute' : (amt != null ? 'Tribute $' + fmtAmount(amt) : 'Tribute');
    const short = amt != null ? 'Tribute $' + fmtAmount(amt) : 'Tribute';
    const desc = amt != null ? 'Send a $' + fmtAmount(amt) + ' tribute to @Doxxss0. u lost, send it on fansend.' : 'Send a tribute to @Doxxss0. u lost, send it on fansend.';
    await db.query("UPDATE challenges SET title=$2, short_label=$3, description=$4, type='tribute', amount_text=COALESCE(amount_text, $5), updated_at=now() WHERE id=$1",
      [c.id, title, short.slice(0, 16), desc, amt != null ? '$' + fmtAmount(amt) : null]);
    out.push({ id: c.id, wheel: c.wheel, old: { title: c.title, short_label: c.short_label, description: c.description, type: c.type }, new: { title, short_label: short.slice(0, 16), description: desc, type: 'tribute' } });
  }
  return out;
}

// Amount helpers
function parseAmount(text) {
  if (text == null) return null;
  const m = String(text).match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function fmtAmount(n) {
  const x = Number(n);
  return Number.isInteger(x) ? String(x) : x.toFixed(2);
}

async function getSetting(key, def) {
  const r = await db.query('SELECT value FROM settings WHERE key=$1', [key]);
  return r.rows.length ? r.rows[0].value : def;
}
async function getInt(key) { return parseInt(await getSetting(key, DEFAULT_SETTINGS[key] || '0'), 10) || 0; }
async function setSetting(key, value) {
  await db.query('INSERT INTO settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [key, String(value)]);
}

// ---------------- Game constants ----------------
// v3: a single wheel. Challenges of the former Hard / Ruin wheels stay in the database but are not used.
const WHEEL = 'soft';

function normHandle(h, minLen = 1) {
  if (typeof h !== 'string') return null;
  let s = h.trim();
  const m = s.match(/(?:x|twitter)\.com\/@?([A-Za-z0-9_]{1,15})/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, '').toLowerCase();
  if (!/^[a-z0-9_]{1,15}$/.test(s)) return null;
  if (s.length < minLen) return null;
  return s;
}
function normTelegram(t) {
  if (typeof t !== 'string') return null;
  let s = t.trim();
  if (!s) return null;
  const m = s.match(/t\.me\/@?([A-Za-z0-9_]{3,32})/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, '');
  return /^[A-Za-z0-9_]{3,32}$/.test(s) ? '@' + s : null;
}
const newShareId = () => crypto.randomBytes(8).toString('base64url');
const sha256hex = s => crypto.createHash('sha256').update(s).digest('hex');

// ---------------- Admin password (v6) ----------------
// Stored as scrypt$N$r$p$salt$hash. Once a hash exists in settings (admin_password_hash), it overrides ADMIN_PASSWORD.
const ADMIN_PW_KEY = 'admin_password_hash';
const ADMIN_PW_MIN = 8;
const scryptAsync = (pw, salt, N, r, p) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, { N, r, p, maxmem: 128 * N * r * 2 }, (e, k) => e ? rej(e) : res(k)));
async function hashAdminPassword(pw) {
  const salt = crypto.randomBytes(16), N = 16384, r = 8, p = 1;
  const k = await scryptAsync(pw, salt, N, r, p);
  return ['scrypt', N, r, p, salt.toString('hex'), k.toString('hex')].join('$');
}
async function verifyAdminPassword(pw) {
  const stored = await getSetting(ADMIN_PW_KEY, '');
  if (stored) {
    const parts = stored.split('$');
    if (parts[0] !== 'scrypt' || parts.length !== 6) return false;
    const want = Buffer.from(parts[5], 'hex');
    const got = await scryptAsync(pw, Buffer.from(parts[4], 'hex'), Number(parts[1]), Number(parts[2]), Number(parts[3]));
    return !!pw && got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  if (!ADMIN_PASSWORD) return null; // not configured
  const a = crypto.createHash('sha256').update(pw).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return !!pw && crypto.timingSafeEqual(a, b);
}

// ---------------- Telegram ----------------
function tgNotify(text) {
  if (!TG_TOKEN || !TG_CHAT) return;
  fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: TG_CHAT, text: String(text).slice(0, 4000), disable_web_page_preview: true }),
  }).then(r => { if (!r.ok) console.error('telegram status', r.status); }).catch(e => console.error('telegram error', e.message));
}

async function getPlayer(h) {
  const r = await db.query('SELECT * FROM players WHERE handle=$1', [h]);
  return r.rows[0] || null;
}

// ---------------- Sessions ----------------
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function isSecure(req) { return req.secure || req.headers['x-forwarded-proto'] === 'https'; }
async function createPlayerSession(res, req, handle, viaX = false) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.query('INSERT INTO player_sessions(token_hash, handle, via_x) VALUES ($1,$2,$3)', [sha256hex(token), handle, !!viaX]);
  res.cookie('dox_sid', token, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: 180 * 86400e3, path: '/' });
}
async function sessionHandle(req) {
  const t = parseCookies(req).dox_sid;
  if (!t) return null;
  const r = await db.query('SELECT s.handle, s.via_x, p.is_test FROM player_sessions s LEFT JOIN players p ON p.handle=s.handle WHERE s.token_hash=$1 AND s.expires_at > now()', [sha256hex(t)]);
  if (!r.rows.length) return null;
  const row = r.rows[0];
  // With Sign in with X enabled, a player session only counts if it came from an X login (or is an admin test session).
  if (X_OAUTH_ENABLED && !row.via_x && !row.is_test) return null;
  return row.handle;
}
// Resolve the acting player: session cookie wins; legacy clients may send the handle (only while X sign-in is off).
async function actingHandle(req) {
  const s = await sessionHandle(req);
  if (s) return s;
  if (X_OAUTH_ENABLED) return null;
  const b = req.body || {};
  return normHandle(b.handle || req.query.handle);
}

// ---------------- Throne (v4) ----------------
function cleanThroneUrl(v) {
  let s = String(v ?? '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) return null; // any https site: fansend, Throne, ...
  u.protocol = 'https:';
  return u.toString().replace(/\/$/, '');
}
// throne_links setting: one mapping per line, "<amount> = <throne item url>" (also accepts JSON {"10": "..."}).
function parseThroneLinks(text) {
  const out = {};
  const s = String(text || '').trim();
  if (!s) return out;
  if (s.startsWith('{')) {
    try { const j = JSON.parse(s); for (const [k, v] of Object.entries(j)) { const a = Number(String(k).replace(/[^\d.]/g, '')); const u = cleanThroneUrl(v); if (a > 0 && u) out[fmtAmount(a)] = u; } return out; } catch (e) { /* fall through to lines */ }
  }
  for (const line of s.split(/\r?\n/)) {
    const m = line.match(/^\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*(?:=|:|\s)\s*(\S+)\s*$/);
    if (!m) continue;
    const u = cleanThroneUrl(m[2]);
    if (u) out[fmtAmount(Number(m[1]))] = u;
  }
  return out;
}
async function throneConfig() {
  const page = cleanThroneUrl(await getSetting('throne_url', '')) || '';
  const links = parseThroneLinks(await getSetting('throne_links', ''));
  let price = Number(await getSetting('unlock_price', '5'));
  if (!(price > 0)) price = 5;
  const platform = (await getSetting('payment_platform_name', 'Throne')).trim() || 'Throne';
  const showQuick = (await getSetting('show_quick_unlock', '0')) === '1';
  return { page, links, unlock_price: price, platform, show_quick_unlock: showQuick };
}
// Link for an amount: the mapped item link, else the Throne page, else null. Unknown amount -> Throne page.
function throneLinkFor(cfg, amount) {
  if (amount != null && cfg.links[fmtAmount(amount)]) return cfg.links[fmtAmount(amount)];
  return cfg.page || null;
}
function isTributeType(t) { return t === 'tribute' || t === 'giftcard'; }
// v5: a challenge link. On a doubled Double or nothing, a specific item link (deeper than the profile page,
// e.g. /user/item/xyz) can't show the doubled amount, so open the platform profile page instead.
function tributeUrlFor(ownUrl, ownPlatform, cfg, don) {
  if (don !== 'doubled') return ownUrl;
  try {
    const u = new URL(ownUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length <= 1) return ownUrl; // already the platform profile page
    if (/fansend\.co$/i.test(u.hostname) && cfg.page && /fansend\.co/i.test(cfg.page)) return cfg.page;
    return u.origin + '/' + parts[0];
  } catch (e) { return ownUrl; }
}

// Tribute info for a spin result (amount, Throne link, double-or-nothing state)
async function tributeInfo(spin) {
  if (!spin || !isTributeType(spin.challenge_type)) return null;
  const cfg = await throneConfig();
  const ch = spin.challenge_id ? (await db.query('SELECT amount_text, pay_platform, pay_url FROM challenges WHERE id=$1', [spin.challenge_id])).rows[0] : null;
  const amountText = (ch && ch.amount_text) || null;
  // v5: per-challenge platform + link (falls back to the global tribute page)
  const ownUrl = ch && ch.pay_url ? (cleanThroneUrl(ch.pay_url) || null) : null;
  const ownPlatform = ch && ch.pay_platform ? String(ch.pay_platform).trim() : '';
  const base = parseAmount(amountText);
  const don = spin.don_result || null;
  let amount = base, label;
  if (don === 'doubled') {
    amount = spin.don_amount != null ? Number(spin.don_amount) : (base != null ? base * 2 : null);
    label = amount != null ? '$' + fmtAmount(amount) : 'Double';
  } else if (don === 'wiped') {
    amount = 0; label = '$0';
  } else {
    label = base != null ? '$' + fmtAmount(base) : (amountText || '');
  }
  return {
    spin_id: spin.id, base_amount: base, amount, amount_label: label, amount_text: amountText,
    throne_url: don === 'wiped' ? null : (ownUrl ? tributeUrlFor(ownUrl, ownPlatform, cfg, don) : throneLinkFor(cfg, amount)),
    throne_configured: !!(ownUrl || cfg.page || Object.keys(cfg.links).length), platform: ownPlatform || cfg.platform,
    don_available: !don, don_result: don,
  };
}
async function unlockInfo() {
  const cfg = await throneConfig();
  return { unlock_price: cfg.unlock_price, unlock_price_label: '$' + fmtAmount(cfg.unlock_price), unlock_throne_url: cleanThroneUrl(await getSetting('quick_unlock_url', '')) || null, platform: cfg.platform, show_quick_unlock: cfg.show_quick_unlock };
}

// ---------------- Status ----------------
async function limitSettings() {
  let n = await getInt('spins_per_batch'); if (!(n >= 1)) n = 3; n = Math.min(50, n);
  let m = await getInt('cooldown_minutes'); if (!(m >= 1)) m = 60; m = Math.min(10080, m);
  return { n, m };
}
function limitCopy(n, m) {
  let brk;
  if (m % 60 === 0) { const h = m / 60; brk = h === 1 ? 'an hour' : h + ' hours'; }
  else brk = m + '-minute';
  return (n === 1 ? '1 free spin' : n + ' free spins') + ', then ' + (/^\d/.test(brk) ? 'a ' : '') + brk + ' break.';
}

async function spinStatus(h) {
  const p = await getPlayer(h);
  const { n: N, m: M } = await limitSettings();
  // Batch rule, per X account (X user id when known, which also covers handles the account used before a rename), else per handle:
  // a batch starts at the first counted spin after a cooldown; after N spins in the batch, the next spin is allowed only
  // once M minutes have passed since the Nth spin of that batch. Double-spin bonus spins and admin test spins do not count.
  let handles = [h];
  if (p && p.x_user_id) {
    const hs = await db.query(
      'SELECT handle FROM players WHERE x_user_id=$1 UNION SELECT handle FROM x_account_handles WHERE x_user_id=$1', [p.x_user_id]);
    handles = [...new Set([h, ...hs.rows.map(x => x.handle)])];
  }
  const r = await db.query(
    "SELECT extract(epoch from created_at) * 1000 AS t, extract(epoch from now()) * 1000 AS now_ms FROM spins WHERE handle = ANY($1::text[]) AND paid_with NOT IN ('bonus', 'test') AND is_bonus = FALSE AND is_test = FALSE ORDER BY created_at ASC, id ASC", [handles]);
  const now = r.rows.length ? Number(r.rows[0].now_ms) : Number((await db.query('SELECT extract(epoch from now()) * 1000 AS now_ms')).rows[0].now_ms);
  // v4: an admin "Unlock" resets the batch: counted spins before the latest unlock of this account are ignored.
  const un = await db.query('SELECT extract(epoch from max(created_at)) * 1000 AS t FROM spin_unlocks WHERE handle = ANY($1::text[])', [handles]);
  const unlockedAt = un.rows[0] && un.rows[0].t != null ? Number(un.rows[0].t) : null;
  const cd = M * 60e3;
  let count = 0, nth = null; // spins in the current batch, time of its Nth spin
  for (const row of r.rows) {
    const t = Number(row.t);
    if (unlockedAt != null && t <= unlockedAt) continue;
    if (count >= N) {
      if (t >= nth + cd) { count = 1; nth = null; } // cooldown over: this spin starts a new batch
      // else: a spin during the cooldown (should not happen); it does not move the cooldown start
    } else {
      count += 1;
      if (count === N) nth = t;
    }
  }
  let left = N - count, nextAt = null, retryMin = null;
  if (count >= N) {
    const unlock = nth + cd;
    if (now >= unlock) left = N;
    else { left = 0; nextAt = new Date(unlock).toISOString(); retryMin = Math.max(1, Math.ceil((unlock - now) / 60e3)); }
  }
  let simBlocked = false;
  if (p && p.is_test) {
    left = 999; nextAt = null; retryMin = null;
    // Admin test mode only: simulate the cooldown screen (to preview the quick unlock offer). Spins stay unlimited.
    if ((await getSetting('test_block_' + h, '')) === '1') { left = 0; nextAt = new Date(now + M * 60e3).toISOString(); retryMin = M; simBlocked = true; }
  }
  const last = await db.query('SELECT id, challenge_type, bonus_used FROM spins WHERE handle=$1 ORDER BY id DESC LIMIT 1', [h]);
  const bonusAvailable = last.rows.length > 0 && last.rows[0].challenge_type === 'double_spin' && !last.rows[0].bonus_used;
  return { spins_left: left, next_spin_at: nextAt, retry_minutes: retryMin, spins_per_batch: N, cooldown_minutes: M, bonus_available: bonusAvailable, bonus_spin_id: bonusAvailable ? last.rows[0].id : null, test_sim_blocked: simBlocked, ...(await unlockInfo()) };
}

async function profile(h) {
  const p = await getPlayer(h);
  if (!p) return null;
  const stats = await db.query('SELECT count(*)::int AS spins, count(*) FILTER (WHERE completed)::int AS done FROM spins WHERE handle=$1', [h]);
  return {
    handle: '@' + h,
    telegram: p.telegram,
    is_test: p.is_test, x_verified: p.x_verified,
    spins_total: stats.rows[0].spins,
  };
}

const PUBLIC_FIELDS = 'id, title, short_label, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, wheel, pay_platform, pay_url, btn_url, btn_label, btn_dm';

// ---------------- Share cards ----------------
const FONT_DIR = path.join(__dirname, 'fonts');
const escXml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function wrapText(text, maxChars) {
  const words = String(text || '').split(/\s+/);
  const lines = []; let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) { if (cur) lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}
function cardSvg({ handle, title, headline }) {
  const titleLines = wrapText(title, 22).slice(0, 2);
  const titleSize = titleLines.some(l => l.length > 16) ? 84 : 104;
  const titleSvg = titleLines.map((l, i) => '<text x="600" y="' + (372 + i * (titleSize + 8)) + '" text-anchor="middle" font-family="Instrument Serif" font-size="' + titleSize + '" fill="#F4F5F7">' + escXml(l) + '</text>').join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">' +
    '<defs>' +
    '<radialGradient id="g" cx="50%" cy="0%" r="80%"><stop offset="0%" stop-color="#3a0a12"/><stop offset="55%" stop-color="#12090c"/><stop offset="100%" stop-color="#0D0E11"/></radialGradient>' +
    '<linearGradient id="r" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#7a0a18"/><stop offset="50%" stop-color="#c8102e"/><stop offset="100%" stop-color="#7a0a18"/></linearGradient>' +
    '</defs>' +
    '<rect width="1200" height="630" fill="url(#g)"/>' +
    '<rect x="28" y="28" width="1144" height="574" rx="28" fill="none" stroke="#262932" stroke-width="2"/>' +
    '<rect x="0" y="0" width="1200" height="8" fill="url(#r)"/>' +
    '<text x="600" y="118" text-anchor="middle" font-family="Instrument Serif" font-size="64" letter-spacing="18" fill="#F4F5F7">DOX</text>' +
    '<rect x="560" y="138" width="80" height="3" fill="#c8102e"/>' +
    '<text x="600" y="222" text-anchor="middle" font-family="Inter" font-weight="500" font-size="34" fill="#c9ccd4">' + escXml(headline) + '</text>' +
    titleSvg +
    '<text x="600" y="528" text-anchor="middle" font-family="Inter" font-weight="700" font-size="40" fill="#F4F5F7">@Doxxss0</text>' +
    '<text x="600" y="566" text-anchor="middle" font-family="Inter" font-weight="500" font-size="22" letter-spacing="2" fill="#9499A6">PLAYER: @' + escXml(handle) + '</text>' +
    '<text x="600" y="596" text-anchor="middle" font-family="Inter" font-weight="500" font-size="18" letter-spacing="3" fill="#9499A6">SPIN THE WHEEL</text>' +
    '</svg>';
}
function renderPng(svg) {
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 }, font: { fontDirs: [FONT_DIR], loadSystemFonts: false, defaultFontFamily: 'Inter' } });
  return r.render().asPng();
}
async function cardData(shareId) {
  const r = await db.query(
    'SELECT s.share_id, s.handle, s.challenge_title, s.challenge_type FROM spins s WHERE s.share_id=$1', [shareId]);
  if (!r.rows.length) return null;
  const s = r.rows[0];
  const headline = s.challenge_type === 'confession' ? 'I confessed on Dox\'s wheel' : 'I just got owned on Dox\'s wheel';
  return { handle: s.handle, title: s.challenge_title, headline };
}
async function cardPng(shareId) {
  const c = await db.query('SELECT png FROM share_cards WHERE share_id=$1', [shareId]);
  if (c.rows.length) { const b = c.rows[0].png; return Buffer.isBuffer(b) ? b : Buffer.from(b); }
  const d = await cardData(shareId);
  if (!d) return null;
  const png = renderPng(cardSvg(d));
  await db.query('INSERT INTO share_cards(share_id, png) VALUES ($1,$2) ON CONFLICT (share_id) DO NOTHING', [shareId, png]);
  return png;
}
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  return (req.headers['x-forwarded-proto'] || req.protocol || 'https') + '://' + req.get('host');
}

// ---------------- App ----------------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
app.use('/fonts', express.static(FONT_DIR, { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public')));

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => {
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: 'Server error' });
});

app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, 'public', 'favicon.svg')));
app.get('/healthz', (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.status(200).type('text/plain').send('ok'); });

app.get('/api/config', wrap(async (req, res) => {
  const { n, m } = await limitSettings();
  res.json({ x_oauth: X_OAUTH_ENABLED, spins_per_batch: n, cooldown_minutes: m, limit_text: limitCopy(n, m) });
}));

app.get('/api/challenges', wrap(async (req, res) => {
  const r = await db.query('SELECT ' + PUBLIC_FIELDS + " FROM challenges WHERE active AND weight > 0 AND wheel = 'soft' ORDER BY sort_order, id");
  res.json({ challenges: r.rows, payment_links: await getSetting('payment_links', '') });
}));

async function registerPlayer({ handle, telegram }) {
  const existing = await getPlayer(handle);
  if (existing) {
    await db.query('UPDATE players SET last_seen=now(), telegram=COALESCE($2, telegram) WHERE handle=$1', [handle, telegram]);
    return { player: await getPlayer(handle), isNew: false };
  }
  await db.query('INSERT INTO players(handle, telegram) VALUES ($1,$2) ON CONFLICT (handle) DO NOTHING', [handle, telegram]);
  tgNotify('New player: @' + handle + (telegram ? ' (Telegram ' + telegram + ')' : ''));
  return { player: await getPlayer(handle), isNew: true };
}

app.post('/api/enter', wrap(async (req, res) => {
  if (X_OAUTH_ENABLED) return res.status(403).json({ error: 'Please use "Sign in with X" to play.' });
  const { handle, telegram, adult } = req.body || {};
  if (adult !== true) return res.status(400).json({ error: 'You must confirm you are 18 or older.' });
  const raw = normHandle(handle);
  if (!raw) return res.status(400).json({ error: 'Enter a valid X handle (letters, numbers or _).' });
  let tg = null;
  if (telegram && String(telegram).trim()) {
    tg = normTelegram(telegram);
    if (!tg) return res.status(400).json({ error: 'Invalid Telegram handle.' });
  }
  const existing = await getPlayer(raw);
  if (!existing && raw.length < 4) return res.status(400).json({ error: 'X handles have at least 4 characters. Check your handle.' });
  await registerPlayer({ handle: raw, telegram: tg });
  await createPlayerSession(res, req, raw);
  res.json({ profile: await profile(raw), status: await spinStatus(raw), payment_links: await getSetting('payment_links', '') });
}));

// Current session (page reload)
app.get('/api/me', wrap(async (req, res) => {
  const h = await sessionHandle(req);
  // 200 with signed_in:false (not 401) so a first visit / logged-out load does not log a console error
  const mp = h && await getPlayer(h);
  if (!mp) return res.json({ signed_in: false });
  // With Sign in with X enabled, players who never signed in with X (old manual sessions) must sign in with X.
  if (X_OAUTH_ENABLED && !mp.is_test && !mp.x_verified) return res.json({ signed_in: false });
  await db.query('UPDATE players SET last_seen=now() WHERE handle=$1', [h]);
  res.json({ profile: await profile(h), status: await spinStatus(h), payment_links: await getSetting('payment_links', '') });
}));

app.post('/api/logout', wrap(async (req, res) => {
  const t = parseCookies(req).dox_sid;
  if (t) await db.query('DELETE FROM player_sessions WHERE token_hash=$1', [sha256hex(t)]);
  res.clearCookie('dox_sid', { path: '/' });
  res.json({ ok: true });
}));

function weightedPick(list) {
  const total = list.reduce((a, c) => a + c.weight, 0);
  let x = crypto.randomInt(0, 1e9) / 1e9 * total;
  for (const c of list) { x -= c.weight; if (x < 0) return c; }
  return list[list.length - 1];
}

app.post('/api/spin', wrap(async (req, res) => {
  const { bonus } = req.body || {};
  const h = await actingHandle(req);
  if (!h) return res.status(401).json({ error: 'Please enter again.' });
  const p = await getPlayer(h);
  if (!p) return res.status(403).json({ error: 'Please enter through the front door first.' });
  await db.query('UPDATE players SET last_seen=now() WHERE handle=$1', [h]);
  if (X_OAUTH_ENABLED && !p.is_test && !p.x_verified) return res.status(401).json({ error: 'Please sign in with X again.' });

  const st = await spinStatus(h);
  let paidWith = 'free', isBonus = false, bonusFrom = null;
  if (bonus === true && st.bonus_available) { isBonus = true; bonusFrom = st.bonus_spin_id; paidWith = 'bonus'; }
  else if (p.is_test) { paidWith = 'test'; }
  else if (st.spins_left > 0) { paidWith = 'free'; }
  else {
    const used = st.spins_per_batch;
    return res.status(429).json({ error: 'You used your ' + used + ' spin' + (used === 1 ? '' : 's') + '. Next spins in ' + (st.retry_minutes || 1) + 'm.', next_spin_at: st.next_spin_at, retry_minutes: st.retry_minutes, spins_per_batch: used });
  }

  const ch = await db.query('SELECT ' + PUBLIC_FIELDS + " FROM challenges WHERE active AND weight > 0 AND wheel = 'soft' ORDER BY sort_order, id");
  if (!ch.rows.length) return res.status(503).json({ error: 'This wheel is empty.' });
  let pool = ch.rows;
  if (isBonus) { const nb = pool.filter(c => c.type !== 'double_spin'); if (nb.length) pool = nb; }
  let picked = weightedPick(pool);
  if (p.is_test) {
    const force = await getSetting('test_force_' + h, '');
    if (force) { const f = ch.rows.find(c => String(c.id) === force); if (f) picked = f; }
  }
  let idx = ch.rows.findIndex(c => c.id === picked.id);
  if (idx < 0) idx = 0;
  const shareId = newShareId();
  const ins = await db.query(
    'INSERT INTO spins(handle, telegram, challenge_id, challenge_title, challenge_type, is_bonus, wheel, paid_with, share_id, is_test) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
    [h, p.telegram, picked.id, picked.title, picked.type, isBonus, WHEEL, paidWith, shareId, p.is_test]);
  if (isBonus) await db.query('UPDATE spins SET bonus_used=TRUE WHERE id=$1', [bonusFrom]);
  if (!p.is_test) tgNotify('Spin: @' + h + ' -> ' + picked.title);
  const after = await spinStatus(h);
  const tribute = await tributeInfo({ id: ins.rows[0].id, challenge_id: picked.id, challenge_type: picked.type, don_result: null });
  res.json({
    spin_id: ins.rows[0].id, index: idx, challenge: picked, is_bonus: isBonus, paid_with: paidWith,
    share_id: shareId, tribute,
    ...after, profile: await profile(h),
  });
}));

async function loadSpin(id, handle) {
  if (!Number.isInteger(id)) return null;
  const r = await db.query('SELECT s.*, c.line_text, c.repeat_count FROM spins s LEFT JOIN challenges c ON c.id=s.challenge_id WHERE s.id=$1', [id]);
  if (!r.rows.length || r.rows[0].handle !== handle) return null;
  return r.rows[0];
}

app.post('/api/spin/:id/complete', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const spin = h && await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  if (!spin.completed) {
    await db.query('UPDATE spins SET completed=TRUE, completed_at=now() WHERE id=$1', [spin.id]);
    const p = await getPlayer(h);
    if (p && !p.is_test) tgNotify('Challenge done: @' + h + ' -> ' + spin.challenge_title);
  }
  res.json({ ok: true, profile: await profile(h) });
}));

// Double or nothing (v4): one 50/50 flip per tribute result, decided and stored server-side.
app.post('/api/spin/:id/double', wrap(async (req, res) => {
  const h = await actingHandle(req);
  if (!h) return res.status(401).json({ error: 'Please enter again.' });
  const spin = await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  if (!isTributeType(spin.challenge_type)) return res.status(400).json({ error: 'Double or nothing is only for tribute results.' });
  let already = !!spin.don_result;
  if (!already) {
    const ch = spin.challenge_id ? (await db.query('SELECT amount_text FROM challenges WHERE id=$1', [spin.challenge_id])).rows[0] : null;
    const base = parseAmount(ch && ch.amount_text);
    const win = crypto.randomInt(0, 2) === 0; // true: tribute doubles; false: wiped
    const result = win ? 'doubled' : 'wiped';
    const amt = win ? (base != null ? base * 2 : null) : 0;
    // Atomic: only the first call sets the result; later calls (refresh, repeated requests) read the stored one.
    const u = await db.query('UPDATE spins SET don_result=$2, don_amount=$3, don_at=now() WHERE id=$1 AND don_result IS NULL RETURNING id', [spin.id, result, amt]);
    already = !u.rows.length;
  }
  const fresh = await loadSpin(spin.id, h);
  res.json({ ok: true, already_played: already, tribute: await tributeInfo(fresh) });
}));

// Tribute state of a spin (used to restore the result after a reload)
app.get('/api/spin/:id/tribute', wrap(async (req, res) => {
  const h = await actingHandle(req);
  if (!h) return res.status(401).json({ error: 'Please enter again.' });
  const spin = await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  res.json({ tribute: await tributeInfo(spin) });
}));

// Confession: from a confession spin
app.post('/api/confession', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const p = h && await getPlayer(h);
  if (!p) return res.status(401).json({ error: 'Please enter again.' });
  const text = String((req.body || {}).text ?? '').trim().slice(0, 2000);
  if (text.length < 3) return res.status(400).json({ error: 'Write your confession first.' });
  if (!(req.body || {}).spin_id) return res.status(400).json({ error: 'This spin is not a confession.' });
  const spin = await loadSpin(parseInt(req.body.spin_id, 10), h);
  if (!spin || spin.challenge_type !== 'confession') return res.status(400).json({ error: 'This spin is not a confession.' });
  await db.query('INSERT INTO confessions(handle, spin_id, text, is_test) VALUES ($1,$2,$3,$4)', [h, spin.id, text, p.is_test]);
  if (!spin.completed) await db.query('UPDATE spins SET completed=TRUE, completed_at=now() WHERE id=$1', [spin.id]);
  if (!p.is_test) tgNotify('Confession from @' + h + ':\n' + text.slice(0, 1500));
  res.json({ ok: true, profile: await profile(h) });
}));

// Share cards
app.get('/card/:id.png', wrap(async (req, res) => {
  const id = String(req.params.id).replace(/[^A-Za-z0-9_-]/g, '');
  const png = await cardPng(id);
  if (!png) return res.status(404).send('Not found');
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  if (req.query.download) res.setHeader('Content-Disposition', 'attachment; filename="dox-wheel-' + id + '.png"');
  res.send(png);
}));

app.get('/c/:id', wrap(async (req, res) => {
  const id = String(req.params.id).replace(/[^A-Za-z0-9_-]/g, '');
  const d = await cardData(id);
  if (!d) return res.redirect('/');
  const base = baseUrl(req);
  const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  const meta = '<meta property="og:title" content="' + escXml(d.headline + ': ' + d.title) + '">' +
    '<meta property="og:description" content="Player @' + escXml(d.handle) + ' · @Doxxss0\'s wheel">' +
    '<meta property="og:image" content="' + base + '/card/' + id + '.png">' +
    '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:image" content="' + base + '/card/' + id + '.png">' +
    '<meta name="twitter:site" content="@Doxxss0">';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html.replace('<!--OG-->', meta));
}));


// ---------------- X OAuth 2.0 (PKCE), enabled only when env vars are set ----------------
const xFail = code => '/?error=' + code;

// Link an X account (id + current username) to a player row and return the handle to sign in.
async function linkXAccount(xid, h) {
  const byId = (await db.query('SELECT * FROM players WHERE x_user_id=$1 AND NOT is_test ORDER BY last_seen DESC', [xid])).rows;
  const byHandle = await getPlayer(h);
  let target;
  if (byId.length) {
    const prev = byId[0];
    if (prev.handle === h) {
      target = h;
    } else if (!byHandle) {
      // The X account changed its handle: move the player (and their spin history) to the new handle.
      await db.query('UPDATE players SET handle=$2 WHERE handle=$1', [prev.handle, h]);
      for (const t of ['spins', 'confessions', 'coin_ledger', 'player_sessions', 'spin_unlocks']) await db.query('UPDATE ' + t + ' SET handle=$2 WHERE handle=$1', [prev.handle, h]);
      await db.query('INSERT INTO x_account_handles(x_user_id, handle) VALUES ($1,$2) ON CONFLICT DO NOTHING', [xid, prev.handle]);
      target = h;
    } else if (byHandle.is_test || (byHandle.x_user_id && byHandle.x_user_id !== xid)) {
      // New handle belongs to a test player or to another X account: keep the previous row, but remember both for the 24h limit.
      await db.query('INSERT INTO x_account_handles(x_user_id, handle) VALUES ($1,$2),($1,$3) ON CONFLICT DO NOTHING', [xid, prev.handle, h]);
      target = prev.handle;
    } else {
      // New handle was typed manually before (or belonged to a released name): keep that row, carry over the old row's history link.
      await db.query('INSERT INTO x_account_handles(x_user_id, handle) VALUES ($1,$2) ON CONFLICT DO NOTHING', [xid, prev.handle]);
      target = h;
    }
  } else if (byHandle && byHandle.is_test) {
    return null; // never sign a real X user into an admin test player
  } else if (byHandle) {
    target = h; // existing manual player with this handle: upgrade to X sign-in
  } else {
    await registerPlayer({ handle: h, telegram: null });
    target = h;
  }
  await db.query('UPDATE players SET x_user_id=$2, x_verified=TRUE, last_seen=now() WHERE handle=$1', [target, xid]);
  await db.query('INSERT INTO x_account_handles(x_user_id, handle) VALUES ($1,$2) ON CONFLICT DO NOTHING', [xid, target]);
  return target;
}

app.get('/auth/x', wrap(async (req, res) => {
  if (!X_OAUTH_ENABLED) return res.redirect('/');
  if (req.query.adult !== '1') return res.redirect(xFail('adult'));
  const state = crypto.randomBytes(16).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  await db.query('DELETE FROM oauth_states WHERE created_at < now() - interval \'1 hour\'');
  await db.query('INSERT INTO oauth_states(state, verifier, adult) VALUES ($1,$2,TRUE)', [state, verifier]);
  const redirect = baseUrl(req) + '/auth/x/callback';
  const u = new URL('https://x.com/i/oauth2/authorize');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', X_CLIENT_ID);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('scope', 'users.read tweet.read');
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  res.redirect(u.toString());
}));

app.get('/auth/x/callback', wrap(async (req, res) => {
  if (!X_OAUTH_ENABLED) return res.redirect('/');
  try {
    const { code, state, error } = req.query;
    if (error) {
      console.warn('x callback: X returned error', String(error).slice(0, 60));
      if (state) await db.query('DELETE FROM oauth_states WHERE state=$1', [String(state)]);
      return res.redirect(xFail(error === 'access_denied' ? 'x_denied' : 'x_token'));
    }
    if (!code || !state) return res.redirect(xFail('x_denied'));
    const st = await db.query("SELECT * FROM oauth_states WHERE state=$1 AND created_at > now() - interval '1 hour'", [String(state)]);
    if (!st.rows.length) { console.warn('x callback: unknown or expired state'); return res.redirect(xFail('x_state')); }
    await db.query('DELETE FROM oauth_states WHERE state=$1', [String(state)]);
    const redirect = baseUrl(req) + '/auth/x/callback';
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(code), redirect_uri: redirect, code_verifier: st.rows[0].verifier, client_id: X_CLIENT_ID });
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    if (X_CLIENT_SECRET) headers.Authorization = 'Basic ' + Buffer.from(X_CLIENT_ID + ':' + X_CLIENT_SECRET).toString('base64');
    let tr;
    try { tr = await fetch('https://api.x.com/2/oauth2/token', { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) }); }
    catch (e) { console.error('x token request failed:', e.name); return res.redirect(xFail('x_token')); }
    if (!tr.ok) {
      let ec = '';
      try { const j = await tr.json(); ec = String(j.error || j.title || '').slice(0, 80); } catch (e) {}
      console.error('x token error: HTTP', tr.status, ec);
      return res.redirect(xFail('x_token'));
    }
    const tok = await tr.json().catch(() => ({}));
    if (!tok.access_token) { console.error('x token error: no access_token in response'); return res.redirect(xFail('x_token')); }
    // Exactly one X API read per login.
    let ur;
    try { ur = await fetch('https://api.x.com/2/users/me', { headers: { Authorization: 'Bearer ' + tok.access_token }, signal: AbortSignal.timeout(15000) }); }
    catch (e) { console.error('x users/me request failed:', e.name); return res.redirect(xFail('x_user')); }
    if (!ur.ok) { console.error('x users/me error: HTTP', ur.status); return res.redirect(xFail('x_user')); }
    const me = ((await ur.json().catch(() => ({}))) || {}).data;
    const h = normHandle(me && me.username);
    if (!h || !me.id) { console.error('x users/me: missing username or id'); return res.redirect(xFail('x_user')); }
    const target = await linkXAccount(String(me.id), h);
    if (!target) { console.warn('x callback: handle collides with a test player'); return res.redirect(xFail('x_user')); }
    await createPlayerSession(res, req, target, true);
    res.redirect('/?welcome=1');
  } catch (e) {
    console.error('x callback error:', e.message);
    if (!res.headersSent) res.redirect(xFail('x_token'));
  }
}));

// ---------------- Admin ----------------
const loginFails = new Map();

async function requireAdmin(req, res, next) {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    const r = await db.query('SELECT 1 FROM admin_sessions WHERE token_hash=$1 AND expires_at > now()', [sha256hex(token)]);
    if (!r.rows.length) return res.status(401).json({ error: 'Unauthorized' });
    next();
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
}

app.post('/api/admin/login', wrap(async (req, res) => {
  const ip = req.ip;
  const f = loginFails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  const pw = String((req.body || {}).password ?? '');
  const ok = await verifyAdminPassword(pw);
  if (ok === null) return res.status(500).json({ error: 'Admin password not configured' });
  if (!ok) {
    f.n += 1;
    if (f.n >= 5) { f.until = Date.now() + 15 * 60e3; f.n = 0; }
    loginFails.set(ip, f);
    return res.status(401).json({ error: 'Wrong password' });
  }
  loginFails.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  await db.query('DELETE FROM admin_sessions WHERE expires_at < now()');
  await db.query("INSERT INTO admin_sessions(token_hash, expires_at) VALUES ($1, now() + interval '7 days')", [sha256hex(token)]);
  res.json({ token });
}));

app.post('/api/admin/logout', requireAdmin, wrap(async (req, res) => {
  await db.query('DELETE FROM admin_sessions WHERE token_hash=$1', [sha256hex(req.headers.authorization.slice(7))]);
  res.json({ ok: true });
}));

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

// v6: change the admin password from the admin UI. The new password is stored hashed (scrypt) in the DB
// and overrides ADMIN_PASSWORD. All admin sessions are invalidated, so everyone must log in again.
const pwChangeFails = new Map();
app.post('/api/admin/password', requireAdmin, wrap(async (req, res) => {
  const ip = req.ip;
  const f = pwChangeFails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  const b = req.body || {};
  const cur = typeof b.current_password === 'string' ? b.current_password : '';
  const nw = typeof b.new_password === 'string' ? b.new_password : '';
  const cf = typeof b.confirm_password === 'string' ? b.confirm_password : '';
  const ok = await verifyAdminPassword(cur);
  if (!ok) {
    f.n += 1;
    if (f.n >= 5) { f.until = Date.now() + 15 * 60e3; f.n = 0; }
    pwChangeFails.set(ip, f);
    return res.status(403).json({ error: 'Current password is wrong' });
  }
  pwChangeFails.delete(ip);
  if (nw.length < ADMIN_PW_MIN) return res.status(400).json({ error: 'New password must be at least ' + ADMIN_PW_MIN + ' characters' });
  if (nw.length > 200) return res.status(400).json({ error: 'New password must be at most 200 characters' });
  if (nw !== cf) return res.status(400).json({ error: 'New password and confirmation do not match' });
  if (nw === cur) return res.status(400).json({ error: 'New password must be different from the current password' });
  await setSetting(ADMIN_PW_KEY, await hashAdminPassword(nw));
  await db.query('DELETE FROM admin_sessions');
  res.json({ ok: true, relogin: true });
}));

const TYPES = ['lines', 'tribute', 'giftcard', 'x_action', 'double_spin', 'confession'];
const KINDS = ['follow', 'post', 'bio', 'dm'];
function cleanChallenge(b) {
  const c = {
    title: String(b.title ?? '').trim().slice(0, 120),
    short_label: b.short_label ? String(b.short_label).trim().slice(0, 16) : null,
    description: String(b.description ?? '').trim().slice(0, 2000),
    type: b.type,
    wheel: WHEEL,
    line_text: b.line_text ? String(b.line_text).trim().slice(0, 500) : null,
    repeat_count: b.repeat_count != null && b.repeat_count !== '' ? parseInt(b.repeat_count, 10) : null,
    amount_text: b.amount_text ? String(b.amount_text).trim().slice(0, 200) : null,
    x_action_kind: b.x_action_kind || null,
    x_text: b.x_text ? String(b.x_text).trim().slice(0, 280) : null,
    weight: b.weight != null && b.weight !== '' ? parseInt(b.weight, 10) : 5,
    active: b.active === undefined ? true : !!b.active,
    sort_order: b.sort_order != null && b.sort_order !== '' ? parseInt(b.sort_order, 10) : 0,
    pay_platform: b.pay_platform ? String(b.pay_platform).trim().slice(0, 30) : null,
    pay_url: b.pay_url ? String(b.pay_url).trim() : null,
    btn_url: b.btn_url ? String(b.btn_url).trim() : null,
    btn_label: b.btn_label ? String(b.btn_label).trim().slice(0, 40) : null,
    btn_dm: b.btn_dm === true || b.btn_dm === 'true' || b.btn_dm === 1,
  };
  for (const k of ['pay_url', 'btn_url']) {
    if (c[k]) { const u = cleanThroneUrl(c[k]); if (!u) return { error: 'Invalid URL (' + k.replace('_', ' ') + '). Use a full https link.' }; c[k] = u; }
  }
  if (!c.title) return { error: 'Title is required' };
  if (!c.short_label) c.short_label = c.title.slice(0, 14);
  if (!TYPES.includes(c.type)) return { error: 'Invalid type' };
  if (!Number.isInteger(c.weight) || c.weight < 0 || c.weight > 10000) return { error: 'Weight must be a whole number >= 0' };
  if (c.type === 'lines') {
    if (!c.line_text) return { error: 'Line text is required for lines challenges' };
    if (!Number.isInteger(c.repeat_count) || c.repeat_count < 1) return { error: 'Repeat count must be >= 1' };
  }
  if (c.type === 'x_action' && !KINDS.includes(c.x_action_kind)) c.x_action_kind = 'dm';
  if (c.type !== 'x_action') c.x_action_kind = null;
  if (!Number.isInteger(c.sort_order)) c.sort_order = 0;
  return { c };
}

app.get('/api/admin/challenges', requireAdmin, wrap(async (req, res) => {
  const r = await db.query("SELECT * FROM challenges WHERE wheel = 'soft' ORDER BY sort_order, id");
  res.json({ challenges: r.rows });
}));
app.post('/api/admin/challenges', requireAdmin, wrap(async (req, res) => {
  const { c, error } = cleanChallenge(req.body || {});
  if (error) return res.status(400).json({ error });
  const r = await db.query(
    'INSERT INTO challenges(title, short_label, description, type, wheel, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, active, sort_order, pay_platform, pay_url, btn_url, btn_label, btn_dm) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *',
    [c.title, c.short_label, c.description, c.type, c.wheel, c.line_text, c.repeat_count, c.amount_text, c.x_action_kind, c.x_text, c.weight, c.active, c.sort_order, c.pay_platform, c.pay_url, c.btn_url, c.btn_label, c.btn_dm]);
  res.json({ challenge: r.rows[0] });
}));
app.put('/api/admin/challenges/:id', requireAdmin, wrap(async (req, res) => {
  const body = Object.assign({}, req.body || {});
  const prev = (await db.query("SELECT pay_platform, pay_url, btn_url, btn_label, btn_dm FROM challenges WHERE id=$1 AND wheel = 'soft'", [parseInt(req.params.id, 10)])).rows[0];
  if (prev) for (const k of ['pay_platform', 'pay_url', 'btn_url', 'btn_label', 'btn_dm']) if (body[k] === undefined) body[k] = prev[k];
  const { c, error } = cleanChallenge(body);
  if (error) return res.status(400).json({ error });
  const r = await db.query(
    "UPDATE challenges SET title=$2, short_label=$3, description=$4, type=$5, wheel=$6, line_text=$7, repeat_count=$8, amount_text=$9, x_action_kind=$10, x_text=$11, weight=$12, active=$13, sort_order=$14, pay_platform=$15, pay_url=$16, btn_url=$17, btn_label=$18, btn_dm=$19, updated_at=now() WHERE id=$1 AND wheel = 'soft' RETURNING *",
    [parseInt(req.params.id, 10), c.title, c.short_label, c.description, c.type, c.wheel, c.line_text, c.repeat_count, c.amount_text, c.x_action_kind, c.x_text, c.weight, c.active, c.sort_order, c.pay_platform, c.pay_url, c.btn_url, c.btn_label, c.btn_dm]);
  if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
  res.json({ challenge: r.rows[0] });
}));
app.delete('/api/admin/challenges/:id', requireAdmin, wrap(async (req, res) => {
  await db.query("DELETE FROM challenges WHERE id=$1 AND wheel = 'soft'", [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

const SETTING_INTS = ['spins_per_batch', 'cooldown_minutes'];
const SETTING_RANGES = { spins_per_batch: [1, 50, 'Spins per batch'], cooldown_minutes: [1, 10080, 'Cooldown (minutes)'] };
async function allSettings() {
  const out = { payment_links: await getSetting('payment_links', '') };
  for (const k of SETTING_INTS) out[k] = await getInt(k);
  out.throne_url = await getSetting('throne_url', '');
  out.throne_links = await getSetting('throne_links', '');
  out.unlock_price = Number(await getSetting('unlock_price', '5')) || 5;
  out.payment_platform_name = (await getSetting('payment_platform_name', 'Throne')).trim() || 'Throne';
  out.show_quick_unlock = (await getSetting('show_quick_unlock', '0')) === '1';
  out.quick_unlock_url = await getSetting('quick_unlock_url', '');
  return out;
}
app.get('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  res.json({ ...(await allSettings()), telegram_configured: !!(TG_TOKEN && TG_CHAT), x_oauth_enabled: X_OAUTH_ENABLED });
}));
app.put('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.payment_links !== undefined) await setSetting('payment_links', String(b.payment_links).slice(0, 4000));
  if (b.throne_url !== undefined) {
    const u = cleanThroneUrl(b.throne_url);
    if (u === null) return res.status(400).json({ error: 'Tribute page URL must be a valid https link, e.g. https://www.fansend.co/yourname' });
    await setSetting('throne_url', u);
  }
  if (b.throne_links !== undefined) {
    const raw = String(b.throne_links).slice(0, 8000);
    const bad = [];
    if (!raw.trim().startsWith('{')) {
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const m = line.match(/^\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*(?:=|:|\s)\s*(\S+)\s*$/);
        if (!m || !cleanThroneUrl(m[2])) bad.push(line.trim().slice(0, 80));
      }
    }
    if (bad.length) return res.status(400).json({ error: 'Item links: use one line per amount, like "10 = https://www.fansend.co/yourname/..." Invalid: ' + bad.join(' | ') });
    // normalise to "amount = url" lines
    const map = parseThroneLinks(raw);
    await setSetting('throne_links', Object.keys(map).sort((a, c) => Number(a) - Number(c)).map(k => k + ' = ' + map[k]).join('\n'));
  }
  if (b.payment_platform_name !== undefined) {
    const n = String(b.payment_platform_name).trim().slice(0, 30);
    await setSetting('payment_platform_name', n || 'Throne');
  }
  if (b.quick_unlock_url !== undefined) {
    const u = cleanThroneUrl(b.quick_unlock_url);
    if (u === null) return res.status(400).json({ error: 'Quick unlock URL must be a valid https link, e.g. https://throne.com/yourname' });
    await setSetting('quick_unlock_url', u);
  }
  if (b.show_quick_unlock !== undefined) await setSetting('show_quick_unlock', (b.show_quick_unlock === true || b.show_quick_unlock === '1' || b.show_quick_unlock === 'true' || b.show_quick_unlock === 'on') ? '1' : '0');
  if (b.unlock_price !== undefined && b.unlock_price !== '') {
    const v = String(b.unlock_price).trim().replace(/^\$/, '');
    if (!/^\d+(\.\d{1,2})?$/.test(v) || Number(v) <= 0 || Number(v) > 10000) return res.status(400).json({ error: 'Quick unlock price must be a positive amount in USD (e.g. 5)' });
    await setSetting('unlock_price', fmtAmount(Number(v)));
  }
  for (const k of SETTING_INTS) {
    if (b[k] === undefined || b[k] === '') continue;
    const n = parseInt(b[k], 10);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return res.status(400).json({ error: k + ' must be a whole number >= 0' });
    const [lo, hi, label] = SETTING_RANGES[k];
    if (!/^\d+$/.test(String(b[k]).trim()) || n < lo || n > hi) return res.status(400).json({ error: label + ' must be a whole number between ' + lo + ' and ' + hi });
    await setSetting(k, n);
  }
  res.json({ ...(await allSettings()), telegram_configured: !!(TG_TOKEN && TG_CHAT), x_oauth_enabled: X_OAUTH_ENABLED });
}));

const PLAYER_SQL = "SELECT p.handle, p.telegram, p.created_at, GREATEST(p.last_seen, COALESCE(max(s.created_at), p.last_seen)) AS last_seen, count(s.id)::int AS spins_count, count(s.id) FILTER (WHERE s.completed)::int AS completed_count, COALESCE(string_agg(s.challenge_title, ' | ' ORDER BY s.created_at), '') AS challenges_landed, p.is_test, p.x_verified, (SELECT count(*) FROM confessions cf WHERE cf.handle = p.handle)::int AS confessions FROM players p LEFT JOIN spins s ON s.handle = p.handle GROUP BY p.handle";

app.get('/api/admin/players', requireAdmin, wrap(async (req, res) => {
  const r = await db.query(PLAYER_SQL);
  res.json({ players: r.rows });
}));

async function deletePlayer(h) {
  await db.query('DELETE FROM share_cards WHERE share_id IN (SELECT share_id FROM spins WHERE handle=$1)', [h]);
  const a = await db.query('DELETE FROM spins WHERE handle=$1', [h]);
  await db.query('DELETE FROM confessions WHERE handle=$1', [h]);
  await db.query('DELETE FROM coin_ledger WHERE handle=$1', [h]);
  await db.query('DELETE FROM spin_unlocks WHERE handle=$1', [h]);
  await db.query('DELETE FROM player_sessions WHERE handle=$1', [h]);
  await db.query('DELETE FROM settings WHERE key=$1', ['test_force_' + h]);
  await db.query('DELETE FROM settings WHERE key=$1', ['test_block_' + h]);
  const b = await db.query('DELETE FROM players WHERE handle=$1', [h]);
  return { spins_deleted: a.rowCount, players_deleted: b.rowCount };
}
app.delete('/api/admin/players/:handle', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  if (!h) return res.status(400).json({ error: 'Invalid handle' });
  res.json({ ok: true, ...(await deletePlayer(h)) });
}));
// v4: admin unlock. Resets the player's current batch so they get a fresh N spins right away.
app.post('/api/admin/players/:handle/unlock', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  const p = h && await getPlayer(h);
  if (!p) return res.status(404).json({ error: 'Player not found' });
  await db.query('INSERT INTO spin_unlocks(handle, is_test) VALUES ($1, $2)', [h, p.is_test]);
  const st = await spinStatus(h);
  res.json({ ok: true, handle: '@' + h, spins_left: p.is_test ? st.spins_per_batch : st.spins_left, status: st });
}));

app.get('/api/admin/spins', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT id, handle, telegram, challenge_title, challenge_type, wheel, paid_with, is_bonus, completed, is_test, share_id, don_result, don_amount, created_at FROM spins ORDER BY id DESC LIMIT 500');
  const u = await db.query("SELECT id, handle, is_test, created_at FROM spin_unlocks ORDER BY id DESC LIMIT 500");
  const rows = r.rows.concat(u.rows.map(x => ({ id: 'U' + x.id, handle: x.handle, challenge_title: 'Admin unlock', challenge_type: 'unlock', wheel: 'soft', paid_with: 'unlock', is_bonus: false, completed: true, is_test: x.is_test, share_id: null, don_result: null, created_at: x.created_at, event: 'unlock' })));
  rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || String(b.id).localeCompare(String(a.id)));
  res.json({ spins: rows.slice(0, 500) });
}));

// v4: convert any remaining gift card challenges (admin)
app.post('/api/admin/convert-giftcards', requireAdmin, wrap(async (req, res) => {
  res.json({ ok: true, changed: await convertGiftCards() });
}));
app.get('/api/admin/confessions', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT * FROM confessions ORDER BY id DESC LIMIT 500');
  res.json({ confessions: r.rows });
}));
app.delete('/api/admin/confessions/:id', requireAdmin, wrap(async (req, res) => {
  await db.query('DELETE FROM confessions WHERE id=$1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

// Test mode
app.post('/api/admin/test-player', requireAdmin, wrap(async (req, res) => {
  let h = normHandle((req.body || {}).handle || 'dox_test');
  if (!h) return res.status(400).json({ error: 'Invalid handle' });
  if (!h.startsWith('test')) h = ('test_' + h).slice(0, 15);
  const p = await getPlayer(h);
  if (p && !p.is_test) return res.status(400).json({ error: '@' + h + ' is a real player. Use another test handle.' });
  if (!p) await db.query('INSERT INTO players(handle, is_test) VALUES ($1, TRUE)', [h]);
  const token = crypto.randomBytes(24).toString('hex');
  await db.query('INSERT INTO player_sessions(token_hash, handle) VALUES ($1,$2)', [sha256hex(token), h]);
  res.json({ ok: true, handle: '@' + h, url: '/?test=' + token, profile: await profile(h), force: await getSetting('test_force_' + h, '') });
}));
app.get('/api/test-login', wrap(async (req, res) => {
  const t = String(req.query.t || '');
  const r = await db.query('SELECT s.handle FROM player_sessions s JOIN players p ON p.handle=s.handle WHERE s.token_hash=$1 AND p.is_test AND s.expires_at > now()', [sha256hex(t)]);
  if (!r.rows.length) return res.redirect('/?error=test');
  res.cookie('dox_sid', t, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: 7 * 86400e3, path: '/' });
  res.redirect('/');
}));
app.post('/api/admin/test-player/:handle/block', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  const p = h && await getPlayer(h);
  if (!p || !p.is_test) return res.status(404).json({ error: 'Test player not found' });
  if ((req.body || {}).blocked) await setSetting('test_block_' + h, '1');
  else await db.query('DELETE FROM settings WHERE key=$1', ['test_block_' + h]);
  res.json({ ok: true, status: await spinStatus(h) });
}));
app.post('/api/admin/test-player/:handle/force', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  const p = h && await getPlayer(h);
  if (!p || !p.is_test) return res.status(404).json({ error: 'Test player not found' });
  const id = (req.body || {}).challenge_id;
  if (!id) await db.query('DELETE FROM settings WHERE key=$1', ['test_force_' + h]);
  else await setSetting('test_force_' + h, parseInt(id, 10));
  res.json({ ok: true });
}));
app.post('/api/admin/test-players/delete', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT handle FROM players WHERE is_test');
  for (const row of r.rows) await deletePlayer(row.handle);
  res.json({ ok: true, deleted: r.rows.length });
}));

app.post('/api/admin/telegram-test', requireAdmin, wrap(async (req, res) => {
  if (!TG_TOKEN || !TG_CHAT) return res.status(400).json({ error: 'Telegram is not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID missing on Render).' });
  const r = await fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: TG_CHAT, text: 'Dox wheel: test notification. Telegram is connected.' }),
  });
  if (!r.ok) return res.status(502).json({ error: 'Telegram refused the message (HTTP ' + r.status + '). Check the token and chat id.' });
  res.json({ ok: true });
}));

function csvCell(v) {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@]/.test(s) && !/^@\w+$/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
app.get('/api/admin/players.csv', requireAdmin, wrap(async (req, res) => {
  const r = await db.query(PLAYER_SQL + ' ORDER BY last_seen DESC');
  const cols = ['handle', 'telegram', 'spins_count', 'completed_count', 'is_test', 'created_at', 'last_seen', 'challenges_landed'];
  const lines = [cols.join(',')].concat(r.rows.map(row => cols.map(c => csvCell(c === 'handle' ? '@' + row[c] : row[c])).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="dox-wheel-players.csv"');
  res.send(lines.join('\n'));
}));

// TEMP v6 migration export (removed right after the Neon migration)
app.get('/api/admin/db-export-v6', requireAdmin, wrap(async (req, res) => {
  const out = { exported_at: new Date().toISOString() };
  out.tables = (await db.query("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY 1")).rows.map(r => r.name);
  out.columns = (await db.query("SELECT table_name, column_name, ordinal_position, data_type, udt_name, is_nullable, column_default, is_identity, identity_generation FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name, ordinal_position")).rows;
  out.constraints = (await db.query("SELECT conrelid::regclass::text AS tbl, conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY 1,2")).rows;
  out.indexes = (await db.query("SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1,2")).rows;
  out.sequences = (await db.query("SELECT sequencename, data_type, start_value, min_value, max_value, increment_by, cycle, last_value FROM pg_sequences WHERE schemaname='public'")).rows;
  out.seq_owned = (await db.query("SELECT s.relname AS seq, t.relname AS tbl, a.attname AS col FROM pg_class s JOIN pg_depend d ON d.objid=s.oid AND d.deptype IN ('a','i') JOIN pg_class t ON t.oid=d.refobjid JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=d.refobjsubid WHERE s.relkind='S' AND s.relnamespace='public'::regnamespace")).rows;
  out.views = (await db.query("SELECT viewname FROM pg_views WHERE schemaname='public'")).rows;
  out.extensions = (await db.query("SELECT extname, extversion FROM pg_extension")).rows;
  out.rows = {}; out.counts = {};
  for (const t of out.tables) {
    const q = '"' + t.replace(/"/g, '""') + '"';
    out.rows[t] = (await db.query('SELECT row_to_json(x)::text AS j FROM ' + q + ' x')).rows.map(r => r.j);
    out.counts[t] = Number((await db.query('SELECT count(*) AS n FROM ' + q)).rows[0].n);
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(out);
}));

// TEMP v6: record current DATABASE_URL for fallback note (removed right after)
app.get('/api/admin/dburl-v6', requireAdmin, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ url: DATABASE_URL }); });

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

async function start() {
  await initDb();
  await migrate();
  app.listen(PORT, '0.0.0.0', () => console.log('Dox wheel listening on ' + PORT + (TG_TOKEN && TG_CHAT ? ' (telegram on)' : '') + (X_OAUTH_ENABLED ? ' (x oauth on)' : '')));
}
start().catch(e => { console.error(e); process.exit(1); });
