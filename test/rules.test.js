// Tests des règles de tirage : node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const { server, createSession, newRound, roundStatus, snapshot } = require('../server.js');

// Session factice : joueurs connectés et lancers imposés
function setup(rule, rolls, { target } = {}) {
  const s = createSession();
  for (const pid of Object.keys(rolls)) s.players.set(pid, { id: pid, name: pid, conns: 1 });
  s.round = newRound(1, rule);
  if (target != null) s.round.target = target;
  for (const [pid, value] of Object.entries(rolls)) if (value != null) s.round.rolls.set(pid, { value });
  return s;
}

test('plus haut : le meilleur est désigné', () => {
  const s = setup({ type: 'high', count: 1 }, { a: 12, b: 87, c: 40 });
  const st = roundStatus(s);
  assert.equal(st.complete, true);
  assert.deepEqual(st.designated, ['b']);
  assert.deepEqual(st.tied, []);
});

test('plus bas : le plus petit est désigné', () => {
  const s = setup({ type: 'low', count: 1 }, { a: 12, b: 87, c: 3 });
  assert.deepEqual(roundStatus(s).designated, ['c']);
});

test('N désignés : les 3 plus hauts', () => {
  const s = setup({ type: 'high', count: 3 }, { a: 10, b: 90, c: 50, d: 70, e: 20 });
  assert.deepEqual(roundStatus(s).designated, ['b', 'd', 'c']);
});

test('N supérieur au nombre de joueurs : tout le monde', () => {
  const s = setup({ type: 'low', count: 5 }, { a: 10, b: 90 });
  assert.deepEqual(roundStatus(s).designated, ['a', 'b']);
});

test('égalité à la dernière place : les assurés passent, les ex æquo au départage', () => {
  const s = setup({ type: 'high', count: 2 }, { a: 95, b: 60, c: 60, d: 10 });
  const st = roundStatus(s);
  assert.deepEqual(st.designated, ['a']);
  assert.deepEqual(st.tied.sort(), ['b', 'c']);
  assert.equal(st.tiedSlots, 1);
});

test('égalité qui tient dans les places : pas de départage', () => {
  const s = setup({ type: 'high', count: 3 }, { a: 95, b: 60, c: 60, d: 10 });
  const st = roundStatus(s);
  assert.deepEqual(st.designated.sort(), ['a', 'b', 'c']);
  assert.deepEqual(st.tied, []);
});

test('cible : la plus proche gagne, égalité à distance égale', () => {
  assert.deepEqual(roundStatus(setup({ type: 'target', count: 1 }, { a: 30, b: 48, c: 90 }, { target: 50 })).designated, ['b']);
  const st = roundStatus(setup({ type: 'target', count: 1 }, { a: 45, b: 55, c: 90 }, { target: 50 }));
  assert.deepEqual(st.tied.sort(), ['a', 'b']);
});

test('cible visible dès le début, classement provisoire pendant la manche', () => {
  const s = setup({ type: 'target', count: 1 }, { a: 30, b: null }, { target: 50 });
  const snap = snapshot(s).round;
  assert.equal(snap.complete, false);
  assert.equal(snap.target, 50);
  assert.deepEqual(snap.designated, ['a']);
});

test('manche incomplète tant qu\'un joueur connecté n\'a pas lancé', () => {
  const s = setup({ type: 'high', count: 1 }, { a: 30, b: null });
  assert.equal(roundStatus(s).complete, false);
  s.players.get('b').conns = 0; // parti : on ne l'attend plus
  assert.equal(roundStatus(s).complete, true);
});

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

