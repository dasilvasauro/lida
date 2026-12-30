// Painel de Bem-estar Digital & Controle Hardened do Lida Launcher:
// - Métricas de uso (hoje e 7 dias)
// - Regras por app (limite diário, limite por sessão, escurecimento gradual, bloqueio por X min)
// - Hardening (Modo Estrito, guarda de Configurações/Acessibilidade, Device Admin, fricção)
// - Assistente de permissões para Galaxy S10e / One UI
import {
  loadWellbeingRules,
  saveWellbeingRules,
  loadHardening,
  saveHardening,
  defaultRule,
  isStrictActive,
  formatDuration,
  getUsageStats,
  getGuardStatus,
  openPermissionSettings,
} from '../core/wellbeing.js';
import { listInstalledApps } from '../core/launcher-apps.js';
import { esc } from '../lib/util.js';
import { icon, sheet, toast, bar } from '../ui/ui.js';
import { isNative } from '../native.js';

export const wellbeingView = {
  title: 'Bem-estar e Limites',
  sub: () => 'Controle hardened',
  async render(el) {
    let rules = loadWellbeingRules();
    let hardening = loadHardening();
    let stats = { totalMs: 0, apps: [], dailyTotals: [] };
    let guard = {};

    const paint = () => {
      const strict = isStrictActive(hardening);
      const strictLeft = strict ? formatDuration(Math.floor((hardening.strictModeUntil - Date.now()) / 1000)) : '';
      const totalSec = Math.floor((stats.totalMs || 0) / 1000);

      el.innerHTML = `
        <section class="card wb-hero">
          <div class="grow">
            <small class="muted">Tempo de tela hoje</small>
            <div class="wb-big">${totalSec ? formatDuration(totalSec) : '0min'}</div>
          </div>
          ${strict ? `<span class="badge warm">${icon('shieldLock', 'sm')}Modo estrito · ${strictLeft}</span>` : `<span class="badge">${icon('shield', 'sm')}Proteção ativa</span>`}
        </section>

        <section class="set-group">
          <h2>Permissões (Galaxy S10e · One UI)</h2>
          <div class="set-list">
            ${permRow('defaultLauncher', 'Launcher padrão', 'Define o Lida como tela inicial', guard.isDefaultLauncher)}
            ${permRow('battery', 'Sem restrições de bateria', 'Evita que a One UI encerre os serviços', guard.batteryUnrestricted)}
            ${permRow('usage', 'Acesso de uso', 'Métricas de tempo de tela por app', guard.usageAccess)}
            ${permRow('overlay', 'Sobrepor a outros apps', 'Escurecimento gradual da tela', guard.overlay)}
            ${permRow('accessibility', 'Acessibilidade', 'Detecta app aberto e protege bloqueios', guard.accessibility)}
            ${permRow('admin', 'Administrador do dispositivo', 'Dificulta desinstalação acidental', guard.deviceAdmin)}
            ${permRow('calendar', 'Calendário nativo', 'Google, Samsung e Outlook no Resumo', guard.calendar)}
          </div>
        </section>

        <section class="set-group">
          <div class="block-head">
            <h2>Regras e escurecimento gradual</h2>
            <button type="button" class="btn small primary" data-wb-add>${icon('plus')}Regra</button>
          </div>
          ${!rules.length
            ? '<p class="hint">Nenhuma regra ainda. Escolha um app para escurecer gradualmente a tela antes de bloqueá-lo.</p>'
            : `<div class="set-list">${rules
                .map(
                  (r) => `<button type="button" class="set-row" data-wb-rule="${esc(r.packageName)}">
                    ${icon(r.dimEnabled ? 'eyeOff' : 'shieldLock')}
                    <span class="grow">${esc(r.label || r.packageName)}
                      <small>${r.dailyLimitMin ? `${r.dailyLimitMin}m/dia` : 'Sem limite diário'} · ${r.sessionLimitMin ? `${r.sessionLimitMin}m/sessão` : 'Sem limite sessão'} · escurece ${r.dimDurationSec}s → bloqueia ${r.cooldownMin}m</small>
                    </span>
                    ${icon('right', 'sm')}
                  </button>`,
                )
                .join('')}</div>`
          }
        </section>

        <section class="set-group">
          <h2>Hardening anti-burla</h2>
          <div class="set-list">
            <label class="set-row">${icon('shieldLock')}<span class="grow">Guardar Configurações/Acessibilidade<small>Impede desativar o controle durante bloqueio ativo</small></span><span class="toggle"><input type="checkbox" data-h-guard${hardening.blockSettingsGuard ? ' checked' : ''}><i></i></span></label>
            <label class="set-row">${icon('lock')}<span class="grow">Fricção ao editar regras (${hardening.editFrictionSec}s)<small>Espera obrigatória e frase consciente para relaxar limites</small></span><span class="toggle"><input type="checkbox" data-h-fric${hardening.editFrictionSec > 0 ? ' checked' : ''}><i></i></span></label>
            <div class="set-row">
              <span class="grow"><b>Modo Estrito</b><small>${strict ? `Trancado por mais ${strictLeft}` : 'Impede afrouxar ou remover regras temporariamente'}</small></span>
              ${strict
                ? '<span class="muted">Ativo</span>'
                : `<div class="wb-strict-btns">
                    <button type="button" class="btn small ghost" data-strict="1">1h</button>
                    <button type="button" class="btn small ghost" data-strict="4">4h</button>
                    <button type="button" class="btn small ghost" data-strict="24">24h</button>
                    <button type="button" class="btn small ghost" data-strict="168">7d</button>
                  </div>`
              }
            </div>
          </div>
        </section>

        ${stats.apps?.length
          ? `<section class="set-group">
              <h2>Mais usados hoje</h2>
              <div class="wb-stats">
                ${stats.apps.slice(0, 8).map((a) => {
                  const sec = Math.floor((a.totalMs || 0) / 1000);
                  const maxMs = stats.apps[0]?.totalMs || 1;
                  return `<div class="wb-stat-row">
                    <div class="wb-stat-top"><span>${esc(a.label || a.packageName)}</span><small>${formatDuration(sec)}</small></div>
                    ${bar(a.totalMs / maxMs, { cls: 'thin', label: a.label })}
                  </div>`;
                }).join('')}
              </div>
            </section>`
          : ''
        }`;

      el.querySelectorAll('[data-perm]').forEach((b) => {
        b.onclick = () => {
          if (!isNative()) return toast('Disponível no APK Android.');
          openPermissionSettings(b.dataset.perm);
        };
      });
      el.querySelector('[data-wb-add]').onclick = () => addRuleSheet(rules, (next) => {
        rules = saveWellbeingRules(next);
        paint();
      });
      el.querySelectorAll('[data-wb-rule]').forEach((b) => {
        b.onclick = () => {
          const rule = rules.find((r) => r.packageName === b.dataset.wbRule);
          if (!rule) return;
          guardedEdit(hardening, () => editRuleSheet(rule, rules, (next) => {
            rules = saveWellbeingRules(next);
            paint();
          }));
        };
      });
      el.querySelector('[data-h-guard]').onchange = (e) => {
        if (!e.target.checked && isStrictActive(hardening)) {
          e.target.checked = true;
          return toast('Modo Estrito ativo: não é possível desativar agora.');
        }
        hardening = saveHardening({ ...hardening, blockSettingsGuard: e.target.checked });
      };
      el.querySelector('[data-h-fric]').onchange = (e) => {
        if (!e.target.checked && isStrictActive(hardening)) {
          e.target.checked = true;
          return toast('Modo Estrito ativo.');
        }
        hardening = saveHardening({ ...hardening, editFrictionSec: e.target.checked ? 20 : 0 });
        paint();
      };
      el.querySelectorAll('[data-strict]').forEach((b) => {
        b.onclick = () => {
          const hrs = Number(b.dataset.strict);
          hardening = saveHardening({ ...hardening, strictModeUntil: Date.now() + hrs * 3600000 });
          toast(`Modo Estrito ativado por ${hrs >= 24 ? `${hrs / 24} dia(s)` : `${hrs}h`}.`);
          paint();
        };
      });
    };

    paint();
    if (isNative()) {
      [stats, guard] = await Promise.all([getUsageStats({ days: 1 }), getGuardStatus()]);
      if (el.isConnected) paint();
    }
  },
};

