const db = await import(`./db.js?v=${window.V ?? ''}`);

await db.init(); // load Supabase before any route can run

const app = document.getElementById('app');
const dlg = document.getElementById('dlg');
const syncEl = document.getElementById('sync');
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => n.toLocaleString();
const pct = (s) => Math.round(s ?? 0) + '%';

/* ---------- scoring ---------- */
const TARGET = { right: 100, up: 75, down: 50, left: 0 };
const LABEL = { right: 'Knew it', up: 'Barely knew', down: "Mostly didn't", left: "Didn't know" };
const DIRS = ['left', 'down', 'up', 'right'];
const ARROW = { left: '←', down: '↓', up: '↑', right: '→' };
// round_history holds the undo stack plus how many times each arrow was pressed this round.
// (Older rounds stored just the stack as an array.)
const emptyCounts = () => ({ left: 0, down: 0, up: 0, right: 0 });
function readHistory(h) {
  if (Array.isArray(h)) return { stack: h, counts: emptyCounts() };
  return { stack: h?.stack || [], counts: { ...emptyCounts(), ...(h?.counts || {}) } };
}
// First time: jump straight to the target. After that: average with the target.
export const nextScore = (prev, dir) => (prev == null ? TARGET[dir] : (prev + TARGET[dir]) / 2);

const BUCKETS = [
  ['unseen', 'Unlearned'], ['b0', '0–24%'], ['b1', '25–49%'], ['b2', '50–74%'], ['b3', '75–99%'], ['b4', '100%'],
];
function bucket(s) {
  if (s == null) return 'unseen';
  if (s < 25) return 'b0';
  if (s < 50) return 'b1';
  if (s < 75) return 'b2';
  return s >= 100 ? 'b4' : 'b3';
}
function distHTML(scores, legend = false) {
  const counts = Object.fromEntries(BUCKETS.map(([k]) => [k, 0]));
  scores.forEach((s) => counts[bucket(s)]++);
  const n = scores.length || 1;
  // bar fills from mastered (left) down to unlearned (right)
  const bar = `<div class="dist">${[...BUCKETS].reverse()
    .map(([k]) => `<span class="${k}" style="width:${(counts[k] / n) * 100}%"></span>`).join('')}</div>`;
  if (!legend) return bar;
  return bar + `<div class="legend">${BUCKETS.filter(([k]) => counts[k])
    .map(([k, l]) => `<span><i class="${k}"></i>${l} <span class="num" style="color:var(--text)">${fmt(counts[k])}</span></span>`).join('')}</div>`;
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------- background save queue (optimistic UI, retries until it lands) ---------- */
let pending = 0, failing = false, chain = Promise.resolve();
function setSync() {
  syncEl.hidden = pending === 0;
  syncEl.textContent = failing ? 'Offline · retrying' : 'Saving…';
  syncEl.classList.toggle('bad', failing);
}
function save(fn) {
  pending++;
  setSync();
  chain = chain.then(async () => {
    for (let i = 0; ; i++) {
      try { await fn(); failing = false; break; }
      catch (e) { console.error(e); failing = true; setSync(); await new Promise((r) => setTimeout(r, Math.min(30000, 1000 * 2 ** i))); }
    }
  }).finally(() => { pending--; setSync(); });
}
addEventListener('beforeunload', (e) => { if (pending) e.preventDefault(); });

/* ---------- dialog helper ---------- */
function openDialog(html, bind) {
  dlg.innerHTML = html;
  bind?.(dlg);
  dlg.showModal();
}
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

/* ---------- router ---------- */
let keyHandler = null;
document.addEventListener('keydown', (e) => keyHandler?.(e));

// Spinner shown while a page's data loads (fades in only if loading takes a moment).
const LOADING = '<div class="loading" aria-label="Loading"><span></span></div>';
// silent = refresh in place (returning to the tab) without blanking the page first.
async function route(silent) {
  keyHandler = null;
  if (silent !== true) {
    document.body.classList.remove('studying');
    app.innerHTML = LOADING;
  }
  try {
    const user = await db.currentUser();
    if (!user) return viewLogin();
    const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
    const n = Number(id);
    if (page === 'set' && n) return await viewSet(n);
    if (page === 'study' && n) return await viewStudy(n);
    if (page === 'new') return viewImport(null);
    if (page === 'add' && n) return viewImport(n);
    return await viewHome(user);
  } catch (e) {
    console.error(e);
    app.innerHTML = `<p class="err pad">Something went wrong: ${esc(e.message || e)}</p><a href="#/">Back to your sets</a>`;
  }
}
addEventListener('hashchange', route);
// Coming back to the tab (e.g. after studying on your phone): reload fresh state.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (Date.now() - hiddenAt > 3000 && pending === 0 && !dlg.open && !$('textarea, input:focus')) route(true);
});

