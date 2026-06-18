// app.js — DraftDex v2 — full app with live sync, snake visualizer, trades

// ============================================================
//  STATE
// ============================================================
let state = {
  user: null,
  draft: null,
  view: 'board',
  pickModalSlot: null,
  pickType: 'pick',
  condPokeSelected: null,
  gridMode: 'grid',
  analysisTab: 'types',
  tradeTab: 'incoming',
  notifications: [],
  onlineUsers: {},
  trades: {},
  unsubscribers: [],
  draftLog: [],
};

// ============================================================
//  STORAGE
// ============================================================
function saveDraftLocal(draft) {
  if (!draft) return;
  const all = JSON.parse(localStorage.getItem('draftdex_drafts') || '{}');
  all[draft.id] = draft;
  localStorage.setItem('draftdex_drafts', JSON.stringify(all));
  localStorage.setItem('draftdex_current', draft.id);
}

function loadDraftLocal(id) {
  const all = JSON.parse(localStorage.getItem('draftdex_drafts') || '{}');
  return all[id] || null;
}

function getAllDraftsLocal() {
  return Object.values(JSON.parse(localStorage.getItem('draftdex_drafts') || '{}'));
}

function saveUser(u) { localStorage.setItem('draftdex_user', JSON.stringify(u)); }
function loadUser() { try { return JSON.parse(localStorage.getItem('draftdex_user')); } catch { return null; } }
function genId() { return Math.random().toString(36).slice(2, 10).toUpperCase(); }

// ============================================================
//  SAVE — local + firebase
// ============================================================
function saveDraft() {
  if (!state.draft) return;
  saveDraftLocal(state.draft);
  if (FirebaseSync.isSyncEnabled()) {
    FirebaseSync.pushDraft(state.draft).catch(console.error);
  }
}

// ============================================================
//  FORMATS
// ============================================================
const FORMATS = {
  'vgc-2024-rg':   { name: 'VGC 2024 Reg G',           baseFilter: p => p.gen <= 9 },
  'vgc-2024-rf':   { name: 'VGC 2024 Reg F',           baseFilter: p => !isLegendary(p) },
  'vgc-2023-ra':   { name: 'VGC 2023 Reg A',           baseFilter: p => p.gen === 9 },
  'sv-ou':         { name: 'Scarlet & Violet OU',       baseFilter: p => p.gen === 9 && !isLegendary(p) },
  'natdex-ou':     { name: 'National Dex OU',           baseFilter: p => !isLegendary(p) },
  'natdex-custom': { name: 'National Dex (Custom)',     baseFilter: p => true, custom: true },
  'little-cup':    { name: 'Little Cup',                baseFilter: p => p.bst < 400 },
  'gen9-doubles':  { name: 'Gen 9 Doubles',             baseFilter: p => p.gen === 9 },
  'gen8-vgc':      { name: 'Gen 8 VGC',                 baseFilter: p => p.gen === 8 },
  'champions':     { name: 'Champions (2025)',           baseFilter: p => p.gen === 9 || !!p.new },
  'custom':        { name: 'Custom Format',             baseFilter: p => true, custom: true },
};

const LEGENDARY_IDS = new Set([
  144,145,146,150,151,243,244,245,249,250,251,
  377,378,379,380,381,382,383,384,385,386,
  480,481,482,483,484,485,486,487,488,489,490,491,492,493,
  638,639,640,641,642,643,644,645,646,647,648,649,
  716,717,718,719,720,721,
  785,786,787,788,791,792,793,794,795,796,797,798,799,800,801,802,803,804,805,806,807,808,809,
  888,889,890,892,894,895,896,897,898,
  955,956,957,958,959,960,961,962,963,964,
  1025,1026,1027,1028,1029,1030
]);

function isLegendary(p) { return LEGENDARY_IDS.has(p.id); }

function getFormatPool() {
  if (!state.draft) return POKEMON_DB;
  const fmt = FORMATS[state.draft.format] || FORMATS['natdex-custom'];
  let pool = POKEMON_DB.filter(fmt.baseFilter);
  const banned = state.draft.banned || [];
  const unbanned = state.draft.unbanned || [];
  pool = pool.filter(p => !banned.includes(p.id));
  unbanned.forEach(id => { if (!pool.find(x => x.id === id)) { const p = POKEMON_DB.find(x => x.id === id); if (p) pool.push(p); } });
  return pool;
}

// ============================================================
//  PLAYER HELPERS
// ============================================================
function getMyPlayer() {
  if (!state.draft || !state.user) return null;
  const players = normalisePlayers(state.draft.players);
  return players.find(p => p.username === state.user.username) || null;
}

function normalisePlayers(players) {
  if (!players) return [];
  if (Array.isArray(players)) return players;
  return Object.values(players);
}

function getMyPicks()        { const pl = getMyPlayer(); return pl ? normalisePicks(pl.picks) : []; }
function getMyConditionals() { const pl = getMyPlayer(); return pl ? normalisePicks(pl.conditionals) : []; }

function normalisePicks(picks) {
  if (!picks) return [];
  if (Array.isArray(picks)) return picks;
  return Object.values(picks);
}

// ── TURN LOGIC ────────────────────────────────────────────────
function getTurnOrder() {
  if (!state.draft) return [];
  const players = normalisePlayers(state.draft.players);
  const round = state.draft.currentRound || 1;
  return round % 2 === 0 ? [...players].reverse() : [...players];
}

function getCurrentPicker() {
  const order = getTurnOrder();
  if (!order.length) return null;
  const turn = (state.draft.currentTurn || 0) % order.length;
  return order[turn];
}

function isMyTurn() {
  if (!state.draft || !state.user) return false;
  if (state.user.role === 'admin' && !state.draft.started) return true;
  const cur = getCurrentPicker();
  return cur?.username === state.user.username;
}

function advanceTurn() {
  const players = normalisePlayers(state.draft.players);
  if (!players.length) return;
  state.draft.currentTurn = (state.draft.currentTurn || 0) + 1;
  const totalPicks = players.reduce((a, p) => a + normalisePicks(p.picks).length, 0);
  state.draft.currentRound = Math.floor(totalPicks / players.length) + 1;
  if (FirebaseSync.isSyncEnabled()) {
    FirebaseSync.updateDraftField(state.draft.id, 'currentTurn', state.draft.currentTurn);
    FirebaseSync.updateDraftField(state.draft.id, 'currentRound', state.draft.currentRound);
  }
}

// ── ADD / REMOVE PICKS ────────────────────────────────────────
function addPick(pokemon, pickType, condition, condRound, condNotes, condPriority) {
  const pl = getMyPlayer();
  if (!pl) return;
  const entry = { id: genId(), pokemon, type: pickType, addedAt: Date.now(), addedRound: state.draft?.currentRound || 1 };

  if (pickType === 'conditional') {
    Object.assign(entry, { condition, condRound, condNotes, condPriority });
    pl.conditionals = pl.conditionals || [];
    if (Array.isArray(pl.conditionals)) pl.conditionals.push(entry);
    else pl.conditionals[entry.id] = entry;
    if (FirebaseSync.isSyncEnabled()) FirebaseSync.pushConditional(state.draft.id, pl.id, entry);
  } else {
    pl.picks = pl.picks || [];
    if (Array.isArray(pl.picks)) pl.picks.push(entry);
    else pl.picks[entry.id] = entry;
    if (FirebaseSync.isSyncEnabled()) {
      FirebaseSync.pushPick(state.draft.id, pl.id, entry);
      FirebaseSync.pushLogEntry(state.draft.id, { type: 'pick', username: pl.username, pokemonName: pokemon.name, pokemonId: pokemon.id, round: state.draft.currentRound });
    }
    advanceTurn();
  }

  saveDraftLocal(state.draft);
  renderAll();
  showToast(`${pokemon.name} picked!`);
}

function removePick(pickId) {
  const pl = getMyPlayer();
  if (!pl) return;
  if (Array.isArray(pl.picks))        pl.picks        = pl.picks.filter(p => p.id !== pickId);
  else                                delete pl.picks[pickId];
  if (Array.isArray(pl.conditionals)) pl.conditionals = pl.conditionals.filter(p => p.id !== pickId);
  else                                delete pl.conditionals?.[pickId];
  if (FirebaseSync.isSyncEnabled()) {
    FirebaseSync.removePick(state.draft.id, pl.id, pickId);
    FirebaseSync.removeConditional(state.draft.id, pl.id, pickId);
  }
  saveDraftLocal(state.draft);
  renderAll();
}

