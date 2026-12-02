// Pixel Roll — serveur sans dépendance (Node >= 18)
// - Sessions en mémoire, identifiées par un code court partageable
// - Synchronisation temps réel via Server-Sent Events
// - Les tirages sont générés côté serveur (crypto.randomInt) : personne ne peut tricher

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // session supprimée après 12h sans activité ni connexion
const MAX_SESSIONS = 5000;
const MAX_PLAYERS = 50;
const HISTORY_SIZE = 10;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans caractères ambigus
// Règles : qui est désigné à la fin de la manche
//   high   : les plus hauts      low : les plus bas
//   target : les plus proches d'une cible tirée au hasard, affichée dès qu'on choisit la règle
const RULE_TYPES = ['high', 'low', 'target'];
const MAX_COUNT = 20; // nombre de désignés par manche
const DEFAULT_RULE = { type: 'high', count: 1 };

/** @type {Map<string, Session>} */
const sessions = new Map();

// ---------------------------------------------------------------------------
// Modèle
// ---------------------------------------------------------------------------

function newCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
  } while (sessions.has(code));
  return code;
}

function createSession() {
  const id = newCode();
  const session = {
    id,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    players: new Map(), // pid -> { id, name, conns, joinedAt }
    round: newRound(1, DEFAULT_RULE),
    history: [], // manches archivées (voir archiveRound)
    clients: new Set(), // { res, pid }
    seq: 0,
  };
  sessions.set(id, session);
  return session;
}

// Un départage ne fait relancer que les ex æquo (eligible) pour les places restantes (need) ;
// ceux déjà assurés d'être désignés (secured) ne relancent pas.
function newRound(n, rule, { eligible = null, secured = [], need = rule.count } = {}) {
  return {
    n,
    rule,
    eligible,
    secured,
    need,
    target: rule.type === 'target' ? crypto.randomInt(0, 101) : null,
    // Manche figée dès que le résultat est connu (tout le monde a lancé, ou TERMINER) :
    // plus aucun lancer accepté, un retardataire attend la manche suivante.
    closed: false,
    rolls: new Map(), // pid -> { value, at }
    startedAt: Date.now(),
  };
}

// L'identifiant public d'un joueur est dérivé de sa clé secrète :
// les autres ne voient que le pid et ne peuvent pas jouer à sa place.
function pidFromKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
}

function cleanName(name) {
  const n = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 16);
  return n || 'JOUEUR';
}

function isEligible(session, pid) {
  const { eligible } = session.round;
  return !eligible || eligible.includes(pid);
}

// Plus la clé est petite, meilleur est le lancer selon la règle
function rankKey(round, value) {
  if (round.rule.type === 'low') return value;
  if (round.rule.type === 'target') return Math.abs(value - round.target);
  return -value;
}

function roundStatus(session) {
  const { round } = session;

  // Manche terminée quand tous les joueurs connectés et éligibles ont lancé
  const waiting = [...session.players.values()].filter(
    (p) => p.conns > 0 && isEligible(session, p.id) && !round.rolls.has(p.id)
  );
  const complete = round.closed || (round.rolls.size > 0 && waiting.length === 0);

  const ranked = [...round.rolls.entries()]
    .map(([pid, r]) => ({ pid, key: rankKey(round, r.value) }))
    .sort((a, b) => a.key - b.key);

  // On prend les `need` meilleurs. Si des ex æquo se disputent la dernière place,
  // ceux qui sont devant sont assurés et les ex æquo iront au départage.
  const need = Math.min(round.need, ranked.length);
  let picked = [];
  let tied = [];
  let tiedSlots = 0;
  if (need > 0) {
    const cut = ranked[need - 1].key;
    const sure = ranked.filter((r) => r.key < cut);
    const edge = ranked.filter((r) => r.key === cut);
    if (sure.length + edge.length <= need) {
      picked = [...sure, ...edge];
    } else {
      picked = sure;
      tied = edge;
      tiedSlots = need - sure.length;
    }
  }

  return {
    complete,
    waiting: round.closed ? [] : waiting.map((p) => p.id),
    designated: [...round.secured, ...picked.map((r) => r.pid)],
    tied: tied.map((r) => r.pid),
    tiedSlots,
  };
}

