// Tela de Descanso completa do Lida Launcher:
// - Fullscreen imersivo automático (oculta barra de status e barra de navegação no Android)
// - 6 estilos de relógio (Digital, Analógico com ponteiro de segundos, Retrô VT323, Escrito, Lidinho, Pop)
// - Painel ao vivo: tarefas com tempo, Pomodoros, Timers, Cronômetro, próximas tarefas agendadas e próximos alarmes
// - "Slide to unlock" clássico inspirado no primeiro iPhone (sem sair com um simples toque)
// - Foto nítida por padrão (opcionalmente embaçada), Cafeína, Always-On anti burn-in e biometria/PIN/3x3/senha
import { loadRestPrefs, saveRestPrefs, verifyRestSecret, hasRestLockConfigured, REST_CLOCK_STYLES, timeInWordsPt } from '../core/rest.js';
import { P } from '../state.js';
import { focusedTask } from '../core/focus.js';
import { taskTimer, pomoState, fmt } from './focus.js';
import { loadPomo, loadTimers, timerRemainingMs, loadStopwatch, stopwatchTotalMs } from '../core/toolkit.js';
import { upcoming } from '../core/alarms.js';
import { streakInfo, streakMood } from '../core/streak.js';
import { moodSrc } from './streak.js';
import { today, now, nowMs } from '../lib/clock.js';
import { esc, fmtDayLong, fmtTime, pad, addDays, weekday, WD_SHORT, isoOfMs } from '../lib/util.js';
import { icon } from '../ui/ui.js';
import { call, isNative } from '../native.js';
import { haptic } from '../ui/haptics.js';

let activeEl = null;
let dimTimer = null;
let lockTimer = null;
let driftTimer = null;
let clockTimer = null;
let batteryTimer = null;
let locked = false;
let dimmed = false;
let customWpUrl = '';
let blurredWpUrl = '';
let lastBattery = { level: -1, charging: false };

let revealFallbackT = 0;

// Zoom de entrada dos elementos da Tela de Descanso (sincronizado com a cortina preta nativa)
function playRestReveal(el = activeEl) {
  if (!el || !el.classList.contains('pre-reveal')) return;
  clearTimeout(revealFallbackT);
  el.classList.remove('pre-reveal');
  el.classList.add('power-reveal');
  setTimeout(() => el.classList.remove('power-reveal'), 720);
}
if (typeof window !== 'undefined') window.addEventListener?.('lida:rest-reveal', () => playRestReveal());

export function setRestWallpaperUrl(url, blurred = '') {
  customWpUrl = url || '';
  blurredWpUrl = blurred || '';
}

export function isRestOpen() {
  return !!activeEl;
}

function currentStatusBarColor() {
  try {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    return /^#[0-9a-f]{3,8}$/i.test(bg) ? bg : '#000000';
  } catch {
    return '#000000';
  }
}

function setNativeWindow(opts) {
  if (!isNative()) return Promise.resolve();
  return call('LidaRest', 'setKeepAwake', { statusBarColor: currentStatusBarColor(), ...opts }).catch(() => {});
}

export function closeRestScreen() {
  if (!activeEl) return;
  clearTimeout(dimTimer);
  clearTimeout(lockTimer);
  clearInterval(driftTimer);
  clearInterval(clockTimer);
  clearInterval(batteryTimer);
  batteryTimer = null;
  clearTimeout(revealFallbackT);
  const nativeRestore = setNativeWindow({ awake: false, dimScreen: false, fullscreen: false });
  const el = activeEl;
  el._cleanupPower?.();
  el._cleanupWake?.();
  el._cleanupProx?.();
  activeEl = null;
  locked = false;
  dimmed = false;
  el.classList.remove('open');
  el.classList.add('closing');
  window.dispatchEvent(new CustomEvent('lida:rest-exit-zoom'));
  setTimeout(() => el.remove(), 240);
  window.dispatchEvent(new CustomEvent('lida:rest-changed'));
  nativeRestore.finally(() => window.dispatchEvent(new CustomEvent('lida:rest-changed')));
}

function enterAodVisual(wrap, rp) {
  if (!wrap || activeEl !== wrap) return;
  dimmed = true;
  wrap.classList.add('is-aod');
  setNativeWindow({
    awake: !!rp.caffeine,
    dimScreen: true,
    brightnessMode: rp.aodBrightnessMode || 'sensor',
    brightness: Math.max(0.01, Math.min(1, (Number(rp.aodBrightnessPct) || 15) / 100)),
    fullscreen: true,
  });
  clearInterval(driftTimer);
  driftTimer = setInterval(() => {
    const st = wrap.querySelector('[data-rest-stage]');
    if (st && dimmed) {
      const dx = Math.round((Math.random() - 0.5) * 18);
      const dy = Math.round((Math.random() - 0.5) * 24);
      st.style.transform = `translate(${dx}px, ${dy}px)`;
    }
  }, 45000);
}

