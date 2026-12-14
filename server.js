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
  "CREATE TABLE IF NOT EXISTS share_cards (share_id TEXT PRIMARY KEY, png BYTEA NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
];

const SEED = [
  ['Lines', 'Type the line 30 times. One mistake and you start again.', 'lines', 'I am a paypig and I exist to serve @Doxxss0', 30, null, null, null, 10],
  ['Small tribute', 'Send a $10 tribute to @Doxxss0.', 'tribute', null, null, '$10', null, null, 10],
  ['Follow', 'Follow @Doxxss0 and turn on notifications.', 'x_action', null, null, null, 'follow', null, 10],
  ['Public loss', 'Post on X: "I just lost on @Doxxss0\'s wheel" and tag @Doxxss0.', 'x_action', null, null, null, 'post', "I just lost on @Doxxss0's wheel", 10],
  ['Thank you Sir', 'DM @Doxxss0 what you landed on and thank him.', 'x_action', null, null, null, 'dm', null, 10],
  ['Age tribute', 'Send as many dollars as your age.', 'tribute', null, null, 'As many dollars as your age', null, null, 5],
  ['Owned bio', 'Put "Owned by @Doxxss0" in your X bio for 24 hours.', 'x_action', null, null, null, 'bio', null, 5],
  ['Gift card', 'Buy a $20 Amazon gift card and DM the code to @Doxxss0.', 'giftcard', null, null, '$20', null, null, 5],
  ['Tribute', 'Send a $25 tribute to @Doxxss0.', 'tribute', null, null, '$25', null, null, 5],
  ['Hard lines', 'Type the line 100 times. One mistake and you start again.', 'lines', 'My wallet belongs to my Master', 100, null, null, null, 2],
  ['Big gift card', 'Buy a $50 Amazon gift card and DM the code to @Doxxss0.', 'giftcard', null, null, '$50', null, null, 2],
  ['Double spin', 'Spin again and do both challenges.', 'double_spin', null, null, null, null, null, 2],
];

// [wheel, title, short_label, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight]
const SEED_V2 = [
  ['soft', 'Confession', 'Confess', 'Write a confession to Dox. Only Dox will read it.', 'confession', null, null, null, null, null, 2],
  ['hard', 'Hard lines', 'Lines x75', 'Type the line 75 times. One mistake and you start again.', 'lines', 'I am a wallet, not a person', 75, null, null, null, 10],
  ['hard', 'Tribute', 'Tribute $40', 'Send a $40 tribute to @Doxxss0.', 'tribute', null, null, '$40', null, null, 10],
  ['hard', 'Paypig post', 'Post', 'Post on X: "I am a paypig for @Doxxss0" and tag him.', 'x_action', null, null, null, 'post', 'I am a paypig for @Doxxss0', 5],
  ['hard', 'Gift card', '$35 card', 'Buy a $35 Amazon gift card and DM the code to @Doxxss0.', 'giftcard', null, null, '$35', null, null, 5],
  ['hard', 'Wallet tribute', 'Wallet 10%', 'Tribute 10% of what is in your wallet right now. DM @Doxxss0 the proof.', 'tribute', null, null, '10% of your wallet', null, null, 5],
  ['hard', 'Thank Master', 'DM', 'DM @Doxxss0 and thank him for letting you spin the Hard wheel.', 'x_action', null, null, null, 'dm', null, 5],
  ['hard', 'Owned name', 'Name', 'Add "Dox\'s paypig" to your X display name for 24 hours.', 'x_action', null, null, null, 'bio', null, 5],
  ['hard', 'Double spin', 'Double', 'Spin again and do both challenges.', 'double_spin', null, null, null, null, null, 2],
  ['hard', 'Confession', 'Confess', 'Write a confession to Dox. Only Dox will read it.', 'confession', null, null, null, null, null, 2],
  ['ruin', 'Ruin lines', 'Lines x150', 'Type the line 150 times. One mistake and you start again.', 'lines', 'I am nothing without my Master Dox', 150, null, null, null, 10],
  ['ruin', 'Ruin tribute', '$100', 'Send a $100 tribute to @Doxxss0.', 'tribute', null, null, '$100', null, null, 5],
  ['ruin', 'Big gift card', '$100 card', 'Buy a $100 Amazon gift card and DM the code to @Doxxss0.', 'giftcard', null, null, '$100', null, null, 5],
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
  'Big gift card': '$50 card', 'Double spin': 'Double',
};