// ============================================================
//  AUTH
// ============================================================
function showAuthModal() { document.getElementById('auth-modal').classList.remove('hidden'); }
function hideAuthModal() { document.getElementById('auth-modal').classList.add('hidden'); }

function doLogin() {
  const username = document.getElementById('auth-username').value.trim();
  const code     = document.getElementById('auth-draft-code').value.trim().toUpperCase();
  const role     = document.getElementById('auth-role').value;
  if (!username) { showToast('Enter a username'); return; }

  let user = { id: genId(), username, role, draftId: null };

  if (role === 'admin') {
    const d = makeFreshDraft(username);
    state.draft = d;
    user.draftId = d.id;
    user.playerId = d.players[0]?.id || user.id;
    saveDraft();
  } else {
    if (!code) { showToast('Enter a draft code'); return; }
    // Try firebase first, then local
    const tryJoin = (d) => {
      if (!d) { showToast('Draft not found — check the code'); return; }
      state.draft = d;
      user.draftId = d.id;
      const players = normalisePlayers(d.players);
      let existing = players.find(p => p.username === username);
      if (!existing) {
        const newPlayer = { id: user.id, username, picks: [], conditionals: [] };
        if (Array.isArray(d.players)) d.players.push(newPlayer);
        else { d.players = d.players || {}; d.players[user.id] = newPlayer; }
        if (FirebaseSync.isSyncEnabled()) {
          FirebaseSync.updateDraftField(d.id, `players/${user.id}`, newPlayer);
        }
        user.playerId = user.id;
      } else {
        user.playerId = existing.id;
      }
      saveDraftLocal(d);
      state.user = user;
      saveUser(user);
      hideAuthModal();
      afterLogin();
    };

    if (FirebaseSync.isSyncEnabled()) {
      // fetch once from firebase
      firebase.database().ref('drafts/' + code).once('value').then(snap => {
        tryJoin(snap.val() || loadDraftLocal(code));
      }).catch(() => tryJoin(loadDraftLocal(code)));
      return;
    } else {
      tryJoin(loadDraftLocal(code));
      return;
    }
  }

  state.user = user;
  saveUser(user);
  hideAuthModal();
  afterLogin();
}

function doLogout() {
  state.unsubscribers.forEach(fn => fn());
  state.user = null; state.draft = null;
  localStorage.removeItem('draftdex_user');
  location.reload();
}

function afterLogin() {
  if (!state.user || !state.draft) return;
  const url = new URL(location.href);
  url.searchParams.set('draft', state.draft.id);
  history.replaceState({}, '', url.toString());

  if (FirebaseSync.isSyncEnabled()) {
    // live sync
    const unsub1 = FirebaseSync.subscribeToDraft(state.draft.id, remoteDraft => {
      state.draft = remoteDraft;
      saveDraftLocal(remoteDraft);
      renderAll();
    });
    const unsub2 = FirebaseSync.subscribeToPresence(state.draft.id, online => {
      state.onlineUsers = online;
      renderPresence();
    });
    const unsub3 = FirebaseSync.subscribeToTrades(state.draft.id, trades => {
      state.trades = trades || {};
      renderTradesBadge();
      if (state.view === 'trades') renderTrades();
    });
    const unsub4 = FirebaseSync.subscribeToNotifications(state.draft.id, state.user.playerId, notifs => {
      state.notifications = notifs;
      renderNotifBadge();
    });
    const unsub5 = FirebaseSync.subscribeToLog(state.draft.id, log => {
      state.draftLog = log;
      if (state.view === 'board') renderDraftLog();
    });
    state.unsubscribers.push(unsub1, unsub2, unsub3, unsub4, unsub5);
    FirebaseSync.setPresence(state.draft.id, state.user.playerId, state.user.username);
  }

  renderAll();
}

function makeFreshDraft(adminName) {
  const adminId = genId();
  return {
    id: genId(), name: 'New Draft', format: 'natdex-custom',
    formatName: 'National Dex (Custom)',
    rounds: 6, maxPlayers: 8, snakeDraft: true,
    players: [{ id: adminId, username: adminName, picks: [], conditionals: [] }],
    banned: [], unbanned: [],
    currentRound: 1, currentTurn: 0, started: false,
    createdAt: Date.now(), adminName,
    log: {}, trades: {}, notifications: {},
  };
}

// ============================================================
//  RENDER NAV
// ============================================================
function renderNav() {
  const u = state.user;
  const notifCount = state.notifications.filter(n => !n.read).length;
  const tradeCount = Object.values(state.trades).filter(t => t.status === 'pending' && t.targetUsername === state.user?.username).length;

  document.getElementById('nav-user').innerHTML = u
    ? `<span class="nav-username"><span class="nav-role-badge ${u.role}">${u.role}</span>${u.username}</span>
       <button class="btn-ghost-sm" onclick="doLogout()">Log out</button>`
    : `<button class="btn-primary" onclick="showAuthModal()">Sign in</button>`;

  document.getElementById('nav-draft-code').innerHTML = state.draft
    ? `<span class="draft-code-label">Code: <strong>${state.draft.id}</strong></span>
       <button class="btn-ghost-sm" onclick="copyDraftLink()">Copy link</button>
       ${FirebaseSync.isSyncEnabled() ? '<span class="sync-badge">🟢 Live</span>' : '<span class="sync-badge offline">⚪ Offline</span>'}`
    : '';

  document.querySelectorAll('.nav-link').forEach(el => {
    let badge = '';
    if (el.dataset.view === 'trades' && tradeCount > 0) badge = `<span class="nav-badge">${tradeCount}</span>`;
    el.innerHTML = el.dataset.label + badge;
    el.classList.toggle('active', el.dataset.view === state.view);
  });

  // Show admin controls block
  if (state.user?.role === 'admin') {
    document.getElementById('admin-block').style.display = 'block';
  }
}

function switchView(v) {
  state.view = v;
  document.querySelectorAll('.view').forEach(el => el.classList.remove('active'));
  document.getElementById('view-' + v)?.classList.add('active');
  renderNav();
  if (v === 'board')    renderBoard();
  if (v === 'pool')     renderPool();
  if (v === 'analysis') renderAnalysis();
  if (v === 'trades')   renderTrades();
  if (v === 'history')  renderHistory();
}

function copyDraftLink() {
  navigator.clipboard.writeText(location.href).then(() => showToast('Link copied!'));
}

function renderPresence() {
  const el = document.getElementById('online-presence');
  if (!el) return;
  const users = Object.values(state.onlineUsers).filter(u => u.online);
  el.innerHTML = users.map(u => `<span class="presence-dot" title="${u.username} is online">${u.username[0].toUpperCase()}</span>`).join('');
}

function renderNotifBadge() {
  const count = state.notifications.filter(n => !n.read).length;
  const el = document.getElementById('notif-badge');
  if (el) { el.textContent = count || ''; el.style.display = count ? 'flex' : 'none'; }
}

function renderTradesBadge() {
  const count = Object.values(state.trades).filter(t => t.status === 'pending' && t.targetUsername === state.user?.username).length;
  document.querySelectorAll('[data-view="trades"]').forEach(el => {
    const badge = el.querySelector('.nav-badge');
    if (badge) badge.textContent = count || '';
  });
}

// ============================================================
//  RENDER DRAFT HEADER
// ============================================================
function renderDraftHeader() {
  if (!state.draft) return;
  const d = state.draft;
  document.getElementById('draft-title').value = d.name;
  document.getElementById('format-display').textContent = FORMATS[d.format]?.name || d.formatName || d.format;

  const cur = getCurrentPicker();
  const isMine = cur?.username === state.user?.username;
  document.getElementById('turn-indicator').textContent = cur ? `${cur.username}'s turn` : '—';
  document.getElementById('turn-indicator').style.color = isMine ? 'var(--green)' : 'var(--text-muted)';
  document.getElementById('meta-round').textContent = d.currentRound || 1;

  document.getElementById('stat-picks').textContent = getMyPicks().length;
  document.getElementById('stat-conds').textContent = getMyConditionals().length;
  const myTypes = new Set(); getMyPicks().forEach(pk => pk.pokemon.types.forEach(t => myTypes.add(t)));
  document.getElementById('stat-types').textContent = myTypes.size;

  renderRoundTracker();
  renderRoster();
  renderSnakeVisualizer();
}

