(function () {
  window.addEventListener('error', function (ev) {
    var el = document.getElementById('enterErr');
    var game = document.getElementById('game');
    if (el && game && game.classList.contains('hidden') && el.textContent === '') {
      el.textContent = 'Something went wrong on this page. Please reload and try again.';
      el.classList.add('show');
    }
  });

  const $ = id => document.getElementById(id);
  const state = { handle: null, telegram: null, challenges: [], paymentLinks: '', rotation: 0, spinning: false, status: null, current: null };

  async function api(url, opts = {}) {
    let res;
    try {
      res = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    } catch (e) {
      throw new Error('Connection problem. Check your internet and try again.');
    }
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error(data.error || ('Something went wrong (HTTP ' + res.status + '). Please try again.'));
      err.status = res.status; err.data = data; throw err;
    }
    return data;
  }
  function setErr(id, msg) {
    const el = $(id);
    el.textContent = msg || '';
    el.classList.toggle('show', !!msg);
    if (msg) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function loadChallenges() {
    const d = await api('/api/challenges');
    state.challenges = d.challenges;
    state.paymentLinks = d.payment_links || '';
    drawWheel();
  }

  // ---------- wheel drawing ----------
  const canvas = $('wheel');
  const ctx = canvas.getContext('2d');
  const COLORS = [['#8b0f1f', '#f1d27a'], ['#120b0d', '#d4af37'], ['#4a0710', '#f3ece3'], ['#1f1214', '#f1d27a']];

  function drawWheel() {
    const n = state.challenges.length;
    const W = canvas.width, cx = W / 2, cy = W / 2, R = W / 2 - 16;
    ctx.clearRect(0, 0, W, W);
    // outer gold ring
    ctx.beginPath(); ctx.arc(cx, cy, R + 10, 0, Math.PI * 2); ctx.fillStyle = '#d4af37'; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, R + 4, 0, Math.PI * 2); ctx.fillStyle = '#3a2a08'; ctx.fill();
    if (!n) return;
    const seg = Math.PI * 2 / n;
    for (let i = 0; i < n; i++) {
      const a0 = -Math.PI / 2 + i * seg + state.rotation;
      const a1 = a0 + seg;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath();
      ctx.fillStyle = COLORS[i % COLORS.length][0];
      if (i === n - 1 && n % COLORS.length === 1 && n > 1) ctx.fillStyle = COLORS[1][0];
      ctx.fill();
      ctx.strokeStyle = 'rgba(212,175,55,.7)'; ctx.lineWidth = 2; ctx.stroke();
      // label
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a0 + seg / 2);
      ctx.textAlign = 'right';
      ctx.fillStyle = COLORS[i % COLORS.length][1];
      const size = n > 14 ? 18 : n > 10 ? 22 : 26;
      ctx.font = 'bold ' + size + 'px Georgia, serif';
      let label = state.challenges[i].title;
      const maxW = R - 90;
      while (ctx.measureText(label).width > maxW && label.length > 3) label = label.slice(0, -2);
      if (label !== state.challenges[i].title) label = label.trim() + '…';
      ctx.fillText(label, R - 22, size / 3);
      ctx.restore();
    }
    // hub
    ctx.beginPath(); ctx.arc(cx, cy, 44, 0, Math.PI * 2); ctx.fillStyle = '#0a0607'; ctx.fill();
    ctx.lineWidth = 5; ctx.strokeStyle = '#d4af37'; ctx.stroke();
    ctx.fillStyle = '#d4af37'; ctx.font = 'bold 22px Georgia, serif'; ctx.textAlign = 'center';
    ctx.fillText('D0', cx, cy + 8);
  }

  function animateTo(index, done) {
    const n = state.challenges.length;
    const seg = Math.PI * 2 / n;
    // want segment index centered at top: rotation ≡ -(index + 0.5) * seg  (mod 2π)
    const jitter = (Math.random() - 0.5) * seg * 0.6;
    const targetMod = -((index + 0.5) * seg) + jitter;
    const start = state.rotation;
    const twoPi = Math.PI * 2;
    let delta = (targetMod - start) % twoPi;
    if (delta < 0) delta += twoPi;
    const end = start + delta + twoPi * 6;
    const dur = 5000;
    const t0 = performance.now();
    function frame(t) {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 4);
      state.rotation = start + (end - start) * e;
      drawWheel();
      if (p < 1) requestAnimationFrame(frame); else { state.rotation = end % twoPi; done(); }
    }
    requestAnimationFrame(frame);
  }

  // ---------- flow ----------
  function showGame() {
    $('landing').classList.add('hidden');
    $('game').classList.remove('hidden');
    $('who').textContent = 'Playing as ' + state.handle;
  }

  function fmtLeft(iso) {
    const ms = new Date(iso) - Date.now();
    if (ms <= 0) return 'soon';
    const total = Math.ceil(ms / 60e3), h = Math.floor(total / 60), m = total % 60;
    return h + 'h ' + m + 'm';
  }

  function updateSpinButton() {
    const st = state.status || {};
    const btn = $('spinBtn');
    if (st.bonus_available) {
      btn.disabled = false; btn.textContent = 'BONUS SPIN'; btn.dataset.bonus = '1';
      $('spinMsg').textContent = 'Double spin! Spin again and do both challenges.';
    } else if ((st.spins_left ?? 1) > 0) {
      btn.disabled = false; btn.textContent = 'SPIN'; btn.dataset.bonus = '';
      $('spinMsg').textContent = '';
    } else {
      btn.disabled = true; btn.textContent = 'COME BACK LATER'; btn.dataset.bonus = '';
      $('spinMsg').textContent = st.next_spin_at ? 'You already spun. Next spin in ' + fmtLeft(st.next_spin_at) + '.' : 'No spins left.';
    }
  }

  $('enterForm').addEventListener('submit', async e => {
    e.preventDefault();
    setErr('enterErr', '');
    if (!$('adult').checked) { setErr('enterErr', 'You must confirm you are 18 or older.'); return; }
    const handle = $('handle').value;
    if (!handle.trim()) { setErr('enterErr', 'Your X handle is required.'); return; }
    $('enterBtn').disabled = true; $('enterBtn').textContent = 'ENTERING…';
    try {
      const d = await api('/api/enter', { method: 'POST', body: JSON.stringify({ handle, telegram: $('telegram').value, adult: true }) });
      state.handle = d.handle; state.telegram = d.telegram; state.status = d;
      try { localStorage.setItem('dx_player', JSON.stringify({ handle: d.handle, telegram: d.telegram })); } catch (e) {}
      await loadChallenges();
      showGame();
      updateSpinButton();
    } catch (err) { setErr('enterErr', err.message || 'Something went wrong. Please try again.'); }
    finally {
      $('enterBtn').disabled = false; $('enterBtn').textContent = 'ENTER';
    }
  });

  $('switchUser').addEventListener('click', e => {
    e.preventDefault();
    try { localStorage.removeItem('dx_player'); } catch (e) {}
    location.reload();
  });

  $('spinBtn').addEventListener('click', async () => {
    if (state.spinning) return;
    state.spinning = true;
    const btn = $('spinBtn');
    btn.disabled = true;
    $('result').style.display = 'none';
    try {
      await loadChallenges(); // reflect admin edits
      const bonus = btn.dataset.bonus === '1';
      const d = await api('/api/spin', { method: 'POST', body: JSON.stringify({ handle: state.handle, telegram: state.telegram, bonus }) });
      animateTo(d.index, () => {
        state.status = d;
        state.current = d;
        showResult(d);
        state.spinning = false;
        updateSpinButton();
        $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } catch (err) {
      state.spinning = false;
      if (err.status === 429) { state.status = { spins_left: 0, next_spin_at: err.data.next_spin_at }; updateSpinButton(); }
      else { btn.disabled = false; $('spinMsg').textContent = err.message; }
    }
  });

  function xLink(c) {
    switch (c.x_action_kind) {
      case 'follow': return ['Follow @Doxxss0 on X', 'https://x.com/intent/follow?screen_name=Doxxss0'];
      case 'post': return ['Post it on X', 'https://x.com/intent/post?text=' + encodeURIComponent(c.x_text || c.description || '')];
      case 'bio': return ['Edit your X bio', 'https://x.com/settings/profile'];
      default: return ['DM @Doxxss0', 'https://x.com/Doxxss0'];
    }
  }

  function showResult(d) {
    const c = d.challenge;
    $('rTitle').textContent = c.title;
    $('rDesc').textContent = c.description || '';
    const body = $('rBody');
    body.innerHTML = '';
    const add = html => { const el = document.createElement('div'); el.innerHTML = html; while (el.firstChild) body.appendChild(el.firstChild); };

    if (c.type === 'lines') {
      add('<div class="line-target">' + esc(c.line_text) + '</div>' +
        '<div class="counter"><span id="linesDone">0</span> / ' + c.repeat_count + '</div>' +
        '<div class="progress"><div id="linesBar"></div></div>' +
        '<form id="lineForm" autocomplete="off"><input id="lineInput" type="text" placeholder="Type the line, then press Enter" autocapitalize="off" autocorrect="off" spellcheck="false">' +
        '<div style="margin-top:10px"><button type="submit">SUBMIT LINE</button></div><div class="err" id="lineMsg"></div></form>');
      const form = $('lineForm'), input = $('lineInput');
      form.addEventListener('submit', async ev => {
        ev.preventDefault();
        const text = input.value;
        if (!text.trim()) return;
        try {
          const r = await api('/api/spin/' + d.spin_id + '/line', { method: 'POST', body: JSON.stringify({ handle: state.handle, text }) });
          $('linesDone').textContent = r.lines_done;
          $('linesBar').style.width = (100 * r.lines_done / r.repeat_count) + '%';
          if (!r.ok) { $('lineMsg').textContent = 'Wrong. Start again from zero.'; input.value = ''; input.focus(); return; }
          $('lineMsg').textContent = '';
          input.value = '';
          if (r.completed) {
            form.innerHTML = '<div class="ok">Lines completed. Good.</div><div style="margin-top:10px"><a class="btn ghost" target="_blank" rel="noopener" href="https://x.com/Doxxss0">Send proof to @Doxxss0</a></div>';
          } else input.focus();
        } catch (err) { $('lineMsg').textContent = err.message; }
      });
      setTimeout(() => input.focus(), 300);
      $('result').style.display = 'block';
      return;
    }

    if (c.type === 'tribute' || c.type === 'giftcard') {
      if (c.amount_text) add('<div class="amount">' + esc(c.amount_text) + '</div>');
      if (c.type === 'giftcard') add('<p style="text-align:center">Buy the gift card and DM the code to @Doxxss0.</p>');
      if (state.paymentLinks && state.paymentLinks.trim()) add('<div class="pay">' + esc(state.paymentLinks) + '</div>');
      else add('<p style="text-align:center"><strong>DM @Doxxss0 for payment details</strong></p>');
      add('<a class="btn" target="_blank" rel="noopener" href="https://x.com/Doxxss0">DM @Doxxss0</a>');
    } else if (c.type === 'x_action') {
      const [label, url] = xLink(c);
      add('<a class="btn" target="_blank" rel="noopener" href="' + esc(url) + '">' + esc(label) + '</a>');
    } else if (c.type === 'double_spin') {
      add('<p style="text-align:center">You get one extra spin, right now. Do both challenges.</p>');
    }

    if (c.type !== 'double_spin') {
      add('<button class="ghost" id="didIt">I DID IT</button><div id="doneMsg"></div>');
    } else {
      add('<button class="red" id="bonusSpin">SPIN AGAIN</button>');
    }
    $('result').style.display = 'block';
    const did = $('didIt');
    if (did) did.addEventListener('click', async () => {
      try {
        await api('/api/spin/' + d.spin_id + '/complete', { method: 'POST', body: JSON.stringify({ handle: state.handle }) });
        did.disabled = true;
        $('doneMsg').innerHTML = '<div class="ok">Marked as done. @Doxxss0 will see it.</div>';
      } catch (err) { $('doneMsg').textContent = err.message; }
    });
    const bs = $('bonusSpin');
    if (bs) bs.addEventListener('click', () => { $('spinBtn').click(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  }

  // restore session
  (async function init() {
    drawWheel();
    try {
      let saved = null; try { saved = JSON.parse(localStorage.getItem('dx_player') || 'null'); } catch (e) {}
      if (saved && saved.handle) {
        state.handle = saved.handle; state.telegram = saved.telegram;
        await loadChallenges();
        state.status = await api('/api/status/' + encodeURIComponent(saved.handle));
        showGame();
        updateSpinButton();
      }
    } catch (e) {}
  })();
})();