export function openRestScreen({ startLocked = false, forceLock = false, instant = false } = {}) {
  const signalReady = (el) => {
    if (!instant) return;
    if (!isNative()) {
      requestAnimationFrame(() => { el?.classList.remove('instant'); playRestReveal(el); });
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el?.classList.remove('instant');
      call('LidaRest', 'notifyRestReady').catch(() => {});
      // Segurança: se o evento nativo não chegar, anima mesmo assim
      clearTimeout(revealFallbackT);
      revealFallbackT = setTimeout(() => playRestReveal(el), 900);
    }));
  };

  if (activeEl) {
    const rp = loadRestPrefs();
    dimmed = false;
    clearInterval(driftTimer);
    activeEl.classList.remove('is-aod');
    const st = activeEl.querySelector('[data-rest-stage]');
    if (st) st.style.transform = '';
    setNativeWindow({ awake: !!rp.caffeine, dimScreen: false, fullscreen: true });
    if (forceLock || (startLocked && hasRestLockConfigured(rp))) {
      locked = true;
      clearTimeout(lockTimer);
      activeEl.classList.add('is-locked');
      const lb = activeEl.querySelector('[data-lock-badge]');
      if (lb) lb.hidden = false;
      closeUnlockUi(activeEl);
      updateSlideLabel(activeEl);
    }
    if (instant) activeEl.classList.add('open', 'instant', 'pre-reveal');
    signalReady(activeEl);
    return;
  }

  const rp = loadRestPrefs();
  const canLock = hasRestLockConfigured(rp);
  locked = !!(forceLock || (startLocked && canLock));
  dimmed = false;

  const bgUrl = rp.blurPhoto && blurredWpUrl ? blurredWpUrl : customWpUrl;
  const wrap = document.createElement('div');
  wrap.className = instant ? 'ln-rest-wrap open instant pre-reveal' : 'ln-rest-wrap';
  wrap.innerHTML = `
    <div class="ln-rest-bg"${bgUrl ? ` style="background-image:url('${esc(bgUrl)}')"` : ''}></div>
    <div class="ln-rest-scrim"></div>
    <button type="button" class="ln-rest-style-btn" data-rstyle aria-label="Estilo do relógio" title="Trocar estilo do relógio">
      ${icon('palette', 'sm')}<span data-rstyle-lbl></span>
    </button>
    <div class="ln-rest-stage" data-rest-stage>
      <div class="ln-rest-lock-badge" data-lock-badge hidden>
        <span class="ln-lock-anim">${icon('lock')}</span>
      </div>
      <div class="ln-rest-clock-host" data-rclock-host></div>
      <div class="ln-rest-date" data-rdate></div>
      <div class="ln-rest-battery" data-rbattery hidden></div>
      <div class="ln-rest-cards" data-rcards></div>
      <div class="ln-rest-unlock-slot" data-runlock></div>
    </div>
    <div class="ln-slide-wrap" data-slide-wrap>
      <div class="ln-slide-track" data-slide-track>
        <span class="ln-slide-label" data-slide-lbl>deslize para sair</span>
        <button type="button" class="ln-slide-thumb" data-slide-thumb aria-label="Deslizar para sair">${icon('right')}</button>
      </div>
    </div>
    <div class="ln-aod-guard" data-aod-guard aria-label="Toque três vezes rapidamente para acordar a tela">
      <div class="ln-aod-dots" data-aod-dots aria-hidden="true">
        <i data-aod-dot="0"></i>
        <i data-aod-dot="1"></i>
        <i data-aod-dot="2"></i>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  activeEl = wrap;
  if (!instant) requestAnimationFrame(() => wrap.classList.add('open'));
  window.dispatchEvent(new CustomEvent('lida:rest-changed'));

  // Entra sempre em fullscreen imersivo (mesmo se Cafeína estiver desligado)
  setNativeWindow({ awake: !!rp.caffeine, dimScreen: false, fullscreen: true });

  // Botão Power: fecha a Tela de Descanso apenas se o modo Power estiver desligado;
  // caso contrário mantém a Tela de Descanso normal aberta e já bloqueada.
  const onPower = () => {
    const cur = loadRestPrefs();
    const keepOnPower = !!cur.powerRestEnabled || cur.lockOnScreenWake;
    if (!keepOnPower) {
      closeRestScreen();
      return;
    }
    dimmed = false;
    locked = true;
    clearTimeout(dimTimer);
    clearTimeout(lockTimer);
    clearInterval(driftTimer);
    wrap.classList.remove('is-aod');
    wrap.classList.add('is-locked');
    closeUnlockUi(wrap);
    const lb = wrap.querySelector('[data-lock-badge]');
    if (lb) lb.hidden = false;
    updateSlideLabel(wrap);
    const st = wrap.querySelector('[data-rest-stage]');
    if (st) st.style.transform = '';
  };
  const paintBattery = (el = wrap) => {
    const bEl = el?.querySelector('[data-rbattery]');
    if (!bEl) return;
    const { level, charging } = lastBattery;
    if (level < 0) { bEl.hidden = true; return; }
    bEl.hidden = false;
    bEl.classList.toggle('is-charging', !!charging);
    bEl.classList.toggle('is-low', !charging && level <= 15);
    bEl.style.setProperty('--bat-pct', `${Math.max(4, Math.min(100, level))}%`);
    bEl.innerHTML = `<span class="ln-bat-icon" aria-hidden="true"><span class="ln-bat-body"><i class="ln-bat-fill"></i>${charging ? '<i class="ln-bat-shimmer"></i>' : ''}</span><span class="ln-bat-cap"></span></span>${charging ? `<span class="ln-bat-bolt">${icon('bolt', 'sm')}</span>` : ''}<b>${level}%</b>`;
  };

  const refreshBattery = async () => {
    if (!activeEl || activeEl !== wrap) return;
    try {
      if (isNative()) {
        const res = await call('LidaRest', 'getBatteryStatus');
        if (typeof res?.level === 'number' && res.level >= 0) {
          lastBattery = { level: Math.round(res.level), charging: !!res.charging };
        }
      } else if (typeof navigator !== 'undefined' && navigator.getBattery) {
        const b = await navigator.getBattery();
        lastBattery = { level: Math.round((b.level ?? 0) * 100), charging: !!b.charging };
      }
    } catch { /* ignora */ }
    if (activeEl === wrap) paintBattery(wrap);
  };

  const onWake = () => {
    const cur = loadRestPrefs();
    if (activeEl === wrap) {
      dimmed = false;
      clearInterval(driftTimer);
      resetAodTaps();
      wrap.classList.remove('is-aod');
      const st = wrap.querySelector('[data-rest-stage]');
      if (st) st.style.transform = '';
      setNativeWindow({ awake: !!cur.caffeine, dimScreen: false, fullscreen: true });
      refreshBattery();
      scheduleDim();
    }
  };
  window.addEventListener('lida:system-screen-off', onPower);
  window.addEventListener('lida:system-screen-on', onWake);
  wrap._cleanupPower = () => window.removeEventListener('lida:system-screen-off', onPower);
  wrap._cleanupWake = () => window.removeEventListener('lida:system-screen-on', onWake);

  let pocketCovered = false;
  const onProximity = (e) => {
    pocketCovered = !!e?.detail?.covered;
    wrap.classList.toggle('is-pocket', pocketCovered);
    if (pocketCovered) resetAodTaps();
  };
  window.addEventListener('lida:aod-proximity', onProximity);
  wrap._cleanupProx = () => window.removeEventListener('lida:aod-proximity', onProximity);

  let mountedStyle = '';
  const paintStyleLabel = (styleId) => {
    const found = REST_CLOCK_STYLES.find(([k]) => k === styleId);
    const lbl = wrap.querySelector('[data-rstyle-lbl]');
    if (lbl) lbl.textContent = found ? found[1] : 'Digital';
  };

  const paintInfo = () => {
    if (!activeEl) return;
    const curPrefs = loadRestPrefs();
    const styleId = REST_CLOCK_STYLES.some(([k]) => k === curPrefs.clockStyle) ? curPrefs.clockStyle : 'digital';
    const d = now();
    const S = P();
    const host = wrap.querySelector('[data-rclock-host]');
    if (host) {
      if (mountedStyle !== styleId) {
        mountedStyle = styleId;
        host.innerHTML = buildClockMarkup(styleId, S);
        paintStyleLabel(styleId);
      }
      updateClockValues(host, styleId, d);
    }
    const rd = wrap.querySelector('[data-rdate]');
    if (rd) rd.textContent = fmtDayLong(today());
    const cardsEl = wrap.querySelector('[data-rcards]');
    if (cardsEl && !wrap.classList.contains('show-unlock')) {
      cardsEl.innerHTML = renderStatusCards(S, today(), d);
    }
  };

  paintInfo();
  paintBattery(wrap);
  refreshBattery();
  updateSlideLabel(wrap);
  clockTimer = setInterval(paintInfo, 1000);
  clearInterval(batteryTimer);
  batteryTimer = setInterval(refreshBattery, 10000);

  wrap.querySelector('[data-rstyle]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = loadRestPrefs().clockStyle || 'digital';
    const idx = REST_CLOCK_STYLES.findIndex(([k]) => k === cur);
    const next = REST_CLOCK_STYLES[(idx + 1) % REST_CLOCK_STYLES.length][0];
    saveRestPrefs({ clockStyle: next });
    haptic('tick');
    paintInfo();
  });

  const scheduleDim = () => {
    clearTimeout(dimTimer);
    if (rp.dimAfterSec > 0) {
      dimTimer = setTimeout(() => enterAodVisual(wrap, loadRestPrefs()), rp.dimAfterSec * 1000);
    }
  };

  scheduleDim();
  if (locked) {
    wrap.classList.add('is-locked');
    const lb = wrap.querySelector('[data-lock-badge]');
    if (lb) lb.hidden = false;
    updateSlideLabel(wrap);
    if (!instant && canLock) {
      setTimeout(() => { if (activeEl === wrap && locked) renderUnlockUi(wrap, rp, { autoBio: true }); }, 140);
    }
  } else if (canLock && rp.lockAfterSec > 0) {
    lockTimer = setTimeout(() => {
      if (!activeEl) return;
      locked = true;
      wrap.classList.add('is-locked');
      const lb = wrap.querySelector('[data-lock-badge]');
      if (lb) lb.hidden = false;
      updateSlideLabel(wrap);
      haptic('tap');
    }, rp.lockAfterSec * 1000);
  }

  // Proteção de bolso no Always-On: toque livre em qualquer área, porém validando ponta de dedo limpa
  // (bloqueio por sensor de proximidade + rejeição de palma/braço nativa + cluster de 3 toques curtos)
  const aodGuard = wrap.querySelector('[data-aod-guard]');
  const aodDots = [...wrap.querySelectorAll('[data-aod-dot]')];
  const activePointers = new Map();
  let aodTapCount = 0;
  let aodLastTap = 0;
  let aodAnchorX = 0;
  let aodAnchorY = 0;
  let aodResetT = 0;

  const paintAodDots = () => {
    aodDots.forEach((dot, i) => dot.classList.toggle('lit', i < aodTapCount));
    const wrapDots = wrap.querySelector('[data-aod-dots]');
    if (wrapDots) wrapDots.classList.toggle('active', aodTapCount > 0);
  };

  function resetAodTaps() {
    clearTimeout(aodResetT);
    aodTapCount = 0;
    aodLastTap = 0;
    aodAnchorX = 0;
    aodAnchorY = 0;
    paintAodDots();
  }

  const wakeFromAod = () => {
    if (dimmed) {
      dimmed = false;
      pocketCovered = false;
      activePointers.clear();
      resetAodTaps();
      wrap.classList.remove('is-aod', 'is-pocket');
      clearInterval(driftTimer);
      const st = wrap.querySelector('[data-rest-stage]');
      if (st) st.style.transform = '';
      setNativeWindow({ awake: !!rp.caffeine, dimScreen: false, fullscreen: true });
      refreshBattery();
      scheduleDim();
      return true;
    }
    return false;
  };

  const isWideContact = (e) => (Number(e.width) > 54) || (Number(e.height) > 54);

  aodGuard?.addEventListener('pointerdown', (e) => {
    if (!dimmed || pocketCovered) return;
    e.preventDefault();
    e.stopPropagation();
    if (activePointers.size > 0 || isWideContact(e)) {
      for (const p of activePointers.values()) p.bad = true;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, downAt: Date.now(), bad: true });
      resetAodTaps();
      return;
    }
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, downAt: Date.now(), bad: false });
  });

  aodGuard?.addEventListener('pointermove', (e) => {
    const p = activePointers.get(e.pointerId);
    if (!p) return;
    if (!dimmed || pocketCovered) { p.bad = true; return; }
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 24 || isWideContact(e)) {
      p.bad = true;
    }
  });

  aodGuard?.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    resetAodTaps();
  });

  aodGuard?.addEventListener('pointerup', (e) => {
    const p = activePointers.get(e.pointerId);
    activePointers.delete(e.pointerId);
    if (!p || !dimmed || pocketCovered) return;
    e.preventDefault();
    e.stopPropagation();
    const holdMs = Date.now() - p.downAt;
    const travel = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (p.bad || activePointers.size > 0 || holdMs > 280 || travel > 24 || isWideContact(e)) {
      resetAodTaps();
      return;
    }
    const t = Date.now();
    const withinTime = aodTapCount > 0 && (t - aodLastTap <= 550);
    const withinRadius = aodTapCount > 0 && (Math.hypot(e.clientX - aodAnchorX, e.clientY - aodAnchorY) <= 85);
    if (!withinTime || !withinRadius) {
      aodTapCount = 1;
      aodAnchorX = e.clientX;
      aodAnchorY = e.clientY;
    } else {
      aodTapCount = Math.min(3, aodTapCount + 1);
    }
    aodLastTap = t;
    paintAodDots();
    clearTimeout(aodResetT);
    if (aodTapCount >= 3) {
      haptic('done');
      setTimeout(() => wakeFromAod(), 110);
    } else {
      haptic('tick');
      aodResetT = setTimeout(resetAodTaps, 650);
    }
  });
  aodGuard?.addEventListener('click', (e) => {
    if (!dimmed) return;
    e.preventDefault();
    e.stopPropagation();
  });

  // Em AOD, nenhum toque fora da proteção de 3 toques acorda ou fecha a tela
  wrap.addEventListener('click', (e) => {
    if (dimmed) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.target.closest('[data-rstyle], [data-slide-wrap], [data-runlock] > *')) return;
    if (wrap.classList.contains('show-unlock')) {
      closeUnlockUi(wrap);
    }
  });

  bindSlideToUnlock(wrap, () => {
    if (dimmed) return;
    const cur = loadRestPrefs();
    if (!locked) {
      closeRestScreen();
    } else if (hasRestLockConfigured(cur)) {
      renderUnlockUi(wrap, cur, { autoBio: true });
    } else {
      unlockSystemOnly(wrap, cur);
    }
  }, () => dimmed);

  signalReady(wrap);
}

async function unlockSystemOnly(wrap, rp) {
  if (!isNative()) {
    haptic('done');
    wrap.classList.add('unlocked');
    setTimeout(closeRestScreen, 180);
    return;
  }
  const bgEl = wrap.querySelector('.ln-rest-bg');
  const prevBg = bgEl?.style.backgroundImage || '';
  wrap.classList.add('is-bio-prompt');
  if (bgEl && blurredWpUrl) bgEl.style.backgroundImage = `url('${blurredWpUrl.replace(/'/g, "\\'")}')`;
  const restore = () => {
    wrap.classList.remove('is-bio-prompt');
    if (bgEl && prevBg !== bgEl.style.backgroundImage) bgEl.style.backgroundImage = prevBg;
  };
  try {
    let ok = true;
    if (rp.biometric !== false) {
      const bio = await call('LidaRest', 'canBiometric').catch(() => ({ available: false }));
      if (bio?.available) {
        const r = await call('LidaRest', 'authenticateBiometric', { title: 'Lida Launcher', cancel: 'Cancelar' });
        ok = !!r?.ok;
      } else {
        const r = await call('LidaRest', 'dismissKeyguard');
        ok = r?.ok !== false;
      }
    } else {
      const r = await call('LidaRest', 'dismissKeyguard');
      ok = r?.ok !== false;
    }
    if (ok) {
      wrap.classList.remove('is-bio-prompt');
      haptic('done');
      wrap.classList.add('unlocked');
      setTimeout(closeRestScreen, 180);
    } else {
      restore();
    }
  } catch {
    restore();
  }
}

