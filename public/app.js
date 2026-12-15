(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const S = {
    profile: null, status: null, config: null, paymentLinks: '',
    challenges: [], rotation: 0, spinning: false,
    current: null, view: 'wheel',
  };
  const WHEEL_COLORS = ['#1A1C22', '#5A0C18'];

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

  // ---------- header / profile ----------
  function applyProfile(p) {
    if (!p) return;
    S.profile = p;
    $('hdrHandle').textContent = p.handle + (p.is_test ? ' (test)' : '');
    if (S.view === 'profile') renderProfile();
  }

  function showApp() {
    $('landing').classList.add('hidden');
    $('hdrChips').classList.remove('hidden');
    $('nav').classList.remove('hidden');
    showView('wheel');
  }
  function showLanding() {
    $('landing').classList.remove('hidden');
    ['wheel', 'profile'].forEach(v => $('view-' + v).classList.add('hidden'));
    $('hdrChips').classList.add('hidden');
    $('nav').classList.add('hidden');
  }
  function showView(v) {
    S.view = v;
    ['wheel', 'profile'].forEach(x => $('view-' + x).classList.toggle('hidden', x !== v));
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    if (v === 'wheel') { drawWheel(); updateSpinButton(); }
    if (v === 'profile') renderProfile();
  }
  document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.view === 'x') { window.open('https://x.com/Doxxss0', '_blank', 'noopener'); return; }
    showView(b.dataset.view);
  }));

  const canvas = $('wheel');
  const ctx = canvas.getContext('2d');
  function currentChallenges() { return S.challenges || []; }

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
    const cols = WHEEL_COLORS;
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

  async function loadChallenges() {
    const d = await api('/api/challenges');
    S.challenges = d.challenges || [];
    S.paymentLinks = d.payment_links || '';
    drawWheel();
  }

  function fmtLeft(iso) {
    const ms = new Date(iso) - Date.now();
    if (ms <= 0) return 'soon';
    return Math.max(1, Math.ceil(ms / 60e3)) + 'm';
  }

  function updateSpinButton() {
    const st = S.status || {}, p = S.profile || {};
    const btn = $('spinBtn');
    btn.dataset.mode = '';
    if (st.bonus_available) {
      btn.disabled = false; btn.textContent = 'Bonus spin'; btn.dataset.mode = 'bonus';
      $('spinMsg').textContent = 'Double spin. Spin again and do both challenges.';
    } else if (p.is_test && st.test_sim_blocked) {
      btn.disabled = true; btn.textContent = 'Come back later';
      $('spinMsg').textContent = 'You used your ' + (st.spins_per_batch || 3) + ' spins.' + (st.next_spin_at ? ' Next spins in ' + fmtLeft(st.next_spin_at) + '.' : '') + ' (test preview)';
    } else if (p.is_test) {
      btn.disabled = false; btn.textContent = 'Spin (test mode)';
      $('spinMsg').textContent = 'Test mode: unlimited spins.';
    } else if ((st.spins_left ?? 1) > 0) {
      btn.disabled = false; btn.textContent = 'Spin';
      const left = st.spins_left;
      $('spinMsg').textContent = left + ' spin' + (left === 1 ? '' : 's') + ' left';
    } else {
      btn.disabled = true; btn.textContent = 'Come back later';
      const n = st.spins_per_batch || 3;
      $('spinMsg').textContent = 'You used your ' + n + ' spin' + (n === 1 ? '' : 's') + '.' + (st.next_spin_at ? ' Next spins in ' + fmtLeft(st.next_spin_at) + '.' : '');
    }
    renderSkip();
  }

  // v4: "skip the wait" on the cooldown screen
  function renderSkip() {
    const box = $('skipBox');
    if (!box) return;
    const st = S.status || {}, p = S.profile || {};
    const blocked = (!p.is_test || !!st.test_sim_blocked) && !st.bonus_available && (st.spins_left ?? 1) <= 0 && !!st.show_quick_unlock;
    box.classList.toggle('hidden', !blocked);
    $('view-wheel').classList.toggle('blocked', blocked);
    if (!blocked) return;
    const price = st.unlock_price_label || '$5';
    const handle = p.handle || '';
    const plat = 'Throne'; // quick unlock goes through Throne only
    $('skipText').textContent = "Can't wait? Send " + price + " on Throne, then DM @Doxxss0 the proof to unlock now";
    const tb = $('skipThrone');
    if (st.unlock_throne_url) {
      tb.outerHTML = '<a class="btn primary sm" id="skipThrone" target="_blank" rel="noopener noreferrer" href="' + esc(st.unlock_throne_url) + '">Send ' + esc(price) + ' on Throne</a>';
      $('skipSoon').classList.add('hidden');
    } else {
      tb.outerHTML = '<button class="btn primary sm" id="skipThrone" disabled>Send ' + esc(price) + ' on Throne</button>';
      $('skipSoon').textContent = 'Throne link coming soon';
      $('skipSoon').classList.remove('hidden');
    }
    $('skipDm').href = DM_URL;
    $('skipDm').dataset.text = 'Hi Dox, ' + handle + ' here. I sent ' + price + ' on ' + plat + ' to skip the wait. Unlock me.';
  }

  $('spinBtn').addEventListener('click', async () => {
    if (S.spinning) return;
    S.spinning = true;
    const btn = $('spinBtn');
    const mode = btn.dataset.mode;
    btn.disabled = true;
    closeSheet();
    try {
      await loadChallenges();
      const d = await api('/api/spin', { method: 'POST', body: JSON.stringify({ bonus: mode === 'bonus' }) });
      animateTo(Math.max(0, d.index), () => {
        S.status = d; S.current = d;
        applyProfile(d.profile);
        S.spinning = false;
        updateSpinButton();
        openResult(d);
      });
    } catch (err) {
      S.spinning = false;
      if (err.status === 429) { S.status = Object.assign({}, S.status, { spins_left: 0, next_spin_at: err.data.next_spin_at }); updateSpinButton(); $('spinMsg').textContent = err.message; }
      else { btn.disabled = false; $('spinMsg').textContent = err.message; }
    }
  });

  // Refresh the spin status every 30 s while the wheel is shown (countdown, unlock after the cooldown).
  setInterval(async () => {
    if (S.spinning || !S.profile || $('view-wheel').classList.contains('hidden')) return;
    try { const me = await api('/api/me'); if (me.profile) { S.status = me.status; updateSpinButton(); } } catch (e) {}
  }, 30e3);

  // ---------- entry ----------
  $('enterForm').addEventListener('submit', async e => {
    e.preventDefault();
    setErr('enterErr', '');
    if (!$('adult').checked) { setErr('enterErr', 'You must confirm you are 18 or older.'); return; }
    const handle = $('handle').value;
    if (S.config && S.config.x_oauth) { location.href = '/auth/x?adult=1'; return; }
    if (!handle.trim()) { setErr('enterErr', 'Your X handle is required.'); return; }
    $('enterBtn').disabled = true; $('enterBtn').textContent = 'Entering…';
    try {
      const d = await api('/api/enter', { method: 'POST', body: JSON.stringify({ handle, telegram: $('telegram').value, adult: true }) });
      S.status = d.status; S.paymentLinks = d.payment_links || '';
      applyProfile(d.profile);
      await loadChallenges();
      showApp();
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
  const LOSS_POST_DEFAULT = "i lost on @Doxxss0's wheel. pathetic little paypig.";
  function postIntent(text) { return 'https://x.com/intent/post?text=' + encodeURIComponent(text); }
  function isPublicLoss(c) { return c && c.type === 'x_action' && c.x_action_kind === 'post' && /public loss/i.test(c.title || ''); }
  function throneBtn(url, label, cls) {
    if (url) return '<a class="btn ' + (cls || 'primary') + ' throne-btn" target="_blank" rel="noopener noreferrer" href="' + esc(url) + '">' + esc(label) + '</a>';
    return '<button class="btn ' + (cls || 'primary') + ' throne-btn" disabled>' + esc(label) + '</button><p class="muted throne-soon">' + esc(platformName()) + ' link coming soon</p>';
  }
  function platformName(t) { return (t && t.platform) || (S.status && S.status.platform) || 'Throne'; }
  function payLabel(t) {
    if (t.amount != null && t.amount > 0) return 'Send $' + (Number.isInteger(t.amount) ? t.amount : Number(t.amount).toFixed(2)) + ' on ' + platformName(t);
    return 'Send it on ' + platformName(t);
  }
  // Tribute block: exact amount + one big Throne button, DM button, optional Double or nothing.
  function tributeHtml(t) {
    let h = '<p class="lost-line" id="lostLine">u lost, send it</p><div class="amount" id="tribAmount">' + esc(t.amount_label || t.amount_text || '') + '</div>';
    if (t.don_result === 'doubled') h += '<p class="don-out bad" id="donOut">Double or nothing: you lost the flip. Your tribute is doubled. Pay up.</p>';
    if (t.don_result === 'wiped') h += '<p class="don-out good" id="donOut">Double or nothing: you got lucky, this time. Your tribute is wiped.</p>';
    h += '<div id="tribPay">' + (t.don_result === 'wiped' ? '' : throneBtn(t.throne_url, payLabel(t))) + '</div>';
    h += '<a class="btn light sm" target="_blank" rel="noopener" href="' + DM_URL + '">DM @Doxxss0</a>';
    if (t.don_available) h += '<div class="don" id="donBox"><button class="btn ghost sm" id="donBtn">Double or nothing</button><p class="muted small-note">Optional. 50/50: your tribute doubles, or it gets wiped. One shot only.</p></div>';
    return '<div class="trib stack" id="tribBlock">' + h + '</div>';
  }
  function bindDon(d) {
    const b = $('donBtn');
    if (!b) return;
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await api('/api/spin/' + d.spin_id + '/double', { method: 'POST', body: '{}' });
        d.tribute = r.tribute;
        const blk = $('tribBlock');
        if (blk) blk.outerHTML = tributeHtml(r.tribute);
        bindDon(d);
      } catch (err) { b.disabled = false; toast(err.message); }
    });
  }

  function setupShare(d) {
    const url = location.origin + '/c/' + d.share_id;
    $('shareImg').src = '/card/' + d.share_id + '.png?t=' + Date.now();
    const text = 'I just got owned on Dox\'s wheel: ' + d.challenge.title + '. @Doxxss0';
    // Public loss: the post is the challenge itself, prefilled, tagging @Doxxss0, with no link.
    if (isPublicLoss(d.challenge)) $('postX').href = postIntent(d.challenge.x_text || LOSS_POST_DEFAULT);
    else $('postX').href = postIntent(text) + '&url=' + encodeURIComponent(url);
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
    const c = d.challenge;
    $('rTitle').textContent = c.title;
    $('rDesc').textContent = c.description || '';
    $('rEyebrow').textContent = d.is_bonus ? 'Bonus spin' : 'The wheel decided';
    const body = $('rBody');
    body.innerHTML = '';
    const add = html => { const t = document.createElement('template'); t.innerHTML = html; body.appendChild(t.content); };
    $('shareBox').classList.remove('hidden');
    setupShare(d);

    if (c.type === 'lines') {
      // Lines are done on paper: write the sentence by hand, photograph it, send the photo by DM on X.
      add('<div class="line-target">' + esc(c.line_text) + '</div>' +
        '<div class="counter"><span>Write it by hand</span><span><b>' + esc(c.repeat_count) + '</b> times</span></div>' +
        '<p class="paper-note">Write this sentence ' + esc(c.repeat_count) + ' times by hand on a sheet of paper. Take a photo of the paper and send the photo to @Doxxss0 by DM on X.</p>' +
        '<a class="btn light sm" id="linesDm" target="_blank" rel="noopener" href="' + DM_URL + '">DM @Doxxss0</a>');
    } else if (c.type === 'confession') {
      add('<textarea id="confSpinText" rows="4" placeholder="Write your confession. Only Dox will read it."></textarea>' +
        '<button class="btn primary sm" id="confSpinSend">Send to Dox</button><div class="err" id="confSpinMsg"></div>');
      $('confSpinSend').addEventListener('click', async () => {
        try {
          const r = await api('/api/confession', { method: 'POST', body: JSON.stringify({ spin_id: d.spin_id, text: $('confSpinText').value }) });
          if (r.profile) applyProfile(r.profile);
          $('confSpinSend').disabled = true;
          setErr('confSpinMsg', '');
          toast('Confession sent. Only Dox will read it.');
        } catch (err) { setErr('confSpinMsg', err.message); }
      });
    } else {
      if (c.type === 'tribute' || c.type === 'giftcard') {
        const t = d.tribute || { amount: null, amount_label: c.amount_text || '', amount_text: c.amount_text, throne_url: null, don_available: false, don_result: null };
        add(tributeHtml(t));
        if (S.paymentLinks && S.paymentLinks.trim()) add('<div class="pay">' + esc(S.paymentLinks) + '</div>');
      } else if (c.type === 'x_action') {
        const [label, url] = xLink(c);
        if (isPublicLoss(c)) {
          add('<div class="line-target">' + esc(c.x_text || LOSS_POST_DEFAULT) + '</div>');
          add('<a class="btn primary" id="lossPost" target="_blank" rel="noopener" href="' + esc(postIntent(c.x_text || LOSS_POST_DEFAULT)) + '">Post it on X</a>');
        } else if (c.btn_url || c.btn_dm) {
          // v5: custom buttons per slice (profile / photo link, DM button)
          if (c.btn_url) add('<a class="btn light sm" id="customBtn" target="_blank" rel="noopener" href="' + esc(c.btn_url) + '">' + esc(c.btn_label || 'Open @Doxxss0 on X') + '</a>');
          if (c.btn_dm) add('<a class="btn ' + (c.btn_url ? 'ghost' : 'light') + ' sm" id="dmBtn" target="_blank" rel="noopener" href="' + DM_URL + '">DM @Doxxss0</a>');
        } else {
          add('<a class="btn light sm" target="_blank" rel="noopener" href="' + esc(c.x_action_kind === 'dm' ? DM_URL : url) + '">' + esc(label) + '</a>');
        }
      } else if (c.type === 'double_spin') {
        add('<p class="muted" style="text-align:center;margin:0">u get one extra spin, right now. it doesn\'t count.</p>');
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
      } catch (err) { setErr('doneMsg', err.message); }
    });
    bindDon(d);
    const bs = $('bonusSpin');
    if (bs) bs.addEventListener('click', () => { closeSheet(); $('spinBtn').click(); });
  }

  // ---------- profile ----------
  function renderProfile() {
    const p = S.profile;
    if (!p) return;
    $('pHandle').textContent = p.handle + (p.is_test ? '  (test)' : '');
  }

  // ---------- init ----------
  (async function init() {
    const q = new URLSearchParams(location.search);
    if (q.get('test')) { location.replace('/api/test-login?t=' + encodeURIComponent(q.get('test'))); return; }
    try {
      S.config = await api('/api/config');
      if (S.config.x_oauth) {
        $('xLoginWrap').classList.remove('hidden');
        // With Sign in with X, it is the only way in: hide the manual handle / Telegram fields and turn "Enter" into the X sign-in.
        $('manualFields').classList.add('hidden');
        const orLine = $('xLoginWrap').querySelector('.eyebrow'); if (orLine) orLine.classList.add('hidden');
        $('xLogin').classList.remove('light'); $('xLogin').classList.add('primary');
        $('enterBtn').classList.add('hidden');
        const upd = () => { $('xLogin').href = '/auth/x?adult=' + ($('adult').checked ? '1' : '0'); };
        $('adult').addEventListener('change', upd); upd();
        $('xLogin').addEventListener('click', e => { if (!$('adult').checked) { e.preventDefault(); setErr('enterErr', 'You must confirm you are 18 or older.'); } });
      }
      if (S.config.limit_text) { const lp = document.querySelector('#landing .hero p'); if (lp) lp.textContent = S.config.limit_text; }
    } catch (e) {}
    const errs = { adult: 'You must confirm you are 18 or older.', x_denied: 'X sign-in was cancelled. Tap "Sign in with X" to try again.', x_state: 'Your X sign-in expired or could not be verified. Please tap "Sign in with X" again.', x_token: 'X sign-in could not be completed. Please tap "Sign in with X" again.', x_user: 'We could not read your X account. Please tap "Sign in with X" again.', test: 'Test link invalid.' };
    if (q.get('error') && errs[q.get('error')]) setErr('enterErr', errs[q.get('error')]);
    try {
      const me = await api('/api/me');
      if (me.signed_in === false || !me.profile) throw new Error('Not signed in');
      S.status = me.status; S.paymentLinks = me.payment_links || '';
      applyProfile(me.profile);
      await loadChallenges();
      showApp();
    } catch (e) {
      showLanding();
    }
  })();

  window.addEventListener('error', function () {
    const el = $('enterErr');
    if (el && !$('landing').classList.contains('hidden') && el.textContent === '') setErr('enterErr', 'Something went wrong on this page. Please reload and try again.');
  });
})();
