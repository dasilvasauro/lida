// Toolkit independente de tarefas:
//   - Calculadora científica segura (sem eval) com DEG/RAD, memória e histórico
//   - Alarmes independentes unificados ao esquema/sons/layout do Lida Normal (core/alarms.js)
//   - Timers múltiplos simultâneos
//   - Cronômetro com voltas
//   - Pomodoro independente
import { uid, pad } from '../lib/util.js';
import { TONES, defaultTone } from './alarms.js';

const CALC_HIST_KEY = 'lida.toolkit.calc.history';
const CALC_MEM_KEY = 'lida.toolkit.calc.mem';
const ALARMS_KEY = 'lida.toolkit.alarms';
const TIMERS_KEY = 'lida.toolkit.timers';
const SW_KEY = 'lida.toolkit.stopwatch';
const POMO_KEY = 'lida.toolkit.pomo';

function lsRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function lsWrite(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignora */ }
  return val;
}

/* ---------- Calculadora Científica ---------- */
function factorial(n) {
  if (!Number.isFinite(n) || n < 0 || Math.floor(n) !== n) return NaN;
  if (n > 170) return Infinity;
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

const FUNC_NAMES = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'ln', 'log', 'sqrt', 'cbrt', 'abs', 'exp']);

function tokenizeExpr(raw) {
  const s = String(raw ?? '').trim().replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/π/g, 'pi').replace(/√/g, 'sqrt').replace(/,/g, '.').toLowerCase();
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const num = Number(s.slice(i, j));
      if (!Number.isFinite(num)) throw new Error('Número inválido');
      tokens.push({ type: 'num', val: num });
      i = j;
      continue;
    }
    if (/[a-z]/.test(ch)) {
      let j = i;
      while (j < s.length && /[a-z]/.test(s[j])) j++;
      const id = s.slice(i, j);
      if (FUNC_NAMES.has(id)) tokens.push({ type: 'fn', val: id });
      else if (id === 'pi' || id === 'e' || id === 'ans') tokens.push({ type: 'const', val: id });
      else throw new Error(`Símbolo desconhecido: ${id}`);
      i = j;
      continue;
    }
    if ('+-*/^%()!'.includes(ch)) {
      if (ch === '(') tokens.push({ type: 'lp' });
      else if (ch === ')') tokens.push({ type: 'rp' });
      else if (ch === '!') tokens.push({ type: 'post', val: '!' });
      else tokens.push({ type: 'op', val: ch });
      i++;
      continue;
    }
    throw new Error(`Caractere inválido: ${ch}`);
  }
  const out = [];
  for (let k = 0; k < tokens.length; k++) {
    const cur = tokens[k];
    if (k > 0) {
      const prev = tokens[k - 1];
      const prevVal = prev.type === 'num' || prev.type === 'const' || prev.type === 'rp' || prev.type === 'post';
      const curStart = cur.type === 'lp' || cur.type === 'fn' || cur.type === 'const' || cur.type === 'num';
      if (prevVal && curStart) out.push({ type: 'op', val: '*' });
    }
    out.push(cur);
  }
  return out;
}

const PREC = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, uminus: 3, '^': 4 };
const RIGHT = { '^': true, uminus: true };

