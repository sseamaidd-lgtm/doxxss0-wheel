(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const S = {
    profile: null, status: null, prices: null, config: null, paymentLinks: '',
    wheels: { soft: [], hard: [], ruin: [] }, wheel: 'soft', rotation: 0, spinning: false,
    current: null, view: 'wheel', ref: null,
  };
  const WHEEL_COLORS = { soft: ['#1A1C22', '#5A0C18'], hard: ['#1A1C22', '#8E0E22'], ruin: ['#16181D', '#B8102B'] };

  async function api(url, opts = {}) {
    let res;
    try {
      res = await fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, opts || {}));
    } catch (e) { throw new Error('Connection problem. Check your internet and try again.'); }
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error(data.error || ('Something went wrong (HTTP ' + res.status + '). Please try again.'));
      err.status = res.status; err.data = data; throw err;
    }
    return data;
  }
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function setErr(id, msg) {
    const el = $(id); if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('show', !!msg);
  }
  let toastT;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3200);
  }
  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  };

  // ---------- header / profile ----------
  function applyProfile(p) {
    if (!p) return;
    S.profile = p;
    $('hdrRank').textContent = p.rank_name;
    $('hdrCoins').textContent = p.coins;
    renderWheelTabs();
    if (S.view === 'profile') renderProfile();
  }

  function showApp() {
    $('landing').classList.add('hidden');
    $('hdrChips').classList.remove('hidden');
    $('nav').classList.remove('hidden');
    showView(location.pathname === '/leaderboard' ? 'board' : 'wheel');
  }
  function showLanding() {
    $('landing').classList.remove('hidden');
    ['wheel', 'board', 'profile'].forEach(v => $('view-' + v).classList.add('hidden'));
    $('hdrChips').classList.add('hidden');
    $('nav').classList.add('hidden');
  }
  function showView(v) {
    S.view = v;
    ['wheel', 'board', 'profile'].forEach(x => $('view-' + x).classList.toggle('hidden', x !== v));
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'wheel') { drawWheel(); updateSpinButton(); }
    if (v === 'board') loadBoard();
    if (v === 'profile') renderProfile();
  }
  document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.view === 'x') { window.open('https://x.com/Doxxss0', '_blank', 'noopener'); return; }
    showView(b.dataset.view);
  }));

  // ---------- wheels ----------
  function renderWheelTabs() {
    const p = S.profile; if (!p) return;
    $('wheelTabs').innerHTML = p.wheels.map(w => {
      const locked = !w.unlocked;
      return '<button data-wheel="' + w.id + '" class="' + (S.wheel === w.id ? 'on ' : '') + (locked ? 'locked' : '') + '">' +
        (locked ? '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>' : '') +
        esc(w.name) + '</button>';
    }).join('');
    $('wheelTabs').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const w = p.wheels.find(x => x.id === b.dataset.wheel);
      if (!w.unlocked) { toast('The ' + w.name + ' wheel unlocks at rank ' + w.unlock_rank_name + '.'); return; }
      S.wheel = w.id; S.rotation = 0;
      renderWheelTabs(); drawWheel();
    }));
  }

  const canvas = $('wheel');
  const ctx = canvas.getContext('2d');
  function currentChallenges() { return S.wheels[S.wheel] || []; }

  function drawWheel() {
    const list = currentChallenges();
    const n = list.length;
    const W = canvas.width, cx = W / 2, cy = W / 2, R = W / 2 - 22;
    ctx.clearRect(0, 0, W, W);
    // outer ring
    ctx.beginPath(); ctx.arc(cx, cy, R + 16, 0, Math.PI * 2); ctx.fillStyle = '#16181D'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#262932'; ctx.stroke();
    // tick dots on ring
    const ticks = 48;
    for (let i = 0; i < ticks; i++) {
      const a = (i / ticks) * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (R + 9), cy + Math.sin(a) * (R + 9), i % 4 === 0 ? 2.6 : 1.4, 0, Math.PI * 2);
      ctx.fillStyle = i % 4 === 0 ? '#C8102E' : '#343844'; ctx.fill();
    }
    if (!n) {
      ctx.fillStyle = '#9499A6'; ctx.font = '500 26px Inter, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('This wheel is empty', cx, cy);
      return;
    }
    const cols = WHEEL_COLORS[S.wheel] || WHEEL_COLORS.soft;
    const seg = Math.PI * 2 / n;
    for (let i = 0; i < n; i++) {
      const a0 = -Math.PI / 2 + i * seg + S.rotation;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a0 + seg); ctx.closePath();
      let col = cols[i % 2];
      if (i === n - 1 && n % 2 === 1 && n > 1) col = '#262932';
      if (list[i].type === 'confession') col = '#2A0F16';
      ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = 'rgba(13,14,17,.9)'; ctx.lineWidth = 3; ctx.stroke();
      // horizontal label centred in the segment (readable on phones)
      const mid = a0 + seg / 2;
      const rr = R * 0.66;
      ctx.save();
      ctx.translate(cx + Math.cos(mid) * rr, cy + Math.sin(mid) * rr);
      ctx.fillStyle = '#F4F5F7';
      const size = n > 13 ? 19 : n > 10 ? 21 : 23;
      ctx.font = '600 ' + size + 'px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      let label = list[i].short_label || list[i].title;
      const maxW = R * 0.56;
      while (ctx.measureText(label).width > maxW && label.length > 3) label = label.slice(0, -2);
      if (label !== (list[i].short_label || list[i].title)) label = label.trim() + '...';
      ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 4;
      ctx.fillText(label, 0, 0);
      ctx.restore();

    }
    // hub
    ctx.beginPath(); ctx.arc(cx, cy, 50, 0, Math.PI * 2); ctx.fillStyle = '#0D0E11'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#343844'; ctx.stroke();
    ctx.fillStyle = '#F4F5F7'; ctx.font = '400 30px "Instrument Serif", Georgia, serif'; ctx.textAlign = 'center';
    ctx.fillText('DOX', cx + 2, cy + 8);
    ctx.fillStyle = '#C8102E'; ctx.fillRect(cx - 12, cy + 18, 24, 2);
  }

  function animateTo(index, done) {
    const n = currentChallenges().length;
    const seg = Math.PI * 2 / n;
    const jitter = (Math.random() - 0.5) * seg * 0.5;
    const targetMod = -((index + 0.5) * seg) + jitter;
    const start = S.rotation, twoPi = Math.PI * 2;
    let delta = (targetMod - start) % twoPi;
    if (delta < 0) delta += twoPi;
    const end = start + delta + twoPi * 6;
    const dur = 4800, t0 = performance.now();
    function frame(t) {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 4);
      S.rotation = start + (end - start) * e;
      drawWheel();
      if (p < 1) requestAnimationFrame(frame); else { S.rotation = ((end % twoPi) + twoPi) % twoPi; done(); }
    }
    requestAnimationFrame(frame);
  }

  async function loadWheels() {
    const d = await api('/api/challenges');
    S.wheels = d.wheels || { soft: d.challenges || [] };
    S.paymentLinks = d.payment_links || '';
    drawWheel();
  }

  function fmtLeft(iso) {
    const ms = new Date(iso) - Date.now();
    if (ms <= 0) return 'soon';
    const total = Math.ceil(ms / 60e3);
    return Math.floor(total / 60) + 'h ' + (total % 60) + 'm';
  }

  function updateSpinButton() {
    const st = S.status || {}, p = S.profile || {}, pr = S.prices || {};
    const btn = $('spinBtn');
    btn.dataset.mode = '';
    if (st.bonus_available) {
      btn.disabled = false; btn.textContent = 'Bonus spin'; btn.dataset.mode = 'bonus';
      $('spinMsg').textContent = 'Double spin. Spin again and do both challenges.';
    } else if (p.is_test) {
      btn.disabled = false; btn.textContent = 'Spin (test mode)';
      $('spinMsg').textContent = 'Test mode: unlimited spins.';
    } else if ((st.spins_left ?? 1) > 0) {
      btn.disabled = false; btn.textContent = 'Spin';
      $('spinMsg').innerHTML = 'Free spin available' + (p.streak ? ' &middot; streak <b>' + p.streak + '</b> day' + (p.streak > 1 ? 's' : '') + '</b>' : '');
    } else if ((p.coins ?? 0) >= (pr.extra_spin ?? 20)) {
      btn.disabled = false; btn.textContent = 'Extra spin · ' + pr.extra_spin + ' coins'; btn.dataset.mode = 'paid';
      $('spinMsg').textContent = st.next_spin_at ? 'Next free spin in ' + fmtLeft(st.next_spin_at) + '.' : '';
    } else {
      btn.disabled = true; btn.textContent = 'Come back later';
      $('spinMsg').textContent = (st.next_spin_at ? 'Next free spin in ' + fmtLeft(st.next_spin_at) + '. ' : '') + 'Extra spin costs ' + pr.extra_spin + ' coins.';
    }
  }

  $('spinBtn').addEventListener('click', async () => {
    if (S.spinning) return;
    S.spinning = true;
    const btn = $('spinBtn');
    const mode = btn.dataset.mode;
    btn.disabled = true;
    closeSheet();
    try {
      await loadWheels();
      const d = await api('/api/spin', { method: 'POST', body: JSON.stringify({ wheel: S.wheel, bonus: mode === 'bonus', paid: mode === 'paid' }) });
      if (d.wheel && d.wheel !== S.wheel && S.wheels[d.wheel]) { S.wheel = d.wheel; renderWheelTabs(); }
      // if forced challenge not on this wheel, just land on index 0
      animateTo(Math.max(0, d.index), () => {
        S.status = d; S.current = d;
        applyProfile(d.profile);
        S.spinning = false;
        updateSpinButton();
        openResult(d);
      });
    } catch (err) {
      S.spinning = false;
      if (err.status === 429) { S.status = Object.assign({}, S.status, { spins_left: 0, next_spin_at: err.data.next_spin_at }); updateSpinButton(); }
      else { btn.disabled = false; $('spinMsg').textContent = err.message; }
    }
  });

  // ---------- entry ----------
  $('enterForm').addEventListener('submit', async e => {
    e.preventDefault();
    setErr('enterErr', '');
    if (!$('adult').checked) { setErr('enterErr', 'You must confirm you are 18 or older.'); return; }
    const handle = $('handle').value;
    if (!handle.trim()) { setErr('enterErr', 'Your X handle is required.'); return; }
    $('enterBtn').disabled = true; $('enterBtn').textContent = 'Entering…';
    try {
      const d = await api('/api/enter', { method: 'POST', body: JSON.stringify({ handle, telegram: $('telegram').value, adult: true, ref: S.ref }) });
      S.status = d.status; S.prices = d.prices; S.paymentLinks = d.payment_links || '';
      applyProfile(d.profile);
      ls.set('dx_ref_used', '1');
      await loadWheels();
      showApp();
      if (d.daily) toast('Day ' + d.daily.streak + ' streak · +' + d.daily.coins + ' coins');
    } catch (err) { setErr('enterErr', err.message || 'Something went wrong. Please try again.'); }
    finally { $('enterBtn').disabled = false; $('enterBtn').textContent = 'Enter'; }
  });

  $('logoutBtn').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST', body: '{}' }); } catch (e) {}
    location.href = '/';
  });

  // ---------- result sheet ----------
  function openSheet() { $('sheetBg').classList.add('on'); $('sheet').classList.add('on'); }
  function closeSheet() { $('sheetBg').classList.remove('on'); $('sheet').classList.remove('on'); }
  $('sheetBg').addEventListener('click', closeSheet);
  $('sheetClose').addEventListener('click', closeSheet);

  function xLink(c) {
    switch (c.x_action_kind) {
      case 'follow': return ['Follow @Doxxss0 on X', 'https://x.com/intent/follow?screen_name=Doxxss0'];
      case 'post': return ['Post it on X', 'https://x.com/intent/post?text=' + encodeURIComponent(c.x_text || c.description || '')];
      case 'bio': return ['Edit your X profile', 'https://x.com/settings/profile'];
      default: return ['DM @Doxxss0', 'https://x.com/messages/compose?recipient_id=&text='];
    }
  }
  const DM_URL = 'https://x.com/Doxxss0';

  function setupShare(d) {
    const url = location.origin + '/c/' + d.share_id;
    $('shareImg').src = '/card/' + d.share_id + '.png?t=' + Date.now();
    const text = 'I just got owned on Dox\'s wheel: ' + d.challenge.title + '. @Doxxss0';
    $('postX').href = 'https://x.com/intent/post?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(url);
    const sb = $('shareBtn');
    sb.onclick = async () => {
      try {
        const resp = await fetch('/card/' + d.share_id + '.png');
        const blob = await resp.blob();
        const file = new File([blob], 'dox-wheel.png', { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], text: text + ' ' + url });
          return;
        }
        if (navigator.share) { await navigator.share({ text, url }); return; }
        const a = document.createElement('a');
        a.href = '/card/' + d.share_id + '.png?download=1'; a.download = 'dox-wheel.png'; a.click();
      } catch (e) { if (e && e.name !== 'AbortError') toast('Could not share. Long-press the image to save it.'); }
    };
  }

  function openResult(d) {
    const c = d.challenge, pr = S.prices || {};
    $('rTitle').textContent = c.title;
    $('rDesc').textContent = c.description || '';
    $('rEyebrow').textContent = d.is_bonus ? 'Bonus spin' : 'The wheel decided';
    $('rEarned').innerHTML = d.coins_earned_spin ? '<span class="earned">+' + d.coins_earned_spin + ' coins</span>' : '';
    const body = $('rBody');
    body.innerHTML = '';
    const add = html => { const t = document.createElement('template'); t.innerHTML = html; body.appendChild(t.content); };
    $('shareBox').classList.remove('hidden');
    setupShare(d);

    if (c.type === 'lines') {
      add('<div class="line-target">' + esc(c.line_text) + '</div>' +
        '<div class="counter"><span>Type it exactly. A mistake resets you.</span><span><b id="linesDone">0</b> / ' + c.repeat_count + '</span></div>' +
        '<div class="progress"><div id="linesBar"></div></div>' +
        '<form id="lineForm" autocomplete="off"><input id="lineInput" type="text" placeholder="Type the line, then press Enter" autocapitalize="off" autocorrect="off" spellcheck="false">' +
        '<div style="margin-top:10px"><button type="submit" class="btn primary sm">Submit line</button></div><div class="err" id="lineMsg"></div></form>');
      const form = $('lineForm'), input = $('lineInput');
      // Lines are checked one at a time, in order, so fast typing (next line submitted
      // before the previous answer arrived) never loses or reorders a line.
      let lineQueue = Promise.resolve();
      let linesFinished = false;
      async function checkLine(text) {
        if (linesFinished) return;
        try {
          const r = await api('/api/spin/' + d.spin_id + '/line', { method: 'POST', body: JSON.stringify({ text }) });
          if (linesFinished) return;
          $('linesDone').textContent = r.lines_done;
          $('linesBar').style.width = (100 * r.lines_done / r.repeat_count) + '%';
          if (!r.ok) { setErr('lineMsg', 'Wrong. Start again from zero.'); input.focus(); return; }
          setErr('lineMsg', '');
          if (r.completed) {
            linesFinished = true;
            if (r.profile) applyProfile(r.profile);
            form.innerHTML = '<div class="ok" style="text-align:center;font-weight:600">Lines completed.' + (r.coins_awarded ? ' +' + r.coins_awarded + ' coins' : '') + '</div>';
          } else input.focus();
        } catch (err) { setErr('lineMsg', err.message); }
      }
      form.addEventListener('submit', ev => {
        ev.preventDefault();
        const text = input.value;
        if (!text.trim() || linesFinished) return;
        // Clear right away so the next line typed while this one is being checked is not wiped
        // (or glued to the previous one) when the response arrives.
        input.value = '';
        lineQueue = lineQueue.then(() => checkLine(text));
      });
    } else if (c.type === 'confession') {
      add('<textarea id="confSpinText" rows="4" placeholder="Write your confession. Only Dox will read it."></textarea>' +
        '<button class="btn primary sm" id="confSpinSend">Send to Dox</button><div class="err" id="confSpinMsg"></div>');
      $('confSpinSend').addEventListener('click', async () => {
        try {
          const r = await api('/api/confession', { method: 'POST', body: JSON.stringify({ spin_id: d.spin_id, text: $('confSpinText').value }) });
          if (r.profile) applyProfile(r.profile);
          $('confSpinSend').disabled = true;
          setErr('confSpinMsg', '');
          toast('Confession sent. Only Dox will read it.' + (r.coins_awarded ? ' +' + r.coins_awarded + ' coins' : ''));
        } catch (err) { setErr('confSpinMsg', err.message); }
      });
    } else {
      if (c.type === 'tribute' || c.type === 'giftcard') {
        if (c.amount_text) add('<div class="amount">' + esc(c.amount_text) + '</div>');
        if (c.type === 'giftcard') add('<p class="muted" style="text-align:center;margin:0">Buy the gift card and DM the code to @Doxxss0.</p>');
        if (S.paymentLinks && S.paymentLinks.trim()) add('<div class="pay">' + esc(S.paymentLinks) + '</div>');
        else add('<p style="text-align:center;margin:0"><b>DM @Doxxss0 for payment details</b></p>');
        add('<a class="btn light sm" target="_blank" rel="noopener" href="' + DM_URL + '">DM @Doxxss0</a>');
      } else if (c.type === 'x_action') {
        const [label, url] = xLink(c);
        add('<a class="btn light sm" target="_blank" rel="noopener" href="' + esc(c.x_action_kind === 'dm' ? DM_URL : url) + '">' + esc(label) + '</a>');
      } else if (c.type === 'double_spin') {
        add('<p class="muted" style="text-align:center;margin:0">You get one extra spin, right now. Do both challenges.</p>');
        add('<button class="btn primary sm" id="bonusSpin">Spin again</button>');
      }
      if (c.type !== 'double_spin') add('<button class="btn ghost sm" id="didIt">I did it</button><div class="err" id="doneMsg"></div>');
    }
    openSheet();
    const did = $('didIt');
    if (did) did.addEventListener('click', async () => {
      try {
        const r = await api('/api/spin/' + d.spin_id + '/complete', { method: 'POST', body: '{}' });
        did.disabled = true; did.textContent = 'Done';
        if (r.profile) applyProfile(r.profile);
        if (r.coins_awarded) toast('Mission completed · +' + r.coins_awarded + ' coins');
      } catch (err) { setErr('doneMsg', err.message); }
    });
    const bs = $('bonusSpin');
    if (bs) bs.addEventListener('click', () => { closeSheet(); $('spinBtn').click(); });
  }

  // ---------- leaderboard ----------
  async function loadBoard() {
    try {
      const d = await api('/api/leaderboard');
      const me = S.profile ? S.profile.handle : null;
      $('boardList').innerHTML = d.leaders.map(l =>
        '<div class="item' + (l.position === 1 ? ' top1' : '') + '"' + (l.handle === me ? ' style="border-color:rgba(200,16,46,.6)"' : '') + '>' +
        '<div class="pos">' + l.position + '</div>' +
        '<div class="grow"><div class="h">' + esc(l.handle) + '</div><div class="s">' + esc(l.rank_name) + ' &middot; ' + l.missions + ' mission' + (l.missions === 1 ? '' : 's') + (l.streak > 1 ? ' &middot; ' + l.streak + ' day streak' : '') + '</div></div>' +
        '<div class="v">' + l.coins_earned + '</div></div>').join('') || '<p class="muted" style="text-align:center">No players yet. Be the first.</p>';
    } catch (e) { $('boardList').innerHTML = '<p class="err show">' + esc(e.message) + '</p>'; }
  }

  // ---------- profile ----------
  function renderProfile() {
    const p = S.profile, pr = S.prices || {};
    if (!p) return;
    $('pHandle').textContent = p.handle + (p.is_test ? '  (test)' : '');
    $('pRank').textContent = p.rank_name;
    $('pCoins').textContent = p.coins;
    $('rankTrack').innerHTML = [0, 1, 2, 3, 4].map(i => '<i class="' + (i <= p.rank ? 'on' : '') + '"></i>').join('');
    const rb = $('rankUpBtn');
    if (p.next_rank_name) {
      rb.textContent = 'Rank up to ' + p.next_rank_name + ' · ' + p.next_rank_cost + ' coins';
      rb.disabled = !p.is_test && p.coins < p.next_rank_cost;
    } else { rb.textContent = 'Highest rank reached'; rb.disabled = true; }
    $('pStreak').textContent = p.streak;
    $('pDone').textContent = p.missions_done;
    $('pRefs').textContent = p.referrals;
    $('refReward').textContent = pr.referral ?? 25;
    $('refLink').value = location.origin + '/?ref=' + p.ref_code;
    $('begBtn').textContent = p.dm_unlocked ? 'Message Dox' : 'Unlock message Dox · ' + (pr.dm ?? 15) + ' coins';
    $('confessBtn').textContent = 'Confess to Dox · ' + (pr.confession ?? 20) + ' coins';
  }
  $('rankUpBtn').addEventListener('click', async () => {
    setErr('rankMsg', '');
    try {
      const r = await api('/api/rank-up', { method: 'POST', body: '{}' });
      applyProfile(r.profile);
      toast('You are now ' + r.profile.rank_name);
      renderWheelTabs();
    } catch (e) { setErr('rankMsg', e.message); }
  });
  $('copyRef').addEventListener('click', async () => {
    const v = $('refLink').value;
    try { await navigator.clipboard.writeText(v); toast('Referral link copied'); }
    catch (e) { $('refLink').select(); toast('Copy the selected link'); }
  });
  $('begBtn').addEventListener('click', async () => {
    setErr('profMsg', '');
    try {
      await api('/api/unlock-dm', { method: 'POST', body: '{}' });
      const me = await api('/api/me'); applyProfile(me.profile);
      window.open('https://x.com/Doxxss0', '_blank', 'noopener');
    } catch (e) { setErr('profMsg', e.message); }
  });
  $('confessBtn').addEventListener('click', () => { $('confessBox').classList.toggle('hidden'); });
  $('confessSend').addEventListener('click', async () => {
    setErr('profMsg', '');
    try {
      const r = await api('/api/confession', { method: 'POST', body: JSON.stringify({ text: $('confessText').value }) });
      $('confessText').value = '';
      $('confessBox').classList.add('hidden');
      if (r.profile) applyProfile(r.profile);
      toast('Confession sent. Only Dox will read it.');
    } catch (e) { setErr('profMsg', e.message); }
  });

  // ---------- init ----------
  (async function init() {
    const q = new URLSearchParams(location.search);
    if (q.get('ref')) { S.ref = q.get('ref'); ls.set('dx_ref', S.ref); }
    else S.ref = ls.get('dx_ref');
    if (q.get('test')) { location.replace('/api/test-login?t=' + encodeURIComponent(q.get('test'))); return; }
    try {
      S.config = await api('/api/config');
      if (S.config.x_oauth) {
        $('xLoginWrap').classList.remove('hidden');
        const upd = () => { $('xLogin').href = '/auth/x?adult=' + ($('adult').checked ? '1' : '0') + (S.ref ? '&ref=' + encodeURIComponent(S.ref) : ''); };
        $('adult').addEventListener('change', upd); upd();
        $('xLogin').addEventListener('click', e => { if (!$('adult').checked) { e.preventDefault(); setErr('enterErr', 'You must confirm you are 18 or older.'); } });
      }
    } catch (e) {}
    const errs = { adult: 'You must confirm you are 18 or older.', x_denied: 'X sign-in was cancelled.', x_state: 'X sign-in expired. Try again.', x_token: 'X sign-in failed. Try again.', x_user: 'Could not read your X account.', test: 'Test link invalid.' };
    if (q.get('error') && errs[q.get('error')]) setErr('enterErr', errs[q.get('error')]);
    try {
      const me = await api('/api/me');
      if (me.signed_in === false || !me.profile) throw new Error('Not signed in');
      S.status = me.status; S.prices = me.prices; S.paymentLinks = me.payment_links || '';
      applyProfile(me.profile);
      await loadWheels();
      showApp();
      if (me.daily) toast('Day ' + me.daily.streak + ' streak · +' + me.daily.coins + ' coins');
    } catch (e) {
      if (location.pathname === '/leaderboard') {
        $('landing').classList.add('hidden');
        $('view-board').classList.remove('hidden');
        S.view = 'board';
        loadBoard();
      } else showLanding();
    }
  })();

  window.addEventListener('error', function () {
    const el = $('enterErr');
    if (el && !$('landing').classList.contains('hidden') && el.textContent === '') setErr('enterErr', 'Something went wrong on this page. Please reload and try again.');
  });
})();
