// Sincronização direta entre dispositivos (sem nuvem e sem OAuth) — focada no Lida Essential.
//
// Suporta 3 transportes transparentes sobre o mesmo protocolo HLC + tombstones:
//   1. USB (Depuração USB via `adb reverse` -> http://127.0.0.1:<porta>)
//   2. Rede local / Tethering USB (http://<IP-do-PC>:<porta>)
//   3. Bluetooth RFCOMM (plugin nativo LidaBluetooth no Android <-> socket AF_BLUETOOTH no Windows/Linux)
//
// Conflitos e exclusões offline:
//   Cada registro carrega versão HLC (`u`), versões por campo (`fv`, `fb`, `fp`) e flag `del: true`
//   (tombstone). `personal.applyPlainMany()` faz a junção comutativa, associativa e idempotente:
//   edições offline em campos diferentes coexistem e exclusões offline se propagam corretamente.
import { personal, app } from '../state.js';
import { isEssential, lsKey } from '../edition.js';
import { isDesktop, p2pHostStatus, p2pHostRotate } from '../desktop.js';
import { hasPlugin, plugin } from '../native.js';
import { debounce } from '../lib/util.js';

const keyCfg = () => lsKey('p2p.config');
const BT_UUID = '7a6b3e10-9c4f-4d8a-b2e1-6c5f8a9d0e11';

const subs = new Set();
const emit = () => subs.forEach((f) => f(state));

const state = {
  role: 'off', // 'off' | 'host' | 'client'
  paired: false,
  connected: false,
  syncing: false,
  transport: '', // 'usb' | 'bluetooth' | 'lan' | ''
  peerName: '',
  lastSyncAt: 0,
  error: '',
  hostStatus: null,
};

export const onLocalSync = (fn) => (subs.add(fn), fn(state), () => subs.delete(fn));
export const getLocalSyncState = () => ({ ...state });

export const TRANSPORT_LABEL = {
  usb: 'USB',
  bluetooth: 'Bluetooth',
  lan: 'Rede local',
};

/* ---------- Serialização e merge (HLC + tombstones) ---------- */
export function maxUOf(store = personal) {
  let max = '';
  for (const r of store.allRecords()) {
    if (r.u && r.u > max) max = r.u;
  }
  return max;
}

export function serializeRecords(store = personal, sinceU = '') {
  const out = [];
  let maxU = '';
  for (const r of store.allRecords()) {
    if (r.u && r.u > maxU) maxU = r.u;
    if (sinceU && r.u <= sinceU) continue;
    if (r.del) {
      out.push({ id: r.id, type: r.type, u: r.u, by: r.by, del: true });
    } else {
      out.push({
        id: r.id,
        type: r.type,
        data: r.data || {},
        fv: r.fv || {},
        fb: r.fb || {},
        fp: r.fp || {},
        u: r.u,
        by: r.by,
        cb: r.cb,
        ca: r.ca,
        del: false,
      });
    }
  }
  return { records: out, maxU };
}

export async function mergeIncoming(records, store = personal) {
  const list = Array.isArray(records) ? records : [];
  const merged = list.length ? await store.applyPlainMany(list) : 0;
  return { merged, maxU: maxUOf(store) };
}

/* ---------- Pareamento ---------- */
export function parsePairCode(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const jsonPart = raw.startsWith('LIDA-P2P:') ? raw.slice('LIDA-P2P:'.length) : raw;
  try {
    const obj = JSON.parse(jsonPart);
    if (!obj || typeof obj !== 'object' || !obj.token || !obj.port) return null;
    return {
      v: 1,
      ed: obj.ed || 'essential',
      name: String(obj.name || 'Computador').slice(0, 60),
      token: String(obj.token),
      port: Number(obj.port) || 47392,
      hosts: Array.isArray(obj.hosts) ? obj.hosts.filter((x) => typeof x === 'string' && x) : [],
      bt: String(obj.bt || ''),
      btCh: Number(obj.btCh) || 4,
      btUuid: String(obj.btUuid || BT_UUID),
      mode: 'auto', // 'auto' | 'usb' | 'bluetooth' | 'lan'
      lastLocalU: '',
      lastRemoteU: '',
      lastSyncAt: 0,
    };
  } catch {
    return null;
  }
}

export function getLocalSyncConfig() {
  try {
    return JSON.parse(localStorage.getItem(keyCfg()) || 'null');
  } catch {
    return null;
  }
}

export function saveLocalSyncConfig(cfg) {
  try {
    if (cfg) localStorage.setItem(keyCfg(), JSON.stringify(cfg));
    else localStorage.removeItem(keyCfg());
  } catch {
    /* sem armazenamento */
  }
}

