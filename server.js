const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATABASE_URL = process.env.DATABASE_URL || '';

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

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS challenges (id SERIAL PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', type TEXT NOT NULL CHECK (type IN ('lines','tribute','giftcard','x_action','double_spin')), line_text TEXT, repeat_count INTEGER, amount_text TEXT, x_action_kind TEXT, x_text TEXT, weight INTEGER NOT NULL DEFAULT 5 CHECK (weight >= 0), active BOOLEAN NOT NULL DEFAULT TRUE, sort_order INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS players (handle TEXT PRIMARY KEY, telegram TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE TABLE IF NOT EXISTS spins (id SERIAL PRIMARY KEY, handle TEXT NOT NULL, telegram TEXT, challenge_id INTEGER REFERENCES challenges(id) ON DELETE SET NULL, challenge_title TEXT NOT NULL, challenge_type TEXT NOT NULL, is_bonus BOOLEAN NOT NULL DEFAULT FALSE, bonus_used BOOLEAN NOT NULL DEFAULT FALSE, lines_done INTEGER NOT NULL DEFAULT 0, completed BOOLEAN NOT NULL DEFAULT FALSE, completed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE INDEX IF NOT EXISTS spins_handle_idx ON spins(handle, created_at)",
  "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL)"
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

async function migrate() {
  for (const stmt of SCHEMA) await db.query(stmt);
  await db.query("INSERT INTO settings(key, value) VALUES ('payment_links',''), ('spins_per_day','1') ON CONFLICT (key) DO NOTHING");
  const c = await db.query('SELECT count(*)::int AS n FROM challenges');
  if (c.rows[0].n === 0) {
    let i = 0;
    for (const s of SEED) {
      await db.query(
        'INSERT INTO challenges(title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [...s, ++i]);
    }
  }
}

async function getSetting(key, def) {
  const r = await db.query('SELECT value FROM settings WHERE key=$1', [key]);
  return r.rows.length ? r.rows[0].value : def;
}

function normHandle(h) {
  if (typeof h !== 'string') return null;
  let s = h.trim();
  const m = s.match(/(?:x|twitter)\.com\/@?([A-Za-z0-9_]{1,15})/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, '').toLowerCase();
  return /^[a-z0-9_]{1,15}$/.test(s) ? s : null;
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

const PUBLIC_FIELDS = 'id, title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
app.use(express.static(path.join(__dirname, 'public')));

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => {
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

app.get('/healthz', (req, res) => res.send('ok'));

app.get('/api/challenges', wrap(async (req, res) => {
  const r = await db.query('SELECT ' + PUBLIC_FIELDS + ' FROM challenges WHERE active AND weight > 0 ORDER BY sort_order, id');
  res.json({ challenges: r.rows, payment_links: await getSetting('payment_links', '') });
}));

app.post('/api/enter', wrap(async (req, res) => {
  const { handle, telegram, adult } = req.body || {};
  if (adult !== true) return res.status(400).json({ error: 'You must confirm you are 18 or older.' });
  const h = normHandle(handle);
  if (!h) return res.status(400).json({ error: 'Enter a valid X handle (1-15 letters, numbers or _).' });
  let tg = null;
  if (telegram && String(telegram).trim()) {
    tg = normTelegram(telegram);
    if (!tg) return res.status(400).json({ error: 'Invalid Telegram handle.' });
  }
  await db.query(
    'INSERT INTO players(handle, telegram) VALUES ($1, $2) ON CONFLICT (handle) DO UPDATE SET last_seen = now(), telegram = COALESCE(EXCLUDED.telegram, players.telegram)', [h, tg]);
  const status = await spinStatus(h);
  res.json({ handle: '@' + h, telegram: tg, ...status });
}));

async function spinStatus(h) {
  const perDay = Math.max(1, parseInt(await getSetting('spins_per_day', '1'), 10) || 1);
  const r = await db.query(
    "SELECT created_at FROM spins WHERE handle=$1 AND NOT is_bonus AND created_at > now() - interval '24 hours' ORDER BY created_at ASC", [h]);
  const used = r.rows.length;
  let nextAt = null;
  if (used >= perDay) nextAt = new Date(new Date(r.rows[used - perDay].created_at).getTime() + 24 * 3600e3).toISOString();
  const last = await db.query('SELECT id, challenge_type, bonus_used FROM spins WHERE handle=$1 ORDER BY id DESC LIMIT 1', [h]);
  const bonusAvailable = last.rows.length > 0 && last.rows[0].challenge_type === 'double_spin' && !last.rows[0].bonus_used;
  return { spins_left: Math.max(0, perDay - used), next_spin_at: nextAt, bonus_available: bonusAvailable, bonus_spin_id: bonusAvailable ? last.rows[0].id : null };
}

function weightedPick(list) {
  const total = list.reduce((a, c) => a + c.weight, 0);
  let x = crypto.randomInt(0, 1e9) / 1e9 * total;
  for (const c of list) { x -= c.weight; if (x < 0) return c; }
  return list[list.length - 1];
}

app.get('/api/status/:handle', wrap(async (req, res) => {
  const h = normHandle(req.params.handle);
  if (!h) return res.status(400).json({ error: 'Invalid handle' });
  res.json(await spinStatus(h));
}));

app.post('/api/spin', wrap(async (req, res) => {
  const { handle, telegram, bonus } = req.body || {};
  const h = normHandle(handle);
  if (!h) return res.status(400).json({ error: 'Enter a valid X handle.' });
  const p = await db.query('SELECT * FROM players WHERE handle=$1', [h]);
  if (!p.rows.length) return res.status(403).json({ error: 'Please enter through the front door first.' });
  const tg = normTelegram(telegram) || p.rows[0].telegram || null;
  await db.query('UPDATE players SET last_seen=now(), telegram=COALESCE($2, telegram) WHERE handle=$1', [h, tg]);

  const st = await spinStatus(h);
  let isBonus = false, bonusFrom = null;
  if (bonus === true && st.bonus_available) { isBonus = true; bonusFrom = st.bonus_spin_id; }
  else if (st.spins_left <= 0) {
    return res.status(429).json({ error: 'No spins left. Come back later.', next_spin_at: st.next_spin_at });
  }
  const ch = await db.query('SELECT ' + PUBLIC_FIELDS + ' FROM challenges WHERE active AND weight > 0 ORDER BY sort_order, id');
  if (!ch.rows.length) return res.status(503).json({ error: 'The wheel is empty.' });
  let pool = ch.rows;
  if (isBonus) { const nb = pool.filter(c => c.type !== 'double_spin'); if (nb.length) pool = nb; }
  const picked = weightedPick(pool);
  const idx = ch.rows.findIndex(c => c.id === picked.id);
  const ins = await db.query(
    'INSERT INTO spins(handle, telegram, challenge_id, challenge_title, challenge_type, is_bonus) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [h, tg, picked.id, picked.title, picked.type, isBonus]);
  if (isBonus) await db.query('UPDATE spins SET bonus_used=TRUE WHERE id=$1', [bonusFrom]);
  const after = await spinStatus(h);
  res.json({ spin_id: ins.rows[0].id, index: idx, challenge: picked, is_bonus: isBonus, ...after });
}));

async function loadSpin(id, handle) {
  if (!Number.isInteger(id)) return null;
  const r = await db.query('SELECT s.*, c.line_text, c.repeat_count FROM spins s LEFT JOIN challenges c ON c.id=s.challenge_id WHERE s.id=$1', [id]);
  if (!r.rows.length || r.rows[0].handle !== handle) return null;
  return r.rows[0];
}

app.post('/api/spin/:id/line', wrap(async (req, res) => {
  const h = normHandle((req.body || {}).handle);
  const spin = h && await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  if (spin.challenge_type !== 'lines') return res.status(400).json({ error: 'Not a lines challenge' });
  const targetN = spin.repeat_count || 1;
  if (spin.completed) return res.json({ ok: true, lines_done: targetN, repeat_count: targetN, completed: true });
  const text = String((req.body || {}).text ?? '').trim().toLowerCase();
  const target = String(spin.line_text ?? '').trim().toLowerCase();
  if (text !== target) {
    await db.query('UPDATE spins SET lines_done=0 WHERE id=$1', [spin.id]);
    return res.json({ ok: false, lines_done: 0, repeat_count: targetN, completed: false });
  }
  const done = spin.lines_done + 1;
  const complete = done >= targetN;
  await db.query('UPDATE spins SET lines_done=$2, completed=$3, completed_at=CASE WHEN $3 THEN now() ELSE NULL END WHERE id=$1', [spin.id, done, complete]);
  res.json({ ok: true, lines_done: done, repeat_count: targetN, completed: complete });
}));

app.post('/api/spin/:id/complete', wrap(async (req, res) => {
  const h = normHandle((req.body || {}).handle);
  const spin = h && await loadSpin(parseInt(req.params.id, 10), h);
  if (!spin) return res.status(404).json({ error: 'Spin not found' });
  if (spin.challenge_type === 'lines' && !spin.completed) return res.status(400).json({ error: 'Finish your lines first.' });
  await db.query('UPDATE spins SET completed=TRUE, completed_at=now() WHERE id=$1', [spin.id]);
  res.json({ ok: true });
}));

// ---------- Admin ----------
const sha = s => crypto.createHash('sha256').update(s).digest();
const loginFails = new Map();

async function requireAdmin(req, res, next) {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    const th = crypto.createHash('sha256').update(token).digest('hex');
    const r = await db.query('SELECT 1 FROM admin_sessions WHERE token_hash=$1 AND expires_at > now()', [th]);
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
  if (!pw || !crypto.timingSafeEqual(sha(pw), sha(ADMIN_PASSWORD))) {
    f.n += 1;
    if (f.n >= 5) { f.until = Date.now() + 15 * 60e3; f.n = 0; }
    loginFails.set(ip, f);
    return res.status(401).json({ error: 'Wrong password' });
  }
  loginFails.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  const th = crypto.createHash('sha256').update(token).digest('hex');
  await db.query('DELETE FROM admin_sessions WHERE expires_at < now()');
  await db.query("INSERT INTO admin_sessions(token_hash, expires_at) VALUES ($1, now() + interval '7 days')", [th]);
  res.json({ token });
}));

app.post('/api/admin/logout', requireAdmin, wrap(async (req, res) => {
  const th = crypto.createHash('sha256').update(req.headers.authorization.slice(7)).digest('hex');
  await db.query('DELETE FROM admin_sessions WHERE token_hash=$1', [th]);
  res.json({ ok: true });
}));

app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

const TYPES = ['lines', 'tribute', 'giftcard', 'x_action', 'double_spin'];
const KINDS = ['follow', 'post', 'bio', 'dm'];
function cleanChallenge(b) {
  const c = {
    title: String(b.title ?? '').trim().slice(0, 120),
    description: String(b.description ?? '').trim().slice(0, 2000),
    type: b.type,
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
  const r = await db.query('SELECT * FROM challenges ORDER BY sort_order, id');
  res.json({ challenges: r.rows });
}));
app.post('/api/admin/challenges', requireAdmin, wrap(async (req, res) => {
  const { c, error } = cleanChallenge(req.body || {});
  if (error) return res.status(400).json({ error });
  const r = await db.query(
    'INSERT INTO challenges(title, description, type, line_text, repeat_count, amount_text, x_action_kind, x_text, weight, active, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *',
    [c.title, c.description, c.type, c.line_text, c.repeat_count, c.amount_text, c.x_action_kind, c.x_text, c.weight, c.active, c.sort_order]);
  res.json({ challenge: r.rows[0] });
}));
app.put('/api/admin/challenges/:id', requireAdmin, wrap(async (req, res) => {
  const { c, error } = cleanChallenge(req.body || {});
  if (error) return res.status(400).json({ error });
  const r = await db.query(
    'UPDATE challenges SET title=$2, description=$3, type=$4, line_text=$5, repeat_count=$6, amount_text=$7, x_action_kind=$8, x_text=$9, weight=$10, active=$11, sort_order=$12, updated_at=now() WHERE id=$1 RETURNING *',
    [parseInt(req.params.id, 10), c.title, c.description, c.type, c.line_text, c.repeat_count, c.amount_text, c.x_action_kind, c.x_text, c.weight, c.active, c.sort_order]);
  if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
  res.json({ challenge: r.rows[0] });
}));
app.delete('/api/admin/challenges/:id', requireAdmin, wrap(async (req, res) => {
  await db.query('DELETE FROM challenges WHERE id=$1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

app.get('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  res.json({ payment_links: await getSetting('payment_links', ''), spins_per_day: parseInt(await getSetting('spins_per_day', '1'), 10) });
}));
app.put('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.payment_links !== undefined) {
    await db.query("INSERT INTO settings(key, value) VALUES ('payment_links', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [String(b.payment_links).slice(0, 4000)]);
  }
  if (b.spins_per_day !== undefined) {
    const n = parseInt(b.spins_per_day, 10);
    if (!Number.isInteger(n) || n < 1 || n > 100) return res.status(400).json({ error: 'Spins per day must be between 1 and 100' });
    await db.query("INSERT INTO settings(key, value) VALUES ('spins_per_day', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [String(n)]);
  }
  res.json({ payment_links: await getSetting('payment_links', ''), spins_per_day: parseInt(await getSetting('spins_per_day', '1'), 10) });
}));

const PLAYER_SQL = "SELECT p.handle, p.telegram, p.created_at, GREATEST(p.last_seen, COALESCE(max(s.created_at), p.last_seen)) AS last_seen, count(s.id)::int AS spins_count, count(s.id) FILTER (WHERE s.completed)::int AS completed_count, COALESCE(string_agg(s.challenge_title, ' | ' ORDER BY s.created_at), '') AS challenges_landed FROM players p LEFT JOIN spins s ON s.handle = p.handle GROUP BY p.handle";

app.get('/api/admin/players', requireAdmin, wrap(async (req, res) => {
  const r = await db.query(PLAYER_SQL);
  res.json({ players: r.rows });
}));
app.get('/api/admin/spins', requireAdmin, wrap(async (req, res) => {
  const r = await db.query('SELECT id, handle, telegram, challenge_title, challenge_type, is_bonus, completed, created_at FROM spins ORDER BY id DESC LIMIT 500');
  res.json({ spins: r.rows });
}));

function csvCell(v) {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@]/.test(s) && !/^@\w+$/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
app.get('/api/admin/players.csv', requireAdmin, wrap(async (req, res) => {
  const r = await db.query(PLAYER_SQL + ' ORDER BY last_seen DESC');
  const cols = ['handle', 'telegram', 'spins_count', 'completed_count', 'created_at', 'last_seen', 'challenges_landed'];
  const lines = [cols.join(',')].concat(r.rows.map(row => cols.map(c => csvCell(c === 'handle' ? '@' + row[c] : row[c])).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="doxxss0-wheel-players.csv"');
  res.send(lines.join('\n'));
}));

// Maintenance: delete specific test players and their spins (admin only)
app.post('/api/admin/cleanup-players', requireAdmin, wrap(async (req, res) => {
  const handles = ((req.body || {}).handles || []).map(normHandle).filter(Boolean);
  if (!handles.length) return res.status(400).json({ error: 'handles required' });
  const a = await db.query('DELETE FROM spins WHERE handle = ANY($1)', [handles]);
  const b = await db.query('DELETE FROM players WHERE handle = ANY($1)', [handles]);
  res.json({ spins_deleted: a.rowCount ?? a.affectedRows ?? null, players_deleted: b.rowCount ?? b.affectedRows ?? null });
}));

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

async function start() {
  await initDb();
  await migrate();
  app.listen(PORT, '0.0.0.0', () => console.log('Doxxss0 wheel listening on ' + PORT));
}
start().catch(e => { console.error(e); process.exit(1); });