const DEFAULT_SETTINGS = {
  payment_links: '', spins_per_day: '1',
  coins_daily: '10', coins_streak_bonus: '2', coins_streak_cap: '10', coins_spin: '5', coins_mission: '10', coins_referral: '25',
  cost_extra_spin: '20', cost_dm: '15', cost_confession: '20',
  rank_costs: '30,60,120,250',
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
        'INSERT INTO challenges(title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [...s, ++i]);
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
  // referral codes for existing players
  const noRef = await db.query('SELECT handle FROM players WHERE ref_code IS NULL');
  for (const r of noRef.rows) await db.query('UPDATE players SET ref_code=$2 WHERE handle=$1', [r.handle, await newRefCode()]);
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
const RANKS = ['Pig', 'Paypig', 'Wallet', 'Devoted Wallet', 'Owned'];
const WHEELS = [
  { id: 'soft', name: 'Soft', min_rank: 0 },
  { id: 'hard', name: 'Hard', min_rank: 2 },
  { id: 'ruin', name: 'Ruin', min_rank: 4 },
];
const wheelById = id => WHEELS.find(w => w.id === id);
async function rankCosts() {
  const raw = await getSetting('rank_costs', DEFAULT_SETTINGS.rank_costs);
  const arr = raw.split(',').map(x => parseInt(x.trim(), 10)).filter(n => Number.isInteger(n) && n > 0);
  return arr.length ? arr : [30, 60, 120, 250];
}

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
async function newRefCode() {
  for (;;) {
    const code = crypto.randomBytes(5).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 7) || crypto.randomBytes(4).toString('hex');
    const r = await db.query('SELECT 1 FROM players WHERE ref_code=$1', [code]);
    if (!r.rows.length) return code;
  }
}
const newShareId = () => crypto.randomBytes(8).toString('base64url');
const sha256hex = s => crypto.createHash('sha256').update(s).digest('hex');

// ---------------- Telegram ----------------
function tgNotify(text) {
  if (!TG_TOKEN || !TG_CHAT) return;
  fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: TG_CHAT, text: String(text).slice(0, 4000), disable_web_page_preview: true }),
  }).then(r => { if (!r.ok) console.error('telegram status', r.status); }).catch(e => console.error('telegram error', e.message));
}

// ---------------- Coins ----------------
async function addCoins(handle, delta, reason) {
  if (!delta) return;
  if (delta > 0) {
    await db.query('UPDATE players SET coins = coins + $2, coins_earned = coins_earned + $2 WHERE handle=$1', [handle, delta]);
  } else {
    await db.query('UPDATE players SET coins = GREATEST(0, coins + $2) WHERE handle=$1', [handle, delta]);
  }
  await db.query('INSERT INTO coin_ledger(handle, delta, reason) VALUES ($1,$2,$3)', [handle, delta, reason]);
}
async function spendCoins(handle, cost, reason) {
  const r = await db.query('UPDATE players SET coins = coins - $2 WHERE handle=$1 AND coins >= $2 RETURNING coins', [handle, cost]);
  if (!r.rows.length) return false;
  await db.query('INSERT INTO coin_ledger(handle, delta, reason) VALUES ($1,$2,$3)', [handle, -cost, reason]);
  return true;
}

async function getPlayer(h) {
  const r = await db.query('SELECT * FROM players WHERE handle=$1', [h]);
  return r.rows[0] || null;
}

// Daily check-in: streak + daily coins. Returns info about what was awarded (or null).
async function dailyCheckin(h) {
  const p = await getPlayer(h);
  if (!p) return null;
  const today = new Date().toISOString().slice(0, 10);
  const last = p.last_checkin ? (p.last_checkin instanceof Date ? p.last_checkin.toISOString().slice(0, 10) : String(p.last_checkin).slice(0, 10)) : null;
  if (last === today) return null;
  const yesterday = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
  const streak = last === yesterday ? p.streak + 1 : 1;
  await db.query('UPDATE players SET streak=$2, best_streak=GREATEST(best_streak, $2), last_checkin=$3::date WHERE handle=$1', [h, streak, today]);
  const base = await getInt('coins_daily');
  const bonus = Math.min(await getInt('coins_streak_cap'), Math.max(0, streak - 1) * (await getInt('coins_streak_bonus')));
  await addCoins(h, base + bonus, 'daily check-in (streak ' + streak + ')');
  return { streak, coins: base + bonus };
}

// ---------------- Sessions ----------------
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function isSecure(req) { return req.secure || req.headers['x-forwarded-proto'] === 'https'; }
async function createPlayerSession(res, req, handle) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.query('INSERT INTO player_sessions(token_hash, handle) VALUES ($1,$2)', [sha256hex(token), handle]);
  res.cookie('dox_sid', token, { httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: 180 * 86400e3, path: '/' });
}
async function sessionHandle(req) {
  const t = parseCookies(req).dox_sid;
  if (!t) return null;
  const r = await db.query('SELECT handle FROM player_sessions WHERE token_hash=$1 AND expires_at > now()', [sha256hex(t)]);
  return r.rows.length ? r.rows[0].handle : null;
}
// Resolve the acting player: session cookie wins; legacy clients may send the handle.
async function actingHandle(req) {
  const s = await sessionHandle(req);
  if (s) return s;
  const b = req.body || {};
  return normHandle(b.handle || req.query.handle);
}

// ---------------- Status ----------------
async function spinStatus(h) {
  const p = await getPlayer(h);
  const perDay = Math.max(1, await getInt('spins_per_day'));
  const r = await db.query(
    "SELECT created_at FROM spins WHERE handle=$1 AND paid_with = 'free' AND created_at > now() - interval '24 hours' ORDER BY created_at ASC", [h]);
  const used = r.rows.length;
  let nextAt = null;
  let left = Math.max(0, perDay - used);
  if (used >= perDay) nextAt = new Date(new Date(r.rows[used - perDay].created_at).getTime() + 24 * 3600e3).toISOString();
  if (p && p.is_test) { left = 999; nextAt = null; }
  const last = await db.query('SELECT id, challenge_type, bonus_used, wheel FROM spins WHERE handle=$1 ORDER BY id DESC LIMIT 1', [h]);
  const bonusAvailable = last.rows.length > 0 && last.rows[0].challenge_type === 'double_spin' && !last.rows[0].bonus_used;
  return { spins_left: left, next_spin_at: nextAt, bonus_available: bonusAvailable, bonus_spin_id: bonusAvailable ? last.rows[0].id : null, bonus_wheel: bonusAvailable ? last.rows[0].wheel : null };
}

