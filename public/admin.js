(function () {
  const $ = id => document.getElementById(id);
  let token = sessionStorage.getItem('dx_admin') || '';
  let challenges = [], players = [], sortKey = 'last_seen', sortDir = -1;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = d => d ? new Date(d).toLocaleString() : '';

  async function api(url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } });
    if (res.status === 401) { logout(false); throw new Error('Session expired'); }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error((data && data.error) || 'Error');
    return data;
  }

  function showDash() { $('login').classList.add('hidden'); $('dash').classList.remove('hidden'); }
  function logout(callApi) {
    if (callApi && token) fetch('/api/admin/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(() => {});
    token = ''; sessionStorage.removeItem('dx_admin');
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
      token = d.token; sessionStorage.setItem('dx_admin', token); $('pw').value = '';
      showDash(); await loadAll();
    } catch (err) { $('loginErr').textContent = err.message; }
  });

  document.querySelectorAll('.tabs button[data-tab]').forEach(b => b.onclick = () => {
    document.querySelectorAll('[id^=tab-]').forEach(t => t.classList.add('hidden'));
    $('tab-' + b.dataset.tab).classList.remove('hidden');
  });

  async function loadAll() { await Promise.all([loadChallenges(), loadPlayers(), loadSpins(), loadSettings()]); }

  // ---- challenges ----
  async function loadChallenges() {
    challenges = (await api('/api/admin/challenges')).challenges;
    const tb = $('chTable').querySelector('tbody');
    tb.innerHTML = challenges.map(c => {
      let det = '';
      if (c.type === 'lines') det = '"' + esc(c.line_text) + '" × ' + c.repeat_count;
      else if (c.type === 'tribute' || c.type === 'giftcard') det = esc(c.amount_text);
      else if (c.type === 'x_action') det = esc(c.x_action_kind) + (c.x_text ? ': ' + esc(c.x_text) : '');
      return '<tr><td>' + c.sort_order + '</td><td><strong>' + esc(c.title) + '</strong><br><span class="hint">' + esc(c.description) + '</span></td><td>' + c.type + '</td><td>' + det + '</td><td>' + c.weight + '</td>' +
        '<td><span class="pill ' + (c.active ? 'on' : 'off') + '">' + (c.active ? 'active' : 'off') + '</span></td>' +
        '<td class="row-actions"><button class="ghost" data-edit="' + c.id + '">Edit</button><button class="ghost" data-toggle="' + c.id + '">' + (c.active ? 'Disable' : 'Enable') + '</button><button class="red" data-del="' + c.id + '">Delete</button></td></tr>';
    }).join('');
    tb.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openForm(challenges.find(c => c.id == b.dataset.edit)));
    tb.querySelectorAll('[data-toggle]').forEach(b => b.onclick = async () => {
      const c = challenges.find(c => c.id == b.dataset.toggle);
      try { await api('/api/admin/challenges/' + c.id, { method: 'PUT', body: JSON.stringify({ ...c, active: !c.active }) }); await loadChallenges(); } catch (e) { alert(e.message); }
    });
    tb.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this challenge? Past spins keep its title.')) return;
      try { await api('/api/admin/challenges/' + b.dataset.del, { method: 'DELETE' }); await loadChallenges(); } catch (e) { alert(e.message); }
    });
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
      title: $('c_title').value, type: $('c_type').value, description: $('c_desc').value,
      line_text: $('c_line').value, repeat_count: $('c_repeat').value, amount_text: $('c_amount').value,
      x_action_kind: $('c_kind').value, x_text: $('c_xtext').value, weight: $('c_weight').value,
      sort_order: $('c_order').value, active: $('c_active').checked,
    };
    const id = $('c_id').value;
    try {
      await api(id ? '/api/admin/challenges/' + id : '/api/admin/challenges', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
      $('chForm').classList.add('hidden');
      await loadChallenges();
    } catch (err) { $('chErr').textContent = err.message; }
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
      '<tr><td><a href="https://x.com/' + esc(p.handle) + '" target="_blank" rel="noopener" style="color:#f1d27a">@' + esc(p.handle) + '</a></td><td>' + esc(p.telegram) + '</td><td>' + p.spins_count + '</td><td>' + p.completed_count + '</td><td>' + fmt(p.last_seen) + '</td><td>' + esc(p.challenges_landed) + '</td><td class="row-actions"><button class="red" data-delplayer="' + esc(p.handle) + '">Delete</button></td></tr>').join('')
      || '<tr><td colspan="7" class="hint">No players yet.</td></tr>';
    tb.querySelectorAll('[data-delplayer]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete @' + b.dataset.delplayer + ' and all their spins?')) return;
      try { await api('/api/admin/players/' + encodeURIComponent(b.dataset.delplayer), { method: 'DELETE' }); await loadPlayers(); await loadSpins(); } catch (e) { alert(e.message); }
    });
  }
  document.querySelectorAll('#plTable th[data-k]').forEach(th => th.onclick = () => {
    const k = th.dataset.k;
    if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = (k === 'spins_count' || k === 'completed_count' || k === 'last_seen') ? -1 : 1; }
    renderPlayers();
  });
  $('csvBtn').onclick = async () => {
    try {
      const csv = await api('/api/admin/players.csv');
      const blob = new Blob([csv], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'doxxss0-wheel-players.csv'; a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { alert(e.message); }
  };

  // ---- spins ----
  async function loadSpins() {
    const spins = (await api('/api/admin/spins')).spins;
    $('spTable').querySelector('tbody').innerHTML = spins.map(s =>
      '<tr><td>' + s.id + '</td><td>' + fmt(s.created_at) + '</td><td>@' + esc(s.handle) + '</td><td>' + esc(s.telegram) + '</td><td>' + esc(s.challenge_title) + '</td><td>' + (s.is_bonus ? 'yes' : '') + '</td><td>' + (s.completed ? '✓' : '') + '</td></tr>').join('')
      || '<tr><td colspan="7" class="hint">No spins yet.</td></tr>';
  }

  // ---- settings ----
  async function loadSettings() {
    const s = await api('/api/admin/settings');
    $('s_pay').value = s.payment_links || '';
    $('s_spins').value = s.spins_per_day;
  }
  $('setForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ payment_links: $('s_pay').value, spins_per_day: $('s_spins').value }) });
      $('setMsg').style.color = '#8ee08e'; $('setMsg').textContent = 'Saved.';
    } catch (err) { $('setMsg').style.color = ''; $('setMsg').textContent = err.message; }
  });

  (async function init() {
    if (!token) return;
    try { await api('/api/admin/me'); showDash(); await loadAll(); } catch (e) {}
  })();
})();