export function pairWithDesktop(pairObj, { btAddress = '' } = {}) {
  const next = {
    ...pairObj,
    bt: btAddress || pairObj.bt || '',
    mode: pairObj.mode || 'auto',
    lastLocalU: '',
    lastRemoteU: '',
    lastSyncAt: 0,
  };
  saveLocalSyncConfig(next);
  Object.assign(state, { role: 'client', paired: true, peerName: next.name, error: '' });
  emit();
  startClientLoop();
  syncNow().catch(() => {});
  return next;
}

export function updateLocalSyncConfig(patch) {
  const cur = getLocalSyncConfig();
  if (!cur) return null;
  const next = { ...cur, ...patch };
  saveLocalSyncConfig(next);
  emit();
  pingAndSync().catch(() => {});
  return next;
}

export function unpairDesktop() {
  stopClientLoop();
  saveLocalSyncConfig(null);
  Object.assign(state, { role: 'off', paired: false, connected: false, syncing: false, transport: '', peerName: '', lastSyncAt: 0, error: '' });
  emit();
}

/* ---------- Bluetooth (APK Android) ---------- */
export const btPluginAvailable = () => hasPlugin('LidaBluetooth');

export async function btStatus() {
  if (!btPluginAvailable()) return { supported: false, enabled: false, granted: false };
  try {
    return await plugin('LidaBluetooth').isAvailable();
  } catch {
    return { supported: false, enabled: false, granted: false };
  }
}

export async function btRequestPermissions() {
  if (!btPluginAvailable()) return false;
  try {
    const r = await plugin('LidaBluetooth').requestBtPermissions();
    return !!r?.granted;
  } catch {
    return false;
  }
}

export async function btListPaired() {
  if (!btPluginAvailable()) return [];
  const ok = await btRequestPermissions();
  if (!ok) throw new Error('Permissão de Bluetooth negada.');
  const r = await plugin('LidaBluetooth').listPaired();
  return r?.devices || [];
}

/* ---------- Transportes do cliente (Celular/Web -> Desktop) ---------- */
async function postHttp(url, body, token, transport, timeoutMs = 2500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Lida-Sync-Token': token,
        'X-Lida-Transport': transport,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 || data.code === 'bad-token') {
      throw Object.assign(new Error('Token de pareamento recusado. Pareie novamente.'), { fatal: true });
    }
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(t);
  }
}

async function exchangeBluetooth(cfg, payload) {
  if (!btPluginAvailable() || !cfg.bt) throw new Error('Bluetooth indisponível.');
  const r = await plugin('LidaBluetooth').exchange({
    address: cfg.bt,
    uuid: cfg.btUuid || BT_UUID,
    channel: cfg.btCh || 4,
    payload: JSON.stringify(payload),
  });
  const data = JSON.parse(r?.response || '{}');
  if (data.code === 'bad-token') {
    throw Object.assign(new Error('Token de pareamento recusado. Pareie novamente.'), { fatal: true });
  }
  if (!data.ok) throw new Error(data.error || 'Falha no Bluetooth.');
  return data;
}

function transportOrder(cfg) {
  const mode = cfg.mode || 'auto';
  const order = [];
  if (mode === 'usb' || mode === 'auto') order.push({ kind: 'usb', url: `http://127.0.0.1:${cfg.port}` });
  if (mode === 'lan' || mode === 'auto') {
    for (const h of cfg.hosts || []) order.push({ kind: 'lan', url: `http://${h}:${cfg.port}` });
  }
  if ((mode === 'bluetooth' || mode === 'auto') && cfg.bt && btPluginAvailable()) {
    order.push({ kind: 'bluetooth' });
  }
  return order;
}

let activeEndpoint = null; // { kind, url? }

async function sendOp(cfg, op, extra = {}) {
  const payload = {
    op,
    token: cfg.token,
    device: app.device || 'client',
    name: navigator.userAgent.includes('Android') ? 'Android' : 'Dispositivo',
    ...extra,
  };
  const candidates = transportOrder(cfg);
  // Tenta primeiro o último transporte que funcionou (latência mínima).
  if (activeEndpoint) {
    const idx = candidates.findIndex((c) => c.kind === activeEndpoint.kind && c.url === activeEndpoint.url);
    if (idx > 0) candidates.unshift(candidates.splice(idx, 1)[0]);
  }
  let lastErr = null;
  for (const c of candidates) {
    try {
      const data =
        c.kind === 'bluetooth'
          ? await exchangeBluetooth(cfg, payload)
          : await postHttp(`${c.url}/__p2p/${op}`, payload, cfg.token, c.kind, op === 'sync' ? 15000 : 1800);
      activeEndpoint = c;
      return { data, transport: c.kind };
    } catch (e) {
      if (e?.fatal) throw e;
      lastErr = e;
    }
  }
  activeEndpoint = null;
  throw lastErr || new Error('Computador fora de alcance.');
}

