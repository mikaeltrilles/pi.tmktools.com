/**
 * π Explorer — Backend Node.js/Express
 *
 * Mode affichage depuis le fichier pi_complet.txt produit par calculator/calculate_pi.py
 * (uploadé dans data/ en production, lu directement dans calculator/ en local).
 * Le serveur ne calcule pas π ; il lit le fichier le plus fourni et diffuse
 * les décimales aux clients en temps réel.
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

/* ════════════════════════════════════════════════════════════════════════════
   MAIN THREAD — Serveur Express
   ════════════════════════════════════════════════════════════════════════════ */

const app = express();
const PORT = process.env.PORT || 3001;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'pi_digits.txt');
const HISTORY_FILE = path.join(DATA_DIR, 'pi_history.log');
const HEALTH_STATE_FILE = path.join(DATA_DIR, 'health_state.json');
const COMPLET_FILE = path.join(DATA_DIR, 'pi_complet.txt');
// Dossier du calculateur (même dépôt) : en local, le serveur lit directement le
// fichier produit par calculator/calculate_pi.py sans étape de synchronisation.
const CALCULATOR_DIR = path.join(__dirname, 'calculator');
const EXTERNAL_PI_FILE = process.env.PI_SOURCE_FILE || path.join(CALCULATOR_DIR, 'pi_complet.txt');
const SSE_BLOCK_SIZE = 10; // décimales par événement SSE
// La page n'affiche que la fin de la valeur (10 lignes de 100) : inutile d'envoyer
// davantage. Un palier ajoute un million de décimales, qu'on ne diffuse pas en entier.
const LIVE_TAIL = 1000;
const CHUNK_STALE_AFTER_MS = Number(process.env.CHUNK_STALE_AFTER_MS) || 15 * 60 * 1000;
const HEARTBEAT_STALE_AFTER_MS = Number(process.env.HEARTBEAT_STALE_AFTER_MS) || 3 * 60 * 1000;

/* ── Snapshot du dernier palier ──
   Un seul fichier pi_N.txt est conservé : celui du DERNIER palier atteint.
   - En dessous d'un million : paliers d × 10^n (10, 20, …, 90, 100, …, 900 000)
   - À partir d'un million : un palier tous les millions (1 000 000, 2 000 000, …)
   Quand un nouveau palier est atteint, son snapshot est créé et les précédents
   sont supprimés (ils restent reconstructibles depuis pi_complet.txt). */
const SNAPSHOT_STEP = 1_000_000;

function latestPalier(total) {
  if (total >= SNAPSHOT_STEP) return Math.floor(total / SNAPSHOT_STEP) * SNAPSHOT_STEP;
  let best = 0;
  for (let p = 10; p < SNAPSHOT_STEP; p *= 10) {
    for (let d = 1; d <= 9; d++) {
      const n = d * p;
      if (n <= total) best = n;
    }
  }
  return best;
}

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ── Middleware ── */
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  next();
});

/* ── Santé du service (supervision) ── */
// La page d'état répond sur /status, comme sur phi.tmktools.com et
// fibo.tmktools.com. /api/health est conservé : c'est l'adresse historique,
// utilisée par les liens déjà publiés et les favoris.
app.get(['/status', '/api/health'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'status.html'));
});

app.get('/api/health/data', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getHealthReport());
});

/* ════════════════════════════════════════════════════════════════════════════
   MODE FICHIER — Lecture de pi_complet.txt + SSE
   ════════════════════════════════════════════════════════════════════════════ */
const fileEmitter = new EventEmitter();
fileEmitter.setMaxListeners(100);

let piDigits = '3.';
let piTotal = 0;
let piLastModified = null;
let piDistribution = new Array(10).fill(0);
let fileClients = new Set();
let fileWatchers = [];
let healthState = { lastChunkAt: null, interruptions: 0, lastInterruptionAt: null };

// Cache pour resolveCompletFile : évite de relire plusieurs fichiers de 13 Mo
// à chaque requête. Invalidé si un mtime ou une taille change.
let resolvedFileCache = null;
let resolvedFileCacheKey = null;

function loadHealthState() {
  try {
    const saved = JSON.parse(fs.readFileSync(HEALTH_STATE_FILE, 'utf8'));
    healthState = { ...healthState, ...saved };
  } catch {}
}