function renderRoundTracker() {
  const tracker = document.getElementById('round-tracker');
  if (!tracker) return;
  const rounds = parseInt(state.draft?.rounds) || 6;
  const cur = state.draft?.currentRound || 1;
  tracker.innerHTML = Array.from({ length: rounds }, (_, i) => {
    const n = i + 1;
    const cls = n < cur ? 'done' : n === cur ? 'active' : '';
    return `<div class="round-dot ${cls}">${n}</div>`;
  }).join('');
}

function renderRoster() {
  const el = document.getElementById('player-roster');
  if (!el || !state.draft) return;
  const players = normalisePlayers(state.draft.players);
  const cur = getCurrentPicker();
  el.innerHTML = players.map(p => {
    const picks = normalisePicks(p.picks).length;
    const conds = normalisePicks(p.conditionals).length;
    const isOnline = state.onlineUsers[p.id]?.online;
    const isCur = cur?.username === p.username;
    return `<div class="roster-row ${isCur ? 'current-turn' : ''}">
      <div class="roster-avatar ${isOnline ? 'online' : ''}">${p.username[0].toUpperCase()}</div>
      <div class="roster-info">
        <div class="roster-name">${p.username}${p.username === state.draft.adminName ? ' 👑' : ''}</div>
        <div class="roster-meta">${picks} picks · ${conds} conds</div>
      </div>
      ${isCur ? '<div class="turn-arrow">▶</div>' : ''}
    </div>`;
  }).join('') || '<div class="empty-state-sm">No players yet</div>';
}

// ============================================================
//  SNAKE DRAFT VISUALIZER
// ============================================================
function renderSnakeVisualizer() {
  const el = document.getElementById('snake-visualizer');
  if (!el || !state.draft) return;
  const players = normalisePlayers(state.draft.players);
  const rounds = parseInt(state.draft.rounds) || 6;
  if (!players.length) { el.innerHTML = ''; return; }

  const currentTurn = state.draft.currentTurn || 0;
  let turnCounter = 0;

  // Build full pick order
  const pickOrder = [];
  for (let r = 1; r <= rounds; r++) {
    const rowPlayers = r % 2 === 0 ? [...players].reverse() : [...players];
    rowPlayers.forEach(p => pickOrder.push({ round: r, player: p }));
  }

  const allPicks = {};
  players.forEach(p => {
    normalisePicks(p.picks).forEach((pick, i) => { allPicks[p.username + '_' + i] = pick; });
  });

  // Per-player pick counters for slot lookup
  const playerPickIdx = {};
  players.forEach(p => playerPickIdx[p.username] = 0);

  const rows = [];
  for (let r = 1; r <= rounds; r++) {
    const rowPlayers = r % 2 === 0 ? [...players].reverse() : [...players];
    const cells = rowPlayers.map(p => {
      const slotTurn = turnCounter++;
      const isDone = slotTurn < currentTurn;
      const isCurrent = slotTurn === currentTurn;
      let pick = null;
      if (isDone) {
        const idx = playerPickIdx[p.username] || 0;
        pick = normalisePicks(p.picks)[idx] || null;
        playerPickIdx[p.username] = idx + 1;
      }
      return { player: p, pick, isDone, isCurrent, round: r };
    });
    rows.push({ round: r, cells, isReverse: r % 2 === 0 });
  }

  el.innerHTML = `
    <div class="snake-header">
      <div class="snake-round-col"></div>
      ${players.map(p => `<div class="snake-player-head ${getCurrentPicker()?.username === p.username ? 'active' : ''}">${p.username}</div>`).join('')}
    </div>
    ${rows.map(row => `
      <div class="snake-row ${row.isReverse ? 'reverse' : ''}">
        <div class="snake-round-label">R${row.round}</div>
        ${row.cells.map(cell => `
          <div class="snake-cell ${cell.isDone ? 'done' : ''} ${cell.isCurrent ? 'current' : ''} ${cell.pick ? 't-' + cell.pick.pokemon.types[0] : ''}">
            ${cell.pick ? `
              <img src="${spriteUrl(cell.pick.pokemon.id)}" alt="${cell.pick.pokemon.name}" loading="lazy">
              <div class="snake-cell-name">${cell.pick.pokemon.name}</div>` : cell.isCurrent ? `<div class="snake-cell-picking">picking…</div>` : `<div class="snake-cell-empty">—</div>`}
          </div>`).join('')}
      </div>`).join('')}`;
}

// ============================================================
//  RENDER BOARD
// ============================================================
function renderBoard() {
  renderDraftHeader();
  renderPicks();
  renderConditionals();
  renderTypeCoverage();
  renderBoardGrid();
  renderAddSlotCta();
  renderDraftLog();
}

function renderPicks() {
  const list = document.getElementById('pick-queue');
  const picks = getMyPicks();
  list.innerHTML = picks.length
    ? picks.map(pk => `<div class="pick-item t-${pk.pokemon.types[0]}">
        <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">
        <div class="pick-item-info">
          <div class="pick-item-name">${pk.pokemon.name}</div>
          <div class="pick-item-meta">${pk.pokemon.types.join('/')} · R${pk.addedRound||1}</div>
        </div>
        <span class="pick-item-del" onclick="removePick('${pk.id}')">✕</span>
      </div>`).join('')
    : '<div class="empty-state-sm">No picks yet</div>';
}

function renderConditionals() {
  const list = document.getElementById('cond-queue');
  const conds = getMyConditionals();
  list.innerHTML = conds.length
    ? conds.map(c => `<div class="pick-item conditional-item">
        ${c.pokemon ? `<img src="${spriteUrl(c.pokemon.id)}" alt="${c.pokemon.name}" loading="lazy">` : '<div class="pick-item-ph">?</div>'}
        <div class="pick-item-info">
          <div class="pick-item-name">${c.pokemon?.name||'TBD'}</div>
          <div class="pick-item-meta" style="color:var(--gold)">${(c.condition||'').slice(0,28)}…</div>
        </div>
        <span class="pick-item-del" onclick="removePick('${c.id}')">✕</span>
      </div>`).join('')
    : '<div class="empty-state-sm">No conditionals</div>';
}

function renderTypeCoverage() {
  const el = document.getElementById('type-coverage');
  if (!el) return;
  const covered = new Set();
  getMyPicks().forEach(pk => pk.pokemon.types.forEach(t => covered.add(t)));
  getMyConditionals().forEach(c => c.pokemon?.types.forEach(t => covered.add(t)));
  el.innerHTML = ALL_TYPES.map(t =>
    `<span class="type-coverage-chip t-${t} ${covered.has(t) ? 'active' : ''}" title="${t}">${t}</span>`
  ).join('');
}

function renderBoardGrid() {
  const picks = getMyPicks();
  const conds = getMyConditionals();
  const all = [...picks, ...conds];
  const grid = document.getElementById('board-grid');
  const list = document.getElementById('board-list');

  if (state.gridMode === 'grid') {
    grid.classList.remove('hidden'); list.classList.add('hidden');
    grid.innerHTML = all.map((pk, i) => {
      const isCond = pk.type === 'conditional';
      const pt = pk.pokemon?.types[0] || 'normal';
      return `<div class="slot-card ${isCond ? 'conditional-card' : 'filled'} t-${pt}" onclick="openSlotDetail(${i})">
        <span class="slot-num">#${i+1}</span>
        <span class="slot-card-delete" onclick="event.stopPropagation();removePick('${pk.id}')">✕</span>
        <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">
        <div class="slot-card-name">${pk.pokemon.name}</div>
        <div class="slot-card-types">${pk.pokemon.types.map(t => `<span class="type-badge t-${t}">${t}</span>`).join('')}</div>
        <span class="slot-card-badge ${isCond?'badge-cond':'badge-pick'}">${isCond?'Cond':'Pick'}</span>
        ${isCond && pk.condition ? `<div class="slot-cond-text">${pk.condition}</div>` : ''}
      </div>`;
    }).join('');
  } else {
    grid.classList.add('hidden'); list.classList.remove('hidden');
    list.innerHTML = all.map((pk, i) => {
      const isCond = pk.type === 'conditional';
      const pt = pk.pokemon?.types[0] || 'normal';
      return `<div class="slot-list-item t-${pt}" onclick="openSlotDetail(${i})">
        <span class="slot-list-num">#${i+1}</span>
        <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">
        <div class="slot-list-info">
          <div class="slot-list-name">${pk.pokemon.name}</div>
          <div class="slot-list-meta">
            ${pk.pokemon.types.map(t => `<span class="type-badge t-${t}">${t}</span>`).join('')}
            <span class="slot-card-badge ${isCond?'badge-cond':'badge-pick'}">${isCond?'Cond':'Pick'}</span>
            ${isCond ? `<span style="color:var(--gold);font-size:10px">${(pk.condition||'').slice(0,38)}</span>` : ''}
          </div>
        </div>
        <span style="font-size:11px;color:var(--gold);font-family:var(--mono)">SPE ${pk.pokemon.spe||'—'}</span>
        <span class="pick-item-del" onclick="event.stopPropagation();removePick('${pk.id}')">✕</span>
      </div>`;
    }).join('');
  }
}

