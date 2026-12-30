// Tela dedicada a Widgets Android via AppWidgetHost nativo (LidaWidgetHostPlugin).
import { call, isNative, plugin } from '../native.js';
import { esc } from '../lib/util.js';
import { icon, sheet, toast, empty } from '../ui/ui.js';

let hostVisible = false;
let listenerBound = false;

export function syncWidgetHostBounds(pageEl, active) {
  if (!isNative()) return;
  const shouldShow = active && !document.body.classList.contains('has-sheet') && !document.querySelector('.la-folder-popup-wrap, .ln-rest-wrap, .ln-ob-wrap');
  const slot = pageEl?.querySelector('[data-widget-slot]');
  if (!shouldShow || !slot) {
    if (hostVisible) {
      hostVisible = false;
      call('LidaWidgetHost', 'setVisible', { visible: false }).catch(() => {});
    }
    return;
  }
  const rect = slot.getBoundingClientRect();
  hostVisible = true;
  call('LidaWidgetHost', 'setVisible', {
    visible: true,
    topPx: Math.max(0, Math.round(rect.top * (window.devicePixelRatio || 1))),
    bottomPx: Math.max(0, Math.round((window.innerHeight - rect.bottom) * (window.devicePixelRatio || 1))),
  }).catch(() => {});
}

export const widgetsView = {
  title: 'Widgets',
  sub: () => 'Tela dedicada',
  async render(el) {
    if (isNative() && !listenerBound) {
      listenerBound = true;
      plugin('LidaWidgetHost')?.addListener('widgetsChanged', () => {
        if (el.isConnected) widgetsView.render(el);
      });
      plugin('LidaWidgetHost')?.addListener('widgetError', (e) => {
        toast(e?.error || 'Não foi possível adicionar o widget.', { single: true });
      });
    }
    let widgets = [];
    if (isNative()) {
      const r = await call('LidaWidgetHost', 'listWidgets');
      widgets = Array.isArray(r?.widgets) ? r.widgets : [];
    }
    el.innerHTML = `
      <div class="la-head">
        <div>
          <h2>Widgets</h2>
          <p class="hint">Widgets Android em espaço próprio</p>
        </div>
        <div class="la-actions">
          <button type="button" class="icon-btn" data-w-manage title="Gerenciar widgets" aria-label="Gerenciar widgets">${icon('sliders')}</button>
          <button type="button" class="icon-btn la-add-btn" data-w-add title="Adicionar widget" aria-label="Adicionar widget">${icon('plus')}</button>
        </div>
      </div>
      <div class="widget-slot" data-widget-slot>
        ${!isNative()
          ? empty({ ic: 'widgets', title: 'Widgets Android', text: 'Disponível no APK Lida Launcher.' })
          : !widgets.length
            ? empty({ ic: 'widgets', title: 'Nenhum widget ainda', text: 'Toque em + para adicionar widgets de qualquer app instalado.' })
            : ''
        }
      </div>`;

    const addWidget = async () => {
      if (!isNative()) return toast('Disponível no APK Lida Launcher.');
      await call('LidaWidgetHost', 'pickWidget');
    };
    el.querySelector('[data-w-add]')?.addEventListener('click', addWidget);
    el.querySelector('[data-w-manage]')?.addEventListener('click', () => manageWidgetsSheet(el));
  },
};

async function manageWidgetsSheet(parentEl) {
  if (!isNative()) return toast('Disponível no APK Lida Launcher.');
  const r = await call('LidaWidgetHost', 'listWidgets');
  const widgets = Array.isArray(r?.widgets) ? r.widgets : [];
  sheet({
    title: 'Gerenciar widgets',
    body: widgets.length
      ? `<div class="set-list">${widgets
          .map(
            (w) => `<div class="set-row">
              <span class="grow">${esc(w.label || `Widget #${w.id}`)}<small>${w.heightDp || 160}dp</small></span>
              <button type="button" class="btn small ghost" data-wsize="${w.id}" data-h="120">P</button>
              <button type="button" class="btn small ghost" data-wsize="${w.id}" data-h="200">M</button>
              <button type="button" class="btn small ghost" data-wsize="${w.id}" data-h="320">G</button>
              <button type="button" class="icon-btn danger-text" data-wdel="${w.id}" aria-label="Remover">${icon('trash', 'sm')}</button>
            </div>`,
          )
          .join('')}</div>`
      : '<p class="hint">Nenhum widget adicionado.</p>',
    onMount(sEl, close) {
      sEl.querySelectorAll('[data-wsize]').forEach((b) => {
        b.onclick = async () => {
          await call('LidaWidgetHost', 'resizeWidget', { id: Number(b.dataset.wsize), heightDp: Number(b.dataset.h) });
          close();
          widgetsView.render(parentEl);
        };
      });
      sEl.querySelectorAll('[data-wdel]').forEach((b) => {
        b.onclick = async () => {
          await call('LidaWidgetHost', 'removeWidget', { id: Number(b.dataset.wdel) });
          close();
          widgetsView.render(parentEl);
        };
      });
    },
  });
}
