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
    round: newRound(1, null),
    history: [], // [{ n, tiebreak, winners: [{id,name}], value }]
    clients: new Set(), // { res, pid }
    seq: 0,
  };
  sessions.set(id, session);
  return session;
}

function newRound(n, eligible) {
  return { n, eligible, rolls: new Map(), startedAt: Date.now() }; // rolls: pid -> { value, at }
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

function roundStatus(session) {
  const { round } = session;
  const rolls = [...round.rolls.entries()];
  if (rolls.length === 0) return { complete: false, winners: [], top: null };

  const top = Math.max(...rolls.map(([, r]) => r.value));
  const winners = rolls.filter(([, r]) => r.value === top).map(([pid]) => pid);

  // Manche terminée quand tous les joueurs connectés et éligibles ont lancé
  const waiting = [...session.players.values()].filter(
    (p) => p.conns > 0 && isEligible(session, p.id) && !round.rolls.has(p.id)
  );
  return { complete: waiting.length === 0, winners, top };
}

function snapshot(session) {
  const { round } = session;
  const status = roundStatus(session);
  return {
    id: session.id,
    seq: session.seq,
    round: {
      n: round.n,
      tiebreak: !!round.eligible,
      eligible: round.eligible,
      rolls: Object.fromEntries([...round.rolls.entries()].map(([pid, r]) => [pid, r.value])),
      ...status,
    },
    players: [...session.players.values()]
      // on garde les joueurs connectés + ceux qui ont lancé dans la manche
      .filter((p) => p.conns > 0 || round.rolls.has(p.id) || (round.eligible || []).includes(p.id))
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
  const { winners, top } = roundStatus(session);
  session.history.unshift({
    n: round.n,
    tiebreak: !!round.eligible,
    value: top,
    winners: winners.map((id) => ({ id, name: session.players.get(id)?.name || '???' })),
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
      const tiebreak = body.mode === 'tiebreak' && status.winners.length > 1;
      archiveRound(session);
      session.round = newRound(session.round.n + 1, tiebreak ? status.winners : null);
      broadcast(session, 'round', { n: session.round.n, tiebreak, by: player.name });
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

server.listen(PORT, () => {
  console.log(`🎲 Pixel Roll prêt sur http://localhost:${PORT}`);
});
