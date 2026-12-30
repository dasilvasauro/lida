// Testes unitários do Lida Launcher (base v3 completa).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage ??= (() => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
})();
globalThis.matchMedia ??= () => ({ matches: false, addEventListener: () => {} });

const { FLAVOR, isLauncher, setLauncherForTest } = await import('../js/flavor.js');
const { THEMES, isFreeTheme, FONTS, FONT_ORDER, resolveTheme, defaultGlassPrefs, WALLPAPER_PRESETS } = await import('../js/ui/theme.js');
const { ALL_PAGES, defaultPagesConfig, movePage, togglePageHidden, activePagesList } = await import('../js/core/launcher-pages.js');
const { parseNatural, normalizeSpokenPt, createDictionary, setAlias, removeAlias, learnFromTask, rejectSuggestion, listLearnedRules } = await import('../js/core/nlp.js');
const { evalCalc, stopwatchTotalMs, fmtMs, defaultPomo, nextPomoPhase, loadStandaloneAlarms, saveStandaloneAlarms, createAlarm, fmtAlarmTime } = await import('../js/core/toolkit.js');
const { defaultAppsConfig, addPinnedApp, removePinnedApp, renameAppAlias, createFolder, setFolderColor, setDisplayMode, moveAppToFolder, deleteFolder, groupedApps, displayAppName } = await import('../js/core/launcher-apps.js');
const { defaultRule, defaultTimeControlPrefs, loadProtectedBankApps, saveProtectedBankApps, computeDimState, isInSchedule, isStrictActive, MAX_DIM_ALPHA } = await import('../js/core/wellbeing.js');
const { defaultRestPrefs, REST_CLOCK_STYLES, timeInWordsPt, validateRestSecret, setRestLock, verifyRestSecret, hasRestLockConfigured } = await import('../js/core/rest.js');

test('flavor: helpers do Launcher preservam comportamento padrão', () => {
  assert.equal(typeof FLAVOR, 'string');
  setLauncherForTest(true);
  assert.equal(isLauncher(), true);
  assert.equal(resolveTheme('sistema'), 'escurissimo');
  setLauncherForTest(false);
  assert.equal(isLauncher(), false);
  assert.equal(resolveTheme('sistema'), 'grafite');
});

test('temas e fonte: Claríssimo, Escuríssimo e Nativa do celular', () => {
  assert.equal(THEMES.clarissimo.bg, '#ffffff');
  assert.equal(THEMES.escurissimo.bg, '#000000');
  assert.equal(isFreeTheme('clarissimo'), true);
  assert.equal(isFreeTheme('escurissimo'), true);
  assert.equal(FONT_ORDER[0], 'sistema');
  assert.ok(FONTS.sistema.name.includes('Nativa'));
  assert.equal(defaultGlassPrefs().bgMode, 'rest');
  assert.ok(Object.keys(WALLPAPER_PRESETS).length >= 5);
});

test('launcher-pages: ordenação e ocultação (sem página apps e sem ocultar hoje)', () => {
  let cfg = defaultPagesConfig();
  assert.ok(ALL_PAGES.length >= 7);
  assert.equal(ALL_PAGES.some((p) => p.id === 'apps'), false);
  cfg = movePage(cfg, 'toolkit', -1);
  assert.equal(cfg.order[1], 'toolkit');
  cfg = togglePageHidden(cfg, 'hoje');
  assert.equal(cfg.hidden.includes('hoje'), false);
  cfg = togglePageHidden(cfg, 'loja');
  assert.equal(cfg.hidden.includes('loja'), true);
  assert.equal(activePagesList(cfg).some((p) => p.id === 'loja'), false);
});