function updateSlideLabel(wrap) {
  const lbl = wrap?.querySelector('[data-slide-lbl]');
  if (lbl) lbl.textContent = locked ? 'deslize para desbloquear' : 'deslize para sair';
}

/* ---------- 6 Estilos de Relógio ---------- */
function buildClockMarkup(style, S) {
  if (style === 'analog') {
    const ticks = Array.from({ length: 60 }, (_, i) => {
      const major = i % 5 === 0;
      const a = (i * 6) * Math.PI / 180;
      const r1 = major ? 76 : 81;
      const r2 = 88;
      const x1 = 96 + Math.sin(a) * r1;
      const y1 = 96 - Math.cos(a) * r1;
      const x2 = 96 + Math.sin(a) * r2;
      const y2 = 96 - Math.cos(a) * r2;
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="${major ? 'an-maj' : 'an-min'}"/>`;
    }).join('');
    return `<div class="rc-analog">
      <svg viewBox="0 0 192 192" aria-hidden="true">
        <circle cx="96" cy="96" r="92" class="an-dial"/>
        ${ticks}
        <text x="96" y="34" class="an-num">12</text>
        <text x="162" y="101" class="an-num">3</text>
        <text x="96" y="168" class="an-num">6</text>
        <text x="30" y="101" class="an-num">9</text>
        <line x1="96" y1="96" x2="96" y2="54" class="an-hand-h" data-hand-h/>
        <line x1="96" y1="96" x2="96" y2="32" class="an-hand-m" data-hand-m/>
        <g data-hand-s>
          <line x1="96" y1="112" x2="96" y2="24" class="an-hand-s"/>
          <circle cx="96" cy="24" r="3" class="an-sec-dot"/>
        </g>
        <circle cx="96" cy="96" r="4.5" class="an-cap"/>
      </svg>
    </div>`;
  }
  if (style === 'retro') {
    return `<div class="rc-retro">
      <span class="rt-tile"><b data-rh>00</b><i></i></span>
      <span class="rt-sep" data-rsep>:</span>
      <span class="rt-tile"><b data-rm>00</b><i></i></span>
      <span class="rt-tile sm"><b data-rs>00</b><i></i></span>
    </div>`;
  }
  if (style === 'written') {
    return `<div class="rc-written">
      <b data-rw-main></b>
      <small data-rw-per></small>
    </div>`;
  }
  if (style === 'lidinho') {
    const mood = streakMood(streakInfo(S));
    return `<div class="rc-lidinho">
      <span class="rl-num" data-rh>00</span>
      <div class="rl-orbit-wrap">
        <div class="rl-orbit" data-rl-orbit><i class="rl-star"></i></div>
        <img src="${moodSrc(mood)}" alt="Lidinho" width="66" height="66">
      </div>
      <span class="rl-num" data-rm>00</span>
    </div>`;
  }
  if (style === 'pop') {
    return `<div class="rc-pop">
      <b class="rp-h" data-rh>00</b>
      <div class="rp-row"><b class="rp-m" data-rm>00</b><span class="rp-s" data-rs>00</span></div>
    </div>`;
  }
  if (style === 'standby_float') {
    return `<div class="rc-sb-float"><b class="rsf-h" data-rh>00</b><b class="rsf-m" data-rm>00</b></div>`;
  }
  if (style === 'standby_flip') {
    return `<div class="rc-sb-flip">
      <div class="rsfl-card"><b data-rh>00</b><i></i></div>
      <div class="rsfl-card"><b data-rm>00</b><i></i></div>
    </div>`;
  }
  if (style === 'standby_solar') {
    return `<div class="rc-sb-solar">
      <div class="rss-glow" aria-hidden="true"></div>
      <b data-rh>00</b><span class="rss-col">:</span><b data-rm>00</b>
    </div>`;
  }
  if (style === 'standby_duo') {
    const ticks = Array.from({ length: 12 }, (_, i) => {
      const a = (i * 30) * Math.PI / 180;
      const x1 = 96 + Math.sin(a) * 74;
      const y1 = 96 - Math.cos(a) * 74;
      const x2 = 96 + Math.sin(a) * 86;
      const y2 = 96 - Math.cos(a) * 86;
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="an-maj"/>`;
    }).join('');
    return `<div class="rc-sb-duo">
      <div class="rc-analog sm"><svg viewBox="0 0 192 192" aria-hidden="true">
        <circle cx="96" cy="96" r="92" class="an-dial"/>
        ${ticks}
        <line x1="96" y1="96" x2="96" y2="54" class="an-hand-h" data-hand-h/>
        <line x1="96" y1="96" x2="96" y2="32" class="an-hand-m" data-hand-m/>
        <g data-hand-s><line x1="96" y1="112" x2="96" y2="24" class="an-hand-s"/><circle cx="96" cy="24" r="3" class="an-sec-dot"/></g>
        <circle cx="96" cy="96" r="4.5" class="an-cap"/>
      </svg></div>
      <div class="rsd-dig"><b data-rh>00</b><b data-rm>00</b><small data-rs>00</small></div>
    </div>`;
  }
  return `<div class="rc-digital"><b data-rh>00</b><span class="rd-colon">:</span><b data-rm>00</b><small data-rs>00</small></div>`;
}

