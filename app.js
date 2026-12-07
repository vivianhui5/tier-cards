import * as db from './db.js';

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
  return bar + `<div class="legend">${BUCKETS.map(([k, l]) => `<span><i class="${k}"></i>${l}: ${fmt(counts[k])}</span>`).join('')}</div>`;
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

async function route() {
  keyHandler = null;
  document.body.classList.remove('studying');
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
  else if (Date.now() - hiddenAt > 3000 && pending === 0 && !dlg.open && !$('textarea, input:focus')) route();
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
    ${db.demo ? '<div class="banner">Demo mode: data is saved only in this browser. Add your Supabase keys to config.js to sync across devices.</div>' : ''}
    <div class="row between"><h1>Your sets</h1><a class="btn primary" href="#/new">+ New set</a></div>
    ${sets.length ? sets.map((s) => {
      const sc = bySet.get(s.id) || [];
      const n = s.round_order?.length || 0;
      const round = !n ? `<div class="small muted">No round in progress</div>`
        : s.round_index >= n ? `<div class="small muted">Last round finished · ${fmt(n)} cards</div>`
        : `<div class="round">
            <div class="row between small"><span>Current round <span class="muted">· cards ≤ ${s.round_threshold}%</span></span>
              <span class="num">${fmt(s.round_index + 1)} / ${fmt(n)}</span></div>
            <div class="progbar"><div style="width:${(s.round_index / n) * 100}%"></div></div></div>`;
      return `<a class="panel setcard" href="#/set/${s.id}">
        <div class="row between"><span class="setname">${esc(s.name)}</span><span class="small muted">${fmt(sc.length)} cards</span></div>
        ${round}
        <div class="small muted" style="margin-top:12px">All cards</div>${distHTML(sc, true)}</a>`;
    }).join('') : `<div class="panel" style="margin-top:12px"><h2>Create your first set</h2>
      <p class="muted small">Paste terms from Quizlet or a spreadsheet, or upload a CSV.</p><a class="btn primary" href="#/new">+ New set</a></div>`}
    <p class="small muted" style="margin-top:28px">${db.demo ? 'Demo mode' : '<a href="#" id="out">Lock</a>'}</p>`;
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
    <a href="${set ? `#/set/${set.id}` : '#/'}" class="small">‹ ${set ? esc(set.name) : 'Your sets'}</a>
    <h1 style="margin:6px 0 14px">${set ? 'Add cards' : 'New set'}</h1>
    <div class="stack">
      ${set ? '' : '<input type="text" id="name" placeholder="Set name, like GRE vocab" required>'}
      <p class="small muted" style="margin-bottom:0">One card per line: term, then a tab or comma, then the definition. Quizlet's export (tab between term and definition) works as is.</p>
      <textarea id="txt" placeholder="ubiquitous\tpresent everywhere&#10;laconic,using very few words"></textarea>
      <div class="row">
        <label class="btn">Upload CSV / TXT<input type="file" id="file" accept=".csv,.tsv,.txt,text/*" hidden></label>
        <label class="check"><input type="checkbox" id="hdr"> First row is a header</label>
        <label class="check"><input type="checkbox" id="swap"> Swap term and definition</label>
      </div>
      <div id="prev"></div>
      <div class="row"><button class="primary" id="go">${set ? 'Add cards' : 'Create set'}</button><span id="msg" class="small"></span></div>
    </div>`;
  const txt = $('#txt'), msg = $('#msg');
  const opts = () => ({ header: $('#hdr').checked, swap: $('#swap').checked });
  const preview = () => {
    const { cards, skipped } = parseCards(txt.value, opts());
    $('#prev').innerHTML = !txt.value.trim() ? '' : `
      <p class="small"><strong>${fmt(cards.length)} cards found</strong>${skipped ? ` · <span class="err">${skipped} lines skipped (no tab or comma)</span>` : ''}</p>
      <table class="preview">${cards.slice(0, 5).map((c) => `<tr><td>${esc(c.term)}</td><td class="muted">${esc(c.definition)}</td></tr>`).join('')}</table>
      ${cards.length > 5 ? `<p class="small muted">…and ${fmt(cards.length - 5)} more</p>` : ''}`;
  };
  txt.oninput = preview; $('#hdr').onchange = preview; $('#swap').onchange = preview;
  $('#file').onchange = async (e) => { const f = e.target.files[0]; if (f) { txt.value = await f.text(); preview(); } };
  $('#go').onclick = async () => {
    const name = set ? null : $('#name').value.trim();
    const { cards } = parseCards(txt.value, opts());
    if (!set && !name) { msg.className = 'err'; msg.textContent = 'Give the set a name first.'; return; }
    if (!cards.length) { msg.className = 'err'; msg.textContent = 'Paste or upload some cards first.'; return; }
    $('#go').disabled = true; msg.className = 'small muted'; msg.textContent = `Saving ${fmt(cards.length)} cards…`;
    try {
      const target = set || (await db.createSet(name));
      await db.addCards(target.id, cards);
      location.hash = `#/set/${target.id}`;
    } catch (e) { $('#go').disabled = false; msg.className = 'err'; msg.textContent = e.message; }
  };
}

