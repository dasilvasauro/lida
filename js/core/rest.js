// Configuração e segurança independente da Tela de Descanso (NÃO usa a senha do cofre!).
// Suporta:
//   - PIN de 4 a 8 dígitos (teclado próprio na tela)
//   - Sequência de quadrados 3x3
//   - Senha longa digitada
//   - Modo Cafeína (manter tela ligada) e Always-On escurecido após alguns segundos
const KEY = 'lida.rest.prefs.v1';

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
    lockOnScreenWake: false, // opcional: ao religar a tela, abre a Tela de Descanso bloqueada
    blurPhoto: false, // por padrão a foto da Tela de Descanso aparece nítida, sem desfoque
    doubleTapRest: true, // dois toques em área vazia da tela inicial abrem o Descanso
  };
}

export function loadRestPrefs() {
  try {
    return { ...defaultRestPrefs(), ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return defaultRestPrefs();
  }
}

export function saveRestPrefs(patch) {
  const next = { ...loadRestPrefs(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignora */ }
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