function updateClockValues(host, style, d) {
  const h = d.getHours();
  const m = d.getMinutes();
  const s = d.getSeconds();
  const hh = pad(h);
  const mm = pad(m);
  const ss = pad(s);

  if (style === 'analog' || style === 'standby_duo') {
    const hDeg = ((h % 12) + m / 60) * 30;
    const mDeg = (m + s / 60) * 6;
    const sDeg = s * 6;
    host.querySelector('[data-hand-h]')?.setAttribute('transform', `rotate(${hDeg.toFixed(1)} 96 96)`);
    host.querySelector('[data-hand-m]')?.setAttribute('transform', `rotate(${mDeg.toFixed(1)} 96 96)`);
    host.querySelector('[data-hand-s]')?.setAttribute('transform', `rotate(${sDeg.toFixed(1)} 96 96)`);
    if (style === 'analog') return;
  }
  if (style === 'written') {
    const w = timeInWordsPt(h, m);
    const wm = host.querySelector('[data-rw-main]');
    const wp = host.querySelector('[data-rw-per]');
    if (wm) wm.textContent = w.main;
    if (wp) { wp.textContent = w.period; wp.hidden = !w.period; }
    return;
  }
  const elH = host.querySelector('[data-rh]');
  const elM = host.querySelector('[data-rm]');
  const elS = host.querySelector('[data-rs]');
  if (elH) elH.textContent = hh;
  if (elM) elM.textContent = mm;
  if (elS) elS.textContent = ss;
  if (style === 'retro') {
    const sep = host.querySelector('[data-rsep]');
    if (sep) sep.classList.toggle('dim', s % 2 === 1);
  } else if (style === 'lidinho') {
    const orb = host.querySelector('[data-rl-orbit]');
    if (orb) orb.style.transform = `rotate(${s * 6}deg)`;
  }
}

