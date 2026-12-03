// Integração opcional com o Calendário da Microsoft (Microsoft Graph API — somente leitura).
//
// Usa o access_token retornado no login Microsoft (ou renovado pelo app desktop via refresh_token)
// para buscar eventos dos próximos 14 dias em https://graph.microsoft.com/v1.0/me/calendarView.
// Cache leve em localStorage (isolado por edição) para mostrar a agenda instantaneamente ao abrir.
import { isEssential, lsKey } from '../edition.js';
import { isDesktop, microsoftRefreshToken } from '../desktop.js';
import { addDays, fmtTime } from '../lib/util.js';
import { today } from '../lib/clock.js';

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0/me/calendarView';
const REFRESH_MS = 10 * 60 * 1000;

const keyPrefs = () => lsKey('ms.cal.prefs');
const keyCache = () => lsKey('ms.cal.cache');
const keySessionTok = () => lsKey('ms.graph.token');

let memToken = null;
let memExpiry = 0;
let lastFetch = 0;
let inflight = null;
const subs = new Set();
const emit = () => subs.forEach((f) => f());

export const onCalendar = (fn) => (subs.add(fn), () => subs.delete(fn));

export function calendarPrefs() {
  try {
    return { enabled: true, ...JSON.parse(localStorage.getItem(keyPrefs()) || '{}') };
  } catch {
    return { enabled: true };
  }
}

export function setCalendarPrefs(patch) {
  const next = { ...calendarPrefs(), ...patch };
  try {
    localStorage.setItem(keyPrefs(), JSON.stringify(next));
  } catch {
    /* sem armazenamento */
  }
  emit();
  return next;
}

export function setMicrosoftToken(accessToken, expiresInSec = 3500) {
  if (!accessToken) return;
  memToken = accessToken;
  memExpiry = Date.now() + Math.max(60, Number(expiresInSec) - 120) * 1000;
  try {
    sessionStorage.setItem(keySessionTok(), JSON.stringify({ token: memToken, exp: memExpiry }));
  } catch {
    /* sem armazenamento */
  }
}

export function clearMicrosoftCalendar() {
  memToken = null;
  memExpiry = 0;
  lastFetch = 0;
  try {
    sessionStorage.removeItem(keySessionTok());
    localStorage.removeItem(keyCache());
  } catch {
    /* sem armazenamento */
  }
  emit();
}

async function getToken() {
  if (memToken && Date.now() < memExpiry) return memToken;
  try {
    const saved = JSON.parse(sessionStorage.getItem(keySessionTok()) || 'null');
    if (saved?.token && saved.exp > Date.now()) {
      memToken = saved.token;
      memExpiry = saved.exp;
      return memToken;
    }
  } catch {
    /* ignora */
  }
  if (isDesktop()) {
    try {
      const r = await microsoftRefreshToken();
      if (r?.accessToken) {
        setMicrosoftToken(r.accessToken, r.expiresIn || 3500);
        return memToken;
      }
    } catch {
      /* sem refresh token salvo */
    }
  }
  return null;
}

export const hasCalendarToken = () => {
  if (memToken && Date.now() < memExpiry) return true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(keySessionTok()) || 'null');
    return !!(saved?.token && saved.exp > Date.now());
  } catch {
    return false;
  }
};

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(keyCache()) || '{"events":[],"at":0,"error":""}');
  } catch {
    return { events: [], at: 0, error: '' };
  }
}

function writeCache(data) {
  try {
    localStorage.setItem(keyCache(), JSON.stringify(data));
  } catch {
    /* sem armazenamento */
  }
}

export function calendarState() {
  return readCache();
}

// Normaliza um evento do Microsoft Graph para formato simples:
// { id, title, date, startTime, endTime, allDay, location, link, onlineUrl }
function normalizeEvent(ev) {
  const startRaw = ev?.start?.dateTime || '';
  const endRaw = ev?.end?.dateTime || '';
  const date = startRaw.slice(0, 10);
  const startTime = ev.isAllDay ? '' : startRaw.slice(11, 16);
  const endTime = ev.isAllDay ? '' : endRaw.slice(11, 16);
  return {
    id: ev.id || `${date}-${ev.subject || ''}`,
    title: ev.subject || '(Sem título)',
    date,
    startTime,
    endTime,
    allDay: !!ev.isAllDay,
    location: ev.location?.displayName || '',
    link: ev.webLink || '',
    onlineUrl: ev.onlineMeeting?.joinUrl || '',
  };
}

export async function syncMicrosoftCalendar({ force = false } = {}) {
  if (!isEssential() || !calendarPrefs().enabled) return readCache();
  if (!force && lastFetch && Date.now() - lastFetch < REFRESH_MS) return readCache();
  if (inflight) return inflight;
  inflight = (async () => {
    const token = await getToken();
    if (!token) {
      const prev = readCache();
      return { ...prev, needsAuth: true };
    }
    const startDay = today();
    const endDay = addDays(startDay, 14);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const qs = new URLSearchParams({
      startDateTime: `${startDay}T00:00:00`,
      endDateTime: `${endDay}T23:59:59`,
      $orderby: 'start/dateTime',
      $top: '60',
      $select: 'id,subject,start,end,isAllDay,location,webLink,onlineMeeting',
    });
    try {
      const res = await fetch(`${GRAPH_BASE}?${qs.toString()}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Prefer: `outlook.timezone="${tz}"`,
        },
      });
      if (res.status === 401 || res.status === 403) {
        memToken = null;
        memExpiry = 0;
        const out = { events: readCache().events || [], at: readCache().at || 0, error: 'Sessão do calendário expirou. Reconecte em Ajustes.', needsAuth: true };
        writeCache(out);
        emit();
        return out;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const events = (json.value || []).map(normalizeEvent).filter((e) => e.date);
      lastFetch = Date.now();
      const out = { events, at: lastFetch, error: '', needsAuth: false };
      writeCache(out);
      emit();
      return out;
    } catch (e) {
      const prev = readCache();
      const out = { ...prev, error: navigator.onLine ? `Erro ao ler calendário: ${e?.message || e}` : '' };
      writeCache(out);
      emit();
      return out;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function eventsOn(day) {
  if (!isEssential() || !calendarPrefs().enabled) return [];
  return (readCache().events || []).filter((e) => e.date === day);
}

export function fmtEventRange(ev) {
  if (ev.allDay) return 'Dia todo';
  if (ev.startTime && ev.endTime) return `${fmtTime(ev.startTime)} – ${fmtTime(ev.endTime)}`;
  return ev.startTime ? fmtTime(ev.startTime) : '';
}