test('API : règle verrouillée après le premier lancer, lancer refusé si la règle a changé', async (t) => {
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));

  const { body: { id } } = await post('/api/sessions', {});
  const key = 'cle-de-test-0123456789';
  const ac = new AbortController();
  t.after(() => ac.abort());
  const stream = await fetch(`${base}/api/sessions/${id}/stream?key=${key}&name=T`, { signal: ac.signal });
  stream.body.getReader().read();

  // changement de règle avant tout lancer : ok
  assert.equal((await post(`/api/sessions/${id}/rule`, { key, round: 1, type: 'low', count: 2 })).status, 200);
  // lancer avec l'ancienne règle affichée : refusé
  assert.equal((await post(`/api/sessions/${id}/roll`, { key, rule: { type: 'high', count: 1 } })).status, 409);
  // lancer avec la bonne règle : ok
  assert.equal((await post(`/api/sessions/${id}/roll`, { key, rule: { type: 'low', count: 2 } })).status, 200);
  // la règle est maintenant verrouillée
  assert.equal((await post(`/api/sessions/${id}/rule`, { key, round: 1, type: 'high', count: 1 })).status, 409);
  // la nouvelle manche garde la règle
  assert.equal((await post(`/api/sessions/${id}/new-round`, { key, round: 1, mode: 'new' })).status, 200);
  assert.equal((await post(`/api/sessions/${id}/rule`, { key, round: 2, type: 'target' })).status, 200);
  // changer seulement le nombre de désignés garde la cible affichée
  const { sessions } = require('../server.js');
  const before = sessions.get(id).round.target;
  assert.equal((await post(`/api/sessions/${id}/rule`, { key, round: 2, type: 'target', count: 3 })).status, 200);
  assert.equal(sessions.get(id).round.target, before);
});

test('départage : seuls les ex æquo relancent, pour les places restantes', () => {
  const s = setup({ type: 'high', count: 2 }, { a: 95, b: 60, c: 60, d: 10 });
  const st = roundStatus(s);
  s.round = newRound(2, s.round.rule, { eligible: st.tied, secured: st.designated, need: st.tiedSlots });
  s.round.rolls.set('b', { value: 20 });
  s.round.rolls.set('c', { value: 80 });
  const fin = roundStatus(s);
  assert.equal(fin.complete, true);
  assert.deepEqual(fin.designated, ['a', 'c']);
});

test('manche figée : un retardataire ne change plus le résultat', () => {
  const s = setup({ type: 'target', count: 1 }, { a: 30, b: 90 }, { target: 50 });
  assert.equal(snapshot(s).round.complete, true); // figée ici
  s.players.set('late', { id: 'late', name: 'late', conns: 1 });
  const snap = snapshot(s).round;
  assert.equal(snap.complete, true);
  assert.deepEqual(snap.waiting, []);
  assert.deepEqual(snap.designated, ['a']);
});

test('liste des joueurs attendus', () => {
  const s = setup({ type: 'target', count: 1 }, { a: 80, b: null, c: 10 }, { target: 50 });
  assert.deepEqual(snapshot(s).round.waiting, ['b']);
});

test('API : TERMINER révèle sans attendre les absents, puis plus aucun lancer', async (t) => {
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  const { body: { id } } = await post('/api/sessions', {});
  const keys = ['cle-terminer-a-00000', 'cle-terminer-b-00000', 'cle-terminer-absent'];
  const ac = new AbortController();
  t.after(() => ac.abort());
  for (const k of keys) (await fetch(`${base}/api/sessions/${id}/stream?key=${k}&name=X`, { signal: ac.signal })).body.getReader().read();
  await new Promise((r) => setTimeout(r, 100));

  assert.equal((await post(`/api/sessions/${id}/close`, { key: keys[0], round: 1 })).status, 409); // personne n'a lancé
  await post(`/api/sessions/${id}/rule`, { key: keys[0], round: 1, type: 'target', count: 1 });
  await post(`/api/sessions/${id}/roll`, { key: keys[0] });
  await post(`/api/sessions/${id}/roll`, { key: keys[1] });
  assert.equal((await post(`/api/sessions/${id}/close`, { key: keys[1], round: 1 })).status, 200);
  assert.equal((await post(`/api/sessions/${id}/close`, { key: keys[1], round: 1 })).status, 409); // déjà terminée
  assert.equal((await post(`/api/sessions/${id}/roll`, { key: keys[2] })).status, 409); // trop tard
});
