// Data layer: Supabase when configured, otherwise a localStorage demo store with the same API.
const { SUPABASE_URL, SUPABASE_ANON_KEY, OWNER_EMAIL } = await import(`./config.js?v=${window.V ?? ''}`);

// ?demo in the URL runs on browser-only sample data (handy for testing without signing in)
export const demo = !SUPABASE_URL || new URLSearchParams(location.search).has('demo');
const SET_COLS = 'id,name,created_at,front,round_threshold,round_order,round_index,round_history';
let sb = null;

export async function init() {
  if (demo) return;
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

function ok({ data, error }) {
  if (error) throw error;
  return data;
}

// Supabase returns at most 1000 rows per request, so page through.
async function all(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = ok(await build().range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/* ---------- local demo store ---------- */
const KEY = 'flashcards-demo';
const load = () => JSON.parse(localStorage.getItem(KEY) || '{"sets":[],"cards":[],"next":1}');
const store = (d) => localStorage.setItem(KEY, JSON.stringify(d));
const clone = (x) => JSON.parse(JSON.stringify(x));
function local(fn) {
  const d = load();
  const r = fn(d);
  store(d);
  return Promise.resolve(clone(r ?? null));
}

/* ---------- auth ---------- */
export async function currentUser() {
  if (demo) return { email: 'demo mode' };
  const { data } = await sb.auth.getSession();
  return data.session?.user ?? null;
}
/* Username login. Everyone shares one password (the owner's). Each username is its own
   Supabase user with its own sets, so progress is kept apart. Supabase needs an email, so a
   username maps to a plus-address on the owner's no-reply address; "vivian" is the owner. */
export const OWNER = 'vivian';
export const cleanName = (u) => u.trim().toLowerCase();
export const validName = (u) => /^[a-z0-9._-]{1,30}$/.test(u);
const emailFor = (u) => (u === OWNER ? OWNER_EMAIL : OWNER_EMAIL.replace('@', `+${u}@`));
export const nameOf = (user) => {
  const m = (user?.email || '').match(/\+([^@]+)@/);
  return m ? m[1] : OWNER;
};

// Sign in; a new username is created on first sign-in, once the password checks out.
export async function signIn(username, password) {
  const u = cleanName(username);
  const first = await sb.auth.signInWithPassword({ email: emailFor(u), password });
  if (!first.error) return;
  if (u === OWNER || !/invalid login/i.test(first.error.message)) throw first.error;
  // Unknown username (or wrong password): check the password against the owner account.
  const check = await sb.auth.signInWithPassword({ email: OWNER_EMAIL, password });
  if (check.error) throw first.error;
  await sb.auth.signOut();
  const made = await sb.auth.signUp({ email: emailFor(u), password });
  if (made.error) throw /already registered/i.test(made.error.message) ? first.error : made.error;
  if (!made.data.session) throw new Error('Account made, but Supabase wants email confirmation. Turn off "Confirm email".');
}
export async function signOut() {
  if (!demo) await sb.auth.signOut();
}

/* ---------- sets ---------- */
export async function listSets() {
  if (demo) return local((d) => [...d.sets].reverse());
  return ok(await sb.from('sets').select(SET_COLS).order('created_at', { ascending: false }));
}
export async function listScores() {
  if (demo) return local((d) => d.cards.map((c) => ({ set_id: c.set_id, score: c.score })));
  return all(() => sb.from('cards').select('set_id,score').order('id'));
}
export async function getSet(id) {
  if (demo) return local((d) => d.sets.find((s) => s.id === id));
  return ok(await sb.from('sets').select(SET_COLS).eq('id', id).single());
}
export async function createSet(name) {
  if (demo)
    return local((d) => {
      const s = { id: d.next++, name, created_at: new Date().toISOString(), front: 'term',
        round_threshold: null, round_order: null, round_index: 0, round_history: [] };
      d.sets.push(s);
      return s;
    });
  return ok(await sb.from('sets').insert({ name }).select(SET_COLS).single());
}
export async function updateSet(id, patch) {
  if (demo) return local((d) => { Object.assign(d.sets.find((s) => s.id === id), patch); });
  ok(await sb.from('sets').update(patch).eq('id', id));
}
export async function deleteSet(id) {
  if (demo) return local((d) => { d.sets = d.sets.filter((s) => s.id !== id); d.cards = d.cards.filter((c) => c.set_id !== id); });
  ok(await sb.from('sets').delete().eq('id', id));
}

/* ---------- cards ---------- */
export async function getCards(setId) {
  if (demo)
    return local((d) => d.cards.filter((c) => c.set_id === setId).sort((a, b) => a.position - b.position || a.id - b.id));
  return all(() => sb.from('cards').select('id,term,definition,score,position')
    .eq('set_id', setId).order('position').order('id'));
}
export async function addCards(setId, cards) {
  if (demo)
    return local((d) => {
      let pos = Math.max(-1, ...d.cards.filter((c) => c.set_id === setId).map((c) => c.position)) + 1;
      for (const c of cards) d.cards.push({ id: d.next++, set_id: setId, term: c.term, definition: c.definition, score: null, position: pos++ });
    });
  const last = ok(await sb.from('cards').select('position').eq('set_id', setId).order('position', { ascending: false }).limit(1));
  let pos = last.length ? last[0].position + 1 : 0;
  const rows = cards.map((c) => ({ set_id: setId, term: c.term, definition: c.definition, position: pos++ }));
  for (let i = 0; i < rows.length; i += 500) ok(await sb.from('cards').insert(rows.slice(i, i + 500)));
}
export async function updateCard(id, patch) {
  if (demo) return local((d) => { Object.assign(d.cards.find((c) => c.id === id), patch); });
  ok(await sb.from('cards').update(patch).eq('id', id));
}
export async function deleteCard(id) {
  if (demo) return local((d) => { d.cards = d.cards.filter((c) => c.id !== id); });
  ok(await sb.from('cards').delete().eq('id', id));
}
export async function resetScores(setId) {
  if (demo) return local((d) => d.cards.forEach((c) => { if (c.set_id === setId) c.score = null; }));
  ok(await sb.from('cards').update({ score: null }).eq('set_id', setId));
}

// Score one card and move the round forward/back in a single call.
export async function answer(setId, cardId, score, index, history) {
  if (demo)
    return local((d) => {
      const c = d.cards.find((x) => x.id === cardId);
      if (c) c.score = score;
      Object.assign(d.sets.find((s) => s.id === setId), { round_index: index, round_history: history });
    });
  ok(await sb.rpc('answer_card', { p_set: setId, p_card: cardId, p_score: score, p_index: index, p_history: history }));
}
