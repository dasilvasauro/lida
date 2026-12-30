// Lista minimalista de aplicativos do Lida Launcher.
// Não existe visão padrão de "todos os apps": o usuário escolhe apenas os essenciais,
// pode organizá-los em pastas (estilo iOS App Library), alternar entre ícones e
// somente texto (estilo Niagara) e renomeá-los (ex.: WhatsApp -> Comunicação).
import { lsKey } from '../edition.js';
import { call, isNative } from '../native.js';
import { uid } from '../lib/util.js';

const KEY = () => lsKey('launcher.apps.v1');

export function defaultAppsConfig() {
  return {
    displayMode: 'icons', // 'icons' | 'text'
    pinned: [], // [{ packageName, label, alias, folderId, order }]
    folders: [], // [{ id, name, order }]
  };
}

export function loadAppsConfig() {
  try {
    const raw = localStorage.getItem(KEY());
    if (!raw) return defaultAppsConfig();
    const p = JSON.parse(raw);
    return {
      displayMode: p.displayMode === 'text' ? 'text' : 'icons',
      pinned: Array.isArray(p.pinned) ? p.pinned : [],
      folders: Array.isArray(p.folders) ? p.folders : [],
    };
  } catch {
    return defaultAppsConfig();
  }
}

export function saveAppsConfig(cfg) {
  try {
    localStorage.setItem(KEY(), JSON.stringify(cfg));
  } catch {
    /* sem armazenamento */
  }
  return cfg;
}

export function displayAppName(app) {
  const alias = String(app?.alias || '').trim();
  return alias || String(app?.label || app?.packageName || 'App');
}

export function setDisplayMode(cfg, mode) {
  return { ...cfg, displayMode: mode === 'text' ? 'text' : 'icons' };
}

export function addPinnedApp(cfg, app, { folderId = null, alias = '' } = {}) {
  if (!app?.packageName) return cfg;
  const exists = cfg.pinned.some((a) => a.packageName === app.packageName);
  if (exists) {
    return {
      ...cfg,
      pinned: cfg.pinned.map((a) => (a.packageName === app.packageName ? { ...a, label: app.label || a.label, folderId: folderId ?? a.folderId, alias: alias || a.alias } : a)),
    };
  }
  const order = cfg.pinned.reduce((m, a) => Math.max(m, a.order ?? 0), 0) + 1;
  return {
    ...cfg,
    pinned: [...cfg.pinned, { packageName: app.packageName, label: app.label || app.packageName, alias: alias || '', folderId: folderId || null, order }],
  };
}

export function removePinnedApp(cfg, packageName) {
  return { ...cfg, pinned: cfg.pinned.filter((a) => a.packageName !== packageName) };
}

export function renameAppAlias(cfg, packageName, alias) {
  const clean = String(alias || '').trim();
  return { ...cfg, pinned: cfg.pinned.map((a) => (a.packageName === packageName ? { ...a, alias: clean } : a)) };
}

export function createFolder(cfg, name) {
  const clean = String(name || '').trim();
  if (!clean) return cfg;
  const order = cfg.folders.reduce((m, f) => Math.max(m, f.order ?? 0), 0) + 1;
  return { ...cfg, folders: [...cfg.folders, { id: `fld_${uid(6)}`, name: clean, order }] };
}

export function renameFolder(cfg, folderId, name) {
  const clean = String(name || '').trim();
  if (!clean) return cfg;
  return { ...cfg, folders: cfg.folders.map((f) => (f.id === folderId ? { ...f, name: clean } : f)) };
}

export function deleteFolder(cfg, folderId) {
  return {
    ...cfg,
    folders: cfg.folders.filter((f) => f.id !== folderId),
    pinned: cfg.pinned.map((a) => (a.folderId === folderId ? { ...a, folderId: null } : a)),
  };
}

export function moveAppToFolder(cfg, packageName, folderId) {
  return { ...cfg, pinned: cfg.pinned.map((a) => (a.packageName === packageName ? { ...a, folderId: folderId || null } : a)) };
}

export function reorderItems(list, fromIndex, toIndex) {
  const arr = [...list];
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= arr.length || toIndex >= arr.length || fromIndex === toIndex) return arr;
  const [moved] = arr.splice(fromIndex, 1);
  arr.splice(toIndex, 0, moved);
  return arr.map((item, idx) => ({ ...item, order: idx + 1 }));
}

export function groupedApps(cfg) {
  const sortedApps = [...(cfg?.pinned || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || displayAppName(a).localeCompare(displayAppName(b), 'pt-BR'));
  const sortedFolders = [...(cfg?.folders || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'pt-BR'));
  const folderIds = new Set(sortedFolders.map((f) => f.id));
  const loose = sortedApps.filter((a) => !a.folderId || !folderIds.has(a.folderId));
  const folders = sortedFolders.map((f) => ({
    ...f,
    apps: sortedApps.filter((a) => a.folderId === f.id),
  }));
  return { loose, folders };
}

/* ---------- Integração nativa (LidaLauncherPlugin) ---------- */
export async function listInstalledApps({ includeIcons = true } = {}) {
  if (!isNative()) return [];
  const res = await call('LidaLauncher', 'listInstalledApps', { includeIcons });
  return Array.isArray(res?.apps) ? res.apps : [];
}

export async function launchApp(packageName) {
  if (!isNative()) return { ok: false, reason: 'web' };
  return (await call('LidaLauncher', 'launchApp', { packageName })) || { ok: false };
}

export async function isDefaultLauncher() {
  if (!isNative()) return false;
  const res = await call('LidaLauncher', 'isDefaultLauncher');
  return !!res?.isDefault;
}

export async function openDefaultLauncherSettings() {
  if (!isNative()) return null;
  return call('LidaLauncher', 'openDefaultLauncherSettings');
}

export async function openAppInfo(packageName) {
  if (!isNative()) return null;
  return call('LidaLauncher', 'openAppInfo', { packageName });
}