export function evalCalc(expr, { deg = true, ans = 0 } = {}) {
  const tokens = tokenizeExpr(expr);
  if (!tokens.length) return { ok: false, error: 'Expressão vazia' };
  const output = [];
  const ops = [];
  let prev = null;
  for (const tok of tokens) {
    if (tok.type === 'num' || tok.type === 'const') output.push(tok);
    else if (tok.type === 'fn' || tok.type === 'lp') ops.push(tok);
    else if (tok.type === 'post') output.push(tok);
    else if (tok.type === 'rp') {
      while (ops.length && ops[ops.length - 1].type !== 'lp') output.push(ops.pop());
      if (!ops.length) return { ok: false, error: 'Parênteses desbalanceados' };
      ops.pop();
      if (ops.length && ops[ops.length - 1].type === 'fn') output.push(ops.pop());
    } else if (tok.type === 'op') {
      let op = tok.val;
      const isUnary = !prev || prev.type === 'op' || prev.type === 'lp' || prev.type === 'fn';
      if (isUnary && op === '-') op = 'uminus';
      else if (isUnary && op === '+') continue;
      while (ops.length) {
        const top = ops[ops.length - 1];
        if (top.type === 'lp') break;
        const pTop = top.type === 'fn' ? 5 : PREC[top.val];
        const pCur = PREC[op];
        if ((RIGHT[op] && pCur < pTop) || (!RIGHT[op] && pCur <= pTop)) output.push(ops.pop());
        else break;
      }
      ops.push({ type: 'op', val: op });
    }
    prev = tok;
  }
  while (ops.length) {
    const top = ops.pop();
    if (top.type === 'lp') return { ok: false, error: 'Parênteses desbalanceados' };
    output.push(top);
  }
  const stack = [];
  const toRad = (x) => (deg ? (x * Math.PI) / 180 : x);
  const fromRad = (x) => (deg ? (x * 180) / Math.PI : x);
  for (const tok of output) {
    if (tok.type === 'num') stack.push(tok.val);
    else if (tok.type === 'const') stack.push(tok.val === 'pi' ? Math.PI : tok.val === 'e' ? Math.E : Number(ans) || 0);
    else if (tok.type === 'post') {
      if (!stack.length) return { ok: false, error: 'Sintaxe inválida' };
      stack.push(factorial(stack.pop()));
    } else if (tok.type === 'fn') {
      if (!stack.length) return { ok: false, error: 'Argumento ausente' };
      const x = stack.pop();
      const map = {
        sin: Math.sin(toRad(x)), cos: Math.cos(toRad(x)), tan: Math.tan(toRad(x)),
        asin: fromRad(Math.asin(x)), acos: fromRad(Math.acos(x)), atan: fromRad(Math.atan(x)),
        ln: Math.log(x), log: Math.log10(x), sqrt: Math.sqrt(x), cbrt: Math.cbrt(x), abs: Math.abs(x), exp: Math.exp(x),
      };
      stack.push(map[tok.val]);
    } else if (tok.type === 'op') {
      if (tok.val === 'uminus') {
        if (!stack.length) return { ok: false, error: 'Sintaxe inválida' };
        stack.push(-stack.pop());
      } else {
        if (stack.length < 2) return { ok: false, error: 'Sintaxe inválida' };
        const b = stack.pop();
        const a = stack.pop();
        if (tok.val === '+') stack.push(a + b);
        else if (tok.val === '-') stack.push(a - b);
        else if (tok.val === '*') stack.push(a * b);
        else if (tok.val === '/') stack.push(b === 0 ? NaN : a / b);
        else if (tok.val === '%') stack.push(a % b);
        else if (tok.val === '^') stack.push(Math.pow(a, b));
      }
    }
  }
  if (stack.length !== 1 || !Number.isFinite(stack[0])) return { ok: false, error: 'Resultado indefinido' };
  return { ok: true, value: Math.abs(stack[0]) < 1e-12 ? 0 : Number(stack[0].toPrecision(12)) };
}

export const loadCalcHistory = () => lsRead(CALC_HIST_KEY, []);
export const pushCalcHistory = (expr, result) => lsWrite(CALC_HIST_KEY, [{ expr, result, at: Date.now() }, ...loadCalcHistory()].slice(0, 50));
export const clearCalcHistory = () => lsWrite(CALC_HIST_KEY, []);
export const getCalcMemory = () => Number(lsRead(CALC_MEM_KEY, 0)) || 0;
export const setCalcMemory = (v) => lsWrite(CALC_MEM_KEY, Number(v) || 0);

/* ---------- Alarmes independentes (mesmos toques e identidade do Lida) ---------- */
export const loadStandaloneAlarms = () => lsRead(ALARMS_KEY, []);
export function saveStandaloneAlarms(list) {
  lsWrite(ALARMS_KEY, list);
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('lida:alarms-changed'));
  } catch { /* ignora */ }
  return list;
}

export function createAlarm({ hour = 7, minute = 0, label = 'Alarme', days = [], tone = '', enabled = true } = {}) {
  return {
    id: `alm_${uid(8)}`,
    hour: Math.max(0, Math.min(23, Number(hour) || 0)),
    minute: Math.max(0, Math.min(59, Number(minute) || 0)),
    label: String(label || 'Alarme').trim(),
    days: Array.isArray(days) ? [...new Set(days.map(Number).filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b) : [],
    tone: TONES[tone] ? tone : defaultTone(),
    enabled: enabled !== false,
  };
}

export function nextAlarmMs(alarm, nowMs = Date.now()) {
  if (!alarm || !alarm.enabled) return null;
  const base = new Date(nowMs);
  const days = Array.isArray(alarm.days) ? alarm.days : [];
  for (let offset = 0; offset <= 7; offset++) {
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, alarm.hour, alarm.minute, 0, 0);
    if (dt.getTime() <= nowMs) continue;
    if (!days.length || days.includes(dt.getDay())) return dt.getTime();
  }
  return null;
}