function renderAddSlotCta() {
  const cta = document.getElementById('add-slot-cta');
  if (!cta) return;
  cta.classList.toggle('hidden', [...getMyPicks(), ...getMyConditionals()].length > 0);
}

function renderDraftLog() {
  const el = document.getElementById('draft-log');
  if (!el) return;
  const log = state.draftLog.length ? state.draftLog : Object.values(state.draft?.log || {});
  el.innerHTML = log.slice(-20).reverse().map(e => `
    <div class="log-entry">
      <img src="${spriteUrl(e.pokemonId)}" alt="${e.pokemonName}" loading="lazy">
      <div class="log-entry-info">
        <span class="log-entry-name">${e.pokemonName}</span>
        <span class="log-entry-meta">${e.username} · R${e.round||'?'}</span>
      </div>
    </div>`).join('') || '<div class="empty-state-sm">No picks logged</div>';
}

function setGridView(mode) {
  state.gridMode = mode;
  document.getElementById('view-grid-btn').classList.toggle('active', mode === 'grid');
  document.getElementById('view-list-btn').classList.toggle('active', mode === 'list');
  renderBoardGrid();
}

// ============================================================
//  POOL VIEW
// ============================================================
function renderPool() {
  const pool = getFormatPool();
  const search = (document.getElementById('pool-search')?.value || '').toLowerCase();
  const typeF  = (document.getElementById('pool-type-filter')?.value || '').toLowerCase();
  const genF   = document.getElementById('pool-gen-filter')?.value || '';
  const hide   = document.getElementById('pool-picked-filter')?.checked;
  const pickedIds = new Set(getMyPicks().map(pk => pk.pokemon.id));

  const filtered = pool.filter(p => {
    const matchName = p.name.toLowerCase().includes(search) || String(p.id).includes(search);
    const matchType = !typeF || p.types.includes(typeF);
    const matchGen  = !genF  || p.gen === parseInt(genF);
    const matchHide = !hide  || !pickedIds.has(p.id);
    return matchName && matchType && matchGen && matchHide;
  });

  document.getElementById('pool-grid').innerHTML = filtered.map(p => {
    const isPicked = pickedIds.has(p.id);
    return `<div class="pool-card ${isPicked ? 'picked-pool' : ''} t-${p.types[0]}" onclick="openPickModalFromPool(${p.id})">
      ${isPicked ? '<div class="pool-picked-badge">PICKED</div>' : ''}
      ${p.new ? '<div class="pool-new-badge">NEW</div>' : ''}
      <img src="${spriteUrl(p.id)}" alt="${p.name}" loading="lazy">
      <div class="pool-card-name">${p.name}</div>
      <div class="pool-card-num">#${p.id}</div>
      <div class="pool-card-types">${p.types.map(t => `<span class="type-badge t-${t}">${t}</span>`).join('')}</div>
      <div class="pool-card-spe">SPE ${p.spe}</div>
    </div>`;
  }).join('') || '<div class="empty-state" style="grid-column:1/-1">No Pokémon match.</div>';
}

// ============================================================
//  TRADES
// ============================================================
function renderTrades() {
  const allTrades = Object.values(state.trades || {});
  const incoming = allTrades.filter(t => t.status === 'pending' && t.targetUsername === state.user?.username);
  const outgoing = allTrades.filter(t => t.proposerUsername === state.user?.username);
  const completed = allTrades.filter(t => t.status !== 'pending' && (t.proposerUsername === state.user?.username || t.targetUsername === state.user?.username));

  document.getElementById('trade-incoming-count').textContent = incoming.length;
  document.getElementById('trade-outgoing-count').textContent = outgoing.length;

  const tab = state.tradeTab;
  document.querySelectorAll('.trade-tab').forEach(t => t.classList.toggle('active', t.dataset.ttab === tab));

  const renderList = tab === 'incoming' ? incoming : tab === 'outgoing' ? outgoing : completed;

  document.getElementById('trade-list').innerHTML = renderList.length
    ? renderList.map(t => renderTradeCard(t)).join('')
    : '<div class="empty-state">No trades here.</div>';
}

function renderTradeCard(t) {
  const statusColor = t.status === 'pending' ? 'var(--gold)' : t.status === 'accepted' ? 'var(--green)' : 'var(--red)';
  return `<div class="trade-card">
    <div class="trade-card-header">
      <span class="trade-card-status" style="color:${statusColor}">${t.status.toUpperCase()}</span>
      <span class="trade-card-meta">${t.proposerUsername} → ${t.targetUsername}</span>
    </div>
    <div class="trade-card-body">
      <div class="trade-side">
        <div class="trade-side-label">${t.proposerUsername} offers</div>
        ${t.offeredPick ? `<div class="trade-mon t-${t.offeredPick.pokemon.types[0]}">
          <img src="${spriteUrl(t.offeredPick.pokemon.id)}" alt="${t.offeredPick.pokemon.name}" loading="lazy">
          <span>${t.offeredPick.pokemon.name}</span>
        </div>` : '<div class="trade-empty">—</div>'}
      </div>
      <div class="trade-arrow">⇄</div>
      <div class="trade-side">
        <div class="trade-side-label">${t.targetUsername} gives</div>
        ${t.requestedPick ? `<div class="trade-mon t-${t.requestedPick.pokemon.types[0]}">
          <img src="${spriteUrl(t.requestedPick.pokemon.id)}" alt="${t.requestedPick.pokemon.name}" loading="lazy">
          <span>${t.requestedPick.pokemon.name}</span>
        </div>` : '<div class="trade-empty">—</div>'}
      </div>
    </div>
    ${t.notes ? `<div class="trade-notes">"${t.notes}"</div>` : ''}
    ${t.status === 'pending' && t.targetUsername === state.user?.username
      ? `<div class="trade-actions">
           <button class="btn-primary" onclick="respondTrade('${t.id}','accepted')">Accept</button>
           <button class="btn-ghost-sm danger" onclick="respondTrade('${t.id}','declined')">Decline</button>
         </div>` : ''}
    ${t.status === 'pending' && t.proposerUsername === state.user?.username
      ? `<button class="btn-ghost-sm danger" onclick="respondTrade('${t.id}','cancelled')">Cancel</button>` : ''}
  </div>`;
}

function setTradeTab(tab) { state.tradeTab = tab; renderTrades(); }

function openTradeModal() {
  if (!state.user) { showAuthModal(); return; }
  document.getElementById('trade-modal-backdrop').classList.remove('hidden');
  renderTradeModalPickers();
}

function closeTradeModal() { document.getElementById('trade-modal-backdrop').classList.add('hidden'); }

function renderTradeModalPickers() {
  const players = normalisePlayers(state.draft?.players || []).filter(p => p.username !== state.user?.username);
  document.getElementById('trade-target-select').innerHTML =
    players.map(p => `<option value="${p.username}">${p.username}</option>`).join('');
  renderTradeMyPicks();
  renderTradeTheirPicks();
}

