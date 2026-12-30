// Tela de Descanso completa do Lida Launcher:
// - Transparente sobre o papel de parede escolhido (ou preset atmosférico)
// - Modo Cafeína (não bloqueia o celular enquanto ativa)
// - Após alguns segundos escurece e atua como Always-On (com micro-deslocamento anti burn-in)
// - Após tempo configurável exibe animação do cadeado se fechando e exige segurança independente:
//     PIN (até 8 dígitos, teclado próprio), Sequência 3x3 de quadrados ou Senha longa (sem distorcer teclado)
// - Botão Power fecha a Tela de Descanso para não voltar nela após desbloquear o Android
import { loadRestPrefs, verifyRestSecret, hasRestLockConfigured } from '../core/rest.js';
import { P } from '../state.js';
import { buckets } from '../core/tasks.js';
import { today, now } from '../lib/clock.js';
import { esc, fmtDayLong, fmtTime, pad } from '../lib/util.js';
import { icon } from '../ui/ui.js';
import { call, isNative } from '../native.js';
import { haptic } from '../ui/haptics.js';

let activeEl = null;
let dimTimer = null;
let lockTimer = null;
let driftTimer = null;
let clockTimer = null;
let locked = false;
let dimmed = false;
let customWpUrl = '';
let blurredWpUrl = '';

export function setRestWallpaperUrl(url, blurred = '') {
  customWpUrl = url || '';
  blurredWpUrl = blurred || '';
}

export function isRestOpen() {
  return !!activeEl;
}

export function closeRestScreen() {
  if (!activeEl) return;
  clearTimeout(dimTimer);
  clearTimeout(lockTimer);
  clearInterval(driftTimer);
  clearInterval(clockTimer);
  if (isNative()) call('LidaRest', 'setKeepAwake', { awake: false, dimScreen: false }).catch(() => {});
  const el = activeEl;
  el._cleanupPower?.();
  activeEl = null;
  locked = false;
  dimmed = false;
  el.classList.remove('open');
  setTimeout(() => el.remove(), 260);
  window.dispatchEvent(new CustomEvent('lida:rest-changed'));
}