/* ---------- set page ---------- */
const includeNew = (setId) => localStorage.getItem(`includeNew-${setId}`) !== '0';
const inRound = (c, threshold, withNew) => (c.score == null ? withNew : c.score <= threshold);

async function startRound(set, cards, threshold, doShuffle, withNew = true) {
  const pool = cards.filter((c) => inRound(c, threshold, withNew)).map((c) => c.id);
  if (!pool.length) return false;
  if (doShuffle) shuffle(pool);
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
  let withNew = includeNew(set.id);
  const countAt = (t) => cards.filter((c) => inRound(c, t, withNew)).length;

  app.innerHTML = `
    <a href="#/" class="small">‹ Your sets</a>
    <div class="row between" style="margin:6px 0 4px"><h1 id="title">${esc(set.name)}</h1>
      <div class="row"><a class="btn" href="#/add/${set.id}">+ Add cards</a><button class="icon" id="more" aria-label="More">•••</button></div></div>
    <p class="small muted" style="margin:0">${fmt(cards.length)} cards</p>
    ${distHTML(cards.map((c) => c.score), true)}

    <div class="panel stack" style="margin-top:16px">
      ${active ? `<div class="row between"><div><strong>Round in progress</strong>
          <div class="small muted">Card ${fmt(set.round_index + 1)} of ${fmt(n)} · cards at or below ${set.round_threshold}%</div></div>
          <a class="btn primary" href="#/study/${set.id}">Continue</a></div>
        <details id="newround"><summary class="small muted" style="cursor:pointer">Start a new round instead</summary><div class="stack" style="margin-top:10px" id="rc"></div></details>`
      : `<div id="rc" class="stack"></div>`}
    </div>

    <div class="row" style="margin-top:22px">
      <h2 class="grow" style="margin:0">Cards</h2>
      <select id="sort" style="width:auto"><option value="pos">Original order</option><option value="low">Lowest score first</option>
        <option value="high">Highest score first</option><option value="az">A–Z</option></select>
    </div>
    <input type="search" id="q" placeholder="Search cards" style="margin-top:8px">
    <div class="cardlist" id="list"></div>`;

  // round controls
  const rc = $('#rc');
  rc.innerHTML = `
    <div class="row between"><strong>Study cards at or below <span id="tv">${threshold}</span>%</strong><span class="small muted" id="tc"></span></div>
    <input type="range" id="t" min="0" max="100" step="5" value="${threshold}">
    <label class="check"><input type="checkbox" id="nw" ${withNew ? 'checked' : ''}> Include unlearned cards</label>
    <div class="row between"><label class="check"><input type="checkbox" id="sh" checked> Shuffle</label>
      <button class="primary" id="start">Start flashcards</button></div>
    <p id="rmsg" class="err" hidden></p>`;
  const upd = () => { $('#tv').textContent = threshold; $('#tc').textContent = `${fmt(countAt(threshold))} cards`; };
  upd();
  $('#t').oninput = (e) => { threshold = Number(e.target.value); upd(); };
  $('#nw').onchange = (e) => { withNew = e.target.checked; localStorage.setItem(`includeNew-${set.id}`, withNew ? '1' : '0'); upd(); };
  $('#start').onclick = async () => {
    if (active && !confirm('Start a new round? Your place in the current round will be lost (scores are kept).')) return;
    if (!(await startRound(set, cards, threshold, $('#sh').checked, withNew))) {
      $('#rmsg').hidden = false; $('#rmsg').textContent = 'No cards match. Raise the score or include unlearned cards.';
    }
  };

  // card list
  const renderList = () => {
    const q = $('#q').value.trim().toLowerCase();
    let list = q ? cards.filter((c) => (c.term + '\n' + c.definition).toLowerCase().includes(q)) : [...cards];
    const sort = $('#sort').value;
    if (sort === 'low') list.sort((a, b) => (a.score ?? -1) - (b.score ?? -1));
    if (sort === 'high') list.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    if (sort === 'az') list.sort((a, b) => a.term.localeCompare(b.term));
    $('#list').innerHTML = list.map((c) => `
      <div class="cl-row" data-id="${c.id}">
        <div class="term">${esc(c.term)}</div><div class="def">${esc(c.definition)}</div>
        <span class="pill"><span class="dot ${bucket(c.score)}"></span>${c.score == null ? 'Unlearned' : pct(c.score)}</span>
        <div class="acts"><button data-a="edit" title="Edit">Edit</button><button data-a="reset" title="Reset to unlearned">Reset</button><button data-a="del" title="Delete">✕</button></div>
      </div>`).join('') || '<p class="muted small pad">No cards match.</p>';
  };
  renderList();
  $('#q').oninput = renderList;
  $('#sort').onchange = renderList;
  $('#list').onclick = async (e) => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    const card = cards.find((c) => c.id === Number(e.target.closest('.cl-row').dataset.id));
    if (a === 'del') {
      if (!confirm(`Delete “${card.term}”?`)) return;
      await db.deleteCard(card.id);
      cards.splice(cards.indexOf(card), 1);
      renderList();
    } else if (a === 'reset') {
      await db.updateCard(card.id, { score: null });
      card.score = null;
      renderList();
    } else if (a === 'edit') {
      openDialog(`<form method="dialog" class="stack"><h2>Edit card</h2>
        <label class="small muted">Term</label><textarea name="t">${esc(card.term)}</textarea>
        <label class="small muted">Definition</label><textarea name="d">${esc(card.definition)}</textarea>
        <div class="row"><button class="primary" value="save">Save</button><button value="cancel">Cancel</button></div></form>`, (d) => {
        $('form', d).onsubmit = async (ev) => {
          if (ev.submitter?.value !== 'save') return;
          card.term = $('[name=t]', d).value.trim();
          card.definition = $('[name=d]', d).value.trim();
          await db.updateCard(card.id, { term: card.term, definition: card.definition });
          renderList();
        };
      });
    }
  };

  // more menu
  $('#more').onclick = () => openDialog(`<div class="stack"><h2>${esc(set.name)}</h2>
      <button id="ren">Rename set</button>
      <button id="rst">Reset all cards to unlearned</button>
      <button id="del" class="danger">Delete set</button>
      <button id="cls">Close</button></div>`, (d) => {
    $('#cls', d).onclick = () => d.close();
    $('#ren', d).onclick = async () => {
      const name = prompt('Set name', set.name)?.trim();
      if (!name) return;
      await db.updateSet(set.id, { name });
      d.close(); route();
    };
    $('#rst', d).onclick = async () => {
      if (!confirm(`Reset all ${fmt(cards.length)} cards back to unlearned?`)) return;
      await db.resetScores(set.id);
      d.close(); route();
    };
    $('#del', d).onclick = async () => {
      if (!confirm(`Delete “${set.name}” and all ${fmt(cards.length)} cards? This can't be undone.`)) return;
      await db.deleteSet(set.id);
      d.close(); location.hash = '#/';
    };
  });
}