async function profile(h) {
  const p = await getPlayer(h);
  if (!p) return null;
  const costs = await rankCosts();
  const rank = Math.min(p.rank, RANKS.length - 1);
  const stats = await db.query('SELECT count(*)::int AS spins, count(*) FILTER (WHERE completed)::int AS done FROM spins WHERE handle=$1', [h]);
  const refs = await db.query('SELECT count(*)::int AS n FROM players WHERE referred_by=$1', [h]);
  return {
    handle: '@' + h,
    telegram: p.telegram,
    coins: p.coins,
    coins_earned: p.coins_earned,
    rank, rank_name: RANKS[rank],
    next_rank_name: rank < RANKS.length - 1 ? RANKS[rank + 1] : null,
    next_rank_cost: rank < costs.length ? costs[rank] : (rank < RANKS.length - 1 ? costs[costs.length - 1] : null),
    streak: p.streak, best_streak: p.best_streak,
    ref_code: p.ref_code, referrals: refs.rows[0].n,
    is_test: p.is_test, x_verified: p.x_verified, dm_unlocked: p.dm_unlocked,
    missions_done: stats.rows[0].done, spins_total: stats.rows[0].spins,
    wheels: WHEELS.map(w => ({ ...w, unlocked: p.is_test || rank >= w.min_rank, unlock_rank_name: RANKS[w.min_rank] })),
  };
}

async function prices() {
  return {
    extra_spin: await getInt('cost_extra_spin'), dm: await getInt('cost_dm'), confession: await getInt('cost_confession'),
    daily: await getInt('coins_daily'), spin: await getInt('coins_spin'), mission: await getInt('coins_mission'), referral: await getInt('coins_referral'),
  };
}

