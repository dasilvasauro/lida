// Configuração e segurança independente da Tela de Descanso (NÃO usa a senha do cofre!).
// Suporta:
//   - PIN de 4 a 8 dígitos (teclado próprio na tela)
//   - Sequência de quadrados 3x3
//   - Senha longa digitada
//   - Biometria (digital) opcional
//   - 6 estilos de relógio (Digital, Analógico, Retrô, Escrito, Lidinho, Pop divertido)
//   - Modo Cafeína (manter tela ligada), Always-On escurecido e fullscreen automático
import { call, isNative } from '../native.js';

const KEY = 'lida.rest.prefs.v1';

export const REST_CLOCK_STYLES = [
  ['digital', 'Digital'],
  ['analog', 'Analógico'],
  ['retro', 'Retrô'],
  ['written', 'Escrito'],
  ['lidinho', 'Lidinho'],
  ['pop', 'Pop divertido'],
  ['standby_float', 'StandBy · Float'],
  ['standby_flip', 'StandBy · Flip'],
  ['standby_solar', 'StandBy · Solar'],
  ['standby_duo', 'StandBy · Duo'],
];

export function defaultRestPrefs() {
  return {
    caffeine: true, // mantém a tela ligada na Tela de Descanso
    dimAfterSec: 15, // após X s entra em Always-On escurecido
    lockAfterSec: 30, // 0 = sem bloqueio; >0 = exige segurança após X s
    lockType: 'pin', // 'none' | 'pin' | 'pattern' | 'password'
    secretHash: '',
    salt: '',
    autoEnterMin: 0, // 0 = só manual; >0 = entra após inatividade no launcher
    biometric: true, // desbloqueio opcional com digital (quando disponível no aparelho)
    lockOnScreenWake: false, // legado (migrado para powerRestEnabled)
    powerRestEnabled: false, // ativar Tela de Descanso normal já bloqueada pelo botão Power
    blurPhoto: false, // por padrão a foto da Tela de Descanso aparece nítida, sem desfoque
    doubleTapRest: true, // dois toques em área vazia da tela inicial abrem o Descanso
    clockStyle: 'digital', // estilo do relógio
    aodBrightnessMode: 'sensor', // 'sensor' | 'system' | 'manual'
    aodBrightnessPct: 15, // usado quando aodBrightnessMode === 'manual'
  };
}

const HOUR_WORDS_PT = [
  'meia-noite', 'uma', 'duas', 'três', 'quatro', 'cinco',
  'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'meio-dia',
];
const NUM_0_19_PT = [
  'zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove',
  'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove',
];
const TENS_PT = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta'];

function minWordPt(m) {
  const n = Math.max(0, Math.min(59, Math.floor(Number(m) || 0)));
  if (n < 20) return NUM_0_19_PT[n];
  const t = Math.floor(n / 10);
  const u = n % 10;
  return u === 0 ? TENS_PT[t] : `${TENS_PT[t]} e ${NUM_0_19_PT[u]}`;
}

function nextHourPhrasePt(h24) {
  const nh = (h24 + 1) % 24;
  if (nh === 0) return 'a meia-noite';
  if (nh === 12) return 'o meio-dia';
  const h12 = nh % 12;
  if (h12 === 1) return 'a uma';
  return `as ${HOUR_WORDS_PT[h12]}`;
}

export function timeInWordsPt(hours, minutes) {
  const h = ((Math.floor(Number(hours) || 0) % 24) + 24) % 24;
  const m = ((Math.floor(Number(minutes) || 0) % 60) + 60) % 60;
  const isSpecial = h === 0 || h === 12;
  const hWord = h === 0 ? 'meia-noite' : h === 12 ? 'meio-dia' : HOUR_WORDS_PT[h % 12];
  const period = isSpecial ? '' : h < 6 ? 'da madrugada' : h < 12 ? 'da manhã' : h < 18 ? 'da tarde' : 'da noite';

  if (m === 0) return { main: `${hWord} em ponto`, period };
  if (m === 15) return { main: `${hWord} e quinze`, period };
  if (m === 30) return { main: `${hWord} e meia`, period };
  if (m === 45 || m === 50 || m === 55) {
    const nh = (h + 1) % 24;
    const nPeriod = nh === 0 || nh === 12 ? '' : nh < 6 ? 'da madrugada' : nh < 12 ? 'da manhã' : nh < 18 ? 'da tarde' : 'da noite';
    const rem = m === 45 ? 'quinze' : m === 50 ? 'dez' : 'cinco';
    return { main: `${rem} para ${nextHourPhrasePt(h)}`, period: nPeriod };
  }
  return { main: `${hWord} e ${minWordPt(m)}`, period };
}

export function loadRestPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const merged = { ...defaultRestPrefs(), ...raw };
    if (raw.powerRestEnabled === undefined && (raw.powerRestMode === 'immediate' || raw.powerRestMode === 'wake' || raw.lockOnScreenWake === true)) {
      merged.powerRestEnabled = true;
    }
    return merged;
  } catch {
    return defaultRestPrefs();
  }
}

export function syncRestNativeConfig(prefs = loadRestPrefs()) {
  if (!isNative()) return Promise.resolve();
  return call('LidaRest', 'syncRestConfig', { powerRestEnabled: !!prefs.powerRestEnabled }).catch(() => {});
}

export function saveRestPrefs(patch) {
  const next = { ...loadRestPrefs(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignora */ }
  syncRestNativeConfig(next);
  return next;
}

export async function hashRestSecret(secret, salt = '') {
  const s = salt || Math.random().toString(36).slice(2) + Date.now().toString(36);
  const raw = `${s}:${String(secret ?? '')}`;
  const data = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { hash: hex, salt: s };
}

export async function setRestLock(lockType, rawSecret) {
  if (lockType === 'none' || !rawSecret) {
    return saveRestPrefs({ lockType: 'none', secretHash: '', salt: '' });
  }
  const normalized = validateRestSecret(lockType, rawSecret);
  if (!normalized.ok) return { error: normalized.error };
  const { hash, salt } = await hashRestSecret(normalized.value);
  return saveRestPrefs({ lockType, secretHash: hash, salt });
}

export function validateRestSecret(lockType, rawSecret) {
  const val = String(rawSecret ?? '');
  if (lockType === 'pin') {
    if (!/^\d{4,8}$/.test(val)) return { ok: false, error: 'O PIN precisa ter de 4 a 8 números.' };
    return { ok: true, value: val };
  }
  if (lockType === 'pattern') {
    const seq = val.split('-').map(Number).filter((n) => n >= 0 && n <= 8);
    if (seq.length < 3 || new Set(seq).size !== seq.length) return { ok: false, error: 'Escolha pelo menos 3 quadrados diferentes.' };
    return { ok: true, value: seq.join('-') };
  }
  if (lockType === 'password') {
    if (val.trim().length < 4) return { ok: false, error: 'A senha precisa ter ao menos 4 caracteres.' };
    return { ok: true, value: val.trim() };
  }
  return { ok: false, error: 'Tipo de bloqueio inválido.' };
}

export async function verifyRestSecret(prefs, candidate) {
  if (!prefs || prefs.lockType === 'none' || !prefs.secretHash) return true;
  const val = prefs.lockType === 'password' ? String(candidate ?? '').trim() : String(candidate ?? '');
  const { hash } = await hashRestSecret(val, prefs.salt);
  return hash === prefs.secretHash;
}

export const hasRestLockConfigured = (prefs = loadRestPrefs()) => prefs.lockType !== 'none' && !!prefs.secretHash;
