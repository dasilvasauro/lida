// Bem-estar digital e controle hardened do Lida Launcher.
import { call, isNative } from '../native.js';

const RULES_KEY = 'lida.wellbeing.rules';
const HARD_KEY = 'lida.wellbeing.hardening';
const BANK_KEY = 'lida.wellbeing.bankapps';
export const MAX_DIM_ALPHA = 0.92;

export function loadProtectedBankApps() {
  try {
    const arr = JSON.parse(localStorage.getItem(BANK_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((p) => typeof p === 'string' && p.trim()) : [];
  } catch {
    return [];
  }
}

export function saveProtectedBankApps(pkgs) {
  const clean = [...new Set((Array.isArray(pkgs) ? pkgs : []).filter((p) => typeof p === 'string' && p.trim()))];
  try { localStorage.setItem(BANK_KEY, JSON.stringify(clean)); } catch { /* ignora */ }
  if (isNative()) call('LidaWellbeing', 'syncBankShield', { bankApps: clean }).catch(() => {});
  return clean;
}

export function defaultRule(packageName, label = '') {
  return {
    packageName,
    label: label || packageName,
    dailyLimitMin: 30,
    sessionLimitMin: 10,
    dimEnabled: true,
    dimDurationSec: 60,
    cooldownMin: 15,
    schedules: [],
    enabled: true,
    displayMode: 'default', // 'default' | 'elapsed' | 'remaining' | 'until_dim' | 'hidden'
  };
}

const TC_KEY = 'lida.timecontrol.prefs';
export function defaultTimeControlPrefs() {
  return {
    enabled: true,
    defaultDisplayMode: 'remaining', // 'elapsed' | 'remaining' | 'until_dim' | 'hidden'
    showEntrySummary: true,
    showTaskAlerts: true,
    useAsNotificationChannel: true,
  };
}

export function loadTimeControlPrefs() {
  try { return { ...defaultTimeControlPrefs(), ...JSON.parse(localStorage.getItem(TC_KEY) || '{}') }; } catch { return defaultTimeControlPrefs(); }
}

export function saveTimeControlPrefs(patch) {
  const next = { ...loadTimeControlPrefs(), ...patch };
  try { localStorage.setItem(TC_KEY, JSON.stringify(next)); } catch { /* ignora */ }
  syncTimeControlNative({ prefs: next }).catch(() => {});
  return next;
}

export function defaultHardening() {
  return {
    strictModeUntil: 0,
    blockSettingsGuard: true,
    editFrictionSec: 20,
    preventUninstall: true,
    frictionPhrase: 'Escolho conscientemente relaxar este limite',
  };
}

export function loadWellbeingRules() {
  try { return JSON.parse(localStorage.getItem(RULES_KEY) || '[]'); } catch { return []; }
}

export function saveWellbeingRules(rules) {
  try { localStorage.setItem(RULES_KEY, JSON.stringify(rules)); } catch { /* ignora */ }
  syncWellbeingNative(rules, loadHardening()).catch(() => {});
  return rules;
}

export function loadHardening() {
  try { return { ...defaultHardening(), ...JSON.parse(localStorage.getItem(HARD_KEY) || '{}') }; } catch { return defaultHardening(); }
}

export function saveHardening(hardening) {
  const next = { ...defaultHardening(), ...hardening };
  try { localStorage.setItem(HARD_KEY, JSON.stringify(next)); } catch { /* ignora */ }
  syncWellbeingNative(loadWellbeingRules(), next).catch(() => {});
  return next;
}

export const isStrictActive = (hardening, nowMs = Date.now()) => (Number(hardening?.strictModeUntil) || 0) > nowMs;

function parseMinutes(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function isInSchedule(schedules, dateObj = new Date()) {
  if (!Array.isArray(schedules) || !schedules.length) return false;
  const curMin = dateObj.getHours() * 60 + dateObj.getMinutes();
  const wd = dateObj.getDay();
  for (const s of schedules) {
    if (!s || !s.start || !s.end) continue;
    const days = Array.isArray(s.days) && s.days.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
    const start = parseMinutes(s.start);
    const end = parseMinutes(s.end);
    if (start === end) continue;
    if (start < end) {
      if (days.includes(wd) && curMin >= start && curMin < end) return true;
    } else {
      const prevWd = (wd + 6) % 7;
      if ((days.includes(wd) && curMin >= start) || (days.includes(prevWd) && curMin < end)) return true;
    }
  }
  return false;
}

export function computeDimState({ sessionElapsedSec = 0, dailyUsedSec = 0, rule, cooldownUntilMs = 0, nowMs = Date.now() }) {
  if (!rule || rule.enabled === false) return { state: 'ok', alpha: 0, remainingSec: null, cooldownLeftSec: 0, reason: '' };
  if (cooldownUntilMs && cooldownUntilMs > nowMs) {
    return { state: 'blocked', alpha: MAX_DIM_ALPHA, remainingSec: 0, cooldownLeftSec: Math.ceil((cooldownUntilMs - nowMs) / 1000), reason: 'cooldown' };
  }
  if (isInSchedule(rule.schedules, new Date(nowMs))) {
    return { state: 'blocked', alpha: MAX_DIM_ALPHA, remainingSec: 0, cooldownLeftSec: 0, reason: 'schedule' };
  }
  const dailyLimitSec = rule.dailyLimitMin > 0 ? rule.dailyLimitMin * 60 : Infinity;
  const sessionLimitSec = rule.sessionLimitMin > 0 ? rule.sessionLimitMin * 60 : Infinity;
  const dailyRem = dailyLimitSec - dailyUsedSec;
  const sessionRem = sessionLimitSec - sessionElapsedSec;
  const rem = Math.min(dailyRem, sessionRem);
  const reason = dailyRem <= sessionRem ? 'daily' : 'session';
  if (rem <= 0) return { state: 'blocked', alpha: MAX_DIM_ALPHA, remainingSec: 0, cooldownLeftSec: (rule.cooldownMin || 15) * 60, reason };
  const dimWindow = rule.dimEnabled ? Math.max(5, Number(rule.dimDurationSec) || 60) : 0;
  if (dimWindow > 0 && rem <= dimWindow) {
    const progress = Math.min(1, Math.max(0, (dimWindow - rem) / dimWindow));
    return { state: 'dimming', alpha: Math.round(progress * MAX_DIM_ALPHA * 1000) / 1000, remainingSec: Math.ceil(rem), cooldownLeftSec: 0, reason };
  }
  return { state: 'ok', alpha: 0, remainingSec: Number.isFinite(rem) ? Math.ceil(rem) : null, cooldownLeftSec: 0, reason: '' };
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h ${rm}m` : `${h}h`;
}

export const syncWellbeingNative = (rules = loadWellbeingRules(), hardening = loadHardening(), bankApps = loadProtectedBankApps()) =>
  isNative() ? call('LidaWellbeing', 'syncRules', { rules, hardening, bankApps }) : Promise.resolve(null);

export const disableAccessibilityForBanking = () =>
  isNative() ? call('LidaWellbeing', 'disableAccessibilityForBanking') : Promise.resolve({ ok: false, reason: 'web' });

export const removeDeviceAdmin = () =>
  isNative() ? call('LidaWellbeing', 'removeDeviceAdmin') : Promise.resolve({ ok: false, reason: 'web' });

export const syncTimeControlNative = ({ prefs = loadTimeControlPrefs(), timers = undefined, scheduledTasks = undefined } = {}) =>
  isNative() ? call('LidaWellbeing', 'syncTimeControl', { prefs, ...(timers !== undefined ? { timers } : {}), ...(scheduledTasks !== undefined ? { scheduledTasks } : {}) }) : Promise.resolve(null);

export const pushIslandNotification = (payload) =>
  isNative() ? call('LidaWellbeing', 'pushIslandNotification', payload) : Promise.resolve({ shown: false });

export const previewDimming = (durationSec = 8) =>
  isNative() ? call('LidaWellbeing', 'previewDimming', { durationSec }) : Promise.resolve({ ok: false });

export async function getUsageStats({ days = 1 } = {}) {
  if (!isNative()) return { totalMs: 0, apps: [] };
  return (await call('LidaWellbeing', 'getUsageStats', { days })) || { totalMs: 0, apps: [] };
}

export async function getGuardStatus() {
  if (!isNative()) return {};
  return (await call('LidaWellbeing', 'getGuardStatus')) || {};
}

export const openPermissionSettings = (kind) => (isNative() ? call('LidaWellbeing', 'openPermissionSettings', { kind }) : Promise.resolve(null));
