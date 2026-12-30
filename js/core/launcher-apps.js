// Lista minimalista de aplicativos do Lida Launcher (carregamento instantâneo com cache de ícones).
import { call, isNative } from '../native.js';
import { uid } from '../lib/util.js';

const KEY = 'lida.launcher.apps.v1';

export const FOLDER_COLORS = [
  { id: 'default', label: 'Padrão', hex: '' },
  { id: 'indigo', label: 'Índigo', hex: '#7C8CFF' },
  { id: 'mint', label: 'Menta', hex: '#5FE3B5' },
  { id: 'rose', label: 'Rosa', hex: '#FF7A90' },
  { id: 'amber', label: 'Âmbar', hex: '#FFB347' },
  { id: 'sky', label: 'Céu', hex: '#54C7FC' },
  { id: 'lavender', label: 'Lavanda', hex: '#B78BFF' },
  { id: 'coral', label: 'Coral', hex: '#FF6B6B' },
];

export const DISPLAY_MODES = ['icons', 'watch', 'text'];

export function defaultAppsConfig() {
  return {
    displayMode: 'icons', // 'icons' | 'watch' | 'text'
    pinned: [],
    folders: [],
  };
}

export function loadAppsConfig() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultAppsConfig();
    const p = JSON.parse(raw);
    return {
      displayMode: DISPLAY_MODES.includes(p.displayMode) ? p.displayMode : 'icons',
      pinned: Array.isArray(p.pinned) ? p.pinned : [],
      folders: Array.isArray(p.folders) ? p.folders : [],
    };
  } catch {
    return defaultAppsConfig();
  }
}

export function saveAppsConfig(cfg) {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* ignora */ }
  return cfg;
}

export const displayAppName = (app) => String(app?.alias || '').trim() || String(app?.label || app?.packageName || 'App');
export const setDisplayMode = (cfg, mode) => ({ ...cfg, displayMode: DISPLAY_MODES.includes(mode) ? mode : 'icons' });

export function addPinnedApp(cfg, app, { folderId = null, alias = '' } = {}) {
  if (!app?.packageName) return cfg;
  if (cfg.pinned.some((a) => a.packageName === app.packageName)) {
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

export const removePinnedApp = (cfg, packageName) => ({ ...cfg, pinned: cfg.pinned.filter((a) => a.packageName !== packageName) });
export const renameAppAlias = (cfg, packageName, alias) => ({
  ...cfg,
  pinned: cfg.pinned.map((a) => (a.packageName === packageName ? { ...a, alias: String(alias || '').trim() } : a)),
});

export function createFolder(cfg, name, color = '') {
  const clean = String(name || '').trim();
  if (!clean) return cfg;
  const order = cfg.folders.reduce((m, f) => Math.max(m, f.order ?? 0), 0) + 1;
  return { ...cfg, folders: [...cfg.folders, { id: `fld_${uid(6)}`, name: clean, color: String(color || ''), order }] };
}

export const setFolderColor = (cfg, folderId, color) => ({
  ...cfg,
  folders: cfg.folders.map((f) => (f.id === folderId ? { ...f, color: String(color || '') } : f)),
});

export const renameFolder = (cfg, folderId, name) => {
  const clean = String(name || '').trim();
  if (!clean) return cfg;
  return { ...cfg, folders: cfg.folders.map((f) => (f.id === folderId ? { ...f, name: clean } : f)) };
};

export const deleteFolder = (cfg, folderId) => ({
  ...cfg,
  folders: cfg.folders.filter((f) => f.id !== folderId),
  pinned: cfg.pinned.map((a) => (a.folderId === folderId ? { ...a, folderId: null } : a)),
});

export const moveAppToFolder = (cfg, packageName, folderId) => ({
  ...cfg,
  pinned: cfg.pinned.map((a) => (a.packageName === packageName ? { ...a, folderId: folderId || null } : a)),
});

export function groupedApps(cfg) {
  const sortedApps = [...(cfg?.pinned || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || displayAppName(a).localeCompare(displayAppName(b), 'pt-BR'));
  const sortedFolders = [...(cfg?.folders || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'pt-BR'));
  const folderIds = new Set(sortedFolders.map((f) => f.id));
  return {
    loose: sortedApps.filter((a) => !a.folderId || !folderIds.has(a.folderId)),
    folders: sortedFolders.map((f) => ({ ...f, apps: sortedApps.filter((a) => a.folderId === f.id) })),
  };
}

export async function listInstalledApps({ includeIcons = false } = {}) {
  if (!isNative()) return [];
  const res = await call('LidaLauncher', 'listInstalledApps', { includeIcons });
  return Array.isArray(res?.apps) ? res.apps : [];
}

export async function getAppIcons(packages) {
  if (!isNative() || !Array.isArray(packages) || !packages.length) return {};
  const res = await call('LidaLauncher', 'getAppIcons', { packages });
  return res?.icons || {};
}

export async function launchApp(packageName, rect = null) {
  if (!isNative()) return { ok: false, reason: 'web' };
  const payload = rect ? { packageName, rect } : { packageName };
  return (await call('LidaLauncher', 'launchApp', payload)) || { ok: false };
}

export async function isDefaultLauncher() {
  if (!isNative()) return false;
  return !!(await call('LidaLauncher', 'isDefaultLauncher'))?.isDefault;
}

export const openDefaultLauncherSettings = () => (isNative() ? call('LidaLauncher', 'openDefaultLauncherSettings') : Promise.resolve(null));
export const openAppInfo = (packageName) => (isNative() ? call('LidaLauncher', 'openAppInfo', { packageName }) : Promise.resolve(null));