/* ---------- login ---------- */
function viewLogin() {
  app.innerHTML = `
    <div class="stack" style="max-width:320px;margin:18vh auto 0;text-align:center">
      <h1>Flashcards</h1>
      <form id="f" class="stack">
        <input type="password" name="pw" placeholder="Password" autocomplete="current-password" minlength="6" required autofocus>
        <button class="primary" type="submit" style="width:100%;justify-content:center">Unlock</button>
        <p id="msg" class="small" style="min-height:1.5em"></p>
      </form>
      <button type="button" id="setup" class="small" style="border:none;color:var(--muted);background:none" hidden>First time here? Set this as the password</button>
    </div>`;
  const f = $('#f'), msg = $('#msg');
  f.onsubmit = async (e) => {
    e.preventDefault();
    msg.className = 'small muted'; msg.textContent = 'Unlocking…';
    try { await db.signIn(f.pw.value); route(); }
    catch (err) {
      msg.className = 'err';
      msg.textContent = /invalid login/i.test(err.message) ? 'Wrong password.' : err.message;
      $('#setup').hidden = false;
    }
  };
  $('#setup').onclick = async () => {
    if (!f.reportValidity()) return;
    try {
      const r = await db.signUp(f.pw.value);
      if (r.session) route();
      else { msg.className = 'err'; msg.textContent = 'Account created but needs email confirmation. Turn off "Confirm email" in Supabase.'; }
    } catch (err) {
      msg.className = 'err';
      msg.textContent = /already registered|not allowed|disabled/i.test(err.message) ? 'Wrong password.' : err.message;
    }
  };
}

/* ---------- home ---------- */
async function viewHome(user) {
  const [sets, scores] = await Promise.all([db.listSets(), db.listScores()]);
  const bySet = new Map();
  scores.forEach(({ set_id, score }) => { if (!bySet.has(set_id)) bySet.set(set_id, []); bySet.get(set_id).push(score); });
  app.innerHTML = `
    ${db.demo ? '<div class="banner">Demo · saved in this browser only</div>' : ''}
    <div class="row between"><h1>Sets</h1><a class="btn primary" href="#/new">+ New</a></div>
    ${sets.length ? sets.map((s) => {
      const sc = bySet.get(s.id) || [];
      const n = s.round_order?.length || 0;
      const round = n && s.round_index < n ? `<div class="round">
            <div class="row between small"><span class="muted">Round</span><span class="num">${fmt(s.round_index + 1)} / ${fmt(n)}</span></div>
            <div class="progbar"><div style="width:${(s.round_index / n) * 100}%"></div></div></div>` : '';
      return `<a class="panel setcard" href="#/set/${s.id}">
        <div class="row between"><span class="setname">${esc(s.name)}</span><span class="small muted num">${fmt(sc.length)}</span></div>
        ${distHTML(sc)}${round}</a>`;
    }).join('') : `<p class="muted pad">No sets yet.</p>`}
    <p class="small muted" style="margin-top:28px">${db.demo ? '' : '<a href="#" id="out">Lock</a>'}</p>`;
  $('#out') && ($('#out').onclick = async (e) => { e.preventDefault(); await db.signOut(); route(); });
}

/* ---------- import (new set or add to set) ---------- */
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"' && f === '') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}
// Tab-separated (Quizlet export) if any tab is present, otherwise CSV.
export function parseCards(text, { header = false, swap = false } = {}) {
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  let rows;
  if (text.includes('\t')) {
    rows = text.split('\n').map((l) => { const i = l.indexOf('\t'); return i < 0 ? [l] : [l.slice(0, i), l.slice(i + 1)]; });
  } else rows = parseCSV(text);
  rows = rows.filter((r) => r.some((x) => x.trim()));
  if (header) rows = rows.slice(1);
  const cards = [];
  let skipped = 0;
  for (const r of rows) {
    if (r.length < 2) { skipped++; continue; }
    let term = r[0].trim(), definition = r.slice(1).join(', ').trim();
    if (swap) [term, definition] = [definition, term];
    if (!term && !definition) continue;
    cards.push({ term, definition });
  }
  return { cards, skipped };
}