export const fmtAlarmTime = (alarm) => `${pad(alarm.hour)}:${pad(alarm.minute)}`;

/* ---------- Timers múltiplos ---------- */
export const loadTimers = () => lsRead(TIMERS_KEY, []);
export const saveTimers = (list) => lsWrite(TIMERS_KEY, list);
export function createTimer({ label = 'Timer', durationSec = 300 } = {}) {
  const dur = Math.max(1, Math.round(Number(durationSec) || 60));
  return { id: `tmr_${uid(6)}`, label: String(label || 'Timer').trim(), durationMs: dur * 1000, leftMs: dur * 1000, endsAt: null, running: false };
}
export function startTimer(timer, nowMs = Date.now()) {
  const left = timer.leftMs > 0 ? timer.leftMs : timer.durationMs;
  return { ...timer, running: true, leftMs: left, endsAt: nowMs + left };
}
export function pauseTimer(timer, nowMs = Date.now()) {
  const left = timer.running && timer.endsAt != null ? Math.max(0, timer.endsAt - nowMs) : timer.leftMs;
  return { ...timer, running: false, leftMs: left, endsAt: null };
}
export const resetTimer = (timer) => ({ ...timer, running: false, leftMs: timer.durationMs, endsAt: null });
export const timerRemainingMs = (timer, nowMs = Date.now()) => (timer.running && timer.endsAt != null ? Math.max(0, timer.endsAt - nowMs) : Math.max(0, timer.leftMs ?? timer.durationMs));

/* ---------- Cronômetro com voltas ---------- */
export const defaultStopwatch = () => ({ running: false, startedAt: null, elapsedMs: 0, laps: [] });
export const loadStopwatch = () => ({ ...defaultStopwatch(), ...lsRead(SW_KEY, {}) });
export const saveStopwatch = (sw) => lsWrite(SW_KEY, sw);
export const stopwatchTotalMs = (sw, nowMs = Date.now()) => (sw.elapsedMs || 0) + (sw.running && sw.startedAt != null ? Math.max(0, nowMs - sw.startedAt) : 0);
export const toggleStopwatch = (sw, nowMs = Date.now()) => (sw.running ? { ...sw, running: false, elapsedMs: stopwatchTotalMs(sw, nowMs), startedAt: null } : { ...sw, running: true, startedAt: nowMs });
export function lapStopwatch(sw, nowMs = Date.now()) {
  const total = stopwatchTotalMs(sw, nowMs);
  const prevTotal = sw.laps.length ? sw.laps[0].totalMs : 0;
  return { ...sw, laps: [{ num: sw.laps.length + 1, totalMs: total, deltaMs: total - prevTotal }, ...sw.laps] };
}

/* ---------- Pomodoro independente ---------- */
export const defaultPomo = () => ({ phase: 'work', workMin: 25, shortMin: 5, longMin: 15, roundsBeforeLong: 4, completedRounds: 0, running: false, endsAt: null, leftMs: 25 * 60000 });
export const loadPomo = () => ({ ...defaultPomo(), ...lsRead(POMO_KEY, {}) });
export const savePomo = (p) => lsWrite(POMO_KEY, p);
export const pomoDurationMs = (p, phase = p.phase) => Math.max(1, phase === 'short' ? p.shortMin || 5 : phase === 'long' ? p.longMin || 15 : p.workMin || 25) * 60000;
export function nextPomoPhase(p) {
  if (p.phase === 'work') {
    const done = (p.completedRounds || 0) + 1;
    const next = done % Math.max(1, p.roundsBeforeLong || 4) === 0 ? 'long' : 'short';
    return { ...p, completedRounds: done, phase: next, running: false, endsAt: null, leftMs: pomoDurationMs(p, next) };
  }
  return { ...p, phase: 'work', running: false, endsAt: null, leftMs: pomoDurationMs(p, 'work') };
}
export function fmtMs(ms, { showMs = false } = {}) {
  const clamped = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(clamped / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const base = h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return showMs ? `${base}.${pad(Math.floor((clamped % 1000) / 10))}` : base;
}