function snapshot(session) {
  const { round } = session;
  const status = roundStatus(session);
  if (status.complete) round.closed = true;
  return {
    id: session.id,
    seq: session.seq,
    round: {
      n: round.n,
      tiebreak: !!round.eligible,
      eligible: round.eligible,
      rule: round.rule,
      need: round.need,
      secured: round.secured,
      rolls: Object.fromEntries([...round.rolls.entries()].map(([pid, r]) => [pid, r.value])),
      complete: status.complete,
      waiting: status.waiting,
      target: round.target,
      designated: status.designated,
      tied: status.tied,
      tiedSlots: status.tiedSlots,
    },
    players: [...session.players.values()]
      // on garde les joueurs connectés + ceux qui participent à la manche
      .filter(
        (p) =>
          p.conns > 0 ||
          round.rolls.has(p.id) ||
          (round.eligible || []).includes(p.id) ||
          round.secured.includes(p.id)
      )
      .map((p) => ({ id: p.id, name: p.name, online: p.conns > 0 })),
    history: session.history,
  };
}

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(session, event, data) {
  for (const c of session.clients) send(c.res, event, data);
}

function broadcastState(session) {
  session.seq++;
  session.lastActivity = Date.now();
  const state = snapshot(session);
  broadcast(session, 'state', state);
}

function archiveRound(session) {
  const { round } = session;
  if (round.rolls.size === 0) return;
  const { designated, tied } = roundStatus(session);
  const who = (id) => ({ id, name: session.players.get(id)?.name || '???', value: round.rolls.get(id)?.value ?? null });
  session.history.unshift({
    n: round.n,
    tiebreak: !!round.eligible,
    rule: round.rule,
    target: round.target,
    designated: designated.map(who),
    tied: tied.map(who),
    players: round.rolls.size,
  });
  session.history.length = Math.min(session.history.length, HISTORY_SIZE);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 10_000) {
        reject(new Error('payload trop gros'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON invalide'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  // Toutes les routes non-fichier renvoient l'app (SPA) : /, /s/CODE…
  let file = pathname === '/' || pathname.startsWith('/s/') ? '/index.html' : pathname;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

function handleStream(req, res, session, url) {
  const key = url.searchParams.get('key');
  if (!key || key.length < 16) return json(res, 400, { error: 'clé manquante' });

  const pid = pidFromKey(key);
  let player = session.players.get(pid);
  if (!player) {
    if (session.players.size >= MAX_PLAYERS) return json(res, 403, { error: 'session pleine' });
    player = { id: pid, name: cleanName(url.searchParams.get('name')), conns: 0, joinedAt: Date.now() };
    session.players.set(pid, player);
  } else if (url.searchParams.get('name')) {
    player.name = cleanName(url.searchParams.get('name'));
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // désactive le buffering derrière nginx
  });
  res.write('retry: 2000\n\n');

  const client = { res, pid };
  session.clients.add(client);
  player.conns++;

  send(res, 'hello', { pid });
  const wasOnline = player.conns > 1;
  if (!wasOnline) broadcast(session, 'join', { pid, name: player.name });
  broadcastState(session);

  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    session.clients.delete(client);
    player.conns = Math.max(0, player.conns - 1);
    if (player.conns === 0) broadcast(session, 'leave', { pid, name: player.name });
    broadcastState(session);
  });
}

