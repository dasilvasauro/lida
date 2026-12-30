// Bem-estar digital e controle hardened do Lida Launcher.
// Suporta: limites diário/por sessão, escurecimento gradual da tela antes do bloqueio,
// cooldown pós-bloqueio, horários restritos, modo estrito, guarda de Configurações e
// assistente de permissões para Samsung One UI (Galaxy S10e).
import { lsKey } from '../edition.js';
import { call, isNative } from '../native.js';

const RULES_KEY = () => lsKey('wellbeing.rules');
const HARD_KEY = () => lsKey('wellbeing.hardening');

export const MAX_DIM_ALPHA = 0.92;

export function defaultRule(packageName, label = '') {
  return {
    packageName,
    label: label || packageName,
    dailyLimitMin: 30,
    sessionLimitMin: 10,
    dimEnabled: true,
    dimDurationSec: 60,
    cooldownMin: 15,
    schedules: [], // [{ start: '22:00', end: '07:00', days: [0..6] }]
    enabled: true,
  };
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
  try {
    const raw = localStorage.getItem(RULES_KEY());
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveWellbeingRules(rules) {
  try {
    localStorage.setItem(RULES_KEY(), JSON.stringify(rules));
  } catch {
    /* sem armazenamento */
  }
  syncWellbeingNative(rules, loadHardening()).catch(() => {});
  return rules;
}

export function loadHardening() {
  try {
    return { ...defaultHardening(), ...JSON.parse(localStorage.getItem(HARD_KEY()) || '{}') };
  } catch {
    return defaultHardening();
  }
}

export function saveHardening(hardening) {
  const next = { ...defaultHardening(), ...hardening };
  try {
    localStorage.setItem(HARD_KEY(), JSON.stringify(next));
  } catch {
    /* sem armazenamento */
  }
  syncWellbeingNative(loadWellbeingRules(), next).catch(() => {});
  return next;
}

export function isStrictActive(hardening, nowMs = Date.now()) {
  return (Number(hardening?.strictModeUntil) || 0) > nowMs;
}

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
      // Janela cruza meia-noite (ex.: 22:00 -> 07:00)
      const prevWd = (wd + 6) % 7;
      if ((days.includes(wd) && curMin >= start) || (days.includes(prevWd) && curMin < end)) return true;
    }
  }
  return false;
}

// Espelho exato de WellbeingLogic.java para testes em Node e preview na UI.
export function computeDimState({ sessionElapsedSec = 0, dailyUsedSec = 0, rule, cooldownUntilMs = 0, nowMs = Date.now() }) {
  if (!rule || rule.enabled === false) {
    return { state: 'ok', alpha: 0, remainingSec: null, cooldownLeftSec: 0, reason: '' };
  }
  if (cooldownUntilMs && cooldownUntilMs > nowMs) {
    return {
      state: 'blocked',
      alpha: MAX_DIM_ALPHA,
      remainingSec: 0,
      cooldownLeftSec: Math.ceil((cooldownUntilMs - nowMs) / 1000),
      reason: 'cooldown',
    };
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

  if (rem <= 0) {
    return { state: 'blocked', alpha: MAX_DIM_ALPHA, remainingSec: 0, cooldownLeftSec: (rule.cooldownMin || 15) * 60, reason };
  }

  const dimWindow = rule.dimEnabled ? Math.max(5, Number(rule.dimDurationSec) || 60) : 0;
  if (dimWindow > 0 && rem <= dimWindow) {
    const progress = Math.min(1, Math.max(0, (dimWindow - rem) / dimWindow));
    const alpha = Math.round(progress * MAX_DIM_ALPHA * 1000) / 1000;
    return { state: 'dimming', alpha, remainingSec: Math.ceil(rem), cooldownLeftSec: 0, reason };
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

/* ---------- Integração nativa (LidaWellbeingPlugin) ---------- */
export async function syncWellbeingNative(rules = loadWellbeingRules(), hardening = loadHardening()) {
  if (!isNative()) return null;
  return call('LidaWellbeing', 'syncRules', { rules, hardening });
}

export async function getUsageStats({ days = 1 } = {}) {
  if (!isNative()) return { totalMs: 0, apps: [], dailyTotals: [] };
  return (await call('LidaWellbeing', 'getUsageStats', { days })) || { totalMs: 0, apps: [], dailyTotals: [] };
}

export async function getGuardStatus() {
  if (!isNative()) {
    return {
      isDefaultLauncher: false,
      usageAccess: false,
      overlay: false,
      accessibility: false,
      deviceAdmin: false,
      batteryUnrestricted: false,
      calendar: false,
      strictActive: false,
    };
  }
  return (await call('LidaWellbeing', 'getGuardStatus')) || {};
}

export async function openPermissionSettings(kind) {
  if (!isNative()) return null;
  return call('LidaWellbeing', 'openPermissionSettings', { kind });
}

export async function getActiveBlocks() {
  if (!isNative()) return [];
  const res = await call('LidaWellbeing', 'getActiveBlocks');
  return Array.isArray(res?.blocks) ? res.blocks : [];
}
