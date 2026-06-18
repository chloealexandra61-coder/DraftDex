// firebase-sync.js — DraftDex live sync layer
// Wraps Firebase Realtime Database. If no config is provided,
// falls back to localStorage-only mode gracefully.

let db = null;
let fbApp = null;
let syncListeners = [];
let syncEnabled = false;

// ── INIT ─────────────────────────────────────────────────────
function initFirebase(config) {
  if (!config || !config.apiKey) {
    console.warn('[DraftDex] No Firebase config — running in offline mode');
    return false;
  }
  try {
    fbApp = firebase.initializeApp(config);
    db = firebase.database();
    syncEnabled = true;
    console.log('[DraftDex] Firebase connected ✓');
    return true;
  } catch (e) {
    console.error('[DraftDex] Firebase init failed:', e);
    return false;
  }
}

// ── DRAFT SYNC ────────────────────────────────────────────────
function pushDraft(draft) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref('drafts/' + draft.id).set(sanitiseDraft(draft));
}

function updateDraftField(draftId, path, value) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref('drafts/' + draftId + '/' + path).set(value);
}

function subscribeToDraft(draftId, callback) {
  if (!syncEnabled || !db) return () => {};
  const ref = db.ref('drafts/' + draftId);
  const handler = ref.on('value', snap => {
    const data = snap.val();
    if (data) callback(data);
  });
  syncListeners.push({ ref, handler });
  return () => ref.off('value', handler);
}

function pushPick(draftId, playerId, pick) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/players/${playerId}/picks/${pick.id}`).set(pick);
}

function removePick(draftId, playerId, pickId) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/players/${playerId}/picks/${pickId}`).remove();
}

function pushConditional(draftId, playerId, cond) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/players/${playerId}/conditionals/${cond.id}`).set(cond);
}

function removeConditional(draftId, playerId, condId) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/players/${playerId}/conditionals/${condId}`).remove();
}

// ── PRESENCE ──────────────────────────────────────────────────
function setPresence(draftId, userId, username) {
  if (!syncEnabled || !db) return;
  const ref = db.ref(`drafts/${draftId}/presence/${userId}`);
  ref.set({ username, online: true, lastSeen: firebase.database.ServerValue.TIMESTAMP });
  ref.onDisconnect().update({ online: false, lastSeen: firebase.database.ServerValue.TIMESTAMP });
}

function subscribeToPresence(draftId, callback) {
  if (!syncEnabled || !db) return () => {};
  const ref = db.ref(`drafts/${draftId}/presence`);
  ref.on('value', snap => callback(snap.val() || {}));
  return () => ref.off();
}

// ── TRADE PROPOSALS ───────────────────────────────────────────
function proposeTrade(draftId, trade) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/trades/${trade.id}`).set(trade);
}

function respondToTrade(draftId, tradeId, response) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/trades/${tradeId}`).update({
    status: response,
    respondedAt: firebase.database.ServerValue.TIMESTAMP
  });
}

function subscribeToTrades(draftId, callback) {
  if (!syncEnabled || !db) return () => {};
  const ref = db.ref(`drafts/${draftId}/trades`);
  ref.on('value', snap => callback(snap.val() || {}));
  return () => ref.off();
}

// ── DRAFT LOG / CHAT ──────────────────────────────────────────
function pushLogEntry(draftId, entry) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/log`).push({
    ...entry,
    at: firebase.database.ServerValue.TIMESTAMP
  });
}

function subscribeToLog(draftId, callback) {
  if (!syncEnabled || !db) return () => {};
  const ref = db.ref(`drafts/${draftId}/log`).limitToLast(50);
  ref.on('value', snap => {
    const entries = [];
    snap.forEach(child => entries.push({ key: child.key, ...child.val() }));
    callback(entries);
  });
  return () => ref.off();
}

// ── NOTIFICATIONS ─────────────────────────────────────────────
function pushNotification(draftId, targetUserId, notif) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/notifications/${targetUserId}`).push({
    ...notif,
    read: false,
    at: firebase.database.ServerValue.TIMESTAMP
  });
}

function subscribeToNotifications(draftId, userId, callback) {
  if (!syncEnabled || !db) return () => {};
  const ref = db.ref(`drafts/${draftId}/notifications/${userId}`);
  ref.on('value', snap => {
    const notifs = [];
    snap.forEach(child => notifs.push({ key: child.key, ...child.val() }));
    callback(notifs.filter(n => !n.read));
  });
  return () => ref.off();
}

function markNotificationRead(draftId, userId, notifKey) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/notifications/${userId}/${notifKey}/read`).set(true);
}

// ── TIMER ─────────────────────────────────────────────────────
function setPickTimer(draftId, seconds) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/timer`).set({
    seconds,
    startedAt: firebase.database.ServerValue.TIMESTAMP,
    active: true
  });
}

function clearPickTimer(draftId) {
  if (!syncEnabled || !db) return Promise.resolve();
  return db.ref(`drafts/${draftId}/timer/active`).set(false);
}

function subscribeToTimer(draftId, callback) {
  if (!syncEnabled || !db) return () => {};
  const ref = db.ref(`drafts/${draftId}/timer`);
  ref.on('value', snap => callback(snap.val()));
  return () => ref.off();
}

// ── HELPERS ───────────────────────────────────────────────────
function sanitiseDraft(draft) {
  // Firebase doesn't allow undefined values
  return JSON.parse(JSON.stringify(draft));
}

function isSyncEnabled() { return syncEnabled; }

// expose globally
window.FirebaseSync = {
  initFirebase, pushDraft, updateDraftField, subscribeToDraft,
  pushPick, removePick, pushConditional, removeConditional,
  setPresence, subscribeToPresence,
  proposeTrade, respondToTrade, subscribeToTrades,
  pushLogEntry, subscribeToLog,
  pushNotification, subscribeToNotifications, markNotificationRead,
  setPickTimer, clearPickTimer, subscribeToTimer,
  isSyncEnabled,
};