async function saveHealthState() {
  await fs.promises.writeFile(HEALTH_STATE_FILE, JSON.stringify(healthState, null, 2) + '\n', 'utf8').catch(() => {});
}

async function registerChunk(lastModified) {
  if (!lastModified) return;
  const chunkAt = new Date(lastModified);
  if (Number.isNaN(chunkAt.getTime())) return;

  const previous = healthState.lastChunkAt ? new Date(healthState.lastChunkAt) : null;
  if (previous && chunkAt > previous && chunkAt - previous > CHUNK_STALE_AFTER_MS) {
    healthState.interruptions += 1;
    healthState.lastInterruptionAt = chunkAt.toISOString();
  }
  if (!previous || chunkAt > previous) healthState.lastChunkAt = chunkAt.toISOString();
  await saveHealthState();
}

function readCalculatorHeartbeat() {
  // En production, le heartbeat est uploadé dans data/ par le calculateur.
  // En local, il est écrit directement dans calculator/ : on prend le plus récent.
  const candidates = [
    path.join(DATA_DIR, 'calculator_heartbeat.json'),
    path.join(CALCULATOR_DIR, 'calculator_heartbeat.json'),
  ];
  let best = null;
  for (const heartbeatPath of candidates) {
    try {
      const heartbeat = JSON.parse(fs.readFileSync(heartbeatPath, 'utf8'));
      const timestamp = new Date(heartbeat.timestamp);
      if (Number.isNaN(timestamp.getTime())) continue;
      if (!best || timestamp > new Date(best.timestamp)) {
        best = { ...heartbeat, timestamp: timestamp.toISOString() };
      }
    } catch {}
  }
  return best;
}

function getHealthReport() {
  const now = Date.now();
  const chunkAt = healthState.lastChunkAt || piLastModified;
  const heartbeat = readCalculatorHeartbeat();
  const calculatorAt = heartbeat?.timestamp || chunkAt;
  const ageMs = calculatorAt ? Math.max(0, now - new Date(calculatorAt).getTime()) : null;
  const freshnessWindowMs = heartbeat ? HEARTBEAT_STALE_AFTER_MS : CHUNK_STALE_AFTER_MS;
  const calculatorConnected = ageMs !== null && ageMs <= freshnessWindowMs;
  const continuity = ageMs === null ? 0 : Math.max(0, Math.min(100, Math.round(100 - (ageMs / freshnessWindowMs) * 100)));
  const source = path.basename(resolveCompletFile());

  return {
    status: 'ok',
    service: 'pi-explorer',
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.floor(process.uptime()),
    last_chunk_at: chunkAt,
    decimals_calculated: Math.max(piTotal, Number(heartbeat?.digits_done) || 0),
    decimals_available: piTotal,
    latest_file: { name: source, url: '/complet' },
    interruptions: healthState.interruptions,
    last_interruption_at: healthState.lastInterruptionAt,
    freshness_threshold_seconds: Math.floor(freshnessWindowMs / 1000),
    continuity_percent: continuity,
    connections: {
      calculator_to_server: {
        status: calculatorConnected ? 'connected' : (heartbeat ? 'stale' : 'unknown'),
        last_seen_at: calculatorAt,
        age_seconds: ageMs === null ? null : Math.floor(ageMs / 1000),
        heartbeat_at: heartbeat?.timestamp || null,
        stage: heartbeat?.stage || null,
        source: heartbeat ? 'heartbeat' : 'last_chunk',
      },
      server: { status: 'connected' },
      production: { status: 'connected' },
    },
  };
}

function snapshotPath(n) {
  return path.join(DATA_DIR, `pi_${n}.txt`);
}

function completFileForTotal(n) {
  return path.join(DATA_DIR, `pi_${n}.txt`);
}

