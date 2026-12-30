// Ajustes: conta, aparência, conjuntos de sons, vibração, lembretes, calendário Microsoft, atalho desktop e sobre.
import { app, P, personal, displayName } from '../state.js';
import { THEMES, THEME_ORDER, themeName, isFreeTheme, FONTS, FONT_ORDER, SIZES, applyAppearance, storedAppearance, swatch } from '../ui/theme.js';
import { soundPrefs, setSoundPrefs, play, SOUND_PACKS, SOUND_PACK_ORDER } from '../core/sound.js';
import { hapticsOn, setHaptics, hapticsSupported, haptic } from '../ui/haptics.js';
import * as notify from '../core/notify.js';
import { isNative } from '../native.js';
import { googleAvailable, microsoftAvailable, reconnectMicrosoftCalendar } from '../core/cloud.js';
import { calendarPrefs, setCalendarPrefs, calendarState, syncMicrosoftCalendar } from '../core/calendar.js';
import { isDesktop, desktopShortcut, configureDesktopShortcut } from '../desktop.js';
import { esc, fmtInt } from '../lib/util.js';
import { icon, toast, confirmDialog, promptDialog, sheet } from '../ui/ui.js';
import { qrSvg, scanQR } from '../ui/qr.js';
import {
  getLocalSyncState,
  getLocalSyncConfig,
  parsePairCode,
  pairWithDesktop,
  updateLocalSyncConfig,
  unpairDesktop,
  syncNow as syncLocalNow,
  refreshHostStatus,
  rotateHostToken,
  btPluginAvailable,
  btListPaired,
  TRANSPORT_LABEL,
  onLocalSync,
} from '../core/local-sync.js';
import { checkEssentialUpdate, applyEssentialUpdate } from '../core/updater.js';
import { avatar } from './common.js';
import { MODUS, useItemEvent, THEME_PRICES } from '../core/game.js';
import { WD_LETTER, WD_SHORT } from '../lib/util.js';
import { isEssential, isLauncher, appName, lsKey } from '../edition.js';
import { openDefaultLauncherSettings } from '../core/launcher-apps.js';
import { openDictionarySheet, openWeatherSheet } from './launcher.js';
import { call } from '../native.js';

const toggle = (name, on, label) => `<span class="toggle"><input type="checkbox" data-${name}${on ? ' checked' : ''} aria-label="${esc(label)}"><i></i></span>`;
// Para linhas que não são <label> (têm outro controle dentro): o próprio botão vira o rótulo.
const toggleL = (name, on, label) => `<label class="toggle"><input type="checkbox" data-${name}${on ? ' checked' : ''} aria-label="${esc(label)}"><i></i></label>`;

function themeOwned(id, S) {
  if (isEssential() || isFreeTheme(id)) return true;
  const u = THEMES[id]?.unlock || {};
  if (u.level && S.money.level >= u.level) return true;
  return (S.walletMeta.themes || []).includes(id);
}
function lockLabel(id) {
  const u = THEMES[id]?.unlock || {};
  if (u.level) return `${icon('lock')}Nível ${u.level}`;
  if (u.shop) return `${icon('coin')}${fmtInt(THEME_PRICES[id] || 0)} na Loja`; // mesmo preço da Loja (core/game.js)
  return '';
}