function renderTradeMyPicks() {
  const my = getMyPicks();
  document.getElementById('trade-my-picks').innerHTML = my.map(pk => `
    <div class="trade-pick-option ${pk.id === window._tradeOfferPickId ? 'selected' : ''}" onclick="selectTradePick('offer','${pk.id}')">
      <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">
      <span>${pk.pokemon.name}</span>
    </div>`).join('') || '<div class="empty-state-sm">No picks to offer</div>';
}

function renderTradeTheirPicks() {
  const targetName = document.getElementById('trade-target-select')?.value;
  if (!targetName) return;
  const players = normalisePlayers(state.draft?.players || []);
  const target = players.find(p => p.username === targetName);
  if (!target) return;
  const theirPicks = normalisePicks(target.picks);
  document.getElementById('trade-their-picks').innerHTML = theirPicks.map(pk => `
    <div class="trade-pick-option ${pk.id === window._tradeRequestPickId ? 'selected' : ''}" onclick="selectTradePick('request','${pk.id}')">
      <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">
      <span>${pk.pokemon.name}</span>
    </div>`).join('') || '<div class="empty-state-sm">They have no picks yet</div>';
}

let _tradeOfferPickId = null;
let _tradeRequestPickId = null;

function selectTradePick(side, pickId) {
  if (side === 'offer') _tradeOfferPickId = pickId;
  else _tradeRequestPickId = pickId;
  renderTradeMyPicks();
  renderTradeTheirPicks();
}

function submitTrade() {
  if (!_tradeOfferPickId || !_tradeRequestPickId) { showToast('Select both Pokémon first'); return; }
  const targetName = document.getElementById('trade-target-select').value;
  const notes = document.getElementById('trade-notes-input').value.trim();
  const myPick = getMyPicks().find(pk => pk.id === _tradeOfferPickId);
  const players = normalisePlayers(state.draft?.players || []);
  const target = players.find(p => p.username === targetName);
  const theirPick = normalisePicks(target?.picks || []).find(pk => pk.id === _tradeRequestPickId);

  const trade = {
    id: genId(),
    proposerUsername: state.user.username,
    proposerId: state.user.playerId,
    targetUsername: targetName,
    targetId: target?.id,
    offeredPick: myPick,
    requestedPick: theirPick,
    notes,
    status: 'pending',
    createdAt: Date.now(),
  };

  if (FirebaseSync.isSyncEnabled()) {
    FirebaseSync.proposeTrade(state.draft.id, trade);
    FirebaseSync.pushNotification(state.draft.id, target.id, {
      type: 'trade', message: `${state.user.username} wants to trade ${myPick.pokemon.name} for your ${theirPick.pokemon.name}`, tradeId: trade.id
    });
  } else {
    state.draft.trades = state.draft.trades || {};
    state.draft.trades[trade.id] = trade;
    state.trades = state.draft.trades;
    saveDraftLocal(state.draft);
    renderTrades();
  }

  closeTradeModal();
  showToast('Trade proposal sent!');
  _tradeOfferPickId = null; _tradeRequestPickId = null;
}

function respondTrade(tradeId, response) {
  const trade = state.trades[tradeId];
  if (!trade) return;

  if (response === 'accepted') {
    // Swap the picks
    const players = normalisePlayers(state.draft.players);
    const proposer = players.find(p => p.username === trade.proposerUsername);
    const target   = players.find(p => p.username === trade.targetUsername);
    if (proposer && target) {
      const propPicks  = normalisePicks(proposer.picks);
      const targPicks  = normalisePicks(target.picks);
      const propIdx    = propPicks.findIndex(pk => pk.id === trade.offeredPick.id);
      const targIdx    = targPicks.findIndex(pk => pk.id === trade.requestedPick.id);
      if (propIdx > -1 && targIdx > -1) {
        const temp = propPicks[propIdx];
        propPicks[propIdx] = targPicks[targIdx];
        targPicks[targIdx] = temp;
        proposer.picks = propPicks;
        target.picks   = targPicks;
      }
    }
    saveDraftLocal(state.draft);
    if (FirebaseSync.isSyncEnabled()) {
      const propPlayer = players.find(p => p.username === trade.proposerUsername);
      const targPlayer = players.find(p => p.username === trade.targetUsername);
      FirebaseSync.updateDraftField(state.draft.id, `players/${propPlayer?.id}/picks`, propPlayer?.picks || {});
      FirebaseSync.updateDraftField(state.draft.id, `players/${targPlayer?.id}/picks`, targPlayer?.picks || {});
    }
    showToast('Trade accepted! Teams updated.');
  }

  if (FirebaseSync.isSyncEnabled()) {
    FirebaseSync.respondToTrade(state.draft.id, tradeId, response);
  } else {
    state.draft.trades[tradeId].status = response;
    state.trades[tradeId].status = response;
    saveDraftLocal(state.draft);
    renderTrades();
  }
}

// ============================================================
//  ANALYSIS
// ============================================================
function renderAnalysis() {
  const tab = state.analysisTab;
  document.querySelectorAll('.analysis-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.querySelectorAll('.analysis-panel').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== tab));
  if (tab === 'types')   renderTypeAnalysis();
  if (tab === 'speed')   renderSpeedAnalysis();
  if (tab === 'matchup') renderMatchupAnalysis();
}

function setAnalysisTab(tab) { state.analysisTab = tab; renderAnalysis(); }

function renderTypeAnalysis() {
  const panel = document.getElementById('analysis-types');
  const players = normalisePlayers(state.draft?.players || []);
  const myCovered = new Set();
  getMyPicks().forEach(pk => pk.pokemon.types.forEach(t => myCovered.add(t)));
  getMyConditionals().forEach(c => c.pokemon?.types.forEach(t => myCovered.add(t)));
  const missing = ALL_TYPES.filter(t => !myCovered.has(t));

  const rows = players.map(p => {
    const picks = normalisePicks(p.picks);
    const counts = {};
    picks.forEach(pk => pk.pokemon.types.forEach(t => { counts[t] = (counts[t]||0)+1; }));
    return `<div class="analysis-player-row">
      <div class="analysis-player-name">${p.username}</div>
      <div class="type-bar-row">${ALL_TYPES.map(t => `
        <div class="type-bar-cell t-${t}" title="${t}: ${counts[t]||0}">
          <div class="type-bar-fill" style="height:${Math.min((counts[t]||0)*20,80)}px"></div>
          <div class="type-bar-label">${counts[t]||0}</div>
        </div>`).join('')}
      </div>
    </div>`;
  }).join('') || '<div class="empty-state">No draft data yet.</div>';

  panel.innerHTML = `
    <div class="analysis-section">
      <h3>My type coverage</h3>
      <div class="type-grid-analysis">
        ${ALL_TYPES.map(t => `<div class="type-analysis-chip t-${t} ${myCovered.has(t)?'covered':'missing'}">
          <span>${t}</span><span>${myCovered.has(t)?'✓':'✗'}</span>
        </div>`).join('')}
      </div>
      <p class="analysis-note">${missing.length ? `Missing: ${missing.join(', ')}` : '🎉 Full type coverage!'}</p>
    </div>
    <div class="analysis-section">
      <h3>All players — type breakdown</h3>
      <div class="type-breakdown-header">
        <div style="width:120px"></div>
        <div class="type-bar-header">${ALL_TYPES.map(t => `<div class="type-bar-head t-${t}">${t.slice(0,3)}</div>`).join('')}</div>
      </div>
      ${rows}
    </div>`;
}

function renderSpeedAnalysis() {
  const panel = document.getElementById('analysis-speed');
  const allPicks = normalisePlayers(state.draft?.players || [])
    .flatMap(p => normalisePicks(p.picks).map(pk => ({ ...pk, playerName: p.username })));

  const tiers = [
    {label:'200+',min:200,max:9999,color:'#FF6B35'},
    {label:'135–199',min:135,max:199,color:'#F4A261'},
    {label:'120–134',min:120,max:134,color:'#E9C46A'},
    {label:'110–119',min:110,max:119,color:'#c8d44a'},
    {label:'100–109',min:100,max:109,color:'#4CAF78'},
    {label:'90–99',min:90,max:99,color:'#4AADDE'},
    {label:'80–89',min:80,max:89,color:'#74C8E8'},
    {label:'70–79',min:70,max:79,color:'#A890F0'},
    {label:'60–69',min:60,max:69,color:'#9B8FA8'},
    {label:'0–59',min:0,max:59,color:'#636E72'},
  ];

  panel.innerHTML = `
    <div class="analysis-section">
      <h3>Speed tiers — all picks</h3>
      <div class="speed-tiers">
        ${tiers.map(tier => {
          const mons = allPicks.filter(pk => (pk.pokemon.spe||0) >= tier.min && (pk.pokemon.spe||0) <= tier.max);
          if (!mons.length) return '';
          return `<div class="speed-tier-row">
            <div class="speed-tier-label" style="color:${tier.color}">${tier.label}</div>
            <div class="speed-tier-mons">
              ${mons.sort((a,b) => (b.pokemon.spe||0)-(a.pokemon.spe||0)).map(pk => `
                <div class="speed-mon t-${pk.pokemon.types[0]}" title="${pk.pokemon.name} (${pk.playerName}) SPE ${pk.pokemon.spe}">
                  <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">
                  <div class="speed-mon-name">${pk.pokemon.name}</div>
                  <div class="speed-mon-spe" style="color:${tier.color}">${pk.pokemon.spe}</div>
                  <div class="speed-mon-player">${pk.playerName}</div>
                </div>`).join('')}
            </div>
          </div>`;
        }).join('') || '<div class="empty-state">No picks yet.</div>'}
      </div>
    </div>
    <div class="analysis-section">
      <h3>My stat spread</h3>
      ${renderStatSpread(getMyPicks())}
    </div>`;
}

function renderStatSpread(picks) {
  if (!picks.length) return '<div class="empty-state">No picks yet.</div>';
  const stats = ['hp','atk','def','spa','spd','spe'];
  const labels = {hp:'HP',atk:'Atk',def:'Def',spa:'SpA',spd:'SpD',spe:'Spe'};
  const colors = {atk:'#E63946',spa:'#E63946',def:'#4AADDE',spd:'#4AADDE',spe:'#F4A261',hp:'#4CAF78'};
  return `<div class="stat-spread">${picks.map(pk => `
    <div class="stat-spread-row">
      <div class="stat-spread-name">
        <img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}">
        <span>${pk.pokemon.name}</span>
      </div>
      <div class="stat-bars">${stats.map(s => `
        <div class="stat-bar-wrap">
          <span class="stat-bar-lbl">${labels[s]}</span>
          <div class="stat-bar-bg"><div class="stat-bar-fill" style="width:${Math.round((pk.pokemon[s]||0)/255*100)}%;background:${colors[s]}"></div></div>
          <span class="stat-bar-num">${pk.pokemon[s]||'—'}</span>
        </div>`).join('')}
      </div>
    </div>`).join('')}</div>`;
}

