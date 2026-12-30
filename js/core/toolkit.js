// Toolkit independente de tarefas:
//   - Calculadora científica segura (sem eval) com DEG/RAD, memória e histórico
//   - Alarmes independentes com agendamento nativo (AlarmManager)
//   - Timers múltiplos simultâneos
//   - Cronômetro com voltas
//   - Pomodoro independente
import { lsKey } from '../edition.js';
import { call, isNative } from '../native.js';
import { uid, pad } from '../lib/util.js';

const CALC_HIST_KEY = () => lsKey('toolkit.calc.history');
const CALC_MEM_KEY = () => lsKey('toolkit.calc.mem');
const ALARMS_KEY = () => lsKey('toolkit.alarms');
const TIMERS_KEY = () => lsKey('toolkit.timers');
const SW_KEY = () => lsKey('toolkit.stopwatch');
const POMO_KEY = () => lsKey('toolkit.pomo');

function lsRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function lsWrite(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    /* sem armazenamento */
  }
  return val;
}

/* ---------- Calculadora Científica (Parser Shunting-Yard, sem eval) ---------- */
function factorial(n) {
  if (!Number.isFinite(n) || n < 0 || Math.floor(n) !== n) return NaN;
  if (n > 170) return Infinity;
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

const FUNC_NAMES = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'ln', 'log', 'sqrt', 'cbrt', 'abs', 'exp']);