function resolveCompletFile() {
  // 1) Source forcée par variable d'environnement
  if (process.env.PI_SOURCE_FILE && fs.existsSync(process.env.PI_SOURCE_FILE)) {
    return process.env.PI_SOURCE_FILE;
  }

  // 2) Construire la liste de tous les fichiers candidats :
  //    - pi_complet.txt local
  //    - pi_complet.txt du calculateur (calculator/)
  //    - tous les snapshots pi_NNN.txt locaux
  //    On retourne celui qui contient le plus de décimales. Cela protège le site
  //    contre un pi_complet.txt écrasé par un fichier plus petit : un snapshot
  //    plus fourni sera automatiquement utilisé comme source de vérité.
  const candidates = [COMPLET_FILE, EXTERNAL_PI_FILE].filter(fs.existsSync);

  try {
    const files = fs.readdirSync(DATA_DIR);
    for (const f of files) {
      if (/^pi_\d+\.txt$/.test(f)) {
        candidates.push(path.join(DATA_DIR, f));
      }
    }
  } catch {}

  if (candidates.length === 0) {
    return COMPLET_FILE; // fallback, même s'il n'existe pas encore
  }

  // 3) Vérifier le cache : si les mtimes/tailles n'ont pas changé, renvoyer
  //    la source déjà connue. Cela évite de relire 3×13 Mo à chaque requête.
  let cacheKeyParts = [];
  const headerInfos = candidates.map(p => readPiHeaderSync(p));
  for (let i = 0; i < candidates.length; i++) {
    const info = headerInfos[i];
    cacheKeyParts.push(`${candidates[i]}:${info.lastModified || ''}:${info.size}`);
  }
  const cacheKey = cacheKeyParts.join('|');
  if (resolvedFileCache && resolvedFileCacheKey === cacheKey) {
    return resolvedFileCache;
  }

  // Élire la source la plus fournie (strictement > pour éviter les oscillations)
  let best = candidates[0];
  let bestTotal = headerInfos[0].total;
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    const { total } = headerInfos[i];
    if (total > bestTotal) {
      bestTotal = total;
      best = candidate;
    }
  }

  resolvedFileCache = best;
  resolvedFileCacheKey = cacheKey;
  return best;
}

// Le fichier fait des centaines de Mo : on le parcourt en octets. Décodé en utf8,
// le ♥ de l'en-tête imposait une chaîne UTF-16 (2 octets par chiffre) que
// split/join/replace recopiaient plusieurs fois : 1,4 Go pour 175 M de décimales,
// au-delà du plafond PM2, d'où une boucle de redémarrages.
function extractPiDigits(buf) {
  let pos = 0;
  // En-tête : lignes commençant par '#'
  while (pos < buf.length && buf[pos] === 0x23) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) return { digits: '3.', total: 0 };
    pos = nl + 1;
  }
  while (pos < buf.length && buf[pos] <= 0x20) pos++;
  if (buf[pos] === 0x2d) pos++;                               // '-' toléré
  const prefix = buf[pos] === 0x2e ? '3' : '';                // '.14159' → '3.14159'
  if (!prefix && !(buf[pos] === 0x33 && buf[pos + 1] === 0x2e)) return { digits: '3.', total: 0 };
  let end = pos + (prefix ? 1 : 2);
  while (end < buf.length && buf[end] >= 0x30 && buf[end] <= 0x39) end++;
  // latin1 produit une chaîne d'un octet par chiffre, sans copie intermédiaire
  const digits = prefix + buf.toString('latin1', pos, end);
  return { digits, total: digits.length - 2 };
}

function extractHeaderTotal(content) {
  for (const line of content.split('\n')) {
    if (/^#\s*Nombre total de d[eé]cimales\s*:/i.test(line)) {
      return parseInt(line.split(':')[1].trim().replace(/,/g, ''), 10) || 0;
    }
  }
  return 0;
}

function computeDistribution(digits) {
  const dist = new Array(10).fill(0);
  for (let i = 2; i < digits.length; i++) {
    const d = digits.charCodeAt(i) - 48;
    if (d >= 0 && d <= 9) dist[d]++;
  }
  return dist;
}

function readPiHeaderSync(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buffer = Buffer.alloc(4096);
      const bytesRead = fs.readSync(fd, buffer, 0, 4096, 0);
      const content = buffer.toString('utf8', 0, bytesRead);
      const total = extractHeaderTotal(content);
      const st = fs.fstatSync(fd);
      return { total, lastModified: st.mtime.toISOString(), size: st.size };
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    if (e.code === 'ENOENT') return { total: 0, lastModified: null, size: 0 };
    throw e;
  }
}