async function viewImport(setId) {
  const set = setId ? await db.getSet(setId) : null;
  app.innerHTML = `
    <a href="${set ? `#/set/${set.id}` : '#/'}" class="small">‹ ${set ? esc(set.name) : 'Sets'}</a>
    <h1 style="margin:6px 0 14px">${set ? 'Add cards' : 'New set'}</h1>
    <div class="stack">
      ${set ? '' : '<input type="text" id="name" placeholder="Name" required>'}
      <textarea id="txt" placeholder="term,definition&#10;term,definition"></textarea>
      <div class="row">
        <label class="btn">Upload<input type="file" id="file" accept=".csv,.tsv,.txt,text/*" hidden></label>
        <label class="check"><input type="checkbox" id="hdr"> Header row</label>
        <label class="check"><input type="checkbox" id="swap"> Swap sides</label>
      </div>
      <div id="prev"></div>
      <div class="row"><button class="primary" id="go">${set ? 'Add' : 'Create'}</button><span id="msg" class="small"></span></div>
    </div>`;
  const txt = $('#txt'), msg = $('#msg');
  const opts = () => ({ header: $('#hdr').checked, swap: $('#swap').checked });
  const preview = () => {
    const { cards, skipped } = parseCards(txt.value, opts());
    $('#prev').innerHTML = !txt.value.trim() ? '' : `
      <p class="small"><strong>${fmt(cards.length)} cards</strong>${skipped ? ` · <span class="err">${skipped} skipped</span>` : ''}</p>
      <table class="preview">${cards.slice(0, 5).map((c) => `<tr><td>${esc(c.term)}</td><td class="muted">${esc(c.definition)}</td></tr>`).join('')}</table>
`;
  };
  txt.oninput = preview; $('#hdr').onchange = preview; $('#swap').onchange = preview;
  $('#file').onchange = async (e) => { const f = e.target.files[0]; if (f) { txt.value = await f.text(); preview(); } };
  $('#go').onclick = async () => {
    const name = set ? null : $('#name').value.trim();
    const { cards } = parseCards(txt.value, opts());
    if (!set && !name) { msg.className = 'err'; msg.textContent = 'Add a name.'; return; }
    if (!cards.length) { msg.className = 'err'; msg.textContent = 'No cards yet.'; return; }
    $('#go').disabled = true; msg.className = 'small muted'; msg.textContent = 'Saving…';
    try {
      const target = set || (await db.createSet(name));
      await db.addCards(target.id, cards);
      location.hash = `#/set/${target.id}`;
    } catch (e) { $('#go').disabled = false; msg.className = 'err'; msg.textContent = e.message; }
  };
}

/* ---------- set page ---------- */
const SORTS = [['pos', 'Order'], ['low', 'Lowest'], ['high', 'Highest'], ['az', 'A–Z']];
// Listeners added with this signal are removed when the next page renders.
let pageCtl = null;
const pageAbort = () => { pageCtl?.abort(); pageCtl = new AbortController(); return pageCtl.signal; };
// For picking a round, unlearned cards count as 0%. Rounds are always shuffled.
const inRound = (c, threshold) => (c.score ?? 0) <= threshold;

async function startRound(set, cards, threshold) {
  const pool = cards.filter((c) => inRound(c, threshold)).map((c) => c.id);
  if (!pool.length) return false;
  shuffle(pool);
  await db.updateSet(set.id, { round_threshold: threshold, round_order: pool, round_index: 0, round_history: { stack: [], counts: emptyCounts() } });
  location.hash = `#/study/${set.id}`;
  return true;
}