function tokenizeExpr(raw) {
  let s = String(raw ?? '')
    .trim()
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')
    .replace(/√/g, 'sqrt')
    .replace(/,/g, '.')
    .toLowerCase();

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

  // Multiplicação implícita: 2pi, 3(4+5), (2)(3), 2sin(30), pi(2)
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
    if (tok.type === 'num' || tok.type === 'const') {
      output.push(tok);
    } else if (tok.type === 'fn') {
      ops.push(tok);
    } else if (tok.type === 'post') {
      output.push(tok);
    } else if (tok.type === 'lp') {
      ops.push(tok);
    } else if (tok.type === 'rp') {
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
    else if (tok.type === 'const') {
      if (tok.val === 'pi') stack.push(Math.PI);
      else if (tok.val === 'e') stack.push(Math.E);
      else stack.push(Number(ans) || 0);
    } else if (tok.type === 'post') {
      if (!stack.length) return { ok: false, error: 'Sintaxe inválida' };
      stack.push(factorial(stack.pop()));
    } else if (tok.type === 'fn') {
      if (!stack.length) return { ok: false, error: 'Argumento ausente' };
      const x = stack.pop();
      let r = NaN;
      if (tok.val === 'sin') r = Math.sin(toRad(x));
      else if (tok.val === 'cos') r = Math.cos(toRad(x));
      else if (tok.val === 'tan') r = Math.tan(toRad(x));
      else if (tok.val === 'asin') r = fromRad(Math.asin(x));
      else if (tok.val === 'acos') r = fromRad(Math.acos(x));
      else if (tok.val === 'atan') r = fromRad(Math.atan(x));
      else if (tok.val === 'ln') r = Math.log(x);
      else if (tok.val === 'log') r = Math.log10(x);
      else if (tok.val === 'sqrt') r = Math.sqrt(x);
      else if (tok.val === 'cbrt') r = Math.cbrt(x);
      else if (tok.val === 'abs') r = Math.abs(x);
      else if (tok.val === 'exp') r = Math.exp(x);
      stack.push(r);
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
  const cleaned = Math.abs(stack[0]) < 1e-12 ? 0 : Number(stack[0].toPrecision(12));
  return { ok: true, value: cleaned };
}

export function loadCalcHistory() {
  return lsRead(CALC_HIST_KEY(), []);
}
export function pushCalcHistory(expr, result) {
  const hist = loadCalcHistory();
  const next = [{ expr, result, at: Date.now() }, ...hist].slice(0, 50);
  return lsWrite(CALC_HIST_KEY(), next);
}
export function clearCalcHistory() {
  return lsWrite(CALC_HIST_KEY(), []);
}
export function getCalcMemory() {
  return Number(lsRead(CALC_MEM_KEY(), 0)) || 0;
}
export function setCalcMemory(v) {
  return lsWrite(CALC_MEM_KEY(), Number(v) || 0);
}

/* ---------- Alarmes independentes ---------- */
export function loadAlarms() {
  return lsRead(ALARMS_KEY(), []);
}
export function saveAlarms(list) {
  lsWrite(ALARMS_KEY(), list);
  if (isNative()) {
    call('LidaAlarm', 'syncAlarms', { alarms: list }).catch(() => {});
  }
  return list;
}

export function createAlarm({ hour = 7, minute = 0, label = 'Alarme', days = [], snoozeMin = 5, vibrate = true, enabled = true } = {}) {
  return {
    id: `alm_${uid(8)}`,
    hour: Math.max(0, Math.min(23, Number(hour) || 0)),
    minute: Math.max(0, Math.min(59, Number(minute) || 0)),
    label: String(label || 'Alarme').trim(),
    days: Array.isArray(days) ? [...new Set(days.map(Number).filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b) : [],
    snoozeMin: Math.max(1, Number(snoozeMin) || 5),
    vibrate: vibrate !== false,
    enabled: enabled !== false,
  };
}

// Próximo disparo em ms (UTC epoch) a partir de `nowMs`.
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

export function fmtAlarmTime(alarm) {
  return `${pad(alarm.hour)}:${pad(alarm.minute)}`;
}

/* ---------- Timers múltiplos ---------- */
export function loadTimers() {
  return lsRead(TIMERS_KEY(), []);
}
export function saveTimers(list) {
  return lsWrite(TIMERS_KEY(), list);
}
export function createTimer({ label = 'Timer', durationSec = 300 } = {}) {
  const dur = Math.max(1, Math.round(Number(durationSec) || 60));
  return {
    id: `tmr_${uid(6)}`,
    label: String(label || 'Timer').trim(),
    durationMs: dur * 1000,
    leftMs: dur * 1000,
    endsAt: null,
    running: false,
  };
}
export function startTimer(timer, nowMs = Date.now()) {
  const left = timer.leftMs > 0 ? timer.leftMs : timer.durationMs;
  return { ...timer, running: true, leftMs: left, endsAt: nowMs + left };
}
export function pauseTimer(timer, nowMs = Date.now()) {
  const left = timer.running && timer.endsAt ? Math.max(0, timer.endsAt - nowMs) : timer.leftMs;
  return { ...timer, running: false, leftMs: left, endsAt: null };
}
export function resetTimer(timer) {
  return { ...timer, running: false, leftMs: timer.durationMs, endsAt: null };
}
export function timerRemainingMs(timer, nowMs = Date.now()) {
  if (timer.running && timer.endsAt) return Math.max(0, timer.endsAt - nowMs);
  return Math.max(0, timer.leftMs ?? timer.durationMs);
}

/* ---------- Cronômetro com voltas ---------- */
export function defaultStopwatch() {
  return { running: false, startedAt: null, elapsedMs: 0, laps: [] };
}
export function loadStopwatch() {
  return { ...defaultStopwatch(), ...lsRead(SW_KEY(), {}) };
}
export function saveStopwatch(sw) {
  return lsWrite(SW_KEY(), sw);
}
export function stopwatchTotalMs(sw, nowMs = Date.now()) {
  return (sw.elapsedMs || 0) + (sw.running && sw.startedAt != null ? Math.max(0, nowMs - sw.startedAt) : 0);
}
export function toggleStopwatch(sw, nowMs = Date.now()) {
  if (sw.running) return { ...sw, running: false, elapsedMs: stopwatchTotalMs(sw, nowMs), startedAt: null };
  return { ...sw, running: true, startedAt: nowMs };
}
export function lapStopwatch(sw, nowMs = Date.now()) {
  const total = stopwatchTotalMs(sw, nowMs);
  const prevTotal = sw.laps.length ? sw.laps[0].totalMs : 0;
  const lap = { num: sw.laps.length + 1, totalMs: total, deltaMs: total - prevTotal };
  return { ...sw, laps: [lap, ...sw.laps] };
}

/* ---------- Pomodoro independente ---------- */
export function defaultPomo() {
  return {
    phase: 'work', // 'work' | 'short' | 'long'
    workMin: 25,
    shortMin: 5,
    longMin: 15,
    roundsBeforeLong: 4,
    completedRounds: 0,
    running: false,
    endsAt: null,
    leftMs: 25 * 60000,
  };
}
export function loadPomo() {
  return { ...defaultPomo(), ...lsRead(POMO_KEY(), {}) };
}
export function savePomo(p) {
  return lsWrite(POMO_KEY(), p);
}
export function pomoDurationMs(p, phase = p.phase) {
  if (phase === 'short') return Math.max(1, p.shortMin || 5) * 60000;
  if (phase === 'long') return Math.max(1, p.longMin || 15) * 60000;
  return Math.max(1, p.workMin || 25) * 60000;
}
export function nextPomoPhase(p) {
  if (p.phase === 'work') {
    const done = (p.completedRounds || 0) + 1;
    const isLong = done % Math.max(1, p.roundsBeforeLong || 4) === 0;
    const next = isLong ? 'long' : 'short';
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
  if (!showMs) return base;
  const cs = Math.floor((clamped % 1000) / 10);
  return `${base}.${pad(cs)}`;
}
