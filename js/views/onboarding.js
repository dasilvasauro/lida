// Onboarding inicial do Lida Launcher (3 passos limpos com glassmorphism):
//   1. Aparência (tema, blur, fonte nativa)
//   2. Permissões Android / One UI (Launcher padrão, bateria, overlay, uso, acessibilidade, microfone, calendário)
//   3. Apps essenciais
import { applyAppearance, storedAppearance, applyGlassPrefs, storedGlassPrefs, saveGlassPrefs, WALLPAPER_PRESETS } from '../ui/theme.js';
import { getGuardStatus, openPermissionSettings } from '../core/wellbeing.js';
import { loadAppsConfig, saveAppsConfig } from '../core/launcher-apps.js';
import { openAddAppSheet } from './apps.js';
import { icon } from '../ui/ui.js';
import { isNative, plugin } from '../native.js';

const KEY = 'lida.launcher.onboarding.v1';

export const needsOnboarding = () => {
  try { return localStorage.getItem(KEY) !== '1'; } catch { return false; }
};

export function markOnboardingDone() {
  try { localStorage.setItem(KEY, '1'); } catch { /* ignora */ }
}

export function openOnboarding(onDone) {
  let step = 0;
  let guard = {};
  const wrap = document.createElement('div');
  wrap.className = 'ln-ob-wrap';
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));

  let guardTimer = 0;
  let resumeSub = null;
  const refreshGuard = async () => {
    if (!isNative() || !wrap.isConnected) return;
    try {
      const next = await getGuardStatus();
      const changed = JSON.stringify(next) !== JSON.stringify(guard);
      guard = next;
      if (changed && step === 1 && wrap.isConnected) paint();
    } catch { /* ignora */ }
  };
  const onVis = () => { if (document.visibilityState === 'visible') refreshGuard(); };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('focus', refreshGuard);
  if (isNative()) {
    plugin('App')?.addListener?.('resume', refreshGuard).then((s) => { resumeSub = s; }).catch(() => {});
  }
  guardTimer = setInterval(() => { if (step === 1) refreshGuard(); }, 1200);

  const finish = () => {
    markOnboardingDone();
    clearInterval(guardTimer);
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('focus', refreshGuard);
    resumeSub?.remove?.();
    wrap.classList.remove('open');
    setTimeout(() => wrap.remove(), 220);
    onDone?.();
  };

  const paint = () => {
    const ap = storedAppearance();
    const gp = storedGlassPrefs();
    let body = '';
    if (step === 0) {
      body = `<div class="ln-ob-head"><img src="icons/launcher-192x192.png" width="48" height="48" alt=""><h2>Lida Launcher</h2><span class="ln-badge-tag">Configuração</span></div>
        <p class="hint">Escolha o visual base. Você pode ajustar tudo depois em Ajustes.</p>
        <div class="set-list">
          <button type="button" class="set-row" data-ob-theme="escurissimo"><span class="grow">Escuríssimo (AMOLED)</span>${ap.theme === 'escurissimo' ? icon('check', 'sm') : ''}</button>
          <button type="button" class="set-row" data-ob-theme="clarissimo"><span class="grow">Claríssimo (Branco puro)</span>${ap.theme === 'clarissimo' ? icon('check', 'sm') : ''}</button>
          <label class="set-row"><span class="grow">Transparência e blur</span><span class="toggle"><input type="checkbox" data-ob-glass${gp.enabled ? ' checked' : ''}><i></i></span></label>
          <label class="set-row"><span class="grow">Fonte nativa do celular</span><span class="toggle"><input type="checkbox" data-ob-sysfont${ap.font === 'sistema' ? ' checked' : ''}><i></i></span></label>
        </div>
        <div class="ln-ob-presets">${Object.entries(WALLPAPER_PRESETS).map(([k, p]) => `<button type="button" class="ln-wp-chip${gp.preset === k ? ' on' : ''}" data-ob-wp="${k}" style="background:${p.css}" title="${p.name}"></button>`).join('')}</div>`;
    } else if (step === 1) {
      const pRow = (k, lbl, ok) => `<button type="button" class="set-row" data-ob-perm="${k}"><span class="grow">${lbl}</span><span class="badge${ok ? ' pos' : ''}">${ok ? 'OK' : 'Ativar'}</span></button>`;
      body = `<h2>Permissões iniciais</h2>
        <p class="hint">Essenciais para o Launcher, voz, widgets e escurecimento gradual no seu celular.</p>
        <div class="set-list">
          ${pRow('defaultLauncher', 'Launcher padrão', guard.isDefaultLauncher)}
          ${pRow('battery', 'Sem restrições de bateria', guard.batteryUnrestricted)}
          ${pRow('overlay', 'Sobrepor a outros apps', guard.overlay)}
          ${pRow('usage', 'Acesso de uso', guard.usageAccess)}
          ${pRow('accessibility', 'Acessibilidade (opcional · desative se seu banco bloquear Pix)', guard.accessibility)}
          ${pRow('microphone', 'Microfone (tarefas por voz)', guard.microphone)}
          ${pRow('calendar', 'Calendário nativo', guard.calendar)}
        </div>`;
    } else {
      const cfg = loadAppsConfig();
      body = `<h2>Apps essenciais</h2>
        <p class="hint">Sem lista cheia por padrão: escolha apenas os aplicativos que importam (${cfg.pinned.length} adicionados).</p>
        <button type="button" class="btn primary wide" data-ob-pickapps>${icon('plus')}Escolher aplicativos</button>`;
    }

    wrap.innerHTML = `<div class="ln-ob-card">
      <div class="ln-ob-steps">${[0, 1, 2].map((i) => `<i class="${i === step ? 'on' : ''}"></i>`).join('')}</div>
      ${body}
      <div class="ln-ob-foot">
        <button type="button" class="btn ghost" data-ob-skip>${step === 0 ? 'Agora não' : 'Voltar'}</button>
        <button type="button" class="btn primary" data-ob-next>${step === 2 ? 'Concluir' : 'Próximo'}</button>
      </div>
    </div>`;

    wrap.querySelectorAll('[data-ob-theme]').forEach((b) => {
      b.onclick = () => { applyAppearance({ ...storedAppearance(), theme: b.dataset.obTheme }); paint(); };
    });
    wrap.querySelector('[data-ob-glass]')?.addEventListener('change', (e) => {
      applyGlassPrefs(saveGlassPrefs({ enabled: e.target.checked }));
    });
    wrap.querySelector('[data-ob-sysfont]')?.addEventListener('change', (e) => {
      applyAppearance({ ...storedAppearance(), font: e.target.checked ? 'sistema' : 'manrope' });
    });
    wrap.querySelectorAll('[data-ob-wp]').forEach((b) => {
      b.onclick = () => { applyGlassPrefs(saveGlassPrefs({ preset: b.dataset.obWp, bgMode: 'rest' })); paint(); };
    });
    wrap.querySelectorAll('[data-ob-perm]').forEach((b) => {
      b.onclick = async () => {
        if (!isNative()) return;
        await openPermissionSettings(b.dataset.obPerm);
        setTimeout(refreshGuard, 350);
        setTimeout(refreshGuard, 1000);
      };
    });
    wrap.querySelector('[data-ob-pickapps]')?.addEventListener('click', () => {
      let cfg = loadAppsConfig();
      openAddAppSheet(cfg, (next) => { cfg = saveAppsConfig(next); paint(); });
    });
    wrap.querySelector('[data-ob-skip]').onclick = () => {
      if (step === 0) finish();
      else { step--; paint(); }
    };
    wrap.querySelector('[data-ob-next]').onclick = async () => {
      if (step < 2) {
        step++;
        if (step === 1 && isNative()) guard = await getGuardStatus();
        paint();
      } else finish();
    };
  };

  paint();
}