async function readPiHeader(filePath) {
  try {
    const fd = await fs.promises.open(filePath, 'r');
    try {
      const { buffer, bytesRead } = await fd.read(Buffer.alloc(4096), 0, 4096, 0);
      const content = buffer.toString('utf8', 0, bytesRead);
      const total = extractHeaderTotal(content);
      const st = await fd.stat();
      const m = content.match(/^#\s*Derni[eè]re mise [aà] jour\s*:\s*(.+)$/im);
      const updatedAt = m && !isNaN(Date.parse(m[1].trim())) ? new Date(m[1].trim()).toISOString() : null;
      return { total, lastModified: st.mtime.toISOString(), size: st.size, updatedAt };
    } finally {
      await fd.close();
    }
  } catch (e) {
    if (e.code === 'ENOENT') return { total: 0, lastModified: null, size: 0 };
    throw e;
  }
}

function readPiFileSync(filePath) {
  try {
    const content = fs.readFileSync(filePath);
    const headerTotal = extractHeaderTotal(content.toString('utf8', 0, 4096));
    const { digits, total } = extractPiDigits(content);
    const effectiveTotal = headerTotal > 0 ? headerTotal : Math.max(total, digits.length - 2);
    return { digits, total: effectiveTotal, lastModified: fs.statSync(filePath).mtime.toISOString() };
  } catch (e) {
    if (e.code === 'ENOENT') return { digits: '3.', total: 0, lastModified: null };
    throw e;
  }
}

async function appendHistory(line) {
  await fs.promises.appendFile(HISTORY_FILE, line, 'utf8').catch(() => {});
}

/* ── Lecture d'un fichier pi (synchrone ou asynchrone) ── */
async function readPiFile(filePath) {
  try {
    const content = await fs.promises.readFile(filePath);
    const headerTotal = extractHeaderTotal(content.toString('utf8', 0, 4096));
    const { digits, total } = extractPiDigits(content);
    const effectiveTotal = headerTotal > 0 ? headerTotal : Math.max(total, digits.length - 2);
    return { digits, total: effectiveTotal };
  } catch (e) {
    if (e.code === 'ENOENT') return { digits: '3.', total: 0 };
    throw e;
  }
}

async function readPiComplet() {
  const filePath = resolveCompletFile();
  return readPiFile(filePath);
}

/* ── Forcer la rescan immédiate du fichier (appelée par /refresh-file) ── */
async function forceRescanPiFile() {
  piLastModified = null;
  return refreshPiFromFile();
}

/* ── Mise à jour de l'état depuis le fichier ── */
async function refreshPiFromFile() {
  const filePath = resolveCompletFile();
  try {
    const st = await fs.promises.stat(filePath);
    const mtime = st.mtime.toISOString();
    if (piLastModified === mtime) return false; // pas de changement
    piLastModified = mtime;
    await registerChunk(mtime);

    // Seule la fin de l'ancienne valeur sert à reconnaître un simple prolongement :
    // garder l'ancienne chaîne entière doublait la mémoire pendant chaque rechargement.
    // Copie via Buffer : une sous-chaîne V8 retiendrait la chaîne d'origine.
    const oldTotal = piTotal;
    const oldLength = piDigits.length;
    const oldTail = Buffer.from(piDigits.slice(-1000), 'latin1').toString('latin1');
    const { digits, total } = await readPiComplet();
    piDigits = digits;
    piTotal = total;
    piDistribution = computeDistribution(digits);

    console.log(`📄 ${path.basename(filePath)} mis à jour : ${total.toLocaleString('fr-FR')} décimales`);
    await appendHistory(`${new Date().toISOString()} | FILE | ${total} décimales depuis ${path.basename(filePath)}\n`);
    await ensureSnapshots(digits, total);

    // Notifier tous les clients du nouvel état global
    broadcastFile('state', {
      running: true,
      total_decimals: piTotal,
      source: path.basename(filePath),
      distribution: piDistribution,
    });

    // Détection d'un NOUVEAU DÉPÔT complet (overwrite/replacement) versus un append progressif.
    // Si les décimales déjà connues ne sont plus au début du fichier, c'est un nouveau fichier.
    const isAppend = total >= oldTotal && oldTotal > 0 &&
      digits.startsWith(oldTail, oldLength - oldTail.length);

    if (!isAppend && (oldTotal > 0 || total > 0)) {
      // Nouveau fichier uploadé : forcer le rechargement des clients pour afficher le nouveau contenu
      broadcastFile('reload', { total_decimals: piTotal, source: path.basename(filePath) });
      console.log(`🔄 Nouveau dépôt détecté — reload envoyé aux clients (${total.toLocaleString('fr-FR')} décimales)`);
    } else if (total > oldTotal) {
      streamNewFileDigits(oldTotal, total);
    } else if (total < oldTotal) {
      // Le fichier a été réécrit / tronqué : demander aux clients de se réinitialiser
      broadcastFile('reset', { total_decimals: piTotal });
    }
    return true;
  } catch (e) {
    console.error('Erreur refreshPiFromFile :', e.message);
    return false;
  }
}

/* ── Générer le snapshot du dernier palier et retirer les précédents ── */
async function ensureSnapshots(digits, total) {
  const n = latestPalier(total);
  if (n <= 0) return;
  const sp = snapshotPath(n);
  let created = false;
  if (!fs.existsSync(sp)) {
    const slice = digits.slice(0, 2 + n);
    const header = [
      '# Pi Digits made with ♥ by PI Explorer',
      `# Généré le : ${new Date().toISOString()}`,
      `# Nombre total de décimales : ${n}`,
      '# Source : pi_complet.txt du calculateur',
      '#',
      slice,
      ''
    ].join('\n');
    const tmp = sp + '.tmp';
    await fs.promises.writeFile(tmp, header, 'utf8');
    await fs.promises.rename(tmp, sp);
    created = true;
  }
  await cleanupObsoleteSnapshots(n);
  if (created) broadcastFile('milestone', { total_decimals: total });
}

/* ── Broadcast SSE aux clients fichier ── */
function broadcastFile(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of fileClients) {
    try { res.write(data); } catch { fileClients.delete(res); }
  }
}