const PUBLIC_FIELDS = 'id, title, short_label, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, wheel';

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
function cardSvg({ handle, title, rankName, wheelName, headline }) {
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
    '<text x="600" y="540" text-anchor="middle" font-family="Inter" font-weight="600" font-size="30" fill="#F4F5F7">@' + escXml(handle) + '<tspan fill="#6B7080">   ·   </tspan><tspan fill="#e8455f">' + escXml(rankName) + '</tspan><tspan fill="#6B7080">   ·   </tspan>' + escXml(wheelName) + ' wheel</text>' +
    '<text x="600" y="580" text-anchor="middle" font-family="Inter" font-weight="500" font-size="22" letter-spacing="3" fill="#9499A6">SPIN THE WHEEL  ·  @DOXXSS0</text>' +
    '</svg>';
}
function renderPng(svg) {
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 }, font: { fontDirs: [FONT_DIR], loadSystemFonts: false, defaultFontFamily: 'Inter' } });
  return r.render().asPng();
}
async function cardData(shareId) {
  const r = await db.query(
    'SELECT s.share_id, s.handle, s.challenge_title, s.wheel, s.challenge_type, p.rank FROM spins s LEFT JOIN players p ON p.handle = s.handle WHERE s.share_id=$1', [shareId]);
  if (!r.rows.length) return null;
  const s = r.rows[0];
  const rank = Math.min(s.rank || 0, RANKS.length - 1);
  const w = wheelById(s.wheel) || WHEELS[0];
  const headline = s.challenge_type === 'confession' ? 'I confessed on Dox\'s wheel' : 'I just got owned on Dox\'s wheel';
  return { handle: s.handle, title: s.challenge_title, rankName: RANKS[rank], wheelName: w.name, headline };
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
app.get('/healthz', (req, res) => res.send('ok'));

app.get('/api/config', wrap(async (req, res) => {
  res.json({ x_oauth: X_OAUTH_ENABLED, prices: await prices(), ranks: RANKS, wheels: WHEELS, rank_costs: await rankCosts() });
}));

async function wheelsPayload() {
  const r = await db.query('SELECT ' + PUBLIC_FIELDS + ' FROM challenges WHERE active AND weight > 0 ORDER BY sort_order, id');
  const out = {};
  for (const w of WHEELS) out[w.id] = r.rows.filter(c => (c.wheel || 'soft') === w.id);
  return out;
}

app.get('/api/challenges', wrap(async (req, res) => {
  const wheels = await wheelsPayload();
  res.json({ wheels, challenges: wheels.soft, payment_links: await getSetting('payment_links', '') });
}));

async function registerPlayer({ handle, telegram, ref }) {
  const existing = await getPlayer(handle);
  if (existing) {
    await db.query('UPDATE players SET last_seen=now(), telegram=COALESCE($2, telegram) WHERE handle=$1', [handle, telegram]);
    return { player: await getPlayer(handle), isNew: false, referred: false };
  }
  let referredBy = null;
  if (ref) {
    const r = await db.query('SELECT handle, is_test FROM players WHERE ref_code=$1', [String(ref).slice(0, 20)]);
    if (r.rows.length && r.rows[0].handle !== handle) referredBy = r.rows[0].handle;
  }
  await db.query('INSERT INTO players(handle, telegram, ref_code, referred_by) VALUES ($1,$2,$3,$4) ON CONFLICT (handle) DO NOTHING', [handle, telegram, await newRefCode(), referredBy]);
  if (referredBy) {
    const reward = await getInt('coins_referral');
    await addCoins(referredBy, reward, 'referral: @' + handle);
    tgNotify('Referral: @' + referredBy + ' brought @' + handle + ' (+' + reward + ' coins)');
  }
  tgNotify('New player: @' + handle + (telegram ? ' (Telegram ' + telegram + ')' : '') + (referredBy ? ' via @' + referredBy : ''));
  return { player: await getPlayer(handle), isNew: true, referred: !!referredBy };
}

app.post('/api/enter', wrap(async (req, res) => {
  const { handle, telegram, adult, ref } = req.body || {};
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
  await registerPlayer({ handle: raw, telegram: tg, ref });
  await createPlayerSession(res, req, raw);
  const daily = await dailyCheckin(raw);
  res.json({ profile: await profile(raw), daily, status: await spinStatus(raw), prices: await prices(), payment_links: await getSetting('payment_links', '') });
}));

// Current session (page reload)
app.get('/api/me', wrap(async (req, res) => {
  const h = await sessionHandle(req);
  // 200 with signed_in:false (not 401) so a first visit / logged-out load does not log a console error
  if (!h || !(await getPlayer(h))) return res.json({ signed_in: false });
  await db.query('UPDATE players SET last_seen=now() WHERE handle=$1', [h]);
  const daily = await dailyCheckin(h);
  res.json({ profile: await profile(h), daily, status: await spinStatus(h), prices: await prices(), payment_links: await getSetting('payment_links', '') });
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
  const { bonus, paid } = req.body || {};
  const wheelId = String((req.body || {}).wheel || 'soft');
  const h = await actingHandle(req);
  if (!h) return res.status(401).json({ error: 'Please enter again.' });
  const p = await getPlayer(h);
  if (!p) return res.status(403).json({ error: 'Please enter through the front door first.' });
  const wheel = wheelById(wheelId);
  if (!wheel) return res.status(400).json({ error: 'Unknown wheel' });
  if (!p.is_test && p.rank < wheel.min_rank) return res.status(403).json({ error: 'The ' + wheel.name + ' wheel unlocks at rank ' + RANKS[wheel.min_rank] + '.' });
  await db.query('UPDATE players SET last_seen=now() WHERE handle=$1', [h]);

  const st = await spinStatus(h);
  let paidWith = 'free', isBonus = false, bonusFrom = null;
  if (bonus === true && st.bonus_available) { isBonus = true; bonusFrom = st.bonus_spin_id; paidWith = 'bonus'; }
  else if (p.is_test) { paidWith = 'test'; }
  else if (st.spins_left > 0) { paidWith = 'free'; }
  else if (paid === true) {
    const cost = await getInt('cost_extra_spin');
    if (!(await spendCoins(h, cost, 'extra spin'))) return res.status(402).json({ error: 'Not enough coins for an extra spin (' + cost + ' needed).', coins: (await getPlayer(h)).coins });
    paidWith = 'coins';
  } else {
    return res.status(429).json({ error: 'No free spins left.', next_spin_at: st.next_spin_at, extra_spin_cost: await getInt('cost_extra_spin') });
  }

  const ch = await db.query('SELECT ' + PUBLIC_FIELDS + ' FROM challenges WHERE active AND weight > 0 AND wheel=$1 ORDER BY sort_order, id', [wheel.id]);
  if (!ch.rows.length) return res.status(503).json({ error: 'This wheel is empty.' });
  let pool = ch.rows;
  if (isBonus) { const nb = pool.filter(c => c.type !== 'double_spin'); if (nb.length) pool = nb; }
  let picked = weightedPick(pool);
  if (p.is_test) {
    const force = await getSetting('test_force_' + h, '');
    if (force) { const f = ch.rows.find(c => String(c.id) === force) || (await db.query('SELECT ' + PUBLIC_FIELDS + ' FROM challenges WHERE id=$1', [parseInt(force, 10)])).rows[0]; if (f) picked = f; }
  }
  let idx = ch.rows.findIndex(c => c.id === picked.id);
  if (idx < 0) idx = 0;
  const shareId = newShareId();
  const ins = await db.query(
    'INSERT INTO spins(handle, telegram, challenge_id, challenge_title, challenge_type, is_bonus, wheel, paid_with, share_id, is_test) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
    [h, p.telegram, picked.id, picked.title, picked.type, isBonus, wheel.id, paidWith, shareId, p.is_test]);
  if (isBonus) await db.query('UPDATE spins SET bonus_used=TRUE WHERE id=$1', [bonusFrom]);
  const reward = await getInt('coins_spin');
  if (!p.is_test) await addCoins(h, reward, 'spin');
  if (!p.is_test) tgNotify('Spin: @' + h + ' on ' + wheel.name + ' wheel -> ' + picked.title + (paidWith !== 'free' ? ' (' + paidWith + ')' : ''));
  const after = await spinStatus(h);
  res.json({
    spin_id: ins.rows[0].id, index: idx, challenge: picked, is_bonus: isBonus, paid_with: paidWith, wheel: wheel.id,
    share_id: shareId, coins_earned_spin: p.is_test ? 0 : reward,
    ...after, profile: await profile(h),
  });
}));

async function loadSpin(id, handle) {
  if (!Number.isInteger(id)) return null;
  const r = await db.query('SELECT s.*, c.line_text, c.repeat_count FROM spins s LEFT JOIN challenges c ON c.id=s.challenge_id WHERE s.id=$1', [id]);
  if (!r.rows.length || r.rows[0].handle !== handle) return null;
  return r.rows[0];
}

async function onCompleted(spin) {
  const p = await getPlayer(spin.handle);
  if (!p || p.is_test) return 0;
  const reward = await getInt('coins_mission');
  await addCoins(spin.handle, reward, 'mission completed: ' + spin.challenge_title);
  tgNotify('Mission completed: @' + spin.handle + ' -> ' + spin.challenge_title + ' (+' + reward + ' coins)');
  return reward;
}

app.post('/api/spin/:id/line', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const spin = h && await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  if (spin.challenge_type !== 'lines') return res.status(400).json({ error: 'Not a lines challenge' });
  const targetN = spin.repeat_count || 1;
  if (spin.completed) return res.json({ ok: true, lines_done: targetN, repeat_count: targetN, completed: true, profile: await profile(h) });
  const text = String((req.body || {}).text ?? '').trim().toLowerCase();
  const target = String(spin.line_text ?? '').trim().toLowerCase();
  if (text !== target) {
    await db.query('UPDATE spins SET lines_done=0 WHERE id=$1', [spin.id]);
    return res.json({ ok: false, lines_done: 0, repeat_count: targetN, completed: false });
  }
  // Atomic increment so two lines submitted at the same moment cannot overwrite each other
  const upd = await db.query('UPDATE spins SET lines_done = lines_done + 1 WHERE id=$1 RETURNING lines_done', [spin.id]);
  const done = upd.rows[0].lines_done;
  const complete = done >= targetN;
  let reward = 0;
  if (complete) {
    const fin = await db.query('UPDATE spins SET completed=TRUE, completed_at=now() WHERE id=$1 AND completed=FALSE RETURNING id', [spin.id]);
    reward = fin.rows.length ? await onCompleted(spin) : 0;
  }
  res.json({ ok: true, lines_done: done, repeat_count: targetN, completed: complete, coins_awarded: reward, profile: await profile(h) });
}));