function permRow(kind, title, sub, ok) {
  return `<button type="button" class="set-row" data-perm="${kind}">
    ${icon(ok ? 'check' : 'info')}
    <span class="grow">${esc(title)}<small>${esc(sub)}</small></span>
    <span class="badge${ok ? ' pos' : ''}">${ok ? 'OK' : 'Configurar'}</span>
  </button>`;
}

function guardedEdit(hardening, onUnlock) {
  if (isStrictActive(hardening)) {
    return toast('Modo Estrito ativo: aguarde o término para editar regras.');
  }
  const wait = Number(hardening.editFrictionSec) || 0;
  if (wait <= 0) return onUnlock();
  let left = wait;
  let timer = 0;
  const phrase = hardening.frictionPhrase || 'Escolho conscientemente relaxar este limite';
  sheet({
    title: 'Pausa consciente',
    body: `<p class="hint">Para editar ou remover esta regra, aguarde <b data-w>${left}s</b> e digite a frase:</p>
      <p class="wb-phrase">${esc(phrase)}</p>
      <input type="text" class="wb-inp" data-p placeholder="Digite a frase exatamente…" autocomplete="off">
      <div class="sheet-actions"><span></span><button type="button" class="btn primary" data-go disabled>Continuar</button></div>`,
    onMount(sEl, close) {
      const go = sEl.querySelector('[data-go]');
      const inp = sEl.querySelector('[data-p]');
      const w = sEl.querySelector('[data-w]');
      const check = () => {
        go.disabled = left > 0 || inp.value.trim().toLowerCase() !== phrase.toLowerCase();
      };
      timer = setInterval(() => {
        left = Math.max(0, left - 1);
        w.textContent = `${left}s`;
        check();
        if (left === 0) clearInterval(timer);
      }, 1000);
      inp.oninput = check;
      go.onclick = () => {
        clearInterval(timer);
        close();
        onUnlock();
      };
    },
    onClose: () => clearInterval(timer),
  });
}

