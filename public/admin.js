(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let token = '';
  try { token = sessionStorage.getItem('dx_admin') || ''; } catch (e) {}
  let challenges = [], players = [], sortKey = 'last_seen', sortDir = -1, testHandle = null;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = d => d ? new Date(d).toLocaleString() : '';
  const RANKS = ['Pig', 'Paypig', 'Wallet', 'Devoted Wallet', 'Owned'];
  const INTS = ['spins_per_day', 'coins_daily', 'coins_streak_bonus', 'coins_streak_cap', 'coins_spin', 'coins_mission', 'coins_referral', 'cost_extra_spin', 'cost_dm', 'cost_confession'];

  async function api(url, opts = {}) {
    const res = await fetch(url, Object.assign({}, opts, { headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } }));
    if (res.status === 401 && url !== '/api/admin/login') { logout(false); throw new Error('Session expired. Log in again.'); }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error((data && data.error) || 'Error');
    return data;
  }
  function showDash() { $('login').classList.add('hidden'); $('dash').classList.remove('hidden'); }
  function logout(callApi) {
    if (callApi && token) fetch('/api/admin/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
    token = ''; try { sessionStorage.removeItem('dx_admin'); } catch (e) {}
    $('dash').classList.add('hidden'); $('login').classList.remove('hidden');
  }
  $('logout').onclick = () => logout(true);

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('loginErr').textContent = '';
    try {
      const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('pw').value }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Login failed');
      token = d.token; try { sessionStorage.setItem('dx_admin', token); } catch (e) {}
      $('pw').value = '';
      showDash(); await loadAll();
    } catch (err) { $('loginErr').textContent = err.message; $('loginErr').classList.add('show'); }
  });

  document.querySelectorAll('.tabs button[data-tab]').forEach(b => b.onclick = () => {
    document.querySelectorAll('[id^=tab-]').forEach(t => t.classList.add('hidden'));
    document.querySelectorAll('.tabs button[data-tab]').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    $('tab-' + b.dataset.tab).classList.remove('hidden');
    const reload = { challenges: loadChallenges, players: loadPlayers, spins: loadSpins, confessions: loadConfessions, referrals: loadReferrals, settings: loadSettings }[b.dataset.tab];
    if (reload) reload().catch(() => {});
  });
  document.querySelector('.tabs button[data-tab=challenges]').classList.add('on');

  async function loadAll() {
    await loadChallenges();
    await Promise.all([loadPlayers(), loadSpins(), loadConfessions(), loadReferrals(), loadSettings()]);
  }

  // ---- challenges ----
  async function loadChallenges() {
    challenges = (await api('/api/admin/challenges')).challenges;
    const tb = $('chTable').querySelector('tbody');
    tb.innerHTML = challenges.map(c => {
      let det = '';
      if (c.type === 'lines') det = '"' + esc(c.line_text) + '" × ' + c.repeat_count;
      else if (c.type === 'tribute' || c.type === 'giftcard') det = esc(c.amount_text);
      else if (c.type === 'x_action') det = esc(c.x_action_kind) + (c.x_text ? ': ' + esc(c.x_text) : '');
      return '<tr><td><span class="pill">' + esc(c.wheel) + '</span></td><td>' + c.sort_order + '</td><td><strong>' + esc(c.title) + '</strong> <span class="muted">(' + esc(c.short_label || '') + ')</span><br><span class="muted small">' + esc(c.description) + '</span></td><td>' + c.type + '</td><td>' + det + '</td><td>' + c.weight + '</td>' +
        '<td><span class="pill ' + (c.active ? 'on' : 'off') + '">' + (c.active ? 'active' : 'off') + '</span></td>' +
        '<td class="row-actions"><button class="btn ghost" data-edit="' + c.id + '">Edit</button><button class="btn ghost" data-toggle="' + c.id + '">' + (c.active ? 'Disable' : 'Enable') + '</button><button class="btn ghost" data-del="' + c.id + '">Delete</button></td></tr>';
    }).join('');
    tb.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openForm(challenges.find(c => c.id == b.dataset.edit)));
    tb.querySelectorAll('[data-toggle]').forEach(b => b.onclick = async () => {
      const c = challenges.find(c => c.id == b.dataset.toggle);
      try { await api('/api/admin/challenges/' + c.id, { method: 'PUT', body: JSON.stringify(Object.assign({}, c, { active: !c.active })) }); await loadChallenges(); } catch (e) { alert(e.message); }
    });
    tb.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this challenge? Past spins keep its title.')) return;
      try { await api('/api/admin/challenges/' + b.dataset.del, { method: 'DELETE' }); await loadChallenges(); } catch (e) { alert(e.message); }
    });
    fillForceSelect();
  }

  function updateFields() {
    const t = $('c_type').value;
    document.querySelectorAll('.f-lines').forEach(e => e.classList.toggle('hidden', t !== 'lines'));
    $('c_amount').parentElement.classList.toggle('hidden', !(t === 'tribute' || t === 'giftcard'));
    document.querySelectorAll('.f-x').forEach(e => e.classList.toggle('hidden', t !== 'x_action'));
  }
  $('c_type').onchange = updateFields;

  function openForm(c) {
    $('chForm').classList.remove('hidden');
    $('chErr').textContent = '';
    $('chFormTitle').textContent = c ? 'Edit challenge' : 'New challenge';
    $('c_id').value = c ? c.id : '';
    $('c_title').value = c ? c.title : '';
    $('c_short').value = c && c.short_label ? c.short_label : '';
    $('c_wheel').value = c ? c.wheel : 'soft';
    $('c_type').value = c ? c.type : 'tribute';
    $('c_desc').value = c ? c.description : '';
    $('c_line').value = c && c.line_text ? c.line_text : '';
    $('c_repeat').value = c && c.repeat_count ? c.repeat_count : '';
    $('c_amount').value = c && c.amount_text ? c.amount_text : '';
    $('c_kind').value = c && c.x_action_kind ? c.x_action_kind : 'dm';
    $('c_xtext').value = c && c.x_text ? c.x_text : '';
    $('c_weight').value = c ? c.weight : 5;
    $('c_order').value = c ? c.sort_order : (challenges.length + 1);
    $('c_active').checked = c ? c.active : true;
    updateFields();
    $('chForm').scrollIntoView({ behavior: 'smooth' });
  }
  $('newCh').onclick = () => openForm(null);
  $('chCancel').onclick = () => $('chForm').classList.add('hidden');
  $('chForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = {
      title: $('c_title').value, short_label: $('c_short').value, wheel: $('c_wheel').value, type: $('c_type').value, description: $('c_desc').value,
      line_text: $('c_line').value, repeat_count: $('c_repeat').value, amount_text: $('c_amount').value,
      x_action_kind: $('c_kind').value, x_text: $('c_xtext').value, weight: $('c_weight').value,
      sort_order: $('c_order').value, active: $('c_active').checked,
    };
    const id = $('c_id').value;
    try {
      await api(id ? '/api/admin/challenges/' + id : '/api/admin/challenges', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
      $('chForm').classList.add('hidden');
      await loadChallenges();
    } catch (err) { $('chErr').textContent = err.message; $('chErr').classList.add('show'); }
  });

  // ---- players ----
  async function loadPlayers() { players = (await api('/api/admin/players')).players; renderPlayers(); }
  function renderPlayers() {
    const list = [...players].sort((a, b) => {
      let x = a[sortKey], y = b[sortKey];
      if (sortKey === 'last_seen') { x = new Date(x).getTime(); y = new Date(y).getTime(); }
      if (x == null) x = ''; if (y == null) y = '';
      return (x > y ? 1 : x < y ? -1 : 0) * sortDir;
    });
    const tb = $('plTable').querySelector('tbody');
    tb.innerHTML = list.map(p =>
      '<tr><td><a href="https://x.com/' + esc(p.handle) + '" target="_blank" rel="noopener">@' + esc(p.handle) + '</a>' + (p.is_test ? ' <span class="pill test">test</span>' : '') + (p.x_verified ? ' <span class="pill on">X verified</span>' : '') + '</td>' +
      '<td>' + esc(p.telegram) + '</td><td>' + esc(p.rank_name) + '</td><td>' + p.coins + '</td><td>' + p.coins_earned + '</td><td>' + p.streak + '</td><td>' + p.spins_count + '</td><td>' + p.completed_count + '</td>' +
      '<td>' + (p.referred_by ? '@' + esc(p.referred_by) : '') + '</td><td>' + p.referrals + '</td><td>' + fmt(p.last_seen) + '</td><td>' + esc(p.challenges_landed) + '</td>' +
      '<td class="row-actions"><button class="btn ghost" data-coins="' + esc(p.handle) + '">Coins</button><button class="btn ghost" data-rank="' + esc(p.handle) + '">Rank</button><button class="btn ghost" data-delplayer="' + esc(p.handle) + '">Delete</button></td></tr>').join('')
      || '<tr><td colspan="13" class="muted">No players yet.</td></tr>';
    tb.querySelectorAll('[data-delplayer]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete @' + b.dataset.delplayer + ' and all their spins?')) return;
      try { await api('/api/admin/players/' + encodeURIComponent(b.dataset.delplayer), { method: 'DELETE' }); await loadPlayers(); await loadSpins(); } catch (e) { alert(e.message); }
    });
    tb.querySelectorAll('[data-coins]').forEach(b => b.onclick = async () => {
      const v = prompt('Adjust coins for @' + b.dataset.coins + '.\nEnter +10 or -10 to adjust, or =50 to set the balance to 50.');
      if (v == null || !v.trim()) return;
      const s = v.trim();
      const body = s.startsWith('=') ? { set: parseInt(s.slice(1), 10) } : { delta: parseInt(s, 10) };
      try { await api('/api/admin/players/' + encodeURIComponent(b.dataset.coins) + '/coins', { method: 'POST', body: JSON.stringify(body) }); await loadPlayers(); } catch (e) { alert(e.message); }
    });
    tb.querySelectorAll('[data-rank]').forEach(b => b.onclick = async () => {
      const v = prompt('Set rank for @' + b.dataset.rank + ':\n' + RANKS.map((r, i) => i + ' = ' + r).join('\n'));
      if (v == null || v.trim() === '') return;
      try { await api('/api/admin/players/' + encodeURIComponent(b.dataset.rank) + '/rank', { method: 'POST', body: JSON.stringify({ rank: parseInt(v, 10) }) }); await loadPlayers(); } catch (e) { alert(e.message); }
    });
  }
  document.querySelectorAll('#plTable th[data-k]').forEach(th => th.onclick = () => {
    const k = th.dataset.k;
    if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = ['spins_count', 'completed_count', 'last_seen', 'coins', 'coins_earned', 'rank'].includes(k) ? -1 : 1; }
    renderPlayers();
  });
  $('csvBtn').onclick = async () => {
    try {
      const csv = await api('/api/admin/players.csv');
      const blob = new Blob([csv], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'dox-wheel-players.csv'; a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { alert(e.message); }
  };

  // ---- spins ----
  async function loadSpins() {
    const spins = (await api('/api/admin/spins')).spins;
    $('spTable').querySelector('tbody').innerHTML = spins.map(s =>
      '<tr><td>' + s.id + '</td><td>' + fmt(s.created_at) + '</td><td>@' + esc(s.handle) + (s.is_test ? ' <span class="pill test">test</span>' : '') + '</td><td>' + esc(s.wheel) + '</td><td>' + esc(s.challenge_title) + '</td><td>' + esc(s.paid_with) + '</td><td>' + (s.completed ? '✓' : '') + '</td><td>' + (s.share_id ? '<a href="/c/' + esc(s.share_id) + '" target="_blank">card</a>' : '') + '</td></tr>').join('')
      || '<tr><td colspan="8" class="muted">No spins yet.</td></tr>';
  }

  // ---- confessions ----
  async function loadConfessions() {
    const list = (await api('/api/admin/confessions')).confessions;
    $('confList').innerHTML = list.map(c =>
      '<div class="item" style="align-items:flex-start"><div class="grow"><div class="h">@' + esc(c.handle) + (c.is_test ? ' <span class="pill test">test</span>' : '') + ' <span class="muted small">' + fmt(c.created_at) + '</span></div><div style="white-space:pre-wrap;margin-top:4px">' + esc(c.text) + '</div></div><button class="btn ghost sm" style="width:auto;padding:0 12px" data-delconf="' + c.id + '">Delete</button></div>').join('')
      || '<p class="muted">No confessions yet.</p>';
    $('confList').querySelectorAll('[data-delconf]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this confession?')) return;
      try { await api('/api/admin/confessions/' + b.dataset.delconf, { method: 'DELETE' }); await loadConfessions(); } catch (e) { alert(e.message); }
    });
  }

  // ---- referrals ----
  async function loadReferrals() {
    const list = (await api('/api/admin/referrals')).referrals;
    $('refTable').querySelector('tbody').innerHTML = list.map(r =>
      '<tr><td>@' + esc(r.handle) + (r.is_test ? ' <span class="pill test">test</span>' : '') + '</td><td>@' + esc(r.referred_by) + '</td><td>' + fmt(r.created_at) + '</td></tr>').join('')
      || '<tr><td colspan="3" class="muted">No referrals yet.</td></tr>';
  }

  // ---- test mode ----
  function fillForceSelect() {
    $('t_force').innerHTML = '<option value="">Random (no forcing)</option>' + challenges.map(c => '<option value="' + c.id + '">' + esc(c.wheel) + ' · ' + esc(c.title) + ' (' + c.type + ')</option>').join('');
  }
  $('t_create').onclick = async () => {
    try {
      const d = await api('/api/admin/test-player', { method: 'POST', body: JSON.stringify({ handle: $('t_handle').value, rank: $('t_rank').value }) });
      testHandle = d.handle.replace(/^@/, '');
      $('t_result').classList.remove('hidden');
      $('t_name').textContent = d.handle + ' · ' + d.profile.rank_name;
      $('t_link').href = d.url;
      fillForceSelect();
      $('t_force').value = d.force || '';
      await loadPlayers();
    } catch (e) { alert(e.message); }
  };
  $('t_forceBtn').onclick = async () => {
    if (!testHandle) return;
    try {
      await api('/api/admin/test-player/' + encodeURIComponent(testHandle) + '/force', { method: 'POST', body: JSON.stringify({ challenge_id: $('t_force').value }) });
      $('t_msg').textContent = 'Saved.'; $('t_msg').classList.remove('show');
    } catch (e) { $('t_msg').textContent = e.message; }
  };
  $('t_deleteAll').onclick = async () => {
    if (!confirm('Delete all test players and their spins?')) return;
    try { const d = await api('/api/admin/test-players/delete', { method: 'POST', body: '{}' }); alert(d.deleted + ' test player(s) deleted.'); await loadPlayers(); await loadSpins(); } catch (e) { alert(e.message); }
  };

  // ---- settings ----
  async function loadSettings() {
    const s = await api('/api/admin/settings');
    $('s_pay').value = s.payment_links || '';
    INTS.forEach(k => { $('s_' + k).value = s[k]; });
    $('s_rank_costs').value = s.rank_costs;
    $('i_tg').textContent = s.telegram_configured ? 'Connected' : 'Not configured';
    $('i_x').textContent = s.x_oauth_enabled ? 'Enabled' : 'Disabled (handle entry only)';
  }
  $('setForm').addEventListener('submit', async e => {
    e.preventDefault();
    const body = { payment_links: $('s_pay').value, rank_costs: $('s_rank_costs').value };
    INTS.forEach(k => { body[k] = $('s_' + k).value; });
    try {
      await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(body) });
      $('setMsg').style.color = '#7ED9A6'; $('setMsg').textContent = 'Saved.';
    } catch (err) { $('setMsg').style.color = ''; $('setMsg').textContent = err.message; }
  });
  $('tgTest').onclick = async () => {
    try { await api('/api/admin/telegram-test', { method: 'POST', body: '{}' }); $('tgMsg').style.color = '#7ED9A6'; $('tgMsg').textContent = 'Test notification sent.'; }
    catch (e) { $('tgMsg').style.color = ''; $('tgMsg').textContent = e.message; }
  };

  (async function init() {
    if (!token) return;
    try { await api('/api/admin/me'); showDash(); await loadAll(); } catch (e) {}
  })();
})();