/* ---------- Ao vivo (tarefas c/ tempo, Pomodoro, Timers, Cronômetro) + Próximas tarefas e alarmes ---------- */
function collectRunningItems(S) {
  const out = [];
  try {
    const tt = taskTimer();
    if (tt?.taskId) {
      const tk = S.byId.get(tt.taskId);
      if (tk) {
        const left = tt.leftSec ?? 0;
        const val = `${left >= 0 ? fmt(left) : `+${fmt(-left)}`}${tt.running ? '' : ' · pausada'}`;
        out.push({ ic: 'target', label: tk.title, val });
      }
    } else {
      const ft = focusedTask();
      if (ft) out.push({ ic: 'target', label: ft.title, val: 'Em foco' });
    }
  } catch { /* ignora */ }

  try {
    const ps = pomoState();
    if (ps?.running) {
      out.push({ ic: 'timer', label: ps.mode === 'focus' ? 'Pomodoro · Foco' : 'Pomodoro · Pausa', val: fmt(ps.leftSec) });
    }
  } catch { /* ignora */ }

  try {
    const tkP = loadPomo();
    if (tkP?.running && tkP.endsAt) {
      const leftSec = Math.max(0, Math.ceil((tkP.endsAt - Date.now()) / 1000));
      out.push({ ic: 'timer', label: tkP.phase === 'work' ? 'Pomodoro · Foco' : 'Pomodoro · Pausa', val: fmt(leftSec) });
    }
  } catch { /* ignora */ }

  try {
    for (const tm of loadTimers()) {
      if (tm?.running) {
        out.push({ ic: 'stopwatch', label: tm.label || 'Timer', val: fmt(Math.ceil(timerRemainingMs(tm) / 1000)) });
      }
    }
  } catch { /* ignora */ }

  try {
    const sw = loadStopwatch();
    if (sw?.running) {
      out.push({ ic: 'stopwatch', label: 'Cronômetro', val: fmt(Math.floor(stopwatchTotalMs(sw) / 1000)) });
    }
  } catch { /* ignora */ }

  return out;
}