export const settingsView = {
  title: 'Ajustes',
  sub: () => '',
  render(el) {
    const S = P();
    const essential = isEssential();
    const ap = storedAppearance();
    const sp = soundPrefs();
    const np = notify.notifyPrefs();
    const cp = calendarPrefs();
    const cs = calendarState();
    const name = displayName() || (app.mode === 'cloud' ? 'Sua conta' : 'Você');
    const providerLabel = app.provider === 'microsoft' ? 'Conta Microsoft' : 'Conta Google';
    const sub = app.demo ? 'Modo demo: dados de exemplo, só neste navegador' : app.mode === 'cloud' ? app.user?.email || providerLabel : 'Somente neste aparelho';
    const requirePass = localStorage.getItem(lsKey('requirePass')) === '1';

    el.innerHTML = `
      <section class="set-group"><h2>Conta</h2><div class="set-list">
        <div class="set-user">${avatar(52)}<div class="grow"><b>${esc(name)}</b><span>${esc(sub)}</span></div><button type="button" class="btn small" data-name>${icon('edit')}Nome</button></div>
        ${!app.demo && app.mode === 'local' && googleAvailable() ? `<button type="button" class="set-row" data-connect="google">${icon('cloud')}<span class="grow">Conectar conta Google<small>Sincronize entre aparelhos. Os dados continuam cifrados com a sua senha.</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo && app.mode === 'local' && microsoftAvailable() ? `<button type="button" class="set-row" data-connect="microsoft">${icon('cloud')}<span class="grow">Conectar conta Microsoft<small>Sincronize entre aparelhos e leia seu Calendário Microsoft.${essential ? ' Base separada do Lida tradicional.' : ''}</small></span>${icon('right', 'sm')}</button>` : ''}
        ${!app.demo ? `<label class="set-row">${icon('lock')}<span class="grow">Pedir senha ao abrir<small>Mais privacidade em aparelhos compartilhados</small></span>${toggle('reqpass', requirePass, 'Pedir senha ao abrir')}</label>
        <button type="button" class="set-row" data-pass>${icon('edit')}<span class="grow">Alterar senha</span>${icon('right', 'sm')}</button>` : ''}
      </div></section>

      ${
        essential && !app.demo
          ? renderDirectSyncSection()
          : ''
      }

      ${
        essential && !app.demo && app.provider === 'microsoft'
          ? `<section class="set-group"><h2>Calendário Microsoft</h2><div class="set-list">
        <label class="set-row">${icon('plan')}<span class="grow">Mostrar eventos em Hoje e Planejar<small>${cs.error ? esc(cs.error) : cs.at ? `${cs.events?.length || 0} eventos carregados nos próximos 14 dias` : 'Exibe seus compromissos do Outlook/Microsoft 365'}</small></span>${toggle('mscal', cp.enabled, 'Calendário Microsoft')}</label>
        ${cp.enabled ? `<button type="button" class="set-row" data-mscal-sync>${icon('refresh')}<span class="grow">${cs.needsAuth ? 'Reconectar Calendário Microsoft' : 'Atualizar agenda agora'}<small>Sincronização somente leitura via Microsoft Graph</small></span>${icon('right', 'sm')}</button>` : ''}
      </div></section>`
          : ''
      }

      ${
        isDesktop()
          ? `<section class="set-group"><h2>Desktop</h2><div class="set-list">
        <button type="button" class="set-row" data-shortcut>${icon('keyboard')}<span class="grow">Atalho global do widget rápido<small>Abre o widget da bandeja para criar tarefas de qualquer lugar</small></span><span class="val kbd-pill">${esc(desktopShortcut() || 'Personalizar')}</span></button>
      </div></section>`
          : ''
      }

      <section class="set-group"><h2>Tema</h2>
        <div class="themes">${THEME_ORDER.map((id) => {
          const owned = themeOwned(id, S);
          const on = ap.theme === id;
          return `<button type="button" class="theme-opt${on ? ' on' : ''}${owned ? '' : ' locked'}" data-theme="${id}" aria-pressed="${on}"${owned ? '' : ' aria-disabled="true"'}>${swatch(id)}<span>${esc(themeName(id))}</span>${id === 'sistema' ? '<small>Segue o aparelho</small>' : owned ? '' : `<small>${lockLabel(id)}</small>`}</button>`;
        }).join('')}</div>
      </section>

      <section class="set-group"><h2>Fonte</h2>
        <div class="fonts">${FONT_ORDER.map((id) => {
          const f = FONTS[id];
          const on = ap.font === id;
          return `<button type="button" class="font-opt${on ? ' on' : ''}" data-font="${id}" aria-pressed="${on}"><span class="aa" style="font-family:${esc(f.stack)}">Aa</span><span class="grow"><b style="font-family:${esc(f.stack)}">${esc(f.name)}</b><small>${esc(f.note)}</small></span>${on ? icon('check') : ''}</button>`;
        }).join('')}</div>
        <div class="field size-field"><span>Tamanho do texto</span>
          <div class="seg small" role="radiogroup" aria-label="Tamanho do texto">${Object.entries(SIZES).map(([k, v]) => `<button type="button" role="radio" aria-checked="${ap.size === k}" class="${ap.size === k ? 'on' : ''}" data-size="${k}">${v.name}</button>`).join('')}</div></div>
      </section>

      ${
        essential
          ? `<section class="set-group"><h2>Rotina</h2><div class="set-list">
        <div class="set-row col"><span class="grow">Dias de folga<small>Dias de folga não são cobrados no IPL; o que você fizer neles conta a favor</small></span>
          <div class="wdays small">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" data-dayoff value="${d}"${(S.prefs.daysOff || []).includes(d) ? ' checked' : ''}><span title="${WD_SHORT[d]}">${WD_LETTER[d]}</span></label>`).join('')}</div></div>
      </div></section>`
          : `<section class="set-group"><h2>Jogo</h2><div class="set-list">
        <div class="set-row col"><span class="grow">Estilo de jogo (Modus Operandi)<small>${S.prefs.modus ? (S.money.items.changeModus > 0 ? 'Você tem um "Novo estilo de jogo": pode trocar uma vez.' : 'Para trocar, compre "Novo estilo de jogo" na Loja.') : 'Escolha uma vez. Trocar depois custa um item da Loja.'}</small></span>
          <div class="modus">${Object.entries(MODUS).map(([k, m]) => `<button type="button" class="modus-opt${S.prefs.modus === k ? ' on' : ''}" data-modus="${k}" aria-pressed="${S.prefs.modus === k}">${icon(m.icon)}<b>${m.name}</b><small>${m.desc}</small></button>`).join('')}</div></div>
        <label class="set-row">${icon('flag')}<span class="grow">Punições<small>Tarefa que vence tira XP e ouro (sem nunca baixar de nível)</small></span>${toggle('punish', S.prefs.punishments !== false, 'Punições')}</label>
        <div class="set-row col"><span class="grow">Dias de folga<small>Dias de folga não são cobrados no IPL; o que você fizer neles conta a favor</small></span>
          <div class="wdays small">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" data-dayoff value="${d}"${(S.prefs.daysOff || []).includes(d) ? ' checked' : ''}><span title="${WD_SHORT[d]}">${WD_LETTER[d]}</span></label>`).join('')}</div></div>
      </div></section>`
      }

      <section class="set-group"><h2>Sons e vibração</h2><div class="set-list">
        <label class="set-row">${icon(sp.on ? 'volume' : 'mute')}<span class="grow">Sons<small>${essential ? 'Ao concluir tarefas, marcar hábitos e terminar ciclos de foco' : 'Ao concluir tarefas, ganhar XP e subir de nível'}</small></span>${toggle('sound', sp.on, 'Sons')}</label>
        <div class="set-row col"${sp.on ? '' : ' hidden'}><span class="grow">Conjunto de sons<small>${esc(SOUND_PACKS[sp.pack]?.desc || '')}</small></span>
          <div class="chips" role="radiogroup" aria-label="Conjunto de sons">${SOUND_PACK_ORDER.map((id) => `<button type="button" role="radio" aria-checked="${sp.pack === id}" class="chip${sp.pack === id ? ' on' : ''}" data-soundpack="${id}">${esc(SOUND_PACKS[id].name)}</button>`).join('')}</div></div>
        <div class="set-row"${sp.on ? '' : ' hidden'}><span class="grow">Volume<input type="range" min="0.1" max="1" step="0.05" value="${sp.volume}" data-volume aria-label="Volume dos sons"></span><button type="button" class="btn small" data-hear>Ouvir</button></div>
        ${hapticsSupported() || isNative() ? `<label class="set-row">${icon('phone')}<span class="grow">Vibração<small>Um toque leve ao marcar e concluir</small></span>${toggle('haptics', hapticsOn(), 'Vibração')}</label>` : ''}
      </div></section>

      <section class="set-group"><h2>Lembretes</h2><div class="set-list" data-notify>
        <label class="set-row">${icon('bell')}<span class="grow">Lembretes<small>${isNative() ? 'Agendados no próprio celular: funcionam sem internet e com o app fechado' : isDesktop() ? 'Chegam como notificações do sistema enquanto o app estiver na bandeja' : 'No navegador, chegam enquanto o Lida estiver aberto (mesmo em outra aba)'}</small></span>${toggle('notify', np.on, 'Lembretes')}</label>
        <div data-notify-more${np.on ? '' : ' hidden'}>
          <label class="set-row"><span class="grow">Tarefas com horário<small>Com botões Concluir e Lembrar em 1 h</small></span>${toggle('ntasks', np.tasks, 'Lembretes de tarefas')}</label>
          <div class="set-row sub"${np.tasks ? '' : ' hidden'}><span class="grow">Antecedência<small>Padrão; cada tarefa pode ter a sua</small></span><select data-nbefore aria-label="Antecedência dos lembretes">${notify.REMIND_BEFORE.map(([v, l]) => `<option value="${v}"${Number(np.before || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="set-row sub"${np.tasks ? '' : ' hidden'}><span class="grow">Tarefas atrasadas<small>Avisa de novo se continuar aberta</small></span><select data-nlateafter aria-label="Quanto tempo depois avisar do atraso"${np.late ? '' : ' disabled'}>${[15, 30, 60, 120].map((v) => `<option value="${v}"${Number(np.lateAfter || 30) === v ? ' selected' : ''}>${v < 60 ? `${v} min` : `${v / 60} h`} depois</option>`).join('')}</select>${toggleL('nlate', np.late, 'Avisar de tarefas atrasadas')}</div>
          <div class="set-row"><span class="grow">Hábitos pendentes<small>Lista o que falta marcar no dia, para não perder a sequência</small></span><input type="time" value="${esc(np.habitsAt)}" data-habitsat aria-label="Horário do lembrete de hábitos"${np.habits ? '' : ' disabled'}>${toggleL('nhabits', np.habits, 'Lembrete de hábitos')}</div>
          <div class="set-row"><span class="grow">Caixa de entrada<small>Quando houver tarefas sem data nem projeto esperando</small></span><input type="time" value="${esc(np.inboxAt)}" data-inboxat aria-label="Horário do lembrete da caixa de entrada"${np.inbox ? '' : ' disabled'}>${toggleL('ninbox', np.inbox, 'Lembrete da caixa de entrada')}</div>
          <div class="set-row"><span class="grow">Resumo da manhã<small>O que tem para hoje, logo cedo</small></span><input type="time" value="${esc(np.morningAt)}" data-morningat aria-label="Horário do resumo da manhã"${np.morning ? '' : ' disabled'}>${toggleL('nmorning', np.morning, 'Resumo da manhã')}</div>
          <div class="set-row"><span class="grow">Fechamento do dia<small>Um aviso para revisar o dia e planejar o seguinte</small></span><input type="time" value="${esc(np.dailyAt)}" data-dailyat aria-label="Horário do fechamento do dia"${np.daily ? '' : ' disabled'}>${toggleL('ndaily', np.daily, 'Fechamento do dia')}</div>
          <label class="set-row"><span class="grow">Lembrar de beber água<small>A cada ${np.waterEvery} h, das ${esc(np.waterFrom)} às ${esc(np.waterTo)}, até bater a meta. Com botão "Bebi um copo"</small></span>${toggle('nwater', np.water, 'Lembretes de água')}</label>
          <label class="set-row"><span class="grow">Avisar com o app aberto<small>Mostra o lembrete no topo da tela, com os mesmos botões, se você estiver usando o app na hora</small></span>${toggle('ninapp', np.inApp !== false, 'Avisos com o app aberto')}</label>
          <div class="set-row"><span class="grow">Som<small>Campainha de bicicleta${isNative() ? '' : ' (toca com o app aberto)'}</small></span><button type="button" class="btn small" data-bell>${icon('volume')}Ouvir</button></div>
          <div class="set-row" data-perm hidden></div>
          <button type="button" class="set-row" data-test>${icon('bell')}<span class="grow">Enviar um lembrete de teste<small>Chega em 5 segundos</small></span></button>
        </div>
      </div></section>

      ${
        isNative()
          ? `<section class="set-group"><h2>Foco</h2><div class="set-list" data-focusset>
        <label class="set-row">${icon('target')}<span class="grow">Notificação do foco<small>Tarefa em foco, Pomodoro e modo foco ficam numa notificação fixa com a contagem. No Android 16, também como chip na barra de status</small></span>${toggle('nlive', np.live !== false, 'Notificação do foco')}</label>
        <label class="set-row">${icon('timer')}<span class="grow">Relógio flutuante<small data-ovnote>Ao minimizar o Lida com um cronômetro rodando, um relógio fica por cima dos outros apps. Arraste para mover; toque para voltar</small></span>${toggle('noverlay', false, 'Relógio flutuante')}</label>
      </div></section>`
          : ''
      }

      ${
        isLauncher()
          ? `<section class="set-group"><h2>Lida Launcher</h2><div class="set-list">
        <button type="button" class="set-row" data-ln-default>${icon('home')}<span class="grow">Definir como Launcher padrão<small>Escolha o Lida como tela inicial do Android</small></span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row" data-ln-lock>${icon('fingerprint')}<span class="grow">Tela de bloqueio (opcional)<small>Sobre o bloqueio com digital ou tela própria do Lida</small></span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row" data-ln-wb-go>${icon('shieldLock')}<span class="grow">Bem-estar e Limites Hardened<small>Escurecimento gradual, bloqueios, métricas e One UI</small></span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row" data-ln-dict-go>${icon('book')}<span class="grow">Dicionário NLP<small>Atalhos personalizados e palavras aprendidas</small></span>${icon('right', 'sm')}</button>
        <button type="button" class="set-row" data-ln-weather-go>${icon('cloudSun')}<span class="grow">Clima no Resumo<small>Localização automática ou cidade manual</small></span>${icon('right', 'sm')}</button>
      </div></section>`
          : ''
      }

      <section class="set-group"><h2>Sobre</h2><div class="set-list">
        <div class="set-row"><span class="grow">${esc(appName())}<small>Versão ${esc(app.version)}${isNative() ? ' · Android' : isDesktop() ? ' · Desktop' : ''}</small></span><span class="val">${fmtInt(personal.stats().live)} registros</span></div>
        ${essential ? `<button type="button" class="set-row" data-check-update>${icon('download')}<span class="grow">Verificar atualizações<small data-upd-note>Consulta novas versões do Lida Essential no GitHub</small></span>${icon('right', 'sm')}</button>` : ''}
        ${app.demo ? `<button type="button" class="set-row" data-demo>${icon('flask')}<span class="grow">Sair do modo demo<small>Volta para a tela inicial. Os dados de exemplo continuam guardados.</small></span></button>` : ''}
        ${!app.demo ? `<button type="button" class="set-row danger-text" data-exit>${icon(app.mode === 'cloud' ? 'logout' : 'lock')}<span class="grow">${app.mode === 'cloud' ? 'Sair da conta' : 'Bloquear agora'}</span></button>` : ''}
      </div></section>`;

    bind(el, S);
    permRow(el);
  },
};

function bind(el, S) {
  const rerender = () => settingsView.render(el);
  const ap = () => storedAppearance();

  el.querySelectorAll('[data-theme]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.theme;
      if (!themeOwned(id, S)) return toast(THEMES[id]?.unlock?.level ? `Este tema é liberado no nível ${THEMES[id].unlock.level}.` : 'Este tema está à venda na Loja.', THEMES[id]?.unlock?.level ? {} : { action: 'Ver na Loja', onAction: () => app.nav('loja') });
      applyAppearance({ ...ap(), theme: id });
      haptic('tick');
      rerender();
    }),
  );
  el.querySelectorAll('[data-font]').forEach((b) =>
    b.addEventListener('click', () => {
      applyAppearance({ ...ap(), font: b.dataset.font });
      haptic('tick');
      rerender();
    }),
  );
  el.querySelectorAll('[data-size]').forEach((b) =>
    b.addEventListener('click', () => {
      applyAppearance({ ...ap(), size: b.dataset.size });
      rerender();
    }),
  );

  el.querySelector('[data-sound]').onchange = (e) => {
    setSoundPrefs({ on: e.target.checked });
    if (e.target.checked) play('complete');
    rerender();
  };
  el.querySelectorAll('[data-soundpack]').forEach((b) => {
    b.onclick = () => {
      setSoundPrefs({ pack: b.dataset.soundpack });
      play('complete');
      haptic('tick');
      rerender();
    };
  });
  el.querySelector('[data-volume]').onchange = (e) => {
    setSoundPrefs({ volume: Number(e.target.value) });
    play('complete');
  };
  el.querySelector('[data-hear]').onclick = () => {
    play('complete');
    if (isEssential()) {
      setTimeout(() => play('progress', { fraction: 0.7 }), 380);
      setTimeout(() => play('bell'), 800);
    } else {
      setTimeout(() => play('coin'), 450);
      setTimeout(() => play('levelup'), 1000);
    }
  };
  el.querySelector('[data-haptics]')?.addEventListener('change', (e) => {
    setHaptics(e.target.checked);
    if (e.target.checked) haptic('done');
  });

  el.querySelector('[data-mscal]')?.addEventListener('change', async (e) => {
    setCalendarPrefs({ enabled: e.target.checked });
    if (e.target.checked) await syncMicrosoftCalendar({ force: true });
    rerender();
  });
  el.querySelector('[data-mscal-sync]')?.addEventListener('click', async () => {
    const cs = calendarState();
    try {
      if (cs.needsAuth) await reconnectMicrosoftCalendar();
      const r = await syncMicrosoftCalendar({ force: true });
      if (r.needsAuth) {
        await reconnectMicrosoftCalendar();
        await syncMicrosoftCalendar({ force: true });
      }
      toast('Agenda Microsoft atualizada.');
    } catch (e) {
      toast('Não foi possível atualizar o calendário: ' + (e?.message || e));
    }
    rerender();
  });

  el.querySelector('[data-shortcut]')?.addEventListener('click', async () => {
    try {
      const r = await configureDesktopShortcut();
      if (r?.shortcut) toast(`Atalho do widget definido: ${r.shortcut}`);
      rerender();
    } catch (e) {
      toast('Não foi possível alterar o atalho: ' + (e?.message || e));
    }
  });

  el.querySelector('[data-notify]').addEventListener('change', async (e) => {
    const t = e.target;
    if (t.matches('[data-notify]')) {
      if (t.checked) {
        const p = await notify.requestPermission();
        if (p !== 'granted') {
          t.checked = false;
          return toast(p === 'unsupported' ? 'Este navegador não mostra notificações.' : 'Permissão negada. Libere as notificações nas configurações do aparelho.', { ms: 5000 });
        }
      }
      notify.setNotifyPrefs({ on: t.checked });
    } else if (t.matches('[data-ntasks]')) notify.setNotifyPrefs({ tasks: t.checked });
    else if (t.matches('[data-ndaily]')) notify.setNotifyPrefs({ daily: t.checked });
    else if (t.matches('[data-dailyat]')) notify.setNotifyPrefs({ dailyAt: t.value || '21:00' });
    else if (t.matches('[data-nmorning]')) notify.setNotifyPrefs({ morning: t.checked });
    else if (t.matches('[data-morningat]')) notify.setNotifyPrefs({ morningAt: t.value || '08:00' });
    else if (t.matches('[data-nwater]')) notify.setNotifyPrefs({ water: t.checked });
    else if (t.matches('[data-nbefore]')) notify.setNotifyPrefs({ before: Number(t.value) || 0 });
    else if (t.matches('[data-nlate]')) notify.setNotifyPrefs({ late: t.checked });
    else if (t.matches('[data-nlateafter]')) notify.setNotifyPrefs({ lateAfter: Number(t.value) || 30 });
    else if (t.matches('[data-nhabits]')) notify.setNotifyPrefs({ habits: t.checked });
    else if (t.matches('[data-habitsat]')) notify.setNotifyPrefs({ habitsAt: t.value || '19:00' });
    else if (t.matches('[data-ninbox]')) notify.setNotifyPrefs({ inbox: t.checked });
    else if (t.matches('[data-inboxat]')) notify.setNotifyPrefs({ inboxAt: t.value || '10:00' });
    else if (t.matches('[data-ninapp]')) notify.setNotifyPrefs({ inApp: t.checked });
    else return;
    app.actions.reschedule();
    rerender();
  });
  el.querySelector('[data-bell]')?.addEventListener('click', () => play('bike'));
  // Foco (APK): notificação fixa e relógio flutuante.
  const fs = el.querySelector('[data-focusset]');
  if (fs) {
    const ov = fs.querySelector('[data-noverlay]');
    const paintOv = (r) => {
      ov.checked = !!r?.on && !!r?.granted;
      fs.querySelector('[data-ovnote]').textContent = r?.on && !r?.granted ? 'Falta liberar "Sobrepor a outros apps" nas configurações do Android. Depois volte aqui.' : 'Ao minimizar o app com um cronômetro rodando, um relógio fica por cima dos outros apps. Arraste para mover; toque para voltar';
    };
    notify.overlayStatus().then(paintOv);
    fs.addEventListener('change', async (e) => {
      const t = e.target;
      if (t.matches('[data-nlive]')) {
        notify.setNotifyPrefs({ live: t.checked });
        app.actions.syncLive?.();
      } else if (t.matches('[data-noverlay]')) {
        const r = await notify.setOverlay(t.checked);
        if (t.checked && r && !r.granted) toast('Libere "Sobrepor a outros apps" e volte ao app.', { ms: 5000 });
        paintOv(r);
      }
    });
    // Ao voltar das configurações do Android, confere a permissão de novo.
    document.addEventListener('visibilitychange', () => !document.hidden && fs.isConnected && notify.overlayStatus().then(paintOv));
  }
  el.querySelector('[data-test]').onclick = async () => {
    await notify.testNotification();
    toast('Lembrete de teste agendado para daqui a 5 segundos.');
  };

  const savePrefs = async (fields) => {
    const prev = personal.get('prefs');
    await personal.save('prefs', { ...(prev ? stripView(prev) : {}), ...fields }, 'prefs');
  };
  el.querySelectorAll('[data-modus]').forEach((b) =>
    b.addEventListener('click', async () => {
      const k = b.dataset.modus;
      const cur = P().prefs.modus;
      if (cur === k) return;
      if (cur) {
        if (!(P().money.items.changeModus > 0)) return toast('Para trocar de estilo, compre "Novo estilo de jogo" na Loja.', { action: 'Loja', onAction: () => app.nav('loja') });
        if (!(await confirmDialog(`Trocar para ${MODUS[k].name}? Isso usa o seu "Novo estilo de jogo".`, { ok: 'Trocar', title: 'Estilo de jogo' }))) return;
        await personal.saveMany([useItemEvent('changeModus', k)]);
      }
      await savePrefs({ modus: k });
      haptic('done');
      toast(`Estilo: ${MODUS[k].name}. ${MODUS[k].desc}`, { ms: 4500 });
    }),
  );
  el.querySelector('[data-punish]')?.addEventListener('change', (e) => savePrefs({ punishments: e.target.checked }));
  el.querySelectorAll('[data-dayoff]').forEach((c) => (c.onchange = () => savePrefs({ daysOff: [...el.querySelectorAll('[data-dayoff]:checked')].map((x) => Number(x.value)) })));

  el.querySelector('[data-name]').onclick = async () => {
    const v = await promptDialog('Como podemos chamar você?', { label: 'Nome', value: displayName() });
    if (v == null) return;
    const prefs = personal.get('prefs');
    await personal.save('prefs', { ...(prefs ? stripView(prefs) : {}), name: v || undefined }, 'prefs');
  };
  el.querySelectorAll('[data-connect]').forEach((b) => b.addEventListener('click', () => app.actions.connectGoogle(b.dataset.connect)));
  el.querySelector('[data-reqpass]')?.addEventListener('change', (e) => app.actions.setRequirePass(e.target.checked));
  el.querySelector('[data-pass]')?.addEventListener('click', () => app.actions.changePass());
  el.querySelector('[data-demo]')?.addEventListener('click', () => app.actions.toggleDemo());
  el.querySelector('[data-check-update]')?.addEventListener('click', () => runEssentialUpdateCheck(el));
  el.querySelector('[data-exit]')?.addEventListener('click', async () => {
    if (app.mode !== 'cloud') return app.actions.lock();
    if (await confirmDialog('Sair da conta neste aparelho? Os dados locais são apagados daqui, mas continuam salvos na nuvem.', { ok: 'Sair', danger: true, title: 'Sair da conta' })) app.actions.signOut();
  });

  bindDirectSync(el, rerender);
  if (isLauncher()) bindLauncherSettings(el);
}

function bindLauncherSettings(el) {
  el.querySelector('[data-ln-default]')?.addEventListener('click', () => {
    if (!isNative()) return toast('Disponível no APK Lida Launcher.');
    openDefaultLauncherSettings();
  });
  el.querySelector('[data-ln-wb-go]')?.addEventListener('click', () => { location.hash = 'bem-estar'; });
  el.querySelector('[data-ln-dict-go]')?.addEventListener('click', () => openDictionarySheet(P()));
  el.querySelector('[data-ln-weather-go]')?.addEventListener('click', () => openWeatherSheet());
  el.querySelector('[data-ln-lock]')?.addEventListener('click', async () => {
    let mode = 'off';
    if (isNative()) {
      const st = await call('LidaLockScreen', 'getMode');
      if (st?.mode) mode = st.mode;
    }
    sheet({
      title: 'Tela de bloqueio opcional',
      body: `<p class="hint" style="margin-bottom:.75rem">No Android, a impressão digital só funciona quando o bloqueio do sistema está ativo. Escolha o modo que preferir:</p>
        <div class="set-list">
          <button type="button" class="set-row" data-lm="off">${icon('eyeOff')}<span class="grow">Desativada<small>Usa apenas a tela de bloqueio padrão do Android</small></span>${mode === 'off' ? icon('check', 'sm') : ''}</button>
          <button type="button" class="set-row" data-lm="overlay">${icon('fingerprint')}<span class="grow">Sobre o bloqueio do sistema (com digital)<small>Mostra relógio e tarefas do Lida ao acender a tela; mantém 100% da digital e segurança do S10e</small></span>${mode === 'overlay' ? icon('check', 'sm') : ''}</button>
          <button type="button" class="set-row" data-lm="standalone">${icon('lock')}<span class="grow">Tela própria do Lida (sem bloqueio padrão)<small>Sem impressão digital; deslize ou use um PIN simples do Lida</small></span>${mode === 'standalone' ? icon('check', 'sm') : ''}</button>
        </div>`,
      onMount(sEl, close) {
        sEl.querySelectorAll('[data-lm]').forEach((b) => {
          b.onclick = async () => {
            const next = b.dataset.lm;
            if (isNative()) {
              let pin = '';
              if (next === 'standalone') {
                pin = (await promptDialog('PIN opcional de 4 dígitos (deixe vazio para só deslizar)', { label: 'PIN' })) || '';
              }
              await call('LidaLockScreen', 'setMode', { mode: next, pin });
            }
            toast(next === 'off' ? 'Tela de bloqueio do Lida desativada.' : `Modo salvo: ${next === 'overlay' ? 'Sobre o sistema (com digital)' : 'Tela própria do Lida'}.`);
            close();
          };
        });
      },
    });
  });
}

const stripView = (v) => Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'id' && !k.startsWith('_')));

function fmtSyncTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function directSyncSummary() {
  const ls = getLocalSyncState();
  if (isDesktop()) {
    const hs = ls.hostStatus;
    const usbNote = hs?.usbDevices?.length
      ? `USB pronto (${hs.usbDevices.length} celular)`
      : hs?.adbFound
        ? 'USB pronto (conecte o celular com Depuração USB)'
        : 'USB: instale o ADB (Android Platform-Tools) para usar via cabo';
    const btNote = hs?.btAvailable ? 'Bluetooth ativo' : 'Bluetooth indisponível';
    const lanNote = hs?.port ? `Rede local :${hs.port}` : 'Rede local';
    const sub = [usbNote, btNote, lanNote].join(' · ');
    if (ls.connected) {
      const via = TRANSPORT_LABEL[ls.transport] || 'Direto';
      return { state: 'on', title: `Conectado a ${ls.peerName || 'celular'} · ${via}`, sub };
    }
    return { state: 'off', title: 'Aguardando dispositivo pareado', sub };
  }
  const cfg = getLocalSyncConfig();
  if (!cfg) {
    return { state: 'off', title: 'Nenhum computador pareado', sub: 'Sincronize direto com o Lida Essential no PC via cabo USB, Bluetooth ou rede local — sem nuvem nem OAuth.' };
  }
  const last = fmtSyncTime(ls.lastSyncAt || cfg.lastSyncAt);
  const sub = ls.error
    ? ls.error
    : last
      ? `Última sinc.: ${last} · Edições e exclusões offline se mesclam sem conflito`
      : 'Edições e exclusões offline se mesclam sem conflito ao reconectar';
  if (ls.syncing) return { state: 'syncing', title: `Sincronizando com ${cfg.name}…`, sub };
  if (ls.connected) {
    const via = TRANSPORT_LABEL[ls.transport] || 'Direto';
    return { state: 'on', title: `Conectado a ${cfg.name} · ${via}`, sub };
  }
  return { state: 'off', title: `Desconectado de ${cfg.name}`, sub };
}

function renderDirectSyncSection() {
  const s = directSyncSummary();
  if (isDesktop()) {
    return `<section class="set-group" data-p2p-sec><h2>Sincronização direta (sem nuvem)</h2><div class="set-list">
      <div class="set-row" data-p2p-status>
        <span class="p2p-dot" data-s="${s.state}" aria-hidden="true"></span>
        <span class="grow"><span data-p2p-title>${esc(s.title)}</span><small data-p2p-sub>${esc(s.sub)}</small></span>
      </div>
      <button type="button" class="set-row" data-p2p-qr>${icon('qr')}<span class="grow">Parear celular (QR Code)<small>Leia no Lida Essential do celular para sincronizar via USB, Bluetooth ou rede local</small></span>${icon('right', 'sm')}</button>
    </div></section>`;
  }
  const cfg = getLocalSyncConfig();
  if (!cfg) {
    return `<section class="set-group" data-p2p-sec><h2>Sincronização direta (sem nuvem)</h2><div class="set-list">
      <div class="set-row" data-p2p-status>
        <span class="p2p-dot" data-s="${s.state}" aria-hidden="true"></span>
        <span class="grow"><span data-p2p-title>${esc(s.title)}</span><small data-p2p-sub>${esc(s.sub)}</small></span>
      </div>
      <button type="button" class="set-row" data-p2p-scan>${icon('qr')}<span class="grow">Escanear QR Code do computador<small>Abra Ajustes → Parear celular no Lida Essential do PC</small></span>${icon('right', 'sm')}</button>
      <button type="button" class="set-row" data-p2p-paste>${icon('copy')}<span class="grow">Colar código de pareamento<small>Alternativa sem câmera</small></span>${icon('right', 'sm')}</button>
    </div></section>`;
  }
  const mode = cfg.mode || 'auto';
  return `<section class="set-group" data-p2p-sec><h2>Sincronização direta (sem nuvem)</h2><div class="set-list">
    <div class="set-row" data-p2p-status>
      <span class="p2p-dot" data-s="${s.state}" aria-hidden="true"></span>
      <span class="grow"><span data-p2p-title>${esc(s.title)}</span><small data-p2p-sub>${esc(s.sub)}</small></span>
    </div>
    <div class="set-row"><span class="grow">Modo de conexão<small>USB usa cabo com Depuração USB; Bluetooth usa pareamento do sistema</small></span>
      <select data-p2p-mode aria-label="Modo de conexão">
        <option value="auto"${mode === 'auto' ? ' selected' : ''}>Automático (USB → Rede → BT)</option>
        <option value="usb"${mode === 'usb' ? ' selected' : ''}>Somente USB</option>
        <option value="bluetooth"${mode === 'bluetooth' ? ' selected' : ''}>Somente Bluetooth</option>
        <option value="lan"${mode === 'lan' ? ' selected' : ''}>Somente Rede local</option>
      </select>
    </div>
    ${btPluginAvailable() ? `<button type="button" class="set-row" data-p2p-bt>${icon('phone')}<span class="grow">Computador no Bluetooth<small>${cfg.bt ? `Endereço selecionado: ${esc(cfg.bt)}` : 'Escolha o computador pareado no Bluetooth do Android'}</small></span>${icon('right', 'sm')}</button>` : ''}
    <button type="button" class="set-row" data-p2p-sync>${icon('refresh')}<span class="grow">Sincronizar agora<small>Envia e recebe alterações e exclusões (tombstones)</small></span>${icon('right', 'sm')}</button>
    <button type="button" class="set-row danger-text" data-p2p-unpair>${icon('trash')}<span class="grow">Desparear computador<small>Seus dados locais continuam salvos neste aparelho</small></span></button>
  </div></section>`;
}

function bindDirectSync(el, rerender) {
  const sec = el.querySelector('[data-p2p-sec]');
  if (!sec) return;
  const paint = () => {
    if (!sec.isConnected) return unsub();
    const s = directSyncSummary();
    const dot = sec.querySelector('[data-p2p-status] .p2p-dot');
    const t = sec.querySelector('[data-p2p-title]');
    const sub = sec.querySelector('[data-p2p-sub]');
    if (dot) dot.dataset.s = s.state;
    if (t) t.textContent = s.title;
    if (sub) sub.textContent = s.sub;
  };
  const unsub = onLocalSync(paint);
  if (isDesktop()) refreshHostStatus().then(paint).catch(() => {});

  sec.querySelector('[data-p2p-qr]')?.addEventListener('click', () => openDesktopPairSheet(rerender));
  sec.querySelector('[data-p2p-scan]')?.addEventListener('click', async () => {
    const parsed = await scanQR({
      title: 'Parear com o computador',
      validate: parsePairCode,
      invalidMsg: 'Esse QR Code não é de pareamento do Lida.',
    });
    if (!parsed) return;
    await pairWithDesktop(parsed);
    toast(`Pareado com ${parsed.name}.`);
    rerender();
  });
  sec.querySelector('[data-p2p-paste]')?.addEventListener('click', async () => {
    const raw = await promptDialog('Cole o código de pareamento exibido no Lida Essential do computador:', {
      label: 'Código de pareamento',
      ok: 'Parear',
    });
    if (!raw) return;
    const parsed = parsePairCode(raw);
    if (!parsed) return toast('Código de pareamento inválido.');
    await pairWithDesktop(parsed);
    toast(`Pareado com ${parsed.name}.`);
    rerender();
  });
  sec.querySelector('[data-p2p-mode]')?.addEventListener('change', (e) => {
    updateLocalSyncConfig({ mode: e.target.value });
    syncLocalNow({ silent: true });
    paint();
  });
  sec.querySelector('[data-p2p-bt]')?.addEventListener('click', () => openBtPickerSheet(rerender));
  sec.querySelector('[data-p2p-sync]')?.addEventListener('click', async () => {
    const r = await syncLocalNow({ silent: false });
    if (r?.ok) toast(`Sincronizado via ${TRANSPORT_LABEL[r.via] || 'conexão direta'}.`);
    else toast(r?.error || 'Computador não encontrado agora. Conecte o cabo USB ou o Bluetooth.');
    paint();
  });
  sec.querySelector('[data-p2p-unpair]')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Desparear este aparelho do computador? Os dados locais não serão apagados.', { ok: 'Desparear', danger: true, title: 'Desparear' }))) return;
    unpairDesktop();
    toast('Computador despareado.');
    rerender();
  });
}

async function openDesktopPairSheet(rerender) {
  const hs = (await refreshHostStatus()) || getLocalSyncState().hostStatus;
  if (!hs?.pairCode) return toast('Servidor de sincronização direta ainda iniciando. Tente em instantes.');
  const svg = await qrSvg(hs.pairCode);
  sheet({
    title: 'Parear celular',
    body: `<div class="p2p-qr">${svg}</div>
      <p class="sheet-text">No celular, abra o <b>Lida Essential</b> → <b>Ajustes</b> → <b>Escanear QR Code do computador</b>.</p>
      <p class="sheet-text muted">• <b>USB:</b> ligue a Depuração USB no Android e conecte o cabo.<br>• <b>Bluetooth:</b> pareie o celular no Bluetooth do Windows e escolha o PC nos Ajustes do celular.<br>• <b>Rede local:</b> basta ambos estarem no mesmo Wi-Fi ou tethering USB.</p>
      <div class="sheet-actions">
        <button type="button" class="btn ghost" data-rot>${icon('refresh')}Novo código</button>
        <button type="button" class="btn primary" data-copy>${icon('copy')}Copiar código</button>
      </div>`,
    onMount(el, close) {
      el.querySelector('[data-copy]').onclick = async () => {
        try {
          await navigator.clipboard.writeText(hs.pairCode);
          toast('Código de pareamento copiado.');
        } catch {
          toast('Não foi possível copiar automaticamente.');
        }
      };
      el.querySelector('[data-rot]').onclick = async () => {
        if (!(await confirmDialog('Gerar um novo código desconecta celulares pareados anteriormente. Continuar?', { ok: 'Gerar novo', danger: true, title: 'Novo código' }))) return;
        await rotateHostToken();
        close();
        toast('Novo código gerado.');
        rerender();
        openDesktopPairSheet(rerender);
      };
    },
  });
}

async function openBtPickerSheet(rerender) {
  const devices = await btListPaired();
  if (!devices.length) {
    return toast('Nenhum dispositivo Bluetooth pareado encontrado. Pareie o PC nas configurações do Android primeiro.', { ms: 5000 });
  }
  const cur = getLocalSyncConfig()?.bt || '';
  sheet({
    title: 'Escolher computador (Bluetooth)',
    body: `<div class="set-list">${devices
      .map(
        (d) =>
          `<button type="button" class="set-row" data-pick="${esc(d.address)}"><span class="grow">${esc(d.name || d.address)}<small>${esc(d.address)}</small></span>${cur === d.address ? icon('check') : ''}</button>`,
      )
      .join('')}</div>`,
    onMount(el, close) {
      el.querySelectorAll('[data-pick]').forEach((b) => {
        b.onclick = () => {
          updateLocalSyncConfig({ bt: b.dataset.pick });
          close();
          toast('Computador Bluetooth selecionado.');
          syncLocalNow({ silent: true });
          rerender();
        };
      });
    },
  });
}

// Estado da permissão e, no Android 12+, dos alarmes exatos.
async function permRow(el) {
  const row = el.querySelector('[data-perm]');
  if (!row || !notify.notifyPrefs().on) return;
  const p = await notify.permission();
  const exact = await notify.exactAlarm();
  if (p !== 'granted') {
    row.hidden = false;
    row.innerHTML = `${icon('info')}<span class="grow">Notificações bloqueadas<small>Libere as notificações nas configurações do ${isNative() ? 'Android' : 'navegador'}.</small></span>`;
  } else if (exact === 'denied') {
    row.hidden = false;
    row.innerHTML = `${icon('info')}<span class="grow">Horário aproximado<small>Sem a permissão "Alarmes e lembretes", o Android pode atrasar os lembretes em alguns minutos.</small></span><button type="button" class="btn small" data-exact>Permitir</button>`;
    row.querySelector('[data-exact]').onclick = () => notify.openExactAlarmSettings();
  }
}

async function runEssentialUpdateCheck(el) {
  const note = el.querySelector('[data-upd-note]');
  if (note) note.textContent = 'Verificando novas versões…';
  const r = await checkEssentialUpdate();
  if (!r?.ok) {
    if (note) note.textContent = r?.error || 'Falha ao verificar atualizações.';
    return toast(r?.error || 'Não foi possível verificar atualizações agora.');
  }
  if (!r.hasUpdate) {
    if (note) note.textContent = `Você já está na versão mais recente (${r.current || app.version}).`;
    return toast('Você já está na versão mais recente do Lida Essential.');
  }
  if (note) note.textContent = `Nova versão disponível: ${r.latest}`;
  openUpdateSheet(r);
}

function openUpdateSheet(info) {
  const sizeMb = info.assetSize ? ` (${(info.assetSize / (1024 * 1024)).toFixed(1)} MB)` : '';
  const isWinAuto = info.platform === 'windows' && info.canInstall;
  const isApk = info.platform === 'android' && info.assetUrl;
  const isWeb = info.platform === 'web';
  const primaryLabel = isWinAuto
    ? `Baixar e instalar${sizeMb}`
    : isApk
      ? `Baixar APK${sizeMb}`
      : isWeb
        ? 'Atualizar agora'
        : 'Abrir página da versão';
  const hint = isWinAuto
    ? 'O Lida Essential vai baixar o pacote, fechar automaticamente, substituir os arquivos e reabrir já atualizado. Seus dados continuam intactos.'
    : isApk
      ? 'O novo APK será baixado para instalar por cima do atual sem perder nenhum dado.'
      : isWeb
        ? 'Recarrega o aplicativo com a nova versão em cache.'
        : 'Baixe a nova versão na página oficial da Release no GitHub.';

  sheet({
    title: `Nova versão ${info.latest}`,
    body: `<p class="sheet-text">Versão atual: <b>${esc(info.current || app.version)}</b> → Nova: <b>${esc(info.latest)}</b></p>
      <p class="sheet-text muted" data-upd-status>${esc(hint)}</p>
      ${info.notes ? `<pre class="upd-notes">${esc(info.notes)}</pre>` : ''}
      <div class="sheet-actions">
        <button type="button" class="btn ghost" data-no>Depois</button>
        <button type="button" class="btn primary" data-go>${icon('download')}${esc(primaryLabel)}</button>
      </div>`,
    onMount(el, close) {
      el.querySelector('[data-no]').onclick = close;
      const btn = el.querySelector('[data-go]');
      const st = el.querySelector('[data-upd-status]');
      btn.onclick = async () => {
        btn.disabled = true;
        if (isWinAuto) {
          btn.textContent = 'Baixando e preparando…';
          if (st) st.textContent = 'Baixando pacote de atualização do GitHub. Aguarde — o aplicativo vai reiniciar sozinho.';
        }
        const res = await applyEssentialUpdate(info);
        if (!res?.ok) {
          btn.disabled = false;
          btn.textContent = primaryLabel;
          if (st) st.textContent = res?.error || 'Não foi possível aplicar a atualização.';
          return toast(res?.error || 'Falha ao atualizar.');
        }
        if (res.installing) {
          if (st) st.textContent = 'Atualização pronta! Fechando o Lida Essential para instalar e reabrir…';
          toast('Instalando atualização… o Lida Essential vai reiniciar em instantes.');
        } else if (res.opened) {
          close();
          toast(isApk ? 'Download do novo APK iniciado.' : 'Página da nova versão aberta.');
        }
      };
    },
  });
}
