/* PIXEL ROLL — client
   Vanilla JS, aucune dépendance. Synchronisation via EventSource (SSE). */
(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const PAL = ['#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179',
    '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57'];
  const BRIGHT = ['#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#41a6f6', '#73eff7', '#3b5dc9', '#5d275d'];
  const ROLL_MS = 1500;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // -------------------------------------------------------------------------
  // Identité locale (clé secrète -> le serveur en dérive un id public)
  // -------------------------------------------------------------------------
  const store = {
    get(k, d = null) { try { return localStorage.getItem('pixelroll.' + k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pixelroll.' + k, v); } catch { /* mode privé */ } },
  };
  function randomHex(bytes) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let myKey = store.get('key');
  if (!myKey) { myKey = randomHex(16); store.set('key', myKey); }
  let myName = store.get('name', '');
  let myPid = null;

  // -------------------------------------------------------------------------
  // Sprites pixel art (définis en chaînes, rendus sur canvas)
  // -------------------------------------------------------------------------
  function sprite(rows, colors, scale = 1) {
    const c = document.createElement('canvas');
    c.width = rows[0].length * scale;
    c.height = rows.length * scale;
    const g = c.getContext('2d');
    rows.forEach((row, y) => [...row].forEach((ch, x) => {
      if (ch === '.' || !colors[ch]) return;
      g.fillStyle = colors[ch];
      g.fillRect(x * scale, y * scale, scale, scale);
    }));
    return c;
  }

  const CROWN = sprite([
    '..y...y...y..',
    '.yoy.yoy.yoy.',
    '..y...y...y..',
    '.yy..yyy..yy.',
    '.yyyyyyyyyyy.',
    '.yyrryybbyyy.',
    '.yyrryybbyyy.',
    '.ooooooooooo.',
    '.............',
  ], { y: '#ffcd75', o: '#ef7d57', r: '#b13e53', b: '#41a6f6' });

  const CROWN_URL = CROWN.toDataURL();

  const DIE_LOGO = [
    '..kkkkkkkkkkkk..',
    '.kwwwwwwwwwwwwk.',
    'kwwwwwwwwwwwwwgk',
    'kwwrrwwwwwwrrwgk',
    'kwwrrwwwwwwrrwgk',
    'kwwwwwwwwwwwwwgk',
    'kwwwwwwwwwwwwwgk',
    'kwwwwwwrrwwwwwgk',
    'kwwwwwwrrwwwwwgk',
    'kwwwwwwwwwwwwwgk',
    'kwwwwwwwwwwwwwgk',
    'kwwrrwwwwwwrrwgk',
    'kwwrrwwwwwwrrwgk',
    'kwwwwwwwwwwwwwgk',
    '.kggggggggggggk.',
    '..kkkkkkkkkkkk..',
  ];

  // Avatar 5x5 symétrique déterministe à partir de l'id joueur
  const avatarCache = new Map();
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function avatar(seed) {
    if (avatarCache.has(seed)) return avatarCache.get(seed);
    let h = hashStr(seed);
    const next = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h; };
    const fg = BRIGHT[next() % BRIGHT.length];
    let bg = PAL[[0, 8, 15, 1, 7][next() % 5]];
    const eye = next() % 2 ? '#f4f4f4' : '#1a1c2c';
    const rows = [];
    for (let y = 0; y < 5; y++) {
      let left = '';
      for (let x = 0; x < 3; x++) left += next() % 100 < 55 ? 'f' : '.';
      rows.push(left + left[1] + left[0]);
    }
    // des yeux pour que ça ressemble à un petit monstre
    const r1 = rows[1].split(''); r1[1] = 'e'; r1[3] = 'e'; rows[1] = r1.join('');
    const framed = ['.......', ...rows.map((r) => '.' + r + '.'), '.......'];
    const c = sprite(framed.map((r) => r.replace(/\./g, 'b')), { f: fg, b: bg, e: eye });
    const url = c.toDataURL();
    avatarCache.set(seed, url);
    return url;
  }

  // -------------------------------------------------------------------------
  // Sons 8-bit (WebAudio, générés à la volée)
  // -------------------------------------------------------------------------
  const sfx = (() => {
    let ctx = null;
    let muted = store.get('muted') === '1';
    const unlock = () => {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
      }
      if (ctx.state === 'suspended') ctx.resume();
    };
    ['pointerdown', 'keydown'].forEach((e) => addEventListener(e, unlock, { passive: true }));

    function tone(freq, dur = 0.1, { type = 'square', vol = 0.06, slide = null, delay = 0 } = {}) {
      if (muted || !ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime + delay;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
    }
    function noise(dur = 0.15, vol = 0.08, delay = 0) {
      if (muted || !ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime + delay;
      const len = Math.floor(ctx.sampleRate * dur);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      // bruit "crunchy" façon console : on maintient chaque échantillon plusieurs fois
      let v = 0;
      for (let i = 0; i < len; i++) { if (i % 6 === 0) v = Math.random() * 2 - 1; d[i] = v * (1 - i / len); }
      const s = ctx.createBufferSource();
      const g = ctx.createGain();
      g.gain.value = vol;
      s.buffer = buf;
      s.connect(g).connect(ctx.destination);
      s.start(t);
    }
    const seq = (notes, step = 0.08, opts = {}) => notes.forEach((f, i) => f && tone(f, step * 1.4, { ...opts, delay: i * step }));
    const N = { C4: 262, E4: 330, G4: 392, A4: 440, C5: 523, D5: 587, E5: 659, F5: 698, G5: 784, A5: 880, B5: 988, C6: 1047, E6: 1319, G6: 1568 };

    return {
      unlock,
      get muted() { return muted; },
      toggle() { muted = !muted; store.set('muted', muted ? '1' : '0'); return muted; },
      tick(p = 0) { tone(300 + Math.random() * 500 + p * 300, 0.035, { vol: 0.035 }); },
      click() { tone(880, 0.05, { vol: 0.04 }); tone(1320, 0.05, { vol: 0.03, delay: 0.04 }); },
      reveal(v) {
        noise(0.08, 0.06);
        if (v === 100) {
          seq([N.C5, N.E5, N.G5, N.C6, N.E6, N.G6, N.C6, N.G6], 0.07, { vol: 0.07 });
          seq([N.C4, null, N.G4, null, N.C5], 0.14, { type: 'triangle', vol: 0.12 });
          noise(0.5, 0.05, 0.1);
        } else if (v === 0) {
          tone(440, 0.25, { type: 'sawtooth', vol: 0.05, slide: 220 });
          tone(330, 0.25, { type: 'sawtooth', vol: 0.05, slide: 165, delay: 0.25 });
          tone(220, 0.6, { type: 'sawtooth', vol: 0.06, slide: 55, delay: 0.5 });
        } else {
          const base = 262 * Math.pow(2, v / 50); // plus c'est haut, plus c'est aigu
          seq([base, base * 1.25, base * 1.5], 0.06, { vol: 0.05 });
        }
      },
      win() { seq([N.G4, N.C5, N.E5, N.G5, null, N.E5, N.G5, N.G5, N.G5], 0.1, { vol: 0.06 }); },
      tie() { seq([N.A4, N.A4, null, N.A4, N.F5], 0.11, { vol: 0.05, type: 'triangle' }); },
      join() { seq([N.C5, N.G5], 0.06, { vol: 0.035 }); },
      leave() { seq([N.G5, N.C5], 0.06, { vol: 0.03 }); },
      coin() { tone(N.B5, 0.08, { vol: 0.05 }); tone(N.E6, 0.35, { vol: 0.05, delay: 0.08 }); },
      error() { tone(160, 0.18, { type: 'square', vol: 0.05 }); },
    };
  })();

  // -------------------------------------------------------------------------
  // Fond étoilé + particules (canvas basse résolution, agrandi sans lissage)
  // -------------------------------------------------------------------------
  const PX = 4; // 1 pixel "virtuel" = 4 pixels CSS
  const bg = $('#bg');
  const fx = $('#fx');
  const bgc = bg.getContext('2d');
  const fxc = fx.getContext('2d');
  let W = 0, H = 0;
  let stars = [];
  const particles = [];

  function resize() {
    W = Math.ceil(innerWidth / PX);
    H = Math.ceil(innerHeight / PX);
    bg.width = fx.width = W;
    bg.height = fx.height = H;
    stars = Array.from({ length: Math.floor((W * H) / 220) }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      z: Math.random() < 0.15 ? 2 : 1,
      t: Math.random() * Math.PI * 2,
      c: Math.random() < 0.1 ? '#73eff7' : Math.random() < 0.1 ? '#ffcd75' : '#94b0c2',
    }));
  }
  addEventListener('resize', resize);
  resize();

  function burst(cx, cy, { count = 40, colors = BRIGHT, speed = 3, gravity = 0.12, life = 60, size = 1 } = {}) {
    if (reduceMotion) count = Math.ceil(count / 4);
    const x = cx / PX, y = cy / PX;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = Math.random() * speed + 0.4;
      particles.push({
        x, y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s - speed * 0.6,
        g: gravity,
        life: life * (0.6 + Math.random() * 0.6),
        max: life,
        c: colors[(Math.random() * colors.length) | 0],
        s: size + (Math.random() < 0.25 ? 1 : 0),
      });
    }
  }
  function confettiRain(duration = 2200, colors = BRIGHT) {
    const end = performance.now() + duration;
    const spawn = () => {
      for (let i = 0; i < (reduceMotion ? 1 : 4); i++) {
        particles.push({
          x: Math.random() * W, y: -2,
          vx: (Math.random() - 0.5) * 0.6, vy: Math.random() * 0.8 + 0.4,
          g: 0.01, life: 400, max: 400, sway: Math.random() * 6,
          c: colors[(Math.random() * colors.length) | 0], s: Math.random() < 0.3 ? 2 : 1,
        });
      }
      if (performance.now() < end) requestAnimationFrame(spawn);
    };
    spawn();
  }

  let frame = 0;
  function loop() {
    frame++;
    // étoiles
    bgc.fillStyle = '#1a1c2c';
    bgc.fillRect(0, 0, W, H);
    for (const s of stars) {
      s.y += s.z === 2 ? 0.06 : 0.025;
      if (s.y > H) { s.y = 0; s.x = Math.random() * W; }
      const tw = Math.sin(s.t + frame * 0.03);
      if (tw < -0.6) continue;
      bgc.fillStyle = s.c;
      bgc.fillRect(s.x | 0, s.y | 0, 1, 1);
      if (s.z === 2 && tw > 0.7) {
        bgc.globalAlpha = 0.5;
        bgc.fillRect((s.x | 0) - 1, s.y | 0, 3, 1);
        bgc.fillRect(s.x | 0, (s.y | 0) - 1, 1, 3);
        bgc.globalAlpha = 1;
      }
    }
    // particules
    fxc.clearRect(0, 0, W, H);
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.vy += p.g;
      p.vx *= 0.985;
      p.x += p.vx + (p.sway ? Math.sin((frame + p.sway * 10) * 0.08) * 0.3 : 0);
      p.y += p.vy;
      p.life--;
      if (p.life <= 0 || p.y > H + 4) { particles.splice(i, 1); continue; }
      // clignote en fin de vie
      if (p.life < 15 && p.life % 4 < 2) continue;
      fxc.fillStyle = p.c;
      fxc.fillRect(p.x | 0, p.y | 0, p.s, p.s);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // tremblement d'écran, par paliers de 4px pour rester "pixel"
  function shake(power = 2, duration = 300) {
    if (reduceMotion) return;
    const app = $('#app');
    const end = performance.now() + duration;
    const step = () => {
      const left = end - performance.now();
      if (left <= 0) { app.style.transform = ''; return; }
      const p = Math.ceil(power * (left / duration));
      const dx = (Math.round(Math.random() * 2 - 1) * p) * PX;
      const dy = (Math.round(Math.random() * 2 - 1) * p) * PX;
      app.style.transform = `translate(${dx}px, ${dy}px)`;
      setTimeout(step, 40);
    };
    step();
  }
  function flash() {
    if (reduceMotion) return;
    const f = $('#flash');
    f.classList.remove('on');
    void f.offsetWidth;
    f.classList.add('on');
  }

  // -------------------------------------------------------------------------
  // UI utilitaires
  // -------------------------------------------------------------------------
  function toast(text, ms = 2200) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    $('#toasts').append(el);
    const box = $('#toasts');
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
  }
  function show(view) {
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== view;
  }
  function restart(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }
  const upper = (s) => String(s).toLocaleUpperCase('fr-FR');

  function tierOf(v) {
    if (v == null) return 'tier-none';
    if (v === 0) return 'tier-0';
    if (v === 100) return 'tier-100';
    if (v <= 25) return 'tier-low';
    if (v <= 60) return 'tier-mid';
    if (v <= 85) return 'tier-good';
    return 'tier-high';
  }
  function flavor(v) {
    if (v === 0) return ['FUMBLE !!', 'fumble'];
    if (v === 100) return ['CRITIQUE !!!', 'crit'];
    if (v <= 10) return ['AÏE...', ''];
    if (v <= 30) return ['BOF.', ''];
    if (v <= 50) return ['MOUAIS.', ''];
    if (v <= 70) return ['PAS MAL !', ''];
    if (v <= 85) return ['BIEN JOUÉ !', ''];
    return ['ÉNORME !', 'crit'];
  }
  const fmt = (v) => String(v).padStart(2, '0');

  async function api(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'erreur'), { status: res.status });
    return data;
  }

  async function createSession() {
    sfx.unlock();
    sfx.coin();
    try {
      const { id } = await api('/api/sessions');
      history.pushState(null, '', '/s/' + id);
      route();
    } catch (e) {
      sfx.error();
      toast('IMPOSSIBLE DE CRÉER : ' + upper(e.message));
    }
  }

  // -------------------------------------------------------------------------
  // Accueil
  // -------------------------------------------------------------------------
  const logoCanvas = $('#logo-die');
  const logo = sprite(DIE_LOGO, { k: '#1a1c2c', w: '#f4f4f4', g: '#94b0c2', r: '#b13e53' });
  logoCanvas.getContext('2d').drawImage(logo, 0, 0);

  $('#create').addEventListener('click', createSession);
  $('#lost-create').addEventListener('click', createSession);
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('#join-code').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { sfx.error(); toast('LE CODE FAIT 6 CARACTÈRES'); return; }
    history.pushState(null, '', '/s/' + code);
    route();
  });
  $('#join-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

  // -------------------------------------------------------------------------
  // Session
  // -------------------------------------------------------------------------
  let sessionId = null;
  let es = null;
  let state = null;
  const animating = new Map(); // pid -> fin d'animation (ms)
  const seenPlayers = new Set();
  let stageToken = 0;
  let stageLock = false; // la révélation finale pilote le dé : render() n'y touche pas
  let dieRolling = false; // le grand dé défile encore : la fin de manche attend qu'il soit posé
  let stageRoll = null; // { pid, name, value } affiché sur le dé
  let celebrated = null; // n° de manche déjà fêtée
  let busy = false;

  const els = {
    code: $('#code'), roll: $('#roll'), die: $('#die'), dieValue: $('#die-value'),
    stageName: $('#stage-name'), stageMsg: $('#stage-msg'), hint: $('#hint'),
    round: $('#round-label'), players: $('#players'), count: $('#count'),
    history: $('#history'), next: $('#next'), tiebreak: $('#tiebreak'), close: $('#close'), conn: $('#conn'),
    mute: $('#mute'), copy: $('#copy'),
    rules: $('#rules'), ruleCards: [...document.querySelectorAll('.rule-card')],
    countVal: $('#count-val'), countMinus: $('#count-minus'), countPlus: $('#count-plus'),
    ruleLabel: $('#rule-label'), ruleIcon: $('#rule-icon'), ruleText: $('#rule-text'), ruleLock: $('#rule-lock'),
    target: $('#target'), targetVal: $('#target-val'),
  };

  function renderMute() { els.mute.textContent = sfx.muted ? 'SON:OFF' : 'SON:ON'; }
  renderMute();
  els.mute.addEventListener('click', () => { sfx.toggle(); renderMute(); sfx.click(); });

  els.copy.addEventListener('click', async () => {
    const url = location.origin + '/s/' + sessionId;
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch {
      // repli pour les contextes non sécurisés (http://IP-locale)
      const t = document.createElement('textarea');
      t.value = url; document.body.append(t); t.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      t.remove();
    }
    sfx.coin();
    toast(ok ? 'LIEN COPIÉ ! ENVOIE-LE À TES POTES' : url, ok ? 2200 : 6000);
    const r = els.copy.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top + r.height / 2, { count: 16, speed: 1.6, colors: ['#ffcd75', '#ef7d57', '#f4f4f4'] });
  });

  // ----- pseudo -----
  const dialog = $('#name-dialog');
  const nameInput = $('#name-input');
  // l'id public = sha256(clé) tronqué, comme côté serveur (dispo seulement en contexte sécurisé)
  async function localPid() {
    if (myPid) return myPid;
    if (!crypto.subtle) return null;
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(myKey));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
  }
  async function updatePreview() {
    const p = $('#name-preview');
    p.innerHTML = '';
    const pid = await localPid();
    if (!pid) return;
    const img = new Image();
    img.src = avatar(pid);
    img.className = 'avatar';
    img.style.width = img.style.height = '48px';
    p.append(img);
  }
  function askName() {
    return new Promise((resolve) => {
      nameInput.value = myName;
      updatePreview();
      dialog.showModal();
      nameInput.focus();
      const onSubmit = (e) => {
        e.preventDefault();
        const v = nameInput.value.trim().slice(0, 16);
        if (!v) { sfx.error(); return; }
        dialog.close();
        $('#name-form').removeEventListener('submit', onSubmit);
        sfx.click();
        resolve(v);
      };
      $('#name-form').addEventListener('submit', onSubmit);
    });
  }
  dialog.addEventListener('cancel', (e) => { if (!myName) e.preventDefault(); });

  async function rename() {
    const v = await askName();
    myName = v;
    store.set('name', v);
    try { await api(`/api/sessions/${sessionId}/rename`, { key: myKey, name: v }); } catch { /* ignore */ }
  }

  // ----- connexion -----
  async function openSession(id) {
    sessionId = id;
    els.code.textContent = id;
    document.title = `PIXEL ROLL #${id}`;
    const check = await fetch('/api/sessions/' + id).catch(() => null);
    if (!check || check.status === 404) { show('lost'); return; }
    show('session');
    if (!myName) {
      myName = await askName();
      store.set('name', myName);
    }
    connect();
  }

  function connect() {
    if (es) es.close();
    const q = new URLSearchParams({ key: myKey, name: myName });
    es = new EventSource(`/api/sessions/${sessionId}/stream?${q}`);
    es.addEventListener('open', () => els.conn.classList.remove('off'));
    es.addEventListener('error', async () => {
      els.conn.classList.add('off');
      // Le serveur a peut-être redémarré : la session n'existe plus
      const r = await fetch('/api/sessions/' + sessionId).catch(() => null);
      if (r && r.status === 404) { es.close(); show('lost'); }
    });
    es.addEventListener('hello', (e) => { myPid = JSON.parse(e.data).pid; });
    es.addEventListener('state', (e) => onState(JSON.parse(e.data)));
    es.addEventListener('roll', (e) => onRoll(JSON.parse(e.data)));
    es.addEventListener('round', (e) => onRound(JSON.parse(e.data)));
    es.addEventListener('rule', (e) => onRule(JSON.parse(e.data)));
    es.addEventListener('closed', (e) => {
      const d = JSON.parse(e.data);
      toast(`${upper(d.by)} TERMINE LA MANCHE`);
    });
    es.addEventListener('join', (e) => {
      const d = JSON.parse(e.data);
      if (d.pid !== myPid && state) { toast(`${upper(d.name)} REJOINT LA PARTIE`); sfx.join(); }
    });
    es.addEventListener('leave', (e) => {
      const d = JSON.parse(e.data);
      if (d.pid !== myPid) { toast(`${upper(d.name)} EST PARTI`); sfx.leave(); }
    });
  }

  function onState(s) {
    const first = !state;
    state = s;
    if (first) {
      // Arrivée en cours de manche : on montre le meilleur score actuel sans animation
      const entries = Object.entries(s.round.rolls);
      if (entries.length) {
        const best = s.round.designated.find((id) => id in s.round.rolls);
        const [pid, value] = best ? [best, s.round.rolls[best]] : entries.sort((a, b) => b[1] - a[1])[0];
        stageRoll = { pid, value, name: nameOf(pid) };
      }
      if (s.round.complete) celebrated = s.round.n;
      s.players.forEach((p) => seenPlayers.add(p.id));
    }
    render();
  }

  function nameOf(pid) {
    return state?.players.find((p) => p.id === pid)?.name || '???';
  }

  // ----- règles -----
  const MAX_COUNT_UI = 9;
  const RULE_ICONS = {
    high: sprite(['...y...', '..yyy..', '.yyyyy.', 'yyyyyyy', '..yyy..', '..yyy..', '..yyy..'], { y: '#a7f070' }).toDataURL(),
    low: sprite(['..rrr..', '..rrr..', '..rrr..', 'rrrrrrr', '.rrrrr.', '..rrr..', '...r...'], { r: '#ef7d57' }).toDataURL(),
    target: sprite(['..ccc..', '.c...c.', 'c..r..c', 'c.rrr.c', 'c..r..c', '.c...c.', '..ccc..'], { c: '#73eff7', r: '#b13e53' }).toDataURL(),
  };
  const RULE_WORDS = {
    high: ['LE PLUS HAUT GAGNE', (n) => `LES ${n} PLUS HAUTS SONT DÉSIGNÉS`],
    low: ['LE PLUS BAS GAGNE', (n) => `LES ${n} PLUS BAS SONT DÉSIGNÉS`],
    target: ['LE PLUS PROCHE DE LA CIBLE GAGNE', (n) => `LES ${n} PLUS PROCHES DE LA CIBLE SONT DÉSIGNÉS`],
  };
  function ruleText(rule, count = rule.count) {
    const [one, many] = RULE_WORDS[rule.type];
    return count > 1 ? many(count) : one;
  }

  let visibleTarget = null; // cible de la manche en cours (règle CIBLE)

  // Qualité d'un lancer selon la règle, de 0 (pire) à 100 (parfait)
  function effective(v) {
    const t = state?.round.rule.type;
    if (t === 'low') return 100 - v;
    if (t === 'target') return visibleTarget == null ? null : 100 - Math.abs(v - visibleTarget);
    return v;
  }
  const dieTier = (v) => {
    const e = effective(v);
    return e == null ? 'tier-mid' : tierOf(e);
  };

  for (const card of els.ruleCards) {
    card.querySelector('img').src = RULE_ICONS[card.dataset.type];
    card.addEventListener('click', () => setRule({ type: card.dataset.type }));
  }
  els.countMinus.addEventListener('click', () => setRule({ count: state.round.rule.count - 1 }));
  els.countPlus.addEventListener('click', () => setRule({ count: state.round.rule.count + 1 }));

  async function setRule(change) {
    if (!state) return;
    const rule = { ...state.round.rule, ...change };
    if (rule.count < 1 || rule.count > MAX_COUNT_UI) return;
    if (rule.type === state.round.rule.type && rule.count === state.round.rule.count) return;
    sfx.unlock();
    sfx.click();
    try {
      await api(`/api/sessions/${sessionId}/rule`, { key: myKey, round: state.round.n, ...rule });
    } catch (e) {
      sfx.error();
      toast(upper(e.message));
    }
  }

  function onRule({ rule, by }) {
    toast(`${upper(by)} : ${ruleText(rule)}`);
    sfx.join();
    restart(els.ruleLabel, 'pop');
  }

  function onRound(d) {
    stageToken++;
    stageRoll = null;
    animating.clear();
    visibleTarget = null;
    stageLock = false;
    dieRolling = false;
    els.die.className = 'die tier-none';
    sfx.coin();
    toast(d.tiebreak ? `DÉPARTAGE ! (PAR ${upper(d.by)})` : `MANCHE ${d.n} ! (PAR ${upper(d.by)})`);
    restart(els.round, 'pop');
    flash();
  }

  function onRoll({ pid, name, value }) {
    const end = performance.now() + ROLL_MS;
    animating.set(pid, end);
    const token = ++stageToken;
    const isMe = pid === myPid;
    dieRolling = true;

    els.die.className = 'die rolling';
    els.stageName.textContent = isMe ? 'TU LANCES...' : `${upper(name)} LANCE...`;
    els.stageMsg.className = 'stage-msg';
    els.stageMsg.innerHTML = '&nbsp;';

    // Le nombre défile de plus en plus lentement puis s'arrête
    const start = performance.now();
    const tickFn = () => {
      if (token !== stageToken) return;
      const t = (performance.now() - start) / ROLL_MS;
      if (t >= 1) return reveal();
      els.dieValue.textContent = fmt((Math.random() * 101) | 0);
      sfx.tick(t);
      setTimeout(tickFn, 35 + 220 * t * t);
    };
    tickFn();

    // fin d'animation de la ligne joueur (même si le dé est passé à un autre lancer)
    setTimeout(() => { animating.delete(pid); render(); }, ROLL_MS + 20);

    function reveal() {
      dieRolling = false;
      stageRoll = { pid, name, value };
      // les effets suivent la règle : en "plus bas", un 0 est un coup critique
      const eff = effective(value);
      const e = eff ?? 50;
      els.dieValue.textContent = fmt(value);
      els.die.className = 'die ' + dieTier(value);
      els.die.dataset.key = `${pid}:${value}:${dieTier(value)}`;
      restart(els.die, 'land');
      els.stageName.textContent = isMe ? 'TON SCORE' : upper(name);
      const [txt, cls] = flavor(e);
      els.stageMsg.className = 'stage-msg ' + cls;
      els.stageMsg.textContent = txt;
      restart(els.stageMsg, 'pop');
      sfx.reveal(e);

      const r = els.die.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (e === 100) {
        flash();
        shake(4, 700);
        burst(cx, cy, { count: 160, speed: 5, life: 90 });
        confettiRain(1800, ['#ffcd75', '#ef7d57', '#f4f4f4', '#a7f070']);
      } else if (e === 0) {
        shake(3, 500);
        burst(cx, cy, { count: 60, speed: 1.5, gravity: -0.03, life: 80, colors: ['#566c86', '#333c57', '#b13e53', '#94b0c2'] });
      } else {
        shake(e > 85 ? 2 : 1, 200 + e * 2);
        burst(cx, cy, { count: 12 + Math.floor(e * 0.6), speed: 1.5 + e / 40 });
      }
      setTimeout(() => render(), 30);
    }
  }

  async function doRoll() {
    if (busy || !state) return;
    busy = true;
    els.roll.disabled = true;
    sfx.unlock();
    sfx.click();
    try {
      // on envoie la règle affichée : le serveur refuse si elle vient de changer
      await api(`/api/sessions/${sessionId}/roll`, { key: myKey, rule: state.round.rule });
    } catch (e) {
      sfx.error();
      toast(upper(e.message));
    } finally {
      busy = false;
      render();
    }
  }
  els.roll.addEventListener('click', doRoll);
  addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !dialog.open && !els.roll.disabled && !['INPUT', 'BUTTON'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      doRoll();
    }
  });

  async function newRound(mode) {
    sfx.unlock();
    try {
      await api(`/api/sessions/${sessionId}/new-round`, { key: myKey, round: state.round.n, mode });
    } catch (e) {
      if (e.status !== 409) { sfx.error(); toast(upper(e.message)); }
    }
  }
  els.next.addEventListener('click', () => newRound('new'));
  els.tiebreak.addEventListener('click', () => newRound('tiebreak'));
  els.close.addEventListener('click', async () => {
    sfx.unlock();
    try {
      await api(`/api/sessions/${sessionId}/close`, { key: myKey, round: state.round.n });
    } catch (e) {
      if (e.status !== 409) { sfx.error(); toast(upper(e.message)); }
    }
  });

  // Fin de manche : le dé montre le désigné, puis annonce et célébration
  function finale() {
    const token = ++stageToken;
    stageLock = true;

    const showResult = () => {
      if (token !== stageToken) return;
      stageLock = false;
      const r = state.round;
      const best = r.designated.find((id) => id in r.rolls) || r.tied.find((id) => id in r.rolls);
      if (best) stageRoll = { pid: best, value: r.rolls[best], name: nameOf(best) };
      render();
      restart(els.die, 'land');
      restart(els.stageMsg, 'pop');
      if (r.tied.length) {
        sfx.tie();
        shake(2, 400);
      } else {
        setTimeout(() => sfx.win(), 150);
        confettiRain(r.designated.includes(myPid) ? 2800 : 1600);
      }
    };
    showResult();
  }

  // "EN ATTENTE DE ZOE, LEO +2"
  function waitingText(round) {
    const others = round.waiting.filter((id) => id !== myPid).map((id) => upper(nameOf(id)));
    if (!others.length) return 'EN ATTENTE DES AUTRES...';
    const shown = others.slice(0, 3).join(', ');
    return `EN ATTENTE DE ${shown}${others.length > 3 ? ` +${others.length - 3}` : ''}`;
  }

  // ----- rendu -----
  function render() {
    if (!state) return;
    const { round, players } = state;
    const { rolls, rule } = round;
    const nRolls = Object.keys(rolls).length;
    const anyAnimating = animating.size > 0 || dieRolling;
    const eligible = !round.eligible || round.eligible.includes(myPid);
    const secured = round.secured.includes(myPid);
    const iRolled = myPid in rolls;
    const label = (id) => (id === myPid ? 'TOI' : upper(nameOf(id)));

    // libellé de manche et règle
    els.round.textContent = round.tiebreak ? `DÉPARTAGE (MANCHE ${round.n})` : `MANCHE ${round.n}`;
    els.round.classList.toggle('tiebreak', round.tiebreak);
    els.ruleIcon.src = RULE_ICONS[rule.type];
    els.ruleText.textContent = round.tiebreak ? ruleText(rule, round.need) : ruleText(rule);

    // sélecteur : seulement avant le premier lancer
    const locked = nRolls > 0 || round.tiebreak;
    els.rules.hidden = locked;
    els.ruleLock.hidden = !locked;
    for (const card of els.ruleCards) {
      const on = card.dataset.type === rule.type;
      card.classList.toggle('active', on);
      card.setAttribute('aria-checked', String(on));
    }
    els.countVal.textContent = rule.count;
    els.countMinus.disabled = rule.count <= 1;
    els.countPlus.disabled = rule.count >= MAX_COUNT_UI;

    // cible : affichée dès que la règle CIBLE est choisie
    if (round.target !== visibleTarget && round.target != null) restart(els.target, 'pop');
    visibleTarget = round.target;
    els.target.hidden = rule.type !== 'target';
    els.targetVal.textContent = visibleTarget == null ? '??' : fmt(visibleTarget);

    // bouton ROLL
    els.roll.disabled = busy || !myPid || iRolled || !eligible || round.complete || animating.has(myPid);
    els.roll.textContent = iRolled ? 'DÉJÀ LANCÉ' : secured ? 'DÉJÀ DÉSIGNÉ' : !eligible ? 'SPECTATEUR'
      : round.complete ? 'TROP TARD' : 'ROLL !';
    els.hint.textContent = round.complete && !iRolled && !secured && eligible ? 'ATTENDS LA PROCHAINE MANCHE'
      : round.complete && !anyAnimating ? 'MANCHE TERMINÉE'
      : secured ? 'TA PLACE EST ASSURÉE'
      : !eligible ? 'SEULS LES EX-ÆQUO RELANCENT'
      : iRolled ? waitingText(round)
      : 'CLIQUE OU APPUIE SUR ESPACE';

    // dé : si rien n'anime, on affiche le dernier résultat (ou ?? en début de manche)
    if (!stageLock && (stageToken === 0 || !els.die.classList.contains('rolling'))) {
      if (!stageRoll) {
        els.die.className = 'die tier-none';
        els.die.dataset.key = '';
        els.dieValue.textContent = '??';
        els.stageName.textContent = round.tiebreak ? 'QUI VA L\'EMPORTER ?' : 'QUI SERA LE PLUS CHANCEUX ?';
        if (!round.complete) { els.stageMsg.className = 'stage-msg'; els.stageMsg.innerHTML = '&nbsp;'; }
      } else if (els.die.dataset.key !== `${stageRoll.pid}:${stageRoll.value}:${dieTier(stageRoll.value)}`) {
        els.die.dataset.key = `${stageRoll.pid}:${stageRoll.value}:${dieTier(stageRoll.value)}`;
        els.die.className = 'die ' + dieTier(stageRoll.value);
        els.dieValue.textContent = fmt(stageRoll.value);
        els.stageName.textContent = stageRoll.pid === myPid ? 'TON SCORE' : upper(stageRoll.name);
      }
    }

    // fin de manche : annonce une fois les animations terminées
    const done = round.complete && !anyAnimating;
    const tie = done && round.tied.length > 0;
    if (done && celebrated !== round.n) {
      celebrated = round.n;
      finale();
    }
    // le résultat ne s'affiche qu'à la fin de la révélation
    const resultShown = done && !stageLock;
    if (resultShown) {
      if (tie) {
        const k = round.tiedSlots;
        els.stageMsg.className = 'stage-msg tie';
        els.stageMsg.textContent = `ÉGALITÉ ! ${round.tied.map(label).join(' VS ')}` +
          (round.need > 1 ? ` POUR ${k} PLACE${k > 1 ? 'S' : ''}` : '');
      } else if (round.designated.length === 1) {
        const w = round.designated[0];
        const v = rolls[w];
        const detail = v == null ? '' : rule.type === 'target' ? ` (${fmt(v)} POUR ${fmt(round.target)})` : ` (${fmt(v)})`;
        els.stageMsg.className = 'stage-msg winner';
        els.stageMsg.textContent = (w === myPid ? 'VICTOIRE !' : `${upper(nameOf(w))} GAGNE !`) + detail;
      } else {
        els.stageMsg.className = 'stage-msg winner';
        els.stageMsg.textContent = `DÉSIGNÉS : ${round.designated.map(label).join(', ')}`;
      }
    }

    els.tiebreak.hidden = !(tie && resultShown);
    els.next.hidden = nRolls === 0 || anyAnimating || stageLock;
    els.close.hidden = round.complete || nRolls === 0 || anyAnimating;
    els.next.classList.toggle('btn-green', done && !tie);
    els.next.classList.toggle('btn-blue', !(done && !tie));

    // joueurs : assurés, puis lancers du meilleur au pire selon la règle, puis ceux qui attendent
    const keyOf = (v) => (rule.type === 'low' ? v
      : rule.type === 'target' ? Math.abs(v - visibleTarget)
      : -v);
    const rank = (p) => (round.secured.includes(p.id) ? -1000
      : p.id in rolls && !animating.has(p.id) ? keyOf(rolls[p.id]) : 1000);
    const sorted = [...players].sort((a, b) =>
      rank(a) - rank(b) || (a.id === myPid ? -1 : b.id === myPid ? 1 : a.name.localeCompare(b.name)));
    const online = players.filter((p) => p.online).length;
    els.count.textContent = `(${online})`;

    const prevVals = new Map([...els.players.querySelectorAll('.player')].map((li) => [li.dataset.id, li.dataset.val]));
    els.players.innerHTML = '';
    for (const p of sorted) {
      const li = document.createElement('li');
      const has = p.id in rolls;
      const anim = animating.has(p.id);
      const isLeader = !anyAnimating && !stageLock && round.designated.includes(p.id);
      const isTied = tie && resultShown && round.tied.includes(p.id);
      const isSecured = round.secured.includes(p.id);
      const out = round.eligible && !round.eligible.includes(p.id) && !isSecured;
      li.className = 'player' + (p.id === myPid ? ' me' : '') + (p.online ? '' : ' offline') +
        (isLeader ? ' leader' : '') + (isTied ? ' tied' : '') + (out ? ' out' : '');
      if (!seenPlayers.has(p.id)) { li.classList.add('enter'); seenPlayers.add(p.id); }
      li.dataset.id = p.id;

      const img = new Image();
      img.src = avatar(p.id);
      img.className = 'avatar';
      img.alt = '';

      const name = document.createElement(p.id === myPid ? 'button' : 'span');
      name.className = 'p-name';
      name.textContent = upper(p.name) + (p.id === myPid ? ' (TOI)' : '');
      if (p.id === myPid) { name.type = 'button'; name.title = 'Changer de pseudo'; name.addEventListener('click', rename); }

      const val = document.createElement('span');
      val.className = 'p-val';
      if (anim) {
        val.classList.add('rolling');
        val.textContent = fmt((Math.random() * 101) | 0);
        const spin = setInterval(() => {
          if (!animating.has(p.id) || !val.isConnected) return clearInterval(spin);
          val.textContent = fmt((Math.random() * 101) | 0);
        }, 70);
        li.dataset.val = 'rolling';
      } else if (has) {
        const v = rolls[p.id];
        const e = effective(v);
        val.classList.add('done');
        if (e === 0) val.classList.add('v-0');
        if (e === 100) val.classList.add('v-100');
        val.textContent = fmt(v);
        if (visibleTarget != null) {
          // écart à la cible
          const d = document.createElement('small');
          d.className = 'p-dist';
          d.title = 'Écart à la cible';
          const ic = new Image();
          ic.src = RULE_ICONS.target;
          ic.alt = 'écart';
          d.append(ic, String(Math.abs(v - visibleTarget)));
          val.prepend(d);
        }
        li.dataset.val = String(v);
        if (prevVals.get(p.id) === 'rolling') val.classList.add('reveal');
      } else if (isSecured) {
        val.classList.add('done');
        val.textContent = 'OK';
        li.dataset.val = 'ok';
      } else {
        val.textContent = out ? '--' : '...';
        li.dataset.val = '';
      }

      li.append(img, name, val);
      if (isLeader) {
        const c = document.createElement('img');
        c.src = CROWN_URL;
        c.className = 'crown';
        c.alt = 'désigné';
        li.append(c);
      }
      els.players.append(li);
    }

    // historique
    els.history.innerHTML = '';
    if (!state.history.length) {
      els.history.innerHTML = '<li class="muted tiny">AUCUNE MANCHE TERMINÉE</li>';
    }
    for (const h of state.history) {
      const li = document.createElement('li');
      li.title = ruleText(h.rule) + (h.target != null ? ` — CIBLE ${fmt(h.target)}` : '');
      const lab = document.createElement('span');
      lab.className = 'h-label';
      const icon = new Image();
      icon.src = RULE_ICONS[h.rule.type];
      icon.className = 'h-icon';
      icon.alt = '';
      lab.append(icon, document.createTextNode((h.tiebreak ? 'DÉP.' : 'M') + h.n));
      const who = document.createElement('b');
      const names = h.designated.map((w) => upper(w.name)).join(', ');
      const tied = h.tied.map((w) => upper(w.name)).join(' = ');
      who.textContent = [names, tied && `${tied} (ÉGALITÉ)`].filter(Boolean).join(' + ');
      const v = document.createElement('span');
      v.className = 'hv';
      const first = h.designated.find((w) => w.value != null) || h.tied[0];
      if (h.rule.type === 'target') v.classList.add('hv-target');
      v.textContent = h.rule.type === 'target' ? fmt(h.target) : first ? fmt(first.value) : '--';
      li.append(lab, who, v);
      els.history.append(li);
    }
  }

  // -------------------------------------------------------------------------
  // Routage minimal
  // -------------------------------------------------------------------------
  function route() {
    const m = location.pathname.match(/^\/s\/([A-Za-z0-9]{6})\/?$/);
    if (es && (!m || m[1].toUpperCase() !== sessionId)) { es.close(); es = null; }
    state = null; stageRoll = null; stageToken = 0; stageLock = false; dieRolling = false; celebrated = null; visibleTarget = null; animating.clear(); seenPlayers.clear();
    if (m) openSession(m[1].toUpperCase());
    else { document.title = 'PIXEL ROLL'; show('home'); }
  }
  addEventListener('popstate', route);
  route();
})();