app.post('/api/spin/:id/complete', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const spin = h && await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  if (spin.challenge_type === 'lines' && !spin.completed) return res.status(400).json({ error: 'Finish your lines first.' });
  let reward = 0;
  if (!spin.completed) {
    await db.query('UPDATE spins SET completed=TRUE, completed_at=now() WHERE id=$1', [spin.id]);
    reward = await onCompleted(spin);
  }
  res.json({ ok: true, coins_awarded: reward, profile: await profile(h) });
}));

// Confession: from a confession spin, or bought with coins
app.post('/api/confession', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const p = h && await getPlayer(h);
  if (!p) return res.status(401).json({ error: 'Please enter again.' });
  const text = String((req.body || {}).text ?? '').trim().slice(0, 2000);
  if (text.length < 3) return res.status(400).json({ error: 'Write your confession first.' });
  let spin = null;
  if ((req.body || {}).spin_id) {
    spin = await loadSpin(parseInt(req.body.spin_id, 10), h);
    if (!spin || spin.challenge_type !== 'confession') return res.status(400).json({ error: 'This spin is not a confession.' });
  } else {
    const cost = await getInt('cost_confession');
    if (!p.is_test && !(await spendCoins(h, cost, 'confess to Dox'))) return res.status(402).json({ error: 'Not enough coins (' + cost + ' needed).' });
  }
  await db.query('INSERT INTO confessions(handle, spin_id, text, is_test) VALUES ($1,$2,$3,$4)', [h, spin ? spin.id : null, text, p.is_test]);
  let reward = 0;
  if (spin && !spin.completed) {
    await db.query('UPDATE spins SET completed=TRUE, completed_at=now() WHERE id=$1', [spin.id]);
    reward = await onCompleted(spin);
  }
  if (!p.is_test) tgNotify('Confession from @' + h + ':\n' + text.slice(0, 1500));
  res.json({ ok: true, coins_awarded: reward, profile: await profile(h) });
}));

// Unlock "message Dox" (beg) with coins
app.post('/api/unlock-dm', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const p = h && await getPlayer(h);
  if (!p) return res.status(401).json({ error: 'Please enter again.' });
  if (!p.dm_unlocked) {
    const cost = await getInt('cost_dm');
    if (!p.is_test && !(await spendCoins(h, cost, 'unlock message Dox'))) return res.status(402).json({ error: 'Not enough coins (' + cost + ' needed).' });
    await db.query('UPDATE players SET dm_unlocked=TRUE WHERE handle=$1', [h]);
  }
  res.json({ ok: true, dm_url: 'https://x.com/Doxxss0', profile: await profile(h) });
}));