async function handleAction(req, res, session, action) {
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
  const pid = pidFromKey(body.key || '');
  const player = session.players.get(pid);
  if (!player) return json(res, 403, { error: 'rejoins la session d’abord' });

  switch (action) {
    case 'roll': {
      if (!isEligible(session, pid)) return json(res, 409, { error: 'pas dans ce départage' });
      if (session.round.rolls.has(pid)) return json(res, 409, { error: 'déjà lancé' });
      if (session.round.closed) return json(res, 409, { error: 'manche terminée' });
      // Le joueur lance sous la règle qu'il voit : si elle vient de changer, on refuse
      const { rule } = session.round;
      if (body.rule && (body.rule.type !== rule.type || Number(body.rule.count) !== rule.count)) {
        return json(res, 409, { error: 'la règle vient de changer' });
      }
      const value = crypto.randomInt(0, 101); // 0..100 inclus
      session.round.rolls.set(pid, { value, at: Date.now() });
      broadcast(session, 'roll', { pid, name: player.name, value, round: session.round.n });
      broadcastState(session);
      return json(res, 200, { value });
    }
    case 'new-round': {
      // Évite les doubles clics simultanés : on ne relance que la manche attendue
      if (Number(body.round) !== session.round.n) return json(res, 409, { error: 'manche déjà changée' });
      const status = roundStatus(session);
      const tiebreak = body.mode === 'tiebreak' && status.tied.length > 0;
      archiveRound(session);
      const prev = session.round;
      session.round = tiebreak
        ? newRound(prev.n + 1, prev.rule, { eligible: status.tied, secured: status.designated, need: status.tiedSlots })
        : newRound(prev.n + 1, prev.rule);
      broadcast(session, 'round', { n: session.round.n, tiebreak, by: player.name });
      broadcastState(session);
      return json(res, 200, { ok: true });
    }
    case 'close': {
      // TERMINER : on n'attend plus ceux qui n'ont pas lancé
      const { round } = session;
      if (Number(body.round) !== round.n) return json(res, 409, { error: 'manche déjà changée' });
      if (round.closed) return json(res, 409, { error: 'manche déjà terminée' });
      if (round.rolls.size === 0) return json(res, 409, { error: 'personne n\u2019a lancé' });
      round.closed = true;
      broadcast(session, 'closed', { by: player.name });
      broadcastState(session);
      return json(res, 200, { ok: true });
    }
    case 'rule': {
      // La règle se choisit avant le premier lancer, puis elle est verrouillée
      const { round } = session;
      if (Number(body.round) !== round.n) return json(res, 409, { error: 'manche déjà changée' });
      if (round.rolls.size > 0 || round.eligible) return json(res, 409, { error: 'règle verrouillée' });
      const type = RULE_TYPES.includes(body.type) ? body.type : round.rule.type;
      const count = Math.min(MAX_COUNT, Math.max(1, Math.floor(Number(body.count)) || round.rule.count));
      session.round = newRound(round.n, { type, count });
      // Seul le nombre de désignés change : on garde la cible déjà affichée
      if (type === 'target' && round.rule.type === 'target') session.round.target = round.target;
      broadcast(session, 'rule', { rule: session.round.rule, by: player.name });
      broadcastState(session);
      return json(res, 200, { ok: true });
    }
    case 'rename': {
      player.name = cleanName(body.name);
      broadcastState(session);
      return json(res, 200, { ok: true });
    }
    default:
      return json(res, 404, { error: 'action inconnue' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;

  try {
    if (pathname === '/api/sessions' && req.method === 'POST') {
      if (sessions.size >= MAX_SESSIONS) return json(res, 503, { error: 'trop de sessions actives' });
      const s = createSession();
      return json(res, 201, { id: s.id });
    }

    const m = pathname.match(/^\/api\/sessions\/([A-Z0-9]{6})(?:\/([a-z-]+))?$/);
    if (m) {
      const session = sessions.get(m[1]);
      if (!session) return json(res, 404, { error: 'session introuvable' });
      const sub = m[2];
      if (!sub && req.method === 'GET') return json(res, 200, { id: session.id });
      if (sub === 'stream' && req.method === 'GET') return handleStream(req, res, session, url);
      if (sub && req.method === 'POST') return handleAction(req, res, session, sub);
      return json(res, 405, { error: 'méthode non autorisée' });
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
    res.writeHead(405).end();
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'erreur serveur' });
  }
});

// Ménage des sessions abandonnées
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.clients.size === 0 && now - s.lastActivity > SESSION_TTL_MS) sessions.delete(id);
  }
}, 10 * 60 * 1000).unref();

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`🎲 Pixel Roll prêt sur http://localhost:${PORT}`);
  });
}

// Exporté pour les tests
module.exports = { server, sessions, createSession, newRound, roundStatus, snapshot };