async function viewSet(id) {
  const [set, cards] = await Promise.all([db.getSet(id), db.getCards(id)]);
  if (!set) { location.hash = '#/'; return; }
  const n = set.round_order?.length || 0;
  const active = n && set.round_index < n;
  let threshold = set.round_threshold ?? 100;
  let sortBy = 'pos';
  const countAt = (t) => cards.filter((c) => inRound(c, t)).length;

  const learned = cards.length ? Math.round(cards.reduce((a, c) => a + (c.score ?? 0), 0) / cards.length) : 0;
  app.innerHTML = `
    <div class="row between"><a href="#/" class="small">‹ Sets</a><button class="icon ghost" id="more" aria-label="More">•••</button></div>
    <h1 id="title" style="margin-top:8px">${esc(set.name)}</h1>
    <div class="muted small">${fmt(cards.length)} cards · ${learned}% learned</div>
    <div style="margin:14px 0 18px">${distHTML(cards.map((c) => c.score))}</div>

    ${active ? `<a class="btn primary wide" href="#/study/${set.id}">Continue · <span class="num">${fmt(set.round_index + 1)} / ${fmt(n)}</span></a>
      <button class="link" id="nr">New round</button>
      <div class="panel stack" id="rc" hidden style="margin-top:8px"></div>`
    : `<div class="panel stack" id="rc"></div>`}

    <div class="listbar">
      <input type="search" id="q" placeholder="Search ${fmt(cards.length)} cards">
      <div class="menu-wrap"><button id="sort" class="sel" aria-haspopup="true">Order</button>
        <div class="menu" id="sortmenu" hidden>${SORTS.map(([v, l]) => `<button data-v="${v}">${l}</button>`).join('')}</div></div>
    </div>
    <div class="cardlist" id="list"></div>`;
  if (active) $('#nr').onclick = () => { $('#rc').hidden = !$('#rc').hidden; };

  // round controls
  const rc = $('#rc');
  rc.innerHTML = `
    <div class="row between"><span>Up to <strong><span id="tv">${threshold}</span>%</strong></span><span class="small muted num" id="tc"></span></div>
    <input type="range" id="t" min="0" max="100" step="5" value="${threshold}">
    <button class="primary wide" id="start">Start</button>
    <p id="rmsg" class="err" hidden></p>`;
  const upd = () => { $('#tv').textContent = threshold; $('#tc').textContent = `${fmt(countAt(threshold))} / ${fmt(cards.length)} cards`; };
  upd();
  $('#t').oninput = (e) => { threshold = Number(e.target.value); upd(); };
  $('#start').onclick = async () => {
    if (active && !confirm('Replace the current round?')) return;
    if (!(await startRound(set, cards, threshold))) {
      $('#rmsg').hidden = false; $('#rmsg').textContent = 'No cards match.';
    }
  };

  // card list
  const renderList = () => {
    const q = $('#q').value.trim().toLowerCase();
    let list = q ? cards.filter((c) => (c.term + '\n' + c.definition).toLowerCase().includes(q)) : [...cards];
    const sort = sortBy;
    if (sort === 'low') list.sort((a, b) => (a.score ?? -1) - (b.score ?? -1));
    if (sort === 'high') list.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    if (sort === 'az') list.sort((a, b) => a.term.localeCompare(b.term));
    // Term + colored dot + score; tap a row to see its definition.
    $('#list').innerHTML = list.map((c) => `
      <div class="cl-row" data-id="${c.id}">
        <span class="dot ${bucket(c.score)}"></span><span class="term">${esc(c.term)}</span>
        <span class="score num">${c.score == null ? '—' : Math.round(c.score)}</span>
        <div class="def" hidden>${esc(c.definition)}</div>
      </div>`).join('') || '<p class="muted small pad">No matches.</p>';
  };
  $('#list').onclick = (e) => { const r = e.target.closest('.cl-row'); if (r) $('.def', r).hidden = !$('.def', r).hidden; };
  renderList();
  $('#q').oninput = renderList;
  // custom sort menu (native select menus can't be styled)
  const menu = $('#sortmenu');
  const paintMenu = () => menu.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === sortBy));
  paintMenu();
  $('#sort').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  menu.onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    sortBy = b.dataset.v; $('#sort').textContent = b.textContent; menu.hidden = true; paintMenu(); renderList();
  };
  document.addEventListener('click', () => { menu.hidden = true; }, { once: false, signal: pageAbort() });
  // more menu
  $('#more').onclick = () => openDialog(`<div class="stack"><h2>${esc(set.name)}</h2>
      <a class="btn" href="#/add/${set.id}" id="add">Add cards</a>
      <button id="ren">Rename</button>
      <button id="rst">Reset all to unlearned</button>
      <button id="del" class="danger">Delete set</button>
      <button id="cls">Close</button></div>`, (d) => {
    $('#cls', d).onclick = () => d.close();
    $('#add', d).onclick = () => d.close();
    $('#ren', d).onclick = async () => {
      const name = prompt('Set name', set.name)?.trim();
      if (!name) return;
      await db.updateSet(set.id, { name });
      d.close(); route();
    };
    $('#rst', d).onclick = async () => {
      if (!confirm('Reset all cards to unlearned?')) return;
      await db.resetScores(set.id);
      d.close(); route();
    };
    $('#del', d).onclick = async () => {
      if (!confirm(`Delete “${set.name}”? This can't be undone.`)) return;
      await db.deleteSet(set.id);
      d.close(); location.hash = '#/';
    };
  });
}