// Rank up by spending coins
app.post('/api/rank-up', wrap(async (req, res) => {
  const h = await actingHandle(req);
  const p = h && await getPlayer(h);
  if (!p) return res.status(401).json({ error: 'Please enter again.' });
  if (p.rank >= RANKS.length - 1) return res.status(400).json({ error: 'You already hold the highest rank.' });
  const costs = await rankCosts();
  const cost = costs[p.rank] ?? costs[costs.length - 1];
  if (!p.is_test && !(await spendCoins(h, cost, 'rank up to ' + RANKS[p.rank + 1]))) return res.status(402).json({ error: 'Not enough coins (' + cost + ' needed).' });
  await db.query('UPDATE players SET rank = rank + 1 WHERE handle=$1', [h]);
  if (!p.is_test) tgNotify('Rank up: @' + h + ' is now ' + RANKS[p.rank + 1]);
  res.json({ ok: true, profile: await profile(h) });
}));

// Leaderboard
app.get('/api/leaderboard', wrap(async (req, res) => {
  const r = await db.query(
    "SELECT p.handle, p.rank, p.coins_earned, p.streak, (SELECT count(*) FROM spins s WHERE s.handle=p.handle AND s.completed)::int AS missions FROM players p WHERE NOT p.is_test ORDER BY p.rank DESC, p.coins_earned DESC, missions DESC, p.created_at ASC LIMIT 50");
  res.json({ leaders: r.rows.map((x, i) => ({ position: i + 1, handle: '@' + x.handle, rank: x.rank, rank_name: RANKS[Math.min(x.rank, RANKS.length - 1)], coins_earned: x.coins_earned, streak: x.streak, missions: x.missions })) });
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
    '<meta property="og:description" content="@' + escXml(d.handle) + ' · ' + escXml(d.rankName) + ' · Spin Dox\'s wheel">' +
    '<meta property="og:image" content="' + base + '/card/' + id + '.png">' +
    '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:image" content="' + base + '/card/' + id + '.png">' +
    '<meta name="twitter:site" content="@Doxxss0">';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html.replace('<!--OG-->', meta));
}));