/* ── Streamer les nouvelles décimales depuis le fichier ── */
function streamNewFileDigits(from, to) {
  from = Math.max(from, to - LIVE_TAIL);
  const decimals = piDigits.slice(2 + from, 2 + to);
  if (!decimals) return;

  for (let offset = from; offset < to; offset += SSE_BLOCK_SIZE) {
    const block = decimals.slice(offset - from, offset - from + SSE_BLOCK_SIZE);
    setTimeout(() => {
      broadcastFile('digits', { block, offset, total: piTotal });
    }, ((offset - from) / SSE_BLOCK_SIZE) * 25);
  }
}

/* ── Surveillance du fichier ── */
function watchPiFile() {
  const filePath = resolveCompletFile();
  // fs.watch est capricieux sur certains FS : on combine avec un polling
  try {
    const watcher = fs.watch(filePath, async (eventType) => {
      if (eventType === 'change') await refreshPiFromFile();
    });
    fileWatchers.push(watcher);
  } catch (e) {
    console.warn(`fs.watch indisponible sur ${path.basename(filePath)} :`, e.message);
  }

  // Polling de secours toutes les 30 secondes (évite de saturer le CPU en relisant
  // constamment un fichier de 13 Mo)
  const poll = setInterval(() => refreshPiFromFile(), 30000);
  fileWatchers.push({ close: () => clearInterval(poll) });
}

/* ── Nettoyage des snapshots obsolètes ──
   Ne conserve que pi_<keep>.txt (le dernier palier). Supprime tout autre pi_N.txt,
   ainsi qu'un fichier dont l'en-tête n'annonce pas exactement N décimales
   (ex. un ancien « snapshot protecteur » pi_20000000.txt qui n'en contenait que 13,8 M). */
async function cleanupObsoleteSnapshots(keep) {
  try {
    const files = await fs.promises.readdir(DATA_DIR);
    for (const f of files) {
      const m = f.match(/^pi_(\d+)\.txt$/);
      if (!m) continue;
      const n = parseInt(m[1], 10);
      let reason = null;
      if (n !== keep) {
        reason = `palier précédent (seul pi_${keep}.txt est conservé)`;
      } else {
        const { total } = readPiHeaderSync(path.join(DATA_DIR, f));
        if (total !== n) reason = `en-tête ${total.toLocaleString('fr-FR')} décimales ≠ ${n.toLocaleString('fr-FR')}`;
      }
      if (reason) {
        await fs.promises.unlink(path.join(DATA_DIR, f));
        console.log(`🗑 Snapshot obsolète supprimé : ${f} (${reason})`);
      }
    }
  } catch (e) {
    console.error('Erreur cleanup snapshots :', e.message);
  }
}