/* ---------- study ---------- */
// Haptic tap. Android: vibrate(). iPhone (iOS 18+): Safari has no vibrate, but toggling a
// <input switch> gives a system tick, so click a throwaway hidden one. Must run inside a touch/click event.
function haptic() {
  if (navigator.vibrate) { navigator.vibrate(10); return; }
  const label = document.createElement('label');
  label.ariaHidden = 'true';
  label.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  label.append(input);
  document.head.append(label);
  label.click();
  label.remove();
}
const swipeDir = (dx, dy) => (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
const showResults = () => localStorage.getItem('showResults') !== '0';

async function viewStudy(id) {
  const [set, cards] = await Promise.all([db.getSet(id), db.getCards(id)]);
  if (!set || !set.round_order) { location.hash = `#/set/${id}`; return; }
  const S = {
    set, byId: new Map(cards.map((c) => [c.id, c])), order: set.round_order,
    index: Math.min(set.round_index, set.round_order.length), history: readHistory(set.round_history),
    flipped: false, deg: 0, front: set.front,
  };
  document.body.classList.add('studying');
  app.innerHTML = `
    <div class="study-top">
      <a class="btn" href="#/set/${id}" style="justify-self:start">‹ Set</a>
      <div class="prog" id="prog"></div>
      <div class="right"><button id="shuf">Shuffle</button><button id="gear" aria-label="Settings">⚙︎</button></div>
    </div>
    <div class="progbar"><div id="pb"></div></div>
    <div class="tally" id="tally"></div>
    <div class="stage" id="stage"></div>
    <div class="study-bottom"><button id="undo">↶ Undo</button></div>
    <div class="flash" id="flash"></div>`;
  const stage = $('#stage');

  // skip cards deleted since the round started
  const skipMissing = () => { while (S.index < S.order.length && !S.byId.has(S.order[S.index])) S.index++; };

  let flashTimer;
  const flash = (text) => {
    const f = $('#flash');
    f.textContent = text; f.className = 'flash show';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => f.classList.remove('show'), 800);
  };

  // Tiles: how many times each arrow was pressed this round (not the cards' scores).
  function renderTally(bump) {
    $('#tally').innerHTML = DIRS.map((d) => `
      <div class="tile t-${d} ${d === bump ? 'bump' : ''}" title="${ARROW[d]} ${TARGET[d]}%">${fmt(S.history.counts[d])}</div>`).join('');
  }

  const fontSize = (text, isTerm) => (text.length > 400 ? 15 : text.length > 200 ? 17 : text.length > 80 ? 20 : isTerm ? 32 : 24);
  const faceHTML = (text, isTerm) => `<div class="text" style="font-size:${fontSize(text, isTerm)}px">${esc(text)}</div>`;
  const setRotation = (animate) => {
    const card = $('#card');
    if (!card) return;
    if (!animate) card.style.transition = 'none';
    card.style.transform = `rotateY(${S.deg}deg)`;
    if (!animate) { void card.offsetWidth; card.style.transition = ''; }
  };

  function render(enter = false) {
    skipMissing();
    const n = S.order.length;
    $('#prog').innerHTML = S.index < n
      ? `${fmt(S.index + 1)} / ${fmt(n)}`
      : `${fmt(n)} / ${fmt(n)}`;
    $('#pb').style.width = `${(S.index / n) * 100}%`;
    if (S.index >= n) {
      const scores = S.order.filter((i) => S.byId.has(i)).map((i) => S.byId.get(i).score);
      stage.innerHTML = `<div class="card summary">
        <h1>Done</h1>
        <div style="width:100%;max-width:420px">${distHTML(scores)}</div>
        <div class="row" style="justify-content:center"><a class="btn" href="#/set/${id}">Back</a>
        <button class="primary" id="again">Again</button></div></div>`;
      $('#again').onclick = async () => {
        if (!(await startRound(S.set, [...S.byId.values()], S.set.round_threshold))) flash('No cards match');
        else route();
      };
      return;
    }
    const c = S.byId.get(S.order[S.index]);
    const termFirst = S.front === 'term';
    S.deg = S.flipped ? 180 : 0;
    stage.innerHTML = `<div class="scene ${enter ? 'enter' : ''}" id="scene"><div class="card3d" id="card">
      <div class="face front">${termFirst ? faceHTML(c.term, true) : faceHTML(c.definition, false)}</div>
      <div class="face back">${termFirst ? faceHTML(c.definition, false) : faceHTML(c.term, true)}</div>
    </div></div>`;
    setRotation(false);
  }
  renderTally();

  // The answer animation: flip to a full-card result, then slide away. Any input skips it.
  let anim = null;
  const finishAnim = () => {
    if (!anim) return false;
    anim.forEach(clearTimeout);
    anim = null;
    render(true);
    return true;
  };

  function flip() {
    if (finishAnim() || S.index >= S.order.length) return;
    S.flipped = !S.flipped;
    S.deg += 180;
    setRotation(true);
  }

  function resultHTML(dir, prev, next) {
    // an unlearned card is treated as if it started at 50%: 75/100 read as a gain, 0 as a drop
    const before = Math.round(prev ?? 50), after = Math.round(next);
    const kind = after > before ? 'up' : after < before ? 'down' : 'same';
    const arrow = { up: '↑', down: '↓', same: '→' }[kind];
    return [kind, `
      <div class="r-body">
        <div class="r-score">${after}%</div>
        <div class="r-change">${arrow} from ${prev == null ? 'Unlearned' : before + '%'}</div>
        <div class="r-bar"><div style="width:${after}%"></div></div>
      </div>`];
  }

  function answer(dir) {
    finishAnim();
    skipMissing();
    if (S.index >= S.order.length) return;
    const cardId = S.order[S.index];
    const c = S.byId.get(cardId);
    const prev = c.score ?? null;
    const next = nextScore(prev, dir);
    c.score = next;
    S.history.stack.push([cardId, prev, dir]);
    if (S.history.stack.length > 500) S.history.stack.shift();
    S.history.counts[dir]++;
    renderTally(dir);
    S.index++;
    S.flipped = false;
    const idx = S.index, hist = structuredClone(S.history);
    save(() => db.answer(id, cardId, next, idx, hist));

    const card = $('#card'), scene = $('#scene');
    if (!showResults() || !card) {
      flash(pct(next));
      render(true);
      return;
    }
    // put the result on whichever face is hidden, then rotate to it
    const hidden = (S.deg / 180) % 2 === 0 ? 'back' : 'front';
    const face = $(`.face.${hidden}`, card);
    const [kind, html] = resultHTML(dir, prev, next);
    face.className = `face ${hidden} result r-${kind}`;
    face.innerHTML = html;
    S.deg += 180;
    setRotation(true);
    anim = [
      setTimeout(() => scene.classList.add(`fly-${dir}`), 700),
      setTimeout(() => { anim = null; render(true); }, 900),
    ];
  }

  function undo() {
    finishAnim();
    const h = S.history.stack.pop();
    if (!h) { flash('Nothing to undo'); return; }
    const [cardId, prev, dir] = h;
    if (dir && S.history.counts[dir] > 0) S.history.counts[dir]--;
    renderTally();
    const c = S.byId.get(cardId);
    if (c) c.score = prev;
    const pos = S.index > 0 ? S.order.lastIndexOf(cardId, S.index - 1) : -1;
    S.index = pos >= 0 ? pos : Math.max(0, S.index - 1);
    S.flipped = false;
    const idx = S.index, hist = structuredClone(S.history);
    save(() => db.answer(id, cardId, prev, idx, hist));
    flash('Undone');
    render(true);
  }

  function reshuffle() {
    finishAnim();
    const done = S.order.slice(0, S.index), rest = shuffle(S.order.slice(S.index));
    S.order = done.concat(rest);
    S.set.round_order = S.order;
    S.flipped = false;
    const order = S.order.slice();
    save(() => db.updateSet(id, { round_order: order }));
    flash('Shuffled');
    render(true);
  }

  function settings() {
    finishAnim();
    openDialog(`<div class="stack"><h2>Settings</h2>
      <label class="check"><input type="checkbox" id="defFirst" ${S.front === 'definition' ? 'checked' : ''}> Definition first</label>
      <label class="check"><input type="checkbox" id="showRes" ${showResults() ? 'checked' : ''}> Show score after each card</label>
      <button id="cls">Done</button></div>`, (d) => {
      $('#defFirst', d).onchange = (e) => {
        S.front = e.target.checked ? 'definition' : 'term';
        S.set.front = S.front;
        save(() => db.updateSet(id, { front: S.front }));
        S.flipped = false;
        render();
      };
      $('#showRes', d).onchange = (e) => localStorage.setItem('showResults', e.target.checked ? '1' : '0');
      $('#cls', d).onclick = () => d.close();
    });
  }

  $('#undo').onclick = (e) => { e.currentTarget.blur(); undo(); };
  $('#shuf').onclick = (e) => { e.currentTarget.blur(); reshuffle(); };
  $('#gear').onclick = (e) => { e.currentTarget.blur(); settings(); };

  keyHandler = (e) => {
    if (dlg.open || e.target.matches?.('input, textarea, select')) return;
    const dirs = { ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left' };
    let handled = true;
    if (dirs[e.key]) { if (!e.repeat) answer(dirs[e.key]); }
    else if (e.key === ' ') { if (!e.repeat) flip(); }
    else if (e.key === 'Backspace' || (e.key.toLowerCase() === 'z' && !e.altKey && !e.metaKey && !e.ctrlKey) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z')) undo();
    else handled = false;
    if (handled) { e.preventDefault(); document.activeElement?.blur?.(); }
  };

  // Touch / mouse: tap flips, swipe answers. Dragging moves the whole card.
  let start = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('button, a')) return;
    if (finishAnim()) return;
    const scene = $('#scene');
    if (!scene) return;
    start = { x: e.clientX, y: e.clientY, t: performance.now(), scene };
    stage.setPointerCapture(e.pointerId);
    scene.style.transition = 'none';
  });
  stage.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start.scene.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx / 25}deg)`;
    // Tint the card with the answer it will give once the drag is far enough.
    const dir = Math.max(Math.abs(dx), Math.abs(dy)) >= 30 ? swipeDir(dx, dy) : '';
    if (dir !== (start.scene.dataset.dir || '')) start.scene.dataset.dir = dir;
  });
  const end = (e, cancelled) => {
    if (!start) return;
    const { scene, t } = start;
    const quick = performance.now() - t < 250;
    const dx = e.clientX - start.x, dy = e.clientY - start.y, dist = Math.max(Math.abs(dx), Math.abs(dy));
    start = null;
    scene.style.transition = '';
    scene.style.transform = '';
    delete scene.dataset.dir;
    if (cancelled || dist < 8) { if (!cancelled) flip(); return; }
    // Swipe: a 30px drag, or a quick 12px flick.
    if (dist < (quick ? 12 : 30)) return;
    hapticDue = true;
    answer(swipeDir(dx, dy));
  };
  // iOS only lets the switch trick tick from touchend/click, which arrive just after pointerup.
  let hapticDue = false;
  stage.addEventListener('touchend', () => { if (hapticDue) { hapticDue = false; haptic(); } });
  stage.addEventListener('click', () => { if (hapticDue) { hapticDue = false; haptic(); } });
  stage.addEventListener('pointerup', (e) => end(e, false));
  stage.addEventListener('pointercancel', (e) => end(e, true));

  render();
}

/* ---------- boot ---------- */
route();