app.get('/leaderboard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ---------------- X OAuth 2.0 (PKCE), enabled only when env vars are set ----------------
app.get('/auth/x', wrap(async (req, res) => {
  if (!X_OAUTH_ENABLED) return res.redirect('/');
  if (req.query.adult !== '1') return res.redirect('/?error=adult');
  const state = crypto.randomBytes(16).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  await db.query('DELETE FROM oauth_states WHERE created_at < now() - interval \'1 hour\'');
  await db.query('INSERT INTO oauth_states(state, verifier, ref, adult) VALUES ($1,$2,$3,TRUE)', [state, verifier, req.query.ref ? String(req.query.ref).slice(0, 20) : null]);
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
  const { code, state } = req.query;
  if (!code || !state) return res.redirect('/?error=x_denied');
  const st = await db.query('SELECT * FROM oauth_states WHERE state=$1', [String(state)]);
  if (!st.rows.length) return res.redirect('/?error=x_state');
  await db.query('DELETE FROM oauth_states WHERE state=$1', [String(state)]);
  const redirect = baseUrl(req) + '/auth/x/callback';
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(code), redirect_uri: redirect, code_verifier: st.rows[0].verifier, client_id: X_CLIENT_ID });
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (X_CLIENT_SECRET) headers.Authorization = 'Basic ' + Buffer.from(X_CLIENT_ID + ':' + X_CLIENT_SECRET).toString('base64');
  const tr = await fetch('https://api.x.com/2/oauth2/token', { method: 'POST', headers, body });
  if (!tr.ok) { console.error('x token error', tr.status, await tr.text()); return res.redirect('/?error=x_token'); }
  const tok = await tr.json();
  const ur = await fetch('https://api.x.com/2/users/me', { headers: { Authorization: 'Bearer ' + tok.access_token } });
  if (!ur.ok) { console.error('x me error', ur.status); return res.redirect('/?error=x_user'); }
  const me = (await ur.json()).data;
  const h = normHandle(me && me.username);
  if (!h) return res.redirect('/?error=x_user');
  await registerPlayer({ handle: h, telegram: null, ref: st.rows[0].ref });
  await db.query('UPDATE players SET x_user_id=$2, x_verified=TRUE WHERE handle=$1', [h, String(me.id)]);
  await createPlayerSession(res, req, h);
  res.redirect('/?welcome=1');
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
  if (!ADMIN_PASSWORD) return res.status(500).json({ error: 'Admin password not configured' });
  const a = crypto.createHash('sha256').update(pw).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!pw || !crypto.timingSafeEqual(a, b)) {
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

const TYPES = ['lines', 'tribute', 'giftcard', 'x_action', 'double_spin', 'confession'];
const KINDS = ['follow', 'post', 'bio', 'dm'];
function cleanChallenge(b) {
  const c = {
    title: String(b.title ?? '').trim().slice(0, 120),
    short_label: b.short_label ? String(b.short_label).trim().slice(0, 16) : null,
    description: String(b.description ?? '').trim().slice(0, 2000),
    type: b.type,
    wheel: WHEELS.some(w => w.id === b.wheel) ? b.wheel : 'soft',
    line_text: b.line_text ? String(b.line_text).trim().slice(0, 500) : null,
    repeat_count: b.repeat_count != null && b.repeat_count !== '' ? parseInt(b.repeat_count, 10) : null,
    amount_text: b.amount_text ? String(b.amount_text).trim().slice(0, 200) : null,
    x_action_kind: b.x_action_kind || null,
    x_text: b.x_text ? String(b.x_text).trim().slice(0, 280) : null,
    weight: b.weight != null && b.weight !== '' ? parseInt(b.weight, 10) : 5,
    active: b.active === undefined ? true : !!b.active,
    sort_order: b.sort_order != null && b.sort_order !== '' ? parseInt(b.sort_order, 10) : 0,
  };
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
  const r = await db.query("SELECT * FROM challenges ORDER BY CASE wheel WHEN 'soft' THEN 0 WHEN 'hard' THEN 1 ELSE 2 END, sort_order, id");
  res.json({ challenges: r.rows });
}));
app.post('/api/admin/challenges', requireAdmin, wrap(async (req, res) => {
  const { c, error } = cleanChallenge(req.body || {});
  if (error) return res.status(400).json({ error });
  const r = await db.query(
    'INSERT INTO challenges(title, short_label, description, type, wheel, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, active, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',
    [c.title, c.short_label, c.description, c.type, c.wheel, c.line_text, c.repeat_count, c.amount_text, c.x_action_kind, c.x_text, c.weight, c.active, c.sort_order]);
  res.json({ challenge: r.rows[0] });
}));
app.put('/api/admin/challenges/:id', requireAdmin, wrap(async (req, res) => {
  const { c, error } = cleanChallenge(req.body || {});
  if (error) return res.status(400).json({ error });
  const r = await db.query(
    'UPDATE challenges SET title=$2, short_label=$3, description=$4, type=$5, wheel=$6, line_text=$7, repeat_count=$8, amount_text=$9, x_action_kind=$10, x_text=$11, weight=$12, active=$13, sort_order=$14, updated_at=now() WHERE id=$1 RETURNING *',
    [parseInt(req.params.id, 10), c.title, c.short_label, c.description, c.type, c.wheel, c.line_text, c.repeat_count, c.amount_text, c.x_action_kind, c.x_text, c.weight, c.active, c.sort_order]);
  if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
  res.json({ challenge: r.rows[0] });
}));
app.delete('/api/admin/challenges/:id', requireAdmin, wrap(async (req, res) => {
  await db.query('DELETE FROM challenges WHERE id=$1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

const SETTING_INTS = ['spins_per_day', 'coins_daily', 'coins_streak_bonus', 'coins_streak_cap', 'coins_spin', 'coins_mission', 'coins_referral', 'cost_extra_spin', 'cost_dm', 'cost_confession'];
async function allSettings() {
  const out = { payment_links: await getSetting('payment_links', ''), rank_costs: await getSetting('rank_costs', DEFAULT_SETTINGS.rank_costs) };
  for (const k of SETTING_INTS) out[k] = await getInt(k);
  return out;
}
app.get('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  res.json({ ...(await allSettings()), telegram_configured: !!(TG_TOKEN && TG_CHAT), x_oauth_enabled: X_OAUTH_ENABLED });
}));
app.put('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.payment_links !== undefined) await setSetting('payment_links', String(b.payment_links).slice(0, 4000));
  for (const k of SETTING_INTS) {
    if (b[k] === undefined || b[k] === '') continue;
    const n = parseInt(b[k], 10);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return res.status(400).json({ error: k + ' must be a whole number >= 0' });
    if (k === 'spins_per_day' && n < 1) return res.status(400).json({ error: 'Spins per day must be at least 1' });
    await setSetting(k, n);
  }
  if (b.rank_costs !== undefined) {
    const arr = String(b.rank_costs).split(',').map(x => parseInt(x.trim(), 10));
    if (arr.length !== RANKS.length - 1 || arr.some(n => !Number.isInteger(n) || n < 1)) return res.status(400).json({ error: 'Rank costs must be 4 numbers separated by commas' });
    await setSetting('rank_costs', arr.join(','));
  }
  res.json({ ...(await allSettings()), telegram_configured: !!(TG_TOKEN && TG_CHAT), x_oauth_enabled: X_OAUTH_ENABLED });
}));

const PLAYER_SQL = "SELECT p.handle, p.telegram, p.created_at, GREATEST(p.last_seen, COALESCE(max(s.created_at), p.last_seen)) AS last_seen, count(s.id)::int AS spins_count, count(s.id) FILTER (WHERE s.completed)::int AS completed_count, COALESCE(string_agg(s.challenge_title, ' | ' ORDER BY s.created_at), '') AS challenges_landed, p.coins, p.coins_earned, p.rank, p.streak, p.referred_by, p.ref_code, p.is_test, p.x_verified, (SELECT count(*) FROM players r WHERE r.referred_by = p.handle)::int AS referrals, (SELECT count(*) FROM confessions cf WHERE cf.handle = p.handle)::int AS confessions FROM players p LEFT JOIN spins s ON s.handle = p.handle GROUP BY p.handle";