export function openRestScreen({ startLocked = false } = {}) {
  if (activeEl) {
    if (startLocked && hasRestLockConfigured(loadRestPrefs())) {
      const rp = loadRestPrefs();
      locked = true;
      dimmed = false;
      clearTimeout(dimTimer);
      clearTimeout(lockTimer);
      clearInterval(driftTimer);
      activeEl.classList.remove('is-aod');
      activeEl.classList.add('is-locked');
      const lb = activeEl.querySelector('[data-lock-badge]');
      if (lb) lb.hidden = false;
      const h = activeEl.querySelector('[data-rhint]');
      if (h) h.textContent = 'Toque para desbloquear';
      renderUnlockUi(activeEl, rp, { autoBio: true });
    }
    return;
  }
  const rp = loadRestPrefs();
  const canLock = hasRestLockConfigured(rp);
  locked = !!(startLocked && canLock);
  dimmed = false;

  const bgUrl = rp.blurPhoto && blurredWpUrl ? blurredWpUrl : customWpUrl;
  const wrap = document.createElement('div');
  wrap.className = 'ln-rest-wrap';
  wrap.innerHTML = `
    <div class="ln-rest-bg"${bgUrl ? ` style="background-image:url('${esc(bgUrl)}')"` : ''}></div>
    <div class="ln-rest-scrim"></div>
    <div class="ln-rest-stage" data-rest-stage>
      <div class="ln-rest-lock-badge" data-lock-badge hidden>
        <span class="ln-lock-anim">${icon('lock')}</span>
      </div>
      <div class="ln-rest-clock" data-rclock></div>
      <div class="ln-rest-date" data-rdate></div>
      <div class="ln-rest-next" data-rnext></div>
      <div class="ln-rest-unlock-slot" data-runlock></div>
    </div>
    <div class="ln-rest-hint" data-rhint>Toque para voltar</div>`;
  document.body.appendChild(wrap);
  activeEl = wrap;
  requestAnimationFrame(() => wrap.classList.add('open'));
  window.dispatchEvent(new CustomEvent('lida:rest-changed'));

  if (isNative() && rp.caffeine) {
    call('LidaRest', 'setKeepAwake', { awake: true, dimScreen: false }).catch(() => {});
  }

  // Botão Power fecha a Tela de Descanso por padrão; se lockOnScreenWake estiver ligado, mantém bloqueada
  const onPower = () => {
    const cur = loadRestPrefs();
    if (!cur.lockOnScreenWake || !hasRestLockConfigured(cur)) {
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
    const lb = wrap.querySelector('[data-lock-badge]');
    if (lb) lb.hidden = false;
    const h = wrap.querySelector('[data-rhint]');
    if (h) h.textContent = 'Toque para desbloquear';
    const st = wrap.querySelector('[data-rest-stage]');
    if (st) st.style.transform = '';
  };
  window.addEventListener('lida:system-screen-off', onPower);
  const cleanupPower = () => window.removeEventListener('lida:system-screen-off', onPower);
  wrap._cleanupPower = cleanupPower;

  const paintInfo = () => {
    const d = now();
    const rc = wrap.querySelector('[data-rclock]');
    const rd = wrap.querySelector('[data-rdate]');
    const rn = wrap.querySelector('[data-rnext]');
    if (rc) rc.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (rd) rd.textContent = fmtDayLong(today());
    if (rn) {
      const B = buckets(P(), today());
      const next = B.today.filter((t) => t.time).sort((a, b) => a.time.localeCompare(b.time))[0] || B.today[0];
      rn.textContent = next ? `${next.time ? `${fmtTime(next.time)} · ` : ''}${next.title}` : 'Tudo livre por hoje';
    }
  };
  paintInfo();
  clockTimer = setInterval(paintInfo, 15000);

  const scheduleDim = () => {
    clearTimeout(dimTimer);
    if (rp.dimAfterSec > 0) {
      dimTimer = setTimeout(() => {
        if (!activeEl) return;
        dimmed = true;
        wrap.classList.add('is-aod');
        if (isNative() && rp.caffeine) {
          call('LidaRest', 'setKeepAwake', { awake: true, dimScreen: true, brightness: 0.03 }).catch(() => {});
        }
        driftTimer = setInterval(() => {
          const st = wrap.querySelector('[data-rest-stage]');
          if (st && dimmed) {
            const dx = Math.round((Math.random() - 0.5) * 18);
            const dy = Math.round((Math.random() - 0.5) * 24);
            st.style.transform = `translate(${dx}px, ${dy}px)`;
          }
        }, 45000);
      }, rp.dimAfterSec * 1000);
    }
  };

  scheduleDim();
  if (locked) {
    wrap.classList.add('is-locked');
    const lb = wrap.querySelector('[data-lock-badge]');
    if (lb) lb.hidden = false;
    const h = wrap.querySelector('[data-rhint]');
    if (h) h.textContent = 'Toque para desbloquear';
    setTimeout(() => { if (activeEl === wrap && locked) renderUnlockUi(wrap, rp, { autoBio: true }); }, 120);
  } else if (canLock && rp.lockAfterSec > 0) {
    lockTimer = setTimeout(() => {
      if (!activeEl) return;
      locked = true;
      wrap.classList.add('is-locked');
      const lb = wrap.querySelector('[data-lock-badge]');
      if (lb) lb.hidden = false;
      const h = wrap.querySelector('[data-rhint]');
      if (h) h.textContent = 'Toque para desbloquear';
      haptic('tap');
    }, rp.lockAfterSec * 1000);
  }

  const wakeFromAod = () => {
    if (dimmed) {
      dimmed = false;
      wrap.classList.remove('is-aod');
      clearInterval(driftTimer);
      const st = wrap.querySelector('[data-rest-stage]');
      if (st) st.style.transform = '';
      if (isNative() && rp.caffeine) {
        call('LidaRest', 'setKeepAwake', { awake: true, dimScreen: false }).catch(() => {});
      }
      scheduleDim();
      return true;
    }
    return false;
  };

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-runlock] > *')) return;
    if (wakeFromAod()) return;
    if (!locked) {
      closeRestScreen();
      return;
    }
    renderUnlockUi(wrap, rp, { autoBio: true });
  });
}

function renderUnlockUi(wrap, rp, { autoBio = false } = {}) {
  const slot = wrap.querySelector('[data-runlock]');
  if (!slot || slot.dataset.mounted === '1') return;
  slot.dataset.mounted = '1';
  wrap.classList.add('show-unlock');
  wrap.querySelector('[data-rhint]').textContent = '';

  const onSuccess = () => {
    haptic('done');
    wrap.classList.add('unlocked');
    setTimeout(closeRestScreen, 260);
  };
  const onFail = (msgEl) => {
    haptic('warn');
    slot.classList.remove('shake');
    void slot.offsetWidth;
    slot.classList.add('shake');
    if (msgEl) msgEl.textContent = 'Tente novamente';
  };
  const attachBiometric = () => {
    if (!isNative() || rp.biometric === false) return;
    call('LidaRest', 'canBiometric').then((res) => {
      if (!res?.available || !slot.isConnected) return;
      const box = slot.querySelector('.ru-box');
      if (!box || box.querySelector('[data-bio]')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ghost small';
      btn.dataset.bio = '';
      btn.innerHTML = `${icon('fingerprint', 'sm')}Digital`;
      const runBio = () => call('LidaRest', 'authenticateBiometric', { title: 'Lida Launcher', cancel: 'Usar senha' }).then((r) => { if (r?.ok) onSuccess(); }).catch(() => {});
      btn.onclick = runBio;
      box.appendChild(btn);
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
  attachBiometric();
}
