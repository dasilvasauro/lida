// Clima gratuito via Open-Meteo (sem chave de API) com cache local (TTL 30 min).
import { lsKey } from '../edition.js';

const PREFS_KEY = () => lsKey('weather.prefs');
const CACHE_KEY = () => lsKey('weather.cache');
const TTL_MS = 30 * 60 * 1000;

export function weatherMeta(code, isDay = true) {
  const c = Number(code);
  if (c === 0) return { label: isDay ? 'Céu limpo' : 'Noite limpa', icon: isDay ? 'sun' : 'moon' };
  if (c === 1) return { label: isDay ? 'Predom. sol' : 'Poucas nuvens', icon: isDay ? 'cloudSun' : 'moon' };
  if (c === 2) return { label: 'Parcial. nublado', icon: 'cloudSun' };
  if (c === 3) return { label: 'Nublado', icon: 'cloud' };
  if (c === 45 || c === 48) return { label: 'Neblina', icon: 'cloud' };
  if ((c >= 51 && c <= 57) || (c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return { label: 'Chuva', icon: 'rain' };
  if (c >= 71 && c <= 77 || c === 85 || c === 86) return { label: 'Neve', icon: 'snow' };
  if (c >= 95) return { label: 'Tempestade', icon: 'bolt' };
  return { label: 'Tempo estável', icon: isDay ? 'cloudSun' : 'moon' };
}

export function getWeatherPrefs() {
  try {
    return { mode: 'auto', city: '', lat: null, lon: null, ...JSON.parse(localStorage.getItem(PREFS_KEY()) || '{}') };
  } catch {
    return { mode: 'auto', city: '', lat: null, lon: null };
  }
}

export function setWeatherPrefs(patch) {
  const next = { ...getWeatherPrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY(), JSON.stringify(next));
  } catch {
    /* sem armazenamento */
  }
  return next;
}

export function getCachedWeather() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY()) || 'null');
    return c && typeof c.temp === 'number' ? c : null;
  } catch {
    return null;
  }
}

function saveCache(data) {
  try {
    localStorage.setItem(CACHE_KEY(), JSON.stringify(data));
  } catch {
    /* sem armazenamento */
  }
}

export async function searchCity(name) {
  const q = String(name || '').trim();
  if (q.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=pt&format=json`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results || []).map((r) => ({
    name: r.name,
    admin: r.admin1 || '',
    country: r.country_code || '',
    lat: r.latitude,
    lon: r.longitude,
  }));
}

async function resolveCoords() {
  const p = getWeatherPrefs();
  if (p.mode === 'city' && p.lat != null && p.lon != null) {
    return { lat: p.lat, lon: p.lon, city: p.city || 'Sua cidade' };
  }
  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
    }).catch(() => null);
    if (pos?.coords) {
      return { lat: pos.coords.latitude, lon: pos.coords.longitude, city: p.city || 'Local atual' };
    }
  }
  if (p.lat != null && p.lon != null) return { lat: p.lat, lon: p.lon, city: p.city || 'Sua cidade' };
  return null;
}

export async function fetchWeather({ force = false } = {}) {
  const cached = getCachedWeather();
  if (!force && cached && Date.now() - (cached.at || 0) < TTL_MS) return cached;
  const coords = await resolveCoords();
  if (!coords) return cached || null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat.toFixed(4)}&longitude=${coords.lon.toFixed(4)}&current=temperature_2m,apparent_temperature,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
    const res = await fetch(url);
    if (!res.ok) return cached || null;
    const j = await res.json();
    const cur = j.current || {};
    const daily = j.daily || {};
    const meta = weatherMeta(cur.weather_code, cur.is_day !== 0);
    const out = {
      temp: Math.round(cur.temperature_2m ?? 0),
      feelsLike: Math.round(cur.apparent_temperature ?? cur.temperature_2m ?? 0),
      high: daily.temperature_2m_max?.[0] != null ? Math.round(daily.temperature_2m_max[0]) : null,
      low: daily.temperature_2m_min?.[0] != null ? Math.round(daily.temperature_2m_min[0]) : null,
      code: cur.weather_code ?? 0,
      isDay: cur.is_day !== 0,
      label: meta.label,
      icon: meta.icon,
      city: coords.city,
      at: Date.now(),
    };
    saveCache(out);
    return out;
  } catch {
    return cached || null;
  }
}