app.get('/api/admin/players', requireAdmin, wrap(async (req, res) => {
  const r = await db.query(PLAYER_SQL);
  res.json({ players: r.rows.map(p => ({ ...p, rank_name: RANKS[Math.min(p.rank, RANKS.length - 1)] })) });
}));

async function deletePlayer(h) {
  await db.query('DELETE FROM share_cards WHERE share_id IN (SELECT share_id FROM spins WHERE handle=$1)', [h]);
  const a = await db.query('DELETE FROM spins WHERE handle=$1', [h]);
  await db.query('DELETE FROM confessions WHERE handle=$1', [h]);
  await db.query('DELETE FROM coin_ledger WHERE handle=$1', [h]);
  await db.query('DELETE FROM player_sessions WHERE handle=$1', [h]);
  await db.query('UPDATE players SET referred_by=NULL WHERE referred_by=$1', [h]);
  await db.query('DELETE FROM settings WHERE key=$1', ['test_force_' + h]);
  const b = await db.query('DELETE FROM players WHERE handle=$1', [h]);
  return { spins_deleted: a.rowCount, players_deleted: b.rowCount };
}
app.delete('/api/admin/players/:handle', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  if (!h) return res.status(400).json({ error: 'Invalid handle' });
  res.json({ ok: true, ...(await deletePlayer(h)) });
}));
app.post('/api/admin/players/:handle/coins', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  const p = h && await getPlayer(h);
  if (!p) return res.status(404).json({ error: 'Player not found' });
  const b = req.body || {};
  if (b.set !== undefined && b.set !== '') {
    const n = parseInt(b.set, 10);
    if (!Number.isInteger(n) || n < 0) return res.status(400).json({ error: 'Invalid balance' });
    await addCoins(h, n - p.coins, 'admin set balance');
  } else {
    const d = parseInt(b.delta, 10);
    if (!Number.isInteger(d) || d === 0) return res.status(400).json({ error: 'Invalid amount' });
    await addCoins(h, d, 'admin adjustment');
  }
  res.json({ ok: true, player: await profile(h) });
}));
app.post('/api/admin/players/:handle/rank', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  const n = parseInt((req.body || {}).rank, 10);
  if (!h || !(await getPlayer(h))) return res.status(404).json({ error: 'Player not found' });
  if (!Number.isInteger(n) || n < 0 || n >= RANKS.length) return res.status(400).json({ error: 'Invalid rank' });
  await db.query('UPDATE players SET rank=$2 WHERE handle=$1', [h, n]);
  res.json({ ok: true });
}));

app.get('/api/admin/spins', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT id, handle, telegram, challenge_title, challenge_type, wheel, paid_with, is_bonus, completed, is_test, share_id, created_at FROM spins ORDER BY id DESC LIMIT 500');
  res.json({ spins: r.rows });
}));
app.get('/api/admin/confessions', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT * FROM confessions ORDER BY id DESC LIMIT 500');
  res.json({ confessions: r.rows });
}));
app.delete('/api/admin/confessions/:id', requireAdmin, wrap(async (req, res) => {
  await db.query('DELETE FROM confessions WHERE id=$1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));
app.get('/api/admin/referrals', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT handle, referred_by, created_at, is_test FROM players WHERE referred_by IS NOT NULL ORDER BY created_at DESC');
  res.json({ referrals: r.rows });
}));
app.get('/api/admin/ledger/:handle', requireAdmin, wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  const r = await db.query('SELECT delta, reason, created_at FROM coin_ledger WHERE handle=$1 ORDER BY id DESC LIMIT 200', [h]);
  res.json({ ledger: r.rows });
}));

// Test mode
app.post('/api/admin/test-player', requireAdmin, wrap(async (req, res) => {
  let h = normHandle((req.body || {}).handle || 'dox_test');
  if (!h) return res.status(400).json({ error: 'Invalid handle' });
  if (!h.startsWith('test')) h = ('test_' + h).slice(0, 15);
  const p = await getPlayer(h);
  if (p && !p.is_test) return res.status(400).json({ error: '@' + h + ' is a real player. Use another test handle.' });
  if (!p) await db.query('INSERT INTO players(handle, is_test, ref_code, coins) VALUES ($1, TRUE, $2, 1000)', [h, await newRefCode()]);
  const rank = parseInt((req.body || {}).rank, 10);
  if (Number.isInteger(rank) && rank >= 0 && rank < RANKS.length) await db.query('UPDATE players SET rank=$2 WHERE handle=$1', [h, rank]);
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
  const cols = ['handle', 'telegram', 'spins_count', 'completed_count', 'coins', 'coins_earned', 'rank_name', 'streak', 'referred_by', 'referrals', 'is_test', 'created_at', 'last_seen', 'challenges_landed'];
  const lines = [cols.join(',')].concat(r.rows.map(row => cols.map(c => csvCell(c === 'handle' ? '@' + row[c] : row[c])).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="dox-wheel-players.csv"');
  res.send(lines.join('\n'));
}));

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

async function start() {
  await initDb();
  await migrate();
  app.listen(PORT, '0.0.0.0', () => console.log('Dox wheel listening on ' + PORT + (TG_TOKEN && TG_CHAT ? ' (telegram on)' : '') + (X_OAUTH_ENABLED ? ' (x oauth on)' : '')));
}
start().catch(e => { console.error(e); process.exit(1); });
