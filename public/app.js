/* ════════════════════════════════════════════════════════════════════════════
   Pi — Logique du frontend (retranscription en direct depuis pi_complet.txt)
   ════════════════════════════════════════════════════════════════════════════ */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n).toLocaleString('fr-FR');

  /* ── Thème (même logique que phi.tmktools.com) ── */
  const THEME_KEY = 'pi-theme';
  const systemTheme = () => (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const currentTheme = () => {
    const t = document.documentElement.dataset.theme;
    return t === 'light' || t === 'dark' ? t : systemTheme();
  };
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#f6f4ee' : '#0b0f14';
  }
  function setupThemeToggle(button) {
    const refreshLabel = () => {
      const label = currentTheme() === 'light' ? 'Passer au thème sombre' : 'Passer au thème clair';
      button.setAttribute('aria-label', label);
      button.title = label;
    };
    button.addEventListener('click', () => {
      const next = currentTheme() === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch {}
      refreshLabel();
    });
    window.matchMedia?.('(prefers-color-scheme: light)').addEventListener('change', () => {
      let stored = null;
      try { stored = localStorage.getItem(THEME_KEY); } catch {}
      if (!stored) { applyTheme(systemTheme()); refreshLabel(); }
    });
    refreshLabel();
  }

  /* ── Notifications ── */
  const toastTimers = new Map();
  function toast(message, kind = 'info') {
    const key = `${kind}|${message}`;
    const existing = toastTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      toastTimers.delete(key);
      $('toastBox').querySelector(`[data-key="${CSS.escape(key)}"]`)?.remove();
    }
    const el = document.createElement('div');
    el.className = `toast toast-${kind}`;
    el.dataset.key = key;
    el.textContent = message;
    $('toastBox').appendChild(el);
    requestAnimationFrame(() => el.classList.add('on'));
    const timer = setTimeout(() => {
      el.classList.remove('on');
      setTimeout(() => { el.remove(); toastTimers.delete(key); }, 300);
    }, 3500);
    toastTimers.set(key, timer);
  }

  /* ── État ── */
  const LINE_DIGITS = 100;   // décimales par ligne, comme sur phi
  const GROUP_DIGITS = 10;   // groupes alignés sur les rangs
  const MAX_LINES = 10;      // fin de la valeur : 1 000 décimales au plus
  const DIGIT_RENDER_DELAY = 45;
  let es = null;
  let nextRank = 0;          // rang attendu pour la prochaine décimale affichée
  let latestEl = null;
  let digitQueue = [];
  let digitRenderTimer = null;
  let caughtUp = false;
  let serverDistribution = new Array(10).fill(0);
  let serverTotalDigits = 0;
  let reconnectDelay = 2000;

  /* ── État du calculateur (même badge que phi) ── */
  async function updateCalculatorStatus() {
    const badge = $('calcStatus');
    let state = 'unknown';
    let title = 'Impossible de joindre le service de statut — voir le détail';
    try {
      const r = await fetch('/api/health/data', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const calc = (await r.json()).connections.calculator_to_server;
      state = calc.status === 'connected' ? 'active' : calc.status === 'stale' ? 'paused' : 'unknown';
      const seen = calc.last_seen_at ? new Date(calc.last_seen_at).toLocaleString('fr-FR') : 'aucun signal reçu';
      title = `Dernier signal du calculateur : ${seen}${calc.stage ? ' · ' + calc.stage : ''} — voir le détail`;
    } catch {}
    badge.dataset.state = state;
    badge.title = title;
    $('calcStatusText').textContent = { active: 'Calcul actif', paused: 'Calcul en pause', unknown: 'Calculateur : aucun signal' }[state];
  }

  /* ── Nombre en lettres (compteur) ── */
  function nombreEnLettres(n) {
    if (n === 0) return 'zéro';
    const unit = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf'];
    const dizaine = ['', 'dix', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'];
    const teens = ['dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'];
    const groupes = [['', ''], ['mille', 'mille'], ['million', 'millions'], ['milliard', 'milliards'], ['billion', 'billions'], ['billiard', 'billiards'], ['trillion', 'trillions']];
    function conv(m, isFinal = false) {
      if (m < 10) return unit[m];
      if (m < 20) return teens[m - 10];
      if (m < 70) {
        const d = Math.floor(m / 10), u = m % 10;
        return u === 1 ? dizaine[d] + '-et-un' : dizaine[d] + (u > 0 ? '-' + unit[u] : '');
      }
      if (m < 80) { const r = m - 60; return r === 1 ? 'soixante-et-onze' : 'soixante-' + conv(r); }
      if (m < 100) { const r = m - 80; return r === 1 ? 'quatre-vingt-un' : 'quatre-vingt' + (r > 0 ? '-' + conv(r) : 's'); }
      if (m < 1000) {
        const c = Math.floor(m / 100), r = m % 100;
        const centStr = c > 1 ? unit[c] + ' cent' : 'cent';
        if (r > 0) return centStr + ' ' + conv(r);
        if (!isFinal) return centStr;
        return c > 1 ? centStr + 's' : centStr;
      }
      const parts = [];
      let reste = m;
      while (reste > 0) { parts.push(reste % 1000); reste = Math.floor(reste / 1000); }
      let result = '';
      for (let i = parts.length - 1; i >= 0; i--) {
        const val = parts[i];
        if (val === 0) continue;
        let piece;
        if (i === 0) piece = conv(val, true);
        else if (i === 1) piece = val > 1 ? conv(val) + ' mille' : 'mille';
        else { const [sg, pl] = groupes[i] || ['', '']; if (!sg) continue; piece = val > 1 ? conv(val) + ' ' + pl : 'un ' + sg; }
        result = result ? result + ' ' + piece : piece;
      }
      return result || 'zéro';
    }
    return conv(n, true);
  }

  /* ── Compteur ── */
  function updateCounter(n) {
    $('latestTotal').textContent = n > 0 ? fmt(n) : '—';
    $('latestTotalWords').textContent = n > 0 ? nombreEnLettres(n) : '';
  }

  /* ── Fin de la valeur, en lignes de 100 chiffres groupés par 10 ── */
  function updateRange() {
    const first = $('latestDigits').querySelector('.tail-rank');
    $('latestRange').textContent = first
      ? `Décimales n° ${first.textContent} à ${fmt(nextRank - 1)} (fichier pi_complet.txt)`
      : '';
  }

  function addDigit(ch, rank, animate) {
    const box = $('latestDigits');
    // Une décimale non contiguë (nouveau fichier, saut de rang) : on repart d'une zone vide.
    if (rank !== nextRank) box.replaceChildren();
    let line = box.lastElementChild;
    if (!line || (rank - 1) % LINE_DIGITS === 0) {
      line = document.createElement('div');
      line.className = 'tail-line';
      const label = document.createElement('span');
      label.className = 'tail-rank';
      label.textContent = fmt(rank);
      const text = document.createElement('span');
      text.className = 'tail-digits';
      line.append(label, text);
      box.appendChild(line);
      while (box.childElementCount > MAX_LINES) box.firstElementChild.remove();
    } else if ((rank - 1) % GROUP_DIGITS === 0) {
      line.lastElementChild.append(' ');
    }
    const span = document.createElement('span');
    span.className = 'v' + ch;
    span.textContent = ch;
    span.dataset.rank = rank;
    line.lastElementChild.appendChild(span);
    nextRank = rank + 1;
    if (animate) markLatest(span);
    else latestEl = span;
  }

  function markLatest(span) {
    if (latestEl) { latestEl.classList.remove('tail-latest'); latestEl.removeAttribute('title'); }
    latestEl = span;
    span.classList.add('tail-latest');
    span.title = `Dernière décimale retranscrite (n° ${fmt(Number(span.dataset.rank))})`;
  }

  function appendBlock(block, offset, total) {
    $('latestEmpty').hidden = true;
    if (!caughtUp) {
      // Rattrapage initial : affichage immédiat, sans animation
      for (let i = 0; i < block.length; i++) addDigit(block[i], offset + i + 1, false);
      if (offset + block.length >= total) {
        caughtUp = true;
        if (latestEl) markLatest(latestEl);
      }
      updateRange();
      return;
    }
    for (let i = 0; i < block.length; i++) digitQueue.push({ ch: block[i], rank: offset + i + 1 });
    if (!digitRenderTimer) renderQueue();
  }

  function renderQueue() {
    const item = digitQueue.shift();
    if (!item) { digitRenderTimer = null; return; }
    addDigit(item.ch, item.rank, true);
    updateRange();
    digitRenderTimer = setTimeout(renderQueue, DIGIT_RENDER_DELAY);
  }

  async function scrollToRank(rank) {
    const glow = (el) => {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('search-glow');
      setTimeout(() => el.classList.remove('search-glow'), 2500);
    };
    const target = document.querySelector(`#latestDigits [data-rank="${rank}"]`);
    if (target) { glow(target); return; }
    toast(`Chargement de la zone autour de la décimale n°${fmt(rank)}…`, 'info');
    try {
      const r = await fetch(`/digits-around?rank=${rank}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const { block, offset } = await r.json();
      if (!block) { toast('Rang non encore disponible.', 'error'); return; }
      // Les lignes restent alignées sur les centaines, comme pour le direct
      nextRank = -1;
      for (let i = 0; i < block.length; i++) addDigit(block[i], offset + i + 1, false);
      updateRange();
      const el = document.querySelector(`#latestDigits [data-rank="${rank}"]`);
      if (el) glow(el);
    } catch (err) {
      toast(`Impossible de charger la zone : ${err.message}`, 'error');
    }
  }

  /* ── Distribution (même rendu que phi) ── */
  function renderDist() {
    const box = $('distBox');
    if (serverTotalDigits === 0 || serverDistribution.every((c) => c === 0)) {
      box.innerHTML = '<p class="tool-out">Statistiques indisponibles pour le moment.</p>';
      return;
    }
    const pctFmt = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    box.innerHTML = serverDistribution
      .map((c, d) => ({ d, c, pct: (c / serverTotalDigits) * 100 }))
      .sort((a, b) => b.pct - a.pct)
      .map(({ d, c, pct }) => `
      <div class="dist-row" title="${fmt(c)} occurrences">
        <span class="v${d} dist-label">${d}</span>
        <div class="dist-track"><div class="dist-fill bg-v${d}" style="width:${Math.min(100, pct * 5)}%"></div></div>
        <span class="dist-count">${pct.toLocaleString('fr-FR', pctFmt)} %</span>
      </div>`).join('');
  }

  /* ── Téléchargements et date de mise à jour ── */
  async function loadSnapshots() {
    const link = $('snapshotPalier');
    try {
      const { snapshots } = await (await fetch('/snapshots')).json();
      const last = snapshots[snapshots.length - 1];
      link.hidden = !last;
      if (!last) return;
      link.href = `/snapshot/${last.n}`;
      link.download = `pi_${last.n}.txt`;
      $('snapshotPalierText').textContent = `Dernier palier (${fmt(last.n)} décimales)`;
    } catch { link.hidden = true; }
  }

  async function updateStorage() {
    try {
      const { total_digits_stored, last_modified, file_size_kb } = await (await fetch('/stats')).json();
      const date = last_modified ? new Date(last_modified).toLocaleString('fr-FR') : null;
      $('latestUpdated').textContent = date || '—';
      const meta = $('snapshotMeta');
      meta.hidden = !(total_digits_stored > 0);
      const size = file_size_kb > 1024 ? `${(file_size_kb / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo` : `${Math.round(file_size_kb || 0)} Ko`;
      meta.textContent = `${fmt(total_digits_stored)} décimales · ${size}${date ? ' · mis à jour le ' + date : ''}`;
    } catch {}
  }

  /* ── Flux SSE : rattrapage puis direct ── */
  function applyState(st) {
    serverTotalDigits = st.total_decimals || 0;
    if (Array.isArray(st.distribution) && st.distribution.length === 10) serverDistribution = st.distribution;
    renderDist();
    updateCounter(serverTotalDigits);
  }

  function connectFileStream() {
    if (es) { try { es.close(); } catch {} }
    fetch('/continuous-state').then((r) => r.json()).then(applyState).catch(() => {});
    es = new EventSource('/stream-continuous');
    es.addEventListener('state', (e) => applyState(JSON.parse(e.data)));
    es.addEventListener('digits', (e) => {
      const { block, offset, total } = JSON.parse(e.data);
      appendBlock(block, offset, total);
    });
    es.addEventListener('milestone', (e) => {
      const { total_decimals } = JSON.parse(e.data);
      loadSnapshots();
      toast(`${fmt(total_decimals)} décimales disponibles`, 'ok');
    });
    // Fichier remplacé ou réécrit : on repart d'un affichage propre
    const reload = () => setTimeout(() => window.location.reload(), 1200);
    es.addEventListener('reload', reload);
    es.addEventListener('reset', reload);
    es.onopen = () => { reconnectDelay = 2000; updateStorage(); };
    es.onerror = () => {
      if (es.readyState !== EventSource.CLOSED) return; // le navigateur se reconnecte seul
      reconnectDelay = Math.min(reconnectDelay * 1.5, 30000);
      setTimeout(connectFileStream, reconnectDelay);
    };
  }

  /* ── Recherches ── */
  let searchAbort = null;
  async function searchRank(value) {
    const rank = parseInt(value, 10);
    if (!rank || rank < 1) { $('rankOut').textContent = 'Entrez un rang pour afficher la décimale correspondante.'; return; }
    if (searchAbort) searchAbort.abort();
    searchAbort = new AbortController();
    try {
      const r = await fetch(`/digit?rank=${rank}`, { signal: searchAbort.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const { digit, available } = await r.json();
      if (digit !== null) {
        $('rankOut').innerHTML = `Décimale <strong>n°${fmt(rank)}</strong> = <button type="button" class="bigDigit v${digit}" data-rank="${rank}" title="Cliquer pour localiser">${digit}</button>`;
      } else {
        $('rankOut').textContent = `Décimale n°${fmt(rank)} non encore retranscrite (${fmt(available)} disponibles).`;
      }
    } catch (err) {
      if (err.name !== 'AbortError') $('rankOut').textContent = 'Erreur de recherche.';
    }
  }

  let chainAbort = null;
  async function searchChain(value) {
    const q = value.trim();
    if (!q || q.length < 2 || !/^\d+$/.test(q)) { $('chainOut').textContent = 'Entrez une suite de 2 à 20 chiffres.'; return; }
    if (chainAbort) chainAbort.abort();
    chainAbort = new AbortController();
    try {
      const r = await fetch(`/search-chain?q=${encodeURIComponent(q)}`, { signal: chainAbort.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const { positions, total_checked } = await r.json();
      if (positions.length) {
        const list = positions.slice(0, 5).map((p) => `<button type="button" class="search-pos" data-rank="${p}" title="Cliquer pour localiser">#${fmt(p)}</button>`).join(', ');
        const more = positions.length > 5 ? ` et ${fmt(positions.length - 5)} autres` : '';
        $('chainOut').innerHTML = `Trouvée <strong>${fmt(positions.length)} fois</strong> parmi ${fmt(total_checked)} décimales : ${list}${more}`;
      } else {
        $('chainOut').textContent = `Introuvable dans les ${fmt(total_checked)} décimales vérifiées.`;
      }
    } catch (err) {
      if (err.name !== 'AbortError') $('chainOut').textContent = 'Erreur de recherche.';
    }
  }

  /* ── Installation de l'application (même logique que phi) ── */
  function setupInstallButton(button, onInstalled) {
    let deferred = null;
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferred = event;
      button.hidden = false;
    });
    button.addEventListener('click', async () => {
      if (!deferred) return;
      button.disabled = true;
      await deferred.prompt();
      const { outcome } = await deferred.userChoice;
      deferred = null;
      button.hidden = true;
      button.disabled = false;
      if (outcome === 'accepted') onInstalled();
    });
    window.addEventListener('appinstalled', () => {
      button.hidden = true;
      onInstalled();
    });
  }

  /* ── Service worker : hors ligne + mise à jour proposée à l'utilisateur ── */
  function setupServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      const banner = $('updateBanner');
      const proposeUpdate = (worker) => {
        banner.hidden = false;
        $('updateButton').addEventListener('click', () => worker.postMessage({ type: 'SKIP_WAITING' }), { once: true });
        $('updateDismiss').addEventListener('click', () => { banner.hidden = true; }, { once: true });
      };
      if (reg.waiting && navigator.serviceWorker.controller) proposeUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state !== 'installed') return;
          if (navigator.serviceWorker.controller) proposeUpdate(worker);
          else toast('Pi est disponible hors ligne.', 'info');
        });
      });
    }).catch(() => {
      // Un échec d'enregistrement n'empêche pas l'application de fonctionner
    });
  }

  /* ── Initialisation ── */
  function boot() {
    setupThemeToggle($('themeToggle'));
    setupInstallButton($('installButton'), () => toast('Application installée.', 'ok'));
    setupServiceWorker();
    $('rankSearch').addEventListener('input', (e) => searchRank(e.target.value));
    $('chainSearch').addEventListener('input', (e) => searchChain(e.target.value));
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.bigDigit, .search-pos');
      if (btn) scrollToRank(parseInt(btn.dataset.rank, 10));
    });

    renderDist();
    updateStorage();
    loadSnapshots();
    updateCalculatorStatus();
    connectFileStream();
    setInterval(() => { updateStorage(); loadSnapshots(); }, 30000);
    setInterval(updateCalculatorStatus, 30000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