async function addRuleSheet(rules, saveFn) {
  let apps = [];
  if (isNative()) apps = await listInstalledApps({ includeIcons: false });
  else apps = [{ packageName: 'com.instagram.android', label: 'Instagram' }, { packageName: 'com.google.android.youtube', label: 'YouTube' }];
  sheet({
    title: 'Nova regra de uso',
    body: `<div class="set-list">${apps
      .filter((a) => !rules.some((r) => r.packageName === a.packageName))
      .slice(0, 60)
      .map((a) => `<button type="button" class="set-row" data-pick="${esc(a.packageName)}" data-lbl="${esc(a.label)}"><span class="grow">${esc(a.label)}<small>${esc(a.packageName)}</small></span>${icon('plus', 'sm')}</button>`)
      .join('')}</div>`,
    onMount(sEl, close) {
      sEl.querySelectorAll('[data-pick]').forEach((b) => {
        b.onclick = () => {
          close();
          const rule = defaultRule(b.dataset.pick, b.dataset.lbl);
          editRuleSheet(rule, rules, saveFn, true);
        };
      });
    },
  });
}

function editRuleSheet(rule, rules, saveFn, isNew = false) {
  sheet({
    title: rule.label || rule.packageName,
    body: `<form class="form" data-rf>
      <label class="field"><span>Limite diário (min, 0 = sem limite)</span><input name="daily" type="number" min="0" max="600" value="${rule.dailyLimitMin}"></label>
      <label class="field"><span>Limite por sessão (min, 0 = sem limite)</span><input name="session" type="number" min="0" max="180" value="${rule.sessionLimitMin}"></label>
      <label class="set-row">
        <span class="grow">Escurecimento gradual da tela<small>Escurece aos poucos antes de bloquear o app</small></span>
        <span class="toggle"><input type="checkbox" name="dim"${rule.dimEnabled ? ' checked' : ''}><i></i></span>
      </label>
      <label class="field"><span>Duração do escurecimento (segundos)</span><input name="dimSec" type="number" min="10" max="300" value="${rule.dimDurationSec}"></label>
      <label class="field"><span>Tempo bloqueado após escurecer (min)</span><input name="cool" type="number" min="1" max="240" value="${rule.cooldownMin}"></label>
      <div class="sheet-actions">
        ${isNew ? '<span></span>' : '<button type="button" class="btn danger ghost" data-rdel>Excluir</button>'}
        <button class="btn primary">Salvar regra</button>
      </div>
    </form>`,
    onMount(sEl, close) {
      sEl.querySelector('[data-rdel]')?.addEventListener('click', () => {
        saveFn(rules.filter((r) => r.packageName !== rule.packageName));
        close();
        toast('Regra removida.');
      });
      sEl.querySelector('[data-rf]').onsubmit = (e) => {
        e.preventDefault();
        const f = e.target;
        const nextRule = {
          ...rule,
          dailyLimitMin: Math.max(0, Number(f.daily.value) || 0),
          sessionLimitMin: Math.max(0, Number(f.session.value) || 0),
          dimEnabled: f.dim.checked,
          dimDurationSec: Math.max(10, Number(f.dimSec.value) || 60),
          cooldownMin: Math.max(1, Number(f.cool.value) || 15),
          enabled: true,
        };
        const next = isNew ? [...rules, nextRule] : rules.map((r) => (r.packageName === rule.packageName ? nextRule : r));
        saveFn(next);
        close();
        toast('Regra salva e sincronizada.');
      };
    },
  });
}