/* ── Chargement initial ── */
async function loadPiFile() {
  loadHealthState();
  const filePath = resolveCompletFile();
  const { digits, total, lastModified } = readPiFileSync(filePath);
  piDigits = digits;
  piTotal = total;
  piLastModified = lastModified;
  piDistribution = computeDistribution(digits);
  await registerChunk(lastModified);
  if (total > 0) {
    await ensureSnapshots(digits, total);
    const sourceLabel = path.basename(filePath);
    const isExternal = filePath === EXTERNAL_PI_FILE;
    console.log(`📄 Chargement initial : ${total.toLocaleString('fr-FR')} décimales depuis ${sourceLabel}${isExternal ? ' (source calculator/)' : ''}`);
  } else {
    console.log('🆕 Aucun fichier pi trouvé — en attente d upload Raspberry');
  }
}

/* ════════════════════════════════════════════════════════════════════════════
   ROUTES
   ════════════════════════════════════════════════════════════════════════════ */

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* ── Sauvegarde manuelle (toujours disponible) ── */
app.post('/save', async (req, res) => {
  const { digits } = req.body;
  if (!digits || !digits.startsWith('3.')) {
    return res.status(400).json({ error: 'Format invalide (attendu 3.14...)' });
  }
  try {
    const header = [
      '# Pi Digits made with ♥ by PI Explorer',
      `# Généré le : ${new Date().toISOString()}`,
      `# Nombre de décimales : ${digits.length - 2}`,
      '# Source : sauvegarde manuelle',
      '#',
      digits, ''
    ].join('\n');
    await fs.promises.writeFile(DATA_FILE, header, 'utf8');
    await appendHistory(`${new Date().toISOString()} | SAVE | ${digits.length - 2} décimales\n`);
    res.json({ saved: true, digits_count: digits.length - 2 });
  } catch (err) {
    res.status(500).json({ error: 'Échec de la sauvegarde.' });
  }
});

app.get('/stored', async (req, res) => {
  try {
    const txt = await fs.promises.readFile(DATA_FILE, 'utf8');
    res.setHeader('Content-Type', 'text/plain');
    res.send(txt);
  } catch (e) {
    if (e.code === 'ENOENT') return res.status(404).send('# Aucun fichier stocké.\n');
    res.status(500).send('Erreur de lecture.');
  }
});

app.get('/stats', async (req, res) => {
  // En-tête seul (4 Ko) et état déjà en mémoire : relire 175 Mo à chaque appel
  // bloquait le serveur au point que le keepalive le croyait muet.
  const filePath = resolveCompletFile();
  try {
    const head = await readPiHeader(filePath);
    res.json({
      total_digits_stored: head.total > 0 ? head.total : piTotal,
      last_modified: head.updatedAt || piLastModified,
      file_size_kb: Math.round(head.size / 1024 * 10) / 10,
      source_file: path.basename(filePath),
      distribution: piDistribution,
    });
  } catch {
    res.status(500).json({ error: 'Erreur' });
  }
});

/* ════════════════════════════════════════════════════════════════════════════
   ROUTES MODE FICHIER
   ════════════════════════════════════════════════════════════════════════════ */

/* Forcer un refresh manuel du fichier */
app.post('/refresh-file', async (req, res) => {
  const ok = await forceRescanPiFile();
  res.json({ refreshed: ok, total_digits: piTotal });
});

/* État du fichier pi_complet.txt */
app.get('/continuous-state', (req, res) => {
  res.json({
    running: true,
    total_decimals: piTotal,
    source: path.basename(resolveCompletFile()),
    last_modified: piLastModified,
    distribution: piDistribution,
  });
});

/* SSE fichier — rattrapage puis live */
app.get('/stream-continuous', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  fileClients.add(res);

  // État initial
  res.write(`event: state\ndata: ${JSON.stringify({
    running: true,
    total_decimals: piTotal,
    source: path.basename(resolveCompletFile()),
    distribution: piDistribution,
  })}\n\n`);

  // Catch-up : envoyer la fin de la valeur rapidement
  const existing = piDigits.slice(2);
  if (existing.length > 0) {
    const TAIL = Math.min(LIVE_TAIL, existing.length);
    const tail = existing.slice(-TAIL);
    const offsetStart = existing.length - TAIL;
    for (let i = 0; i < tail.length; i += SSE_BLOCK_SIZE) {
      const block = tail.slice(i, i + SSE_BLOCK_SIZE);
      setTimeout(() => {
        try {
          res.write(`event: digits\ndata: ${JSON.stringify({
            block,
            offset: offsetStart + i,
            total: piTotal,
          })}\n\n`);
        } catch { fileClients.delete(res); }
      }, (i / SSE_BLOCK_SIZE) * 8);
    }
  }

  // Heartbeat toutes les 30s
  const ping = setInterval(() => {
    try {
      res.write(':ping\n\n');
    } catch {
      clearInterval(ping);
      fileClients.delete(res);
    }
  }, 30000);

  req.on('close', () => {
    clearInterval(ping);
    fileClients.delete(res);
  });
});