test('nlp: português natural, voz falada e aprendizado com rejeição', () => {
  assert.equal(normalizeSpokenPt('reunião duas e meia da tarde vinte minutos'), 'reunião 14:30 20 minutos');
  let r = parseNatural('pagar aluguel todo dia 5 de todo mês', { today: '2026-12-10' });
  assert.equal(r.recurrence?.type, 'monthly');
  assert.equal(r.recurrence?.dayOfMonth, 5);

  r = parseNatural('reunião amanhã 14h p1 #Trabalho', {
    today: '2026-12-10',
    projects: [{ id: 'proj1', name: 'Trabalho' }],
    tags: [],
  });
  assert.equal(r.due, '2026-12-11');
  assert.equal(r.time, '14:00');
  assert.equal(r.priority, 'P1');
  assert.equal(r.projectId, 'proj1');

  let dict = createDictionary();
  dict = setAlias(dict, 'academia', { time: '07:00', priority: 'P2' });
  const r2 = parseNatural('academia hoje', { today: '2026-12-10', dictionary: dict });
  assert.equal(r2.time, '07:00');
  assert.equal(r2.priority, 'P2');
  dict = removeAlias(dict, 'academia');

  dict = learnFromTask(dict, { title: 'meditar', time: '06:30' });
  dict = learnFromTask(dict, { title: 'meditar', time: '06:30' });
  dict = learnFromTask(dict, { title: 'meditar', time: '06:30' });
  assert.ok(listLearnedRules(dict).some((x) => x.token === 'meditar'));
  dict = rejectSuggestion(dict, 'meditar', 'time');
  assert.equal(listLearnedRules(dict).some((x) => x.token === 'meditar'), false);
});

test('toolkit: calculadora, cronômetro com startedAt=0, pomodoro e alarmes', () => {
  localStorage.clear();
  assert.deepEqual(evalCalc('2 + 3 * 4'), { ok: true, value: 14 });
  assert.deepEqual(evalCalc('sqrt(81)'), { ok: true, value: 9 });
  assert.equal(evalCalc('10 / 0').ok, false);

  assert.equal(stopwatchTotalMs({ running: true, elapsedMs: 500, startedAt: 0 }, 1500), 2000);
  assert.equal(fmtMs(65430, { showMs: true }), '01:05.43');

  assert.equal(nextPomoPhase({ ...defaultPomo(), phase: 'work', completedRounds: 0 }).phase, 'short');
  assert.equal(nextPomoPhase({ ...defaultPomo(), phase: 'work', completedRounds: 3 }).phase, 'long');

  const a = createAlarm({ hour: 7, minute: 30, label: 'Acordar' });
  assert.equal(fmtAlarmTime(a), '07:30');
  saveStandaloneAlarms([a]);
  assert.equal(loadStandaloneAlarms().length, 1);
  saveStandaloneAlarms([]);
  assert.equal(loadStandaloneAlarms().length, 0);
});

test('launcher-apps: pastas, renomear estilo Niagara e remoção', () => {
  let cfg = defaultAppsConfig();
  cfg = addPinnedApp(cfg, { packageName: 'com.whatsapp', label: 'WhatsApp' });
  cfg = renameAppAlias(cfg, 'com.whatsapp', 'Comunicação');
  assert.equal(displayAppName(cfg.pinned[0]), 'Comunicação');
  cfg = createFolder(cfg, 'Social', '#7C8CFF');
  const fid = cfg.folders[0].id;
  assert.equal(cfg.folders[0].color, '#7C8CFF');
  cfg = setFolderColor(cfg, fid, '#5FE3B5');
  assert.equal(cfg.folders[0].color, '#5FE3B5');
  cfg = setDisplayMode(cfg, 'watch');
  assert.equal(cfg.displayMode, 'watch');
  cfg = moveAppToFolder(cfg, 'com.whatsapp', fid);
  assert.equal(groupedApps(cfg).folders[0].apps.length, 1);
  cfg = deleteFolder(cfg, fid);
  assert.equal(cfg.pinned[0].folderId, null);
  cfg = removePinnedApp(cfg, 'com.whatsapp');
  assert.equal(cfg.pinned.length, 0);
});

test('wellbeing: escurecimento gradual, bloqueio, agenda e modo estrito', () => {
  const rule = { ...defaultRule('com.social', 'Social'), sessionLimitMin: 10, dimDurationSec: 60, cooldownMin: 15 };
  assert.equal(computeDimState({ sessionElapsedSec: 300, dailyUsedSec: 300, rule }).state, 'ok');
  const mid = computeDimState({ sessionElapsedSec: 570, dailyUsedSec: 570, rule });
  assert.equal(mid.state, 'dimming');
  assert.ok(mid.alpha > 0.4 && mid.alpha < MAX_DIM_ALPHA);
  assert.equal(computeDimState({ sessionElapsedSec: 600, dailyUsedSec: 600, rule }).state, 'blocked');
  assert.equal(isInSchedule([{ start: '23:00', end: '07:00', days: [1] }], new Date('2026-12-08T02:00:00')), true);
  assert.equal(isStrictActive({ strictModeUntil: Date.now() + 5000 }), true);
  assert.equal(rule.displayMode, 'default');
  const tc = defaultTimeControlPrefs();
  assert.equal(tc.enabled, true);
  assert.equal(tc.useAsNotificationChannel, true);
  assert.equal(tc.defaultDisplayMode, 'remaining');
  saveProtectedBankApps(['com.cooperativa.pix', 'com.cooperativa.pix']);
  assert.deepEqual(loadProtectedBankApps(), ['com.cooperativa.pix']);
});