function fmtWhenDay(iso, todayIso, hhmm) {
  if (iso === todayIso) return fmtTime(hhmm);
  if (iso === addDays(todayIso, 1)) return `Amanhã ${fmtTime(hhmm)}`;
  return `${WD_SHORT[weekday(iso)]} ${fmtTime(hhmm)}`;
}

function renderStatusCards(S, todayIso, d) {
  const nowHHMM = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const live = collectRunningItems(S);

  const nextTasks = (S.task || [])
    .filter((t) => !t.done && !t.failed && !t.archived && t.due && t.time && (t.due > todayIso || (t.due === todayIso && t.time >= nowHHMM)))
    .sort((a, b) => a.due.localeCompare(b.due) || a.time.localeCompare(b.time))
    .slice(0, 2);

  let nextAlarms = [];
  try {
    nextAlarms = upcoming(S, { days: 7, from: nowMs() }).slice(0, 2);
  } catch { nextAlarms = []; }

  const parts = [];
  if (live.length) {
    parts.push(`<div class="ln-rc-group">${live
      .map((item) => `<div class="ln-rc-row is-live"><i class="ln-live-dot"></i>${icon(item.ic, 'sm')}<span class="grow">${esc(item.label)}</span><b>${esc(item.val)}</b></div>`)
      .join('')}</div>`);
  }

  const upRows = [
    ...nextTasks.map((t) => `<div class="ln-rc-row">${icon('upcoming', 'sm')}<span class="grow">${esc(t.title)}</span><small>${esc(fmtWhenDay(t.due, todayIso, t.time))}</small></div>`),
    ...nextAlarms.map((a) => {
      const iso = isoOfMs(a.at);
      return `<div class="ln-rc-row is-alarm">${icon('alarm', 'sm')}<span class="grow">${esc(a.title)}</span><small>${esc(fmtWhenDay(iso, todayIso, a.time))}</small></div>`;
    }),
  ];

  if (upRows.length) {
    parts.push(`<div class="ln-rc-group">${upRows.join('')}</div>`);
  } else if (!live.length) {
    parts.push('<div class="ln-rc-empty">Sem tarefas ou alarmes próximos</div>');
  }

  return parts.join('');
}