/* ---------- study ---------- */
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
      <div class="right"><button id="shuf">Shuffle</button><button class="icon" id="gear" aria-label="Settings" style="font-size:18px;line-height:1;padding:6px 10px">⚙︎</button></div>
    </div>
    <div class="progbar"><div id="pb"></div></div>
    <div class="tally" id="tally"></div>
    <div class="stage" id="stage"></div>
    <div class="study-bottom">
      <button id="undo">↶ Undo</button>
      <div class="keys"><span class="kb"><kbd>→</kbd>knew <kbd>↑</kbd>barely <kbd>↓</kbd>mostly not <kbd>←</kbd>didn't <kbd>space</kbd>flip</span>
        <span class="touch">Tap to flip · swipe → ↑ ↓ ←</span></div>
    </div>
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
      <div class="tile t-${d} ${d === bump ? 'bump' : ''}">
        <span class="t-n">${fmt(S.history.counts[d])}</span>
        <span class="t-l">${ARROW[d]} ${TARGET[d]}%</span>
      </div>`).join('');
  }

  const fontSize = (text, isTerm) => (text.length > 400 ? 15 : text.length > 200 ? 17 : text.length > 80 ? 20 : isTerm ? 32 : 24);
  const faceHTML = (label, text, isTerm) =>
    `<div class="side">${label}</div><div class="text" style="font-size:${fontSize(text, isTerm)}px">${esc(text)}</div>`;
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
      ? `${fmt(S.index + 1)} / ${fmt(n)}<small>≤ ${S.set.round_threshold}%</small>`
      : `${fmt(n)} / ${fmt(n)}<small>done</small>`;
    $('#pb').style.width = `${(S.index / n) * 100}%`;
    if (S.index >= n) {
      const scores = S.order.filter((i) => S.byId.has(i)).map((i) => S.byId.get(i).score);
      stage.innerHTML = `<div class="card summary">
        <h1>Round complete</h1><p class="muted" style="margin:0">${fmt(scores.length)} cards studied</p>
        <div style="width:100%;max-width:420px">${distHTML(scores, true)}</div>
        <div class="row" style="justify-content:center"><a class="btn" href="#/set/${id}">Back to set</a>
        <button class="primary" id="again">New round (≤ ${S.set.round_threshold}%)</button></div></div>`;
      $('#again').onclick = async () => {
        if (!(await startRound(S.set, [...S.byId.values()], S.set.round_threshold, true, includeNew(S.set.id)))) flash('No cards left at that score');
        else route();
      };
      return;
    }
    const c = S.byId.get(S.order[S.index]);
    const termFirst = S.front === 'term';
    S.deg = S.flipped ? 180 : 0;
    stage.innerHTML = `<div class="scene ${enter ? 'enter' : ''}" id="scene"><div class="card3d" id="card">
      <div class="face front">${termFirst ? faceHTML('Term', c.term, true) : faceHTML('Definition', c.definition, false)}</div>
      <div class="face back">${termFirst ? faceHTML('Definition', c.definition, false) : faceHTML('Term', c.term, true)}</div>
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
    // an unlearned card is treated as if it started at 100%, so anything short of "knew it" reads as a drop
    const before = Math.round(prev ?? 100), after = Math.round(next);
    const kind = after > before ? 'up' : after < before ? 'down' : 'same';
    const arrow = { up: '↑', down: '↓', same: '→' }[kind];
    return [kind, `
      <div class="side">${LABEL[dir]}</div>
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
      flash(`${LABEL[dir]} · ${pct(next)}`);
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
    flash(`Undone · back to ${prev == null ? 'Unlearned' : pct(prev)}`);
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
    flash(`Shuffled ${fmt(rest.length)} remaining cards`);
    render(true);
  }

  function settings() {
    finishAnim();
    openDialog(`<div class="stack"><h2>Settings</h2>
      <label class="check"><input type="checkbox" id="defFirst" ${S.front === 'definition' ? 'checked' : ''}> Show definition first</label>
      <label class="check"><input type="checkbox" id="showRes" ${showResults() ? 'checked' : ''}> Show the score after each card</label>
      <p class="small muted">Keys: → knew it (100%), ↑ barely knew (75%), ↓ mostly didn't (50%), ← didn't know (0%).
        An unlearned card jumps straight to that score; after that, the new score is the average of the old score and that number.
        Space or tap flips. Z or Backspace undoes. On a phone, swipe in the same directions.</p>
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
    start = { x: e.clientX, y: e.clientY, scene };
    stage.setPointerCapture(e.pointerId);
    scene.style.transition = 'none';
  });
  stage.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start.scene.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx / 25}deg)`;
  });
  const end = (e, cancelled) => {
    if (!start) return;
    const { scene } = start;
    const dx = e.clientX - start.x, dy = e.clientY - start.y, dist = Math.max(Math.abs(dx), Math.abs(dy));
    start = null;
    scene.style.transition = '';
    scene.style.transform = '';
    if (cancelled || dist < 10) { if (!cancelled) flip(); return; }
    if (dist < 60) return;
    answer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
  };
  stage.addEventListener('pointerup', (e) => end(e, false));
  stage.addEventListener('pointercancel', (e) => end(e, true));

  render();
}

/* ---------- boot ---------- */
route();