function renderMatchupAnalysis() {
  const panel = document.getElementById('analysis-matchup');
  const myPicks = getMyPicks();
  if (!myPicks.length) { panel.innerHTML = '<div class="empty-state">Pick some Pokémon first.</div>'; return; }
  const TC = {
    normal:{rock:.5,ghost:0,steel:.5},fire:{fire:.5,water:.5,grass:2,ice:2,bug:2,rock:.5,dragon:.5,steel:2},
    water:{fire:2,water:.5,grass:.5,ground:2,rock:2,dragon:.5},
    grass:{fire:.5,water:2,grass:.5,poison:.5,ground:2,flying:.5,bug:.5,rock:2,dragon:.5,steel:.5},
    electric:{water:2,electric:.5,grass:.5,ground:0,flying:2,dragon:.5},
    ice:{fire:.5,water:.5,grass:2,ice:.5,ground:2,flying:2,dragon:2,steel:.5},
    fighting:{normal:2,ice:2,poison:.5,flying:.5,psychic:.5,bug:.5,rock:2,ghost:0,dark:2,steel:2,fairy:.5},
    poison:{grass:2,poison:.5,ground:.5,rock:.5,ghost:.5,steel:0,fairy:2},
    ground:{fire:2,electric:2,grass:.5,poison:2,flying:0,bug:.5,rock:2,steel:2},
    flying:{electric:.5,grass:2,fighting:2,bug:2,rock:.5,steel:.5},
    psychic:{fighting:2,poison:2,psychic:.5,dark:0,steel:.5},
    bug:{fire:.5,grass:2,fighting:.5,flying:.5,psychic:2,ghost:.5,dark:2,steel:.5,fairy:.5},
    rock:{fire:2,ice:2,fighting:.5,ground:.5,flying:2,bug:2,steel:.5},
    ghost:{normal:0,psychic:2,ghost:2,dark:.5},
    dragon:{dragon:2,steel:.5,fairy:0},
    dark:{fighting:.5,psychic:2,ghost:2,dark:.5,fairy:.5},
    steel:{fire:.5,water:.5,electric:.5,ice:2,rock:2,steel:.5,fairy:2},
    fairy:{fire:.5,fighting:2,poison:.5,dragon:2,dark:2,steel:.5},
  };
  const weaknesses = {};
  ALL_TYPES.forEach(atk => {
    let mult = 1;
    myPicks.forEach(pk => pk.pokemon.types.forEach(defT => { mult *= (TC[atk]?.[defT] ?? 1); }));
    weaknesses[atk] = mult;
  });
  panel.innerHTML = `
    <div class="analysis-section">
      <h3>Team defensive profile</h3>
      <p class="analysis-note">Aggregate type multiplier stacked across your whole team.</p>
      <div class="matchup-grid">${ALL_TYPES.map(atk => {
        const v = weaknesses[atk];
        const cls = v > 2 ? 'very-weak' : v > 1 ? 'weak' : v === 0 ? 'immune' : v < 1 ? 'resist' : 'neutral';
        return `<div class="matchup-cell ${cls} t-${atk}">
          <span class="matchup-type">${atk}</span>
          <span class="matchup-val">${v}×</span>
        </div>`;
      }).join('')}</div>
    </div>`;
}

// ============================================================
//  HISTORY
// ============================================================
function renderHistory() {
  const el = document.getElementById('history-list');
  const drafts = getAllDraftsLocal().sort((a,b) => b.createdAt - a.createdAt);
  if (!drafts.length) { el.innerHTML = '<div class="empty-state">No saved drafts yet.</div>'; return; }
  el.innerHTML = drafts.map(d => {
    const total = normalisePlayers(d.players).reduce((a,p) => a + normalisePicks(p.picks).length, 0);
    const preview = normalisePlayers(d.players).flatMap(p => normalisePicks(p.picks).slice(0,4));
    return `<div class="history-card">
      <div class="history-card-info">
        <div class="history-card-name">${d.name}</div>
        <div class="history-card-meta">${FORMATS[d.format]?.name||d.format} · ${normalisePlayers(d.players).length} players · ${total} picks · Code: <strong>${d.id}</strong></div>
        <div class="history-card-date">${new Date(d.createdAt).toLocaleDateString()}</div>
      </div>
      <div class="history-card-sprites">${preview.map(pk => `<img src="${spriteUrl(pk.pokemon.id)}" alt="${pk.pokemon.name}" loading="lazy">`).join('')}</div>
      <div class="history-card-actions">
        <button class="btn-ghost-sm" onclick="loadHistoryDraft('${d.id}')">Load</button>
        <button class="btn-ghost-sm" onclick="exportDraft('${d.id}')">Export</button>
        <button class="btn-ghost-sm danger" onclick="deleteHistoryDraft('${d.id}')">Delete</button>
      </div>
    </div>`;
  }).join('');
}

function loadHistoryDraft(id) {
  const d = loadDraftLocal(id); if (!d) return;
  state.draft = d; saveDraftLocal(d); switchView('board'); renderAll(); showToast('Draft loaded');
}

function deleteHistoryDraft(id) {
  if (!confirm('Delete this draft?')) return;
  const all = JSON.parse(localStorage.getItem('draftdex_drafts')||'{}');
  delete all[id]; localStorage.setItem('draftdex_drafts', JSON.stringify(all)); renderHistory();
}