/* ---------- "Slide to unlock" estilo primeiro iPhone ---------- */
function bindSlideToUnlock(wrap, onSlid, wakeFromAod) {
  const track = wrap.querySelector('[data-slide-track]');
  const thumb = wrap.querySelector('[data-slide-thumb]');
  const lbl = wrap.querySelector('[data-slide-lbl]');
  if (!track || !thumb || !lbl) return;

  let dragging = false;
  let startX = 0;
  let dx = 0;
  let maxX = 180;

  const snapBack = () => {
    thumb.style.transition = 'transform .28s cubic-bezier(.22, 1, .36, 1)';
    thumb.style.transform = 'translate3d(0, 0, 0)';
    lbl.style.opacity = '';
    dx = 0;
  };

  thumb.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (typeof wakeFromAod === 'function' && wakeFromAod()) return;
    dragging = true;
    startX = e.clientX;
    maxX = Math.max(48, track.clientWidth - thumb.offsetWidth - 10);
    dx = 0;
    thumb.style.transition = '';
    try { thumb.setPointerCapture(e.pointerId); } catch { /* ignora */ }
  });

  thumb.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    dx = Math.max(0, Math.min(maxX, e.clientX - startX));
    thumb.style.transform = `translate3d(${dx}px, 0, 0)`;
    lbl.style.opacity = String(Math.max(0, 1 - (dx / maxX) * 1.75));
  });

  const finish = () => {
    if (!dragging) return;
    dragging = false;
    if (dx >= maxX * 0.82) {
      haptic('done');
      if (!locked) {
        thumb.style.transform = `translate3d(${maxX}px, 0, 0)`;
        onSlid();
      } else {
        snapBack();
        onSlid();
      }
    } else {
      snapBack();
    }
  };
  thumb.addEventListener('pointerup', finish);
  thumb.addEventListener('pointercancel', finish);
}

function closeUnlockUi(wrap) {
  const slot = wrap.querySelector('[data-runlock]');
  if (slot) {
    slot.innerHTML = '';
    delete slot.dataset.mounted;
  }
  wrap.classList.remove('show-unlock');
}