/* ---------- Loop do cliente (heartbeat + sync automático) ---------- */
let clientTimer = 0;
let syncingNow = false;
let unsubStore = null;

export async function syncNow() {
  if (isDesktop()) {
    const hs = await refreshHostStatus();
    return hs;
  }
  const cfg = getLocalSyncConfig();
  if (!cfg) return null;
  if (syncingNow) return null;
  syncingNow = true;
  state.syncing = true;
  state.error = '';
  emit();
  try {
    const { records, maxU: localMax } = serializeRecords(personal, cfg.lastLocalU || '');
    const { data, transport } = await sendOp(cfg, 'sync', {
      since: cfg.lastRemoteU || '',
      records,
    });
    await mergeIncoming(data.records || [], personal);
    const nextCfg = {
      ...cfg,
      name: data.hostName || cfg.name,
      lastLocalU: maxUOf(personal) || localMax,
      lastRemoteU: data.maxU || cfg.lastRemoteU || '',
      lastSyncAt: Date.now(),
    };
    saveLocalSyncConfig(nextCfg);
    Object.assign(state, {
      connected: true,
      syncing: false,
      transport,
      peerName: nextCfg.name,
      lastSyncAt: nextCfg.lastSyncAt,
      error: '',
    });
    emit();
    return { ok: true, merged: (data.records || []).length, sent: records.length, transport };
  } catch (e) {
    Object.assign(state, {
      connected: false,
      syncing: false,
      transport: '',
      error: e?.message || 'Desconectado',
    });
    emit();
    return { ok: false, error: state.error };
  } finally {
    syncingNow = false;
  }
}

async function pingAndSync() {
  const cfg = getLocalSyncConfig();
  if (!cfg || syncingNow || document.hidden) return;
  try {
    const { data, transport } = await sendOp(cfg, 'ping');
    const wasConnected = state.connected;
    Object.assign(state, {
      connected: true,
      transport,
      peerName: data.hostName || cfg.name,
      error: '',
    });
    if (!wasConnected) emit();
    const localMax = maxUOf(personal);
    const needSync =
      !cfg.lastSyncAt ||
      (data.maxU && data.maxU > (cfg.lastRemoteU || '')) ||
      (localMax && localMax > (cfg.lastLocalU || ''));
    if (needSync) await syncNow();
  } catch {
    if (state.connected) {
      Object.assign(state, { connected: false, transport: '' });
      emit();
    }
  }
}

const kickClientSync = debounce(() => {
  if (state.connected && !syncingNow) syncNow().catch(() => {});
}, 900);

function startClientLoop() {
  stopClientLoop();
  unsubStore = personal.subscribe(() => kickClientSync());
  clientTimer = setInterval(() => pingAndSync(), 6000);
}

function stopClientLoop() {
  clearInterval(clientTimer);
  clientTimer = 0;
  unsubStore?.();
  unsubStore = null;
}

/* ---------- Host (Desktop) ---------- */
function applyHostStatus(hs) {
  if (!hs) return;
  const peers = hs.peers || [];
  const active = peers.find((p) => p.connected) || null;
  const lastSyncAt = peers.reduce((m, p) => Math.max(m, p.lastSyncMs || 0), 0);
  Object.assign(state, {
    role: 'host',
    paired: true,
    connected: !!active,
    syncing: false,
    transport: active?.transport || '',
    peerName: active?.name || '',
    lastSyncAt,
    error: '',
    hostStatus: hs,
  });
  emit();
}

export async function refreshHostStatus() {
  if (!isDesktop()) return null;
  try {
    const hs = await p2pHostStatus();
    applyHostStatus(hs);
    return hs;
  } catch {
    return null;
  }
}

export async function rotateHostToken() {
  if (!isDesktop()) return null;
  const hs = await p2pHostRotate();
  applyHostStatus(hs);
  return hs;
}

/* ---------- Inicialização ---------- */
export function initLocalSync() {
  if (!isEssential()) return;
  if (isDesktop()) {
    state.role = 'host';
    window.addEventListener('lida-p2p-host', (e) => applyHostStatus(e.detail));
    refreshHostStatus();
    setInterval(() => refreshHostStatus(), 10000);
    return;
  }
  const cfg = getLocalSyncConfig();
  if (!cfg) return;
  Object.assign(state, {
    role: 'client',
    paired: true,
    peerName: cfg.name || 'Computador',
    lastSyncAt: cfg.lastSyncAt || 0,
  });
  emit();
  startClientLoop();
  pingAndSync();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pingAndSync();
  });
}