// ============================================================
//  PICK MODAL
// ============================================================
function openPickModal(slotIndex) {
  if (!state.user) { showAuthModal(); return; }
  state.pickModalSlot = slotIndex;
  state.pickType = 'pick';
  document.getElementById('pick-modal-backdrop').classList.remove('hidden');
  document.getElementById('pick-search').value = '';
  ['pick-type-filter','pick-gen-filter'].forEach(id => { const el = document.getElementById(id); if(el) el.value = ''; });
  document.querySelectorAll('.toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.ptype === 'pick'));
  renderPickResults('');
  setTimeout(() => document.getElementById('pick-search').focus(), 60);
}

function openPickModalFromPool(pokeId) {
  const p = POKEMON_DB.find(x => x.id === pokeId);
  if (!p) return;
  openPickModal(null);
  document.getElementById('pick-search').value = p.name;
  renderPickResults(p.name);
}

function closePickModal() { document.getElementById('pick-modal-backdrop').classList.add('hidden'); }

function onPickSearch(val) { renderPickResults(val); }

function renderPickResults(query) {
  const pool = getFormatPool();
  const typeF = (document.getElementById('pick-type-filter')?.value || '').toLowerCase();
  const genF  = document.getElementById('pick-gen-filter')?.value || '';
  const pickedIds = new Set(getMyPicks().map(pk => pk.pokemon.id));

  const results = pool.filter(p => {
    const matchSearch = p.name.toLowerCase().includes(query.toLowerCase()) || String(p.id).includes(query);
    const matchType = !typeF || p.types.includes(typeF);
    const matchGen  = !genF  || p.gen === parseInt(genF);
    return matchSearch && matchType && matchGen;
  });

  document.getElementById('pick-results').innerHTML = results.slice(0,80).map(p => {
    const isPicked = pickedIds.has(p.id);
    return `<div class="pick-result-item ${isPicked ? 'already-picked' : ''}" onclick="selectPickResult(${p.id})">
      ${isPicked ? '<div class="pick-result-picked">✓</div>' : ''}
      <img src="${spriteUrl(p.id)}" alt="${p.name}" loading="lazy">
      <div class="pick-result-name">${p.name}${p.new?' ✨':''}</div>
      <div class="pick-result-num">#${p.id}</div>
      <div class="pick-result-types">${p.types.map(t => `<span class="type-badge t-${t}">${t}</span>`).join('')}</div>
      <div class="pick-result-spe">SPE ${p.spe}</div>
    </div>`;
  }).join('') || '<div style="padding:20px;color:var(--text-dim);text-align:center">No results</div>';
}

function setPickType(type, btn) {
  state.pickType = type;
  document.querySelectorAll('.toggle-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

function selectPickResult(pokeId) {
  const p = POKEMON_DB.find(x => x.id === pokeId); if (!p) return;
  if (state.pickType === 'conditional') {
    closePickModal();
    state.condPokeSelected = p;
    openCondModal(null);
    document.getElementById('cond-poke-preview').innerHTML = `<img src="${spriteUrl(p.id)}" alt="${p.name}" style="width:46px;height:46px;image-rendering:pixelated">`;
    document.getElementById('cond-poke-name').textContent = p.name;
    return;
  }
  addPick(p, 'pick');
  closePickModal();
}

// ============================================================
//  CONDITIONAL MODAL
// ============================================================
function openCondModal(forSlot) {
  state.condPokeSelected = state.condPokeSelected || null;
  document.getElementById('cond-modal-backdrop').classList.remove('hidden');
  if (!state.condPokeSelected) {
    document.getElementById('cond-poke-preview').innerHTML = '<div class="pokeball-icon small"><div class="pb-top"></div><div class="pb-mid"><div class="pb-btn"></div></div><div class="pb-bot"></div></div>';
    document.getElementById('cond-poke-name').textContent = 'No Pokémon selected';
  }
  document.getElementById('cond-if').value = '';
  document.getElementById('cond-notes').value = '';
  document.getElementById('cond-round').value = state.draft?.currentRound || 1;
  document.getElementById('cond-priority').value = 'medium';
}

function closeCondModal() { document.getElementById('cond-modal-backdrop').classList.add('hidden'); state.condPokeSelected = null; }

function openCondPokeSearch() {
  closeCondModal();
  state.pickType = 'conditional';
  openPickModal(null);
  document.querySelectorAll('.toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.ptype === 'conditional'));
}

function saveConditional() {
  const poke = state.condPokeSelected;
  const condition = document.getElementById('cond-if').value.trim();
  if (!poke) { showToast('Select a Pokémon first'); return; }
  if (!condition) { showToast('Enter a condition'); return; }
  addPick(poke, 'conditional', condition,
    parseInt(document.getElementById('cond-round').value),
    document.getElementById('cond-notes').value.trim(),
    document.getElementById('cond-priority').value);
  closeCondModal();
}

// ============================================================
//  SLOT DETAIL
// ============================================================
function openSlotDetail(index) {
  const all = [...getMyPicks(), ...getMyConditionals()];
  const pk = all[index]; if (!pk) return;
  const p = pk.pokemon;
  document.getElementById('slot-modal-backdrop').classList.remove('hidden');
  document.getElementById('slot-modal-hero').innerHTML = `
    <img src="${spriteUrl(p.id)}" alt="${p.name}">
    <h2>${p.name}</h2>
    <div class="slot-card-types">${p.types.map(t => `<span class="type-badge t-${t}">${t}</span>`).join('')}</div>
    <span class="slot-card-badge ${pk.type==='conditional'?'badge-cond':'badge-pick'}">${pk.type==='conditional'?'Conditional':'Standard pick'}</span>`;
  const stats = [['HP',p.hp,'#4CAF78'],['Attack',p.atk,'#E63946'],['Defense',p.def,'#4AADDE'],['Sp. Atk',p.spa,'#E63946'],['Sp. Def',p.spd,'#4AADDE'],['Speed',p.spe,'#F4A261'],['BST',p.bst,'#A890F0']];
  document.getElementById('slot-modal-body').innerHTML = `
    ${pk.type==='conditional' ? `<div class="cond-detail-box">
      <div class="detail-row"><span class="detail-label">Condition</span><span>${pk.condition||'—'}</span></div>
      <div class="detail-row"><span class="detail-label">Round</span><span>${pk.condRound||'—'}</span></div>
      <div class="detail-row"><span class="detail-label">Priority</span><span>${pk.condPriority||'—'}</span></div>
      ${pk.condNotes?`<div class="detail-row"><span class="detail-label">Notes</span><span>${pk.condNotes}</span></div>`:''}
    </div>` : ''}
    <div class="stat-bars" style="padding:0">
      ${stats.map(([label,val,color]) => `<div class="stat-bar-wrap">
        <span class="stat-bar-lbl" style="width:58px">${label}</span>
        <div class="stat-bar-bg"><div class="stat-bar-fill" style="width:${Math.round((val||0)/255*100)}%;background:${color}"></div></div>
        <span class="stat-bar-num">${val||'—'}</span>
      </div>`).join('')}
    </div>
    <div style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end">
      <button class="btn-ghost-sm danger" onclick="removePick('${pk.id}');closeSlotModal()">Remove</button>
      <button class="btn-primary" onclick="closeSlotModal()">Close</button>
    </div>`;
}

function closeSlotModal() { document.getElementById('slot-modal-backdrop').classList.add('hidden'); }

// ============================================================
//  ADMIN — BAN / FORMAT / NEW DRAFT
// ============================================================
function openBanModal() {
  if (state.user?.role !== 'admin') return;
  document.getElementById('ban-modal-backdrop').classList.remove('hidden');
  renderBanList();
}
function closeBanModal() { document.getElementById('ban-modal-backdrop').classList.add('hidden'); }
function renderBanList() {
  const q = (document.getElementById('ban-search')?.value || '').toLowerCase();
  const banned = state.draft?.banned || [];
  const results = POKEMON_DB.filter(p => p.name.toLowerCase().includes(q)).slice(0,100);
  document.getElementById('ban-results').innerHTML = results.map(p => {
    const isBanned = banned.includes(p.id);
    return `<div class="ban-item">
      <img src="${spriteUrl(p.id)}" alt="${p.name}" loading="lazy">
      <span class="ban-item-name">${p.name}</span>
      <span class="ban-item-type">${p.types.map(t=>`<span class="type-badge t-${t}">${t}</span>`).join('')}</span>
      <button class="btn-ghost-sm ${isBanned?'danger':''}" onclick="toggleBan(${p.id})">${isBanned?'Unban':'Ban'}</button>
    </div>`;
  }).join('');
}
function toggleBan(id) {
  if (!state.draft) return;
  state.draft.banned = state.draft.banned || [];
  const idx = state.draft.banned.indexOf(id);
  if (idx > -1) state.draft.banned.splice(idx, 1); else state.draft.banned.push(id);
  saveDraft(); renderBanList(); showToast(idx > -1 ? 'Unbanned' : 'Banned');
}

function openFormatModal() {
  if (state.user?.role !== 'admin') { showToast('Admin only'); return; }
  document.getElementById('format-modal-backdrop').classList.remove('hidden');
  document.getElementById('format-picker').value = state.draft?.format || 'natdex-custom';
  toggleCustomControls();
}
function closeFormatModal() { document.getElementById('format-modal-backdrop').classList.add('hidden'); }
function toggleCustomControls() {
  const fmt = document.getElementById('format-picker').value;
  document.getElementById('custom-format-controls').classList.toggle('hidden', !['natdex-custom','custom','champions'].includes(fmt));
}
function applyFormat() {
  if (!state.draft) return;
  state.draft.format = document.getElementById('format-picker').value;
  state.draft.formatName = FORMATS[state.draft.format]?.name || state.draft.format;
  saveDraft(); closeFormatModal(); renderAll(); showToast('Format updated');
}

function openNewDraft() {
  if (state.user?.role !== 'admin') { showToast('Admin only'); return; }
  document.getElementById('new-draft-backdrop').classList.remove('hidden');
}
function closeNewDraft() { document.getElementById('new-draft-backdrop').classList.add('hidden'); }
function startNewDraft() {
  if (state.draft) saveDraft();
  const d = makeFreshDraft(state.user.username);
  d.name    = document.getElementById('new-draft-name').value.trim() || 'My Draft';
  d.format  = document.getElementById('new-draft-format').value;
  d.formatName = FORMATS[d.format]?.name || d.format;
  d.rounds  = parseInt(document.getElementById('new-draft-rounds').value) || 6;
  d.maxPlayers = parseInt(document.getElementById('new-draft-players').value) || 8;
  state.draft = d;
  state.user.draftId = d.id;
  saveUser(state.user);
  saveDraft();
  state.unsubscribers.forEach(fn => fn());
  state.unsubscribers = [];
  state.trades = {};
  closeNewDraft();
  afterLogin();
  showToast('New draft started! Code: ' + d.id);
}

// ============================================================
//  EXPORT / IMPORT
// ============================================================
function exportDraft(id) {
  const d = id ? loadDraftLocal(id) : state.draft; if (!d) return;
  const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (d.name||'draft').replace(/\s+/g,'_') + '_' + d.id + '.json';
  a.click(); showToast('Exported!');
}
function importBoard(e) {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => { try {
    const data = JSON.parse(ev.target.result);
    state.draft = data; saveDraft(); switchView('board'); renderAll(); showToast('Imported!');
  } catch { showToast('Invalid file'); } };
  reader.readAsText(file); e.target.value = '';
}
function clearBoard() {
  if (!state.draft) return;
  if (!confirm('Clear all your picks?')) return;
  const pl = getMyPlayer(); if (pl) { pl.picks = []; pl.conditionals = []; }
  saveDraft(); renderAll(); showToast('Board cleared');
}
function updateDraftTitle() { if (state.draft) { state.draft.name = document.getElementById('draft-title').value; saveDraftLocal(state.draft); } }
function copyDraftLink() { navigator.clipboard.writeText(location.href).then(() => showToast('Link copied!')); }

// ============================================================
//  TOAST
// ============================================================
function showToast(msg, ms = 2400) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ============================================================
//  RENDER ALL
// ============================================================
function renderAll() {
  renderNav();
  renderDraftHeader();
  if (state.view === 'board')    renderBoard();
  if (state.view === 'pool')     renderPool();
  if (state.view === 'analysis') renderAnalysis();
  if (state.view === 'trades')   renderTrades();
  if (state.view === 'history')  renderHistory();
}

// ============================================================
//  KEYBOARD / CLICK OUTSIDE
// ============================================================
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    ['pick-modal-backdrop','cond-modal-backdrop','slot-modal-backdrop','ban-modal-backdrop','format-modal-backdrop','new-draft-backdrop','trade-modal-backdrop'].forEach(id => {
      document.getElementById(id)?.classList.add('hidden');
    });
    document.getElementById('auth-modal')?.classList.add('hidden');
  }
});

['pick-modal-backdrop','cond-modal-backdrop','slot-modal-backdrop','ban-modal-backdrop','format-modal-backdrop','new-draft-backdrop','trade-modal-backdrop','auth-modal'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', function(e) { if (e.target === this) this.classList.add('hidden'); });
});