function renderUnlockUi(wrap, rp, { autoBio = false } = {}) {
  const slot = wrap.querySelector('[data-runlock]');
  if (!slot || slot.dataset.mounted === '1') return;
  slot.dataset.mounted = '1';
  wrap.classList.add('show-unlock');

  const onSuccess = async (alreadyDismissedKeyguard = false) => {
    if (!alreadyDismissedKeyguard && isNative()) {
      const kr = await call('LidaRest', 'dismissKeyguard').catch(() => ({ ok: true }));
      if (kr && kr.ok === false) return;
    }
    haptic('done');
    wrap.classList.add('unlocked');
    setTimeout(closeRestScreen, 180);
  };
  const onFail = (msgEl) => {
    haptic('warn');
    slot.classList.remove('shake');
    void slot.offsetWidth;
    slot.classList.add('shake');
    if (msgEl) msgEl.textContent = 'Tente novamente';
  };
  const attachFooter = () => {
    const box = slot.querySelector('.ru-box');
    if (!box) return;
    const foot = document.createElement('div');
    foot.className = 'ru-acts';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn ghost small';
    cancel.textContent = 'Cancelar';
    cancel.onclick = () => closeUnlockUi(wrap);
    foot.appendChild(cancel);
    box.appendChild(foot);

    if (!isNative() || rp.biometric === false) return;
    call('LidaRest', 'canBiometric').then((res) => {
      if (!res?.available || !slot.isConnected) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ghost small';
      btn.dataset.bio = '';
      btn.innerHTML = `${icon('fingerprint', 'sm')}Digital`;
      const runBio = () => {
        const bgEl = wrap.querySelector('.ln-rest-bg');
        const prevBg = bgEl?.style.backgroundImage || '';
        wrap.classList.add('is-bio-prompt');
        if (bgEl && blurredWpUrl) bgEl.style.backgroundImage = `url('${blurredWpUrl.replace(/'/g, "\\'")}')`;
        const restore = () => {
          wrap.classList.remove('is-bio-prompt');
          if (bgEl && prevBg !== bgEl.style.backgroundImage) bgEl.style.backgroundImage = prevBg;
        };
        call('LidaRest', 'authenticateBiometric', { title: 'Lida Launcher', cancel: 'Usar senha' })
          .then((r) => {
            if (r?.ok) {
              wrap.classList.remove('is-bio-prompt');
              onSuccess(true);
            } else {
              restore();
            }
          })
          .catch(restore);
      };
      btn.onclick = runBio;
      foot.insertBefore(btn, cancel);
      if (autoBio) runBio();
    }).catch(() => {});
  };

  if (rp.lockType === 'pin') {
    let val = '';
    slot.innerHTML = `<div class="ru-box">
      <div class="ru-dots" data-dots></div>
      <div class="ru-err" data-err></div>
      <div class="ru-pad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9, '⌫', 0, 'OK'].map((k) => `<button type="button" data-k="${k}">${k}</button>`).join('')}
      </div>
    </div>`;
    const dotsEl = slot.querySelector('[data-dots]');
    const errEl = slot.querySelector('[data-err]');
    const paintDots = () => {
      dotsEl.innerHTML = Array.from({ length: Math.max(4, val.length) }, (_, i) => `<i class="${i < val.length ? 'on' : ''}"></i>`).join('');
    };
    paintDots();
    slot.querySelectorAll('[data-k]').forEach((b) => {
      b.onclick = async () => {
        haptic('tap');
        const k = b.dataset.k;
        if (k === '⌫') val = val.slice(0, -1);
        else if (k === 'OK') {
          if (await verifyRestSecret(rp, val)) return onSuccess();
          val = '';
          onFail(errEl);
        } else if (val.length < 8) val += k;
        paintDots();
      };
    });
  } else if (rp.lockType === 'pattern') {
    let seq = [];
    slot.innerHTML = `<div class="ru-box">
      <p class="ru-lbl">Toque na sequência 3×3</p>
      <div class="ru-err" data-err></div>
      <div class="ru-grid3">${Array.from({ length: 9 }, (_, i) => `<button type="button" class="ru-sq" data-sq="${i}"><span></span></button>`).join('')}</div>
      <div class="ru-acts"><button type="button" class="btn ghost small" data-clr>Limpar</button><button type="button" class="btn primary small" data-ok>Entrar</button></div>
    </div>`;
    const errEl = slot.querySelector('[data-err]');
    const paintSeq = () => {
      slot.querySelectorAll('[data-sq]').forEach((b) => {
        const idx = seq.indexOf(Number(b.dataset.sq));
        b.classList.toggle('on', idx >= 0);
        b.querySelector('span').textContent = idx >= 0 ? String(idx + 1) : '';
      });
    };
    slot.querySelectorAll('[data-sq]').forEach((b) => {
      b.onclick = () => {
        const n = Number(b.dataset.sq);
        if (!seq.includes(n)) { seq.push(n); haptic('tap'); paintSeq(); }
      };
    });
    slot.querySelector('[data-clr]').onclick = () => { seq = []; paintSeq(); };
    slot.querySelector('[data-ok]').onclick = async () => {
      if (await verifyRestSecret(rp, seq.join('-'))) return onSuccess();
      seq = []; paintSeq(); onFail(errEl);
    };
  } else {
    // Senha longa ancorada no topo (não distorce quando o teclado do celular sobe)
    slot.innerHTML = `<form class="ru-box ru-pass-form" data-pf>
      <input type="password" name="pw" placeholder="Senha da tela de descanso" autocomplete="off" autofocus>
      <div class="ru-err" data-err></div>
      <button class="btn primary wide">Desbloquear</button>
    </form>`;
    const errEl = slot.querySelector('[data-err]');
    slot.querySelector('[data-pf]').onsubmit = async (e) => {
      e.preventDefault();
      if (await verifyRestSecret(rp, e.target.pw.value)) return onSuccess();
      e.target.pw.value = '';
      onFail(errEl);
    };
  }
  attachFooter();
}