test('rest: estilos de relógio, hora escrita em PT e segurança independente', async () => {
  localStorage.clear();
  const defs = defaultRestPrefs();
  assert.equal(defs.biometric, true);
  assert.equal(defs.lockOnScreenWake, false);
  assert.equal(defs.powerRestEnabled, false);
  assert.equal(defs.blurPhoto, false);
  assert.equal(defs.doubleTapRest, true);
  assert.equal(defs.clockStyle, 'digital');
  assert.equal(defs.aodBrightnessMode, 'sensor');
  assert.equal(REST_CLOCK_STYLES.length, 10);

  assert.equal(timeInWordsPt(0, 0).main, 'meia-noite em ponto');
  assert.equal(timeInWordsPt(2, 41).main, 'duas e quarenta e um');
  assert.equal(timeInWordsPt(2, 41).period, 'da madrugada');
  assert.equal(timeInWordsPt(12, 30).main, 'meio-dia e meia');
  assert.equal(timeInWordsPt(14, 45).main, 'quinze para as três');
  assert.equal(timeInWordsPt(14, 45).period, 'da tarde');
  assert.equal(timeInWordsPt(20, 5).main, 'oito e cinco');
  assert.equal(timeInWordsPt(20, 5).period, 'da noite');

  assert.equal(validateRestSecret('pin', '12').ok, false);
  assert.equal(validateRestSecret('pin', '12345678').ok, true);
  assert.equal(validateRestSecret('pattern', '0-1').ok, false);
  assert.equal(validateRestSecret('pattern', '0-1-4-8').ok, true);
  assert.equal(validateRestSecret('password', 'ab').ok, false);

  const pinPrefs = await setRestLock('pin', '258096');
  assert.equal(hasRestLockConfigured(pinPrefs), true);
  assert.equal(await verifyRestSecret(pinPrefs, '258096'), true);
  assert.equal(await verifyRestSecret(pinPrefs, '000000'), false);

  const patPrefs = await setRestLock('pattern', '0-4-8');
  assert.equal(await verifyRestSecret(patPrefs, '0-4-8'), true);
  assert.equal(await verifyRestSecret(patPrefs, '0-1-2'), false);

  const pwdPrefs = await setRestLock('password', 'minha frase secreta!');
  assert.equal(await verifyRestSecret(pwdPrefs, 'minha frase secreta!'), true);
  assert.equal(await verifyRestSecret(pwdPrefs, 'errada'), false);

  // Migração legada: lockOnScreenWake=true ou powerRestMode ativo vira powerRestEnabled=true
  const { loadRestPrefs } = await import('../js/core/rest.js');
  localStorage.setItem('lida.rest.prefs.v1', JSON.stringify({ lockOnScreenWake: true }));
  assert.equal(loadRestPrefs().powerRestEnabled, true);
  localStorage.setItem('lida.rest.prefs.v1', JSON.stringify({ powerRestMode: 'immediate' }));
  assert.equal(loadRestPrefs().powerRestEnabled, true);
});

test('importação dinâmica de settings e launcher sem erro TDZ circular', async () => {
  globalThis.window ??= globalThis;
  globalThis.document ??= {
    body: { classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} } },
    documentElement: { classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} }, style: { setProperty: () => {}, removeProperty: () => {} }, dataset: {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({ classList: { add: () => {}, remove: () => {} }, style: {}, addEventListener: () => {}, appendChild: () => {}, querySelector: () => null, querySelectorAll: () => [] }),
  };

  const s = await import('../js/views/settings.js');
  const l = await import('../js/views/launcher.js');
  assert.ok(s.settingsView);
  assert.equal(typeof l.mountLauncherShell, 'function');
  assert.equal(typeof l.homeCoachMessage, 'function');
  assert.ok(l.homeCoachMessage({ done: 0, total: 5, hour: 9, name: 'Bruno' }).includes('Bruno'));
  assert.ok(l.homeCoachMessage({ done: 5, total: 5, hour: 17, name: 'Bruno' }).toLowerCase().includes('tranquilidade'));
});