// ============================================================
//  INIT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(location.search);
  const draftCode = urlParams.get('draft');
  const savedUser = loadUser();

  // Auth role toggle
  document.getElementById('auth-role')?.addEventListener('change', function() {
    document.getElementById('auth-code-field').style.display = this.value === 'player' ? 'flex' : 'none';
  });
  document.getElementById('auth-code-field').style.display = 'none';
  if (draftCode) {
    document.getElementById('auth-draft-code').value = draftCode;
    document.getElementById('auth-role').value = 'player';
    document.getElementById('auth-code-field').style.display = 'flex';
  }

  // Nav
  document.querySelectorAll('.nav-link').forEach(el => {
    el.addEventListener('click', e => { e.preventDefault(); switchView(el.dataset.view); });
  });

  // Board
  document.getElementById('btn-add-pick')?.addEventListener('click', () => openPickModal(null));
  document.getElementById('add-slot-cta')?.addEventListener('click', () => openPickModal(null));
  document.getElementById('btn-add-cond')?.addEventListener('click', () => openCondModal(null));
  document.getElementById('btn-new-draft')?.addEventListener('click', openNewDraft);
  document.getElementById('btn-export-nav')?.addEventListener('click', () => exportDraft());
  document.getElementById('btn-import-nav')?.addEventListener('click', () => document.getElementById('import-file-input').click());
  document.getElementById('draft-title')?.addEventListener('input', updateDraftTitle);

  // Auth
  document.getElementById('auth-submit')?.addEventListener('click', doLogin);
  document.getElementById('auth-username')?.addEventListener('keydown', e => { if(e.key==='Enter') doLogin(); });
  document.getElementById('auth-draft-code')?.addEventListener('keydown', e => { if(e.key==='Enter') doLogin(); });

  // Pool
  ['pool-search','pool-type-filter','pool-gen-filter','pool-picked-filter'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', renderPool);
    document.getElementById(id)?.addEventListener('change', renderPool);
  });

  // Pick modal
  document.getElementById('pick-search')?.addEventListener('input', e => onPickSearch(e.target.value));
  document.getElementById('pick-type-filter')?.addEventListener('change', () => onPickSearch(document.getElementById('pick-search').value));
  document.getElementById('pick-gen-filter')?.addEventListener('change', () => onPickSearch(document.getElementById('pick-search').value));

  // Ban
  document.getElementById('ban-search')?.addEventListener('input', renderBanList);

  // Format
  document.getElementById('format-picker')?.addEventListener('change', toggleCustomControls);

  // Trade target change
  document.getElementById('trade-target-select')?.addEventListener('change', renderTradeTheirPicks);

  // Firebase config (reads from window.FIREBASE_CONFIG set in firebase-config.js)
  if (window.FIREBASE_CONFIG) {
    FirebaseSync.initFirebase(window.FIREBASE_CONFIG);
  }

  // Restore session
  if (savedUser) {
    state.user = savedUser;
    const dId = draftCode || savedUser.draftId;
    if (dId) {
      if (FirebaseSync.isSyncEnabled()) {
        firebase.database().ref('drafts/' + dId).once('value').then(snap => {
          const d = snap.val() || loadDraftLocal(dId);
          if (d) { state.draft = d; saveDraftLocal(d); }
          else if (savedUser.role === 'admin') { state.draft = makeFreshDraft(savedUser.username); }
          afterLogin();
        });
      } else {
        const d = loadDraftLocal(dId);
        if (d) state.draft = d;
        else if (savedUser.role === 'admin') state.draft = makeFreshDraft(savedUser.username);
        afterLogin();
      }
    } else {
      if (savedUser.role === 'admin') state.draft = makeFreshDraft(savedUser.username);
      afterLogin();
    }
  } else {
    showAuthModal();
  }
});