/* Liste des snapshots */
app.get('/snapshots', async (req, res) => {
  try {
    const files = await fs.promises.readdir(DATA_DIR);
    const snaps = files
      .filter(f => f.startsWith('pi_') && f.endsWith('.txt') && f !== 'pi_digits.txt' && f !== 'pi_complet.txt' && f !== 'pi_history.log')
      .map(f => {
        const n = parseInt(f.replace('pi_', '').replace('.txt', ''), 10);
        return { n, file: f, path: `/snapshot/${n}` };
      })
      .sort((a, b) => a.n - b.n);
    res.json({ snapshots: snaps });
  } catch { res.json({ snapshots: [] }); }
});

/* Télécharger un snapshot */
app.get('/snapshot/:n', (req, res) => {
  const n = parseInt(req.params.n, 10);
  const file = snapshotPath(n);
  if (!fs.existsSync(file)) return res.status(404).type('text/plain').send('# Snapshot non trouvé.\n');
  res.attachment(`pi_${n}.txt`);
  res.sendFile(file);   // en flux : jamais le fichier entier en mémoire
});

/* Télécharger pi_complet.txt */
app.get('/complet', (req, res) => {
  const filePath = resolveCompletFile();
  if (!fs.existsSync(filePath)) return res.status(404).type('text/plain').send('# Aucun fichier complet.\n');
  res.attachment(path.basename(filePath));
  res.sendFile(path.resolve(filePath));
});

/* Recherche d'une décimale par rang (1-based) */
app.get('/digit', (req, res) => {
  const rank = parseInt(req.query.rank, 10);
  if (!rank || rank < 1) return res.status(400).json({ error: 'Rang invalide' });
  const idx = rank + 1; // skip "3."
  const digits = piDigits;
  if (idx >= digits.length) {
    return res.json({ rank, digit: null, available: digits.length - 2 });
  }
  res.json({ rank, digit: digits[idx], available: digits.length - 2 });
});

/* Retourne un bloc de ~500 décimales centré sur le rang demandé */
app.get('/digits-around', (req, res) => {
  const rank = parseInt(req.query.rank, 10);
  if (!rank || rank < 1) return res.status(400).json({ error: 'Rang invalide' });

  const digits = piDigits;
  const total = digits.length - 2;
  if (rank > total) {
    return res.json({ rank, block: null, offset: null, total, message: 'Rang non encore disponible' });
  }

  const RADIUS = 500;
  let start = Math.max(0, rank - RADIUS);
  let end = Math.min(total, rank + RADIUS);
  start = Math.floor(start / 10) * 10;

  const block = digits.slice(2 + start, 2 + end);
  res.json({ rank, block, offset: start, total });
});

/* Recherche d'une chaîne de chiffres dans pi_complet.txt */
app.get('/search-chain', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2 || q.length > 20 || !/^\d+$/.test(q)) {
    return res.status(400).json({ error: 'Chaîne invalide (2–20 chiffres)' });
  }

  const positions = [];
  const digits = piDigits;
  const totalAvailable = digits.length - 2;

  if (digits.length > 2) {
    const decPart = digits.slice(2);
    let idx = decPart.indexOf(q);
    while (idx !== -1) {
      positions.push(idx + 1); // rank 1-based
      idx = decPart.indexOf(q, idx + 1);
    }
  }

  const unique = [...new Set(positions)].sort((a, b) => a - b);

  res.json({
    query: q,
    positions: unique,
    total_checked: Math.max(totalAvailable, 0),
    count: unique.length,
  });
});

/* ── Démarrage — mode lecture fichier ── */
app.listen(PORT, async () => {
  console.log(`π Explorer en ligne : http://localhost:${PORT}`);
  console.log('  Mode : affichage depuis pi_complet.txt / pi_N.txt (uploadé par le Raspberry)');

  await loadPiFile();
  watchPiFile();
});
