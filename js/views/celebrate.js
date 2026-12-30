// Retorno de uma conquista: aviso com a recompensa, moedas, subida de nível e presentes do nível.
import { fmtInt, plural } from '../lib/util.js';
import { toast } from '../ui/ui.js';
import { play } from '../core/sound.js';
import { levelUp } from '../ui/reward.js';
import { isLauncher } from '../flavor.js';
import { levelTitle } from '../core/model.js';

function emitLauncherAchievement(detail) {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('lida:achievement', { detail }));
  } catch {
    /* ambiente sem DOM */
  }
}

// res: resultado de game.commit (levelUp, cards, vouchers). reward: { xp, gold, parts }.
export function celebrate(label, reward, res = {}, { undo } = {}) {
  const r = reward || {};
  const bits = [];
  if (r.xp) bits.push(`${r.xp > 0 ? '+' : ''}${fmtInt(r.xp)} XP`);
  if (r.gold) bits.push(`${r.gold > 0 ? '+' : ''}${fmtInt(r.gold)} de ouro`);
  const extra = r.parts?.length ? ` (${r.parts.join(', ')})` : '';
  const msg = bits.length ? `${label} · ${bits.join(', ')}${extra}` : label;
  if (isLauncher()) {
    // Exatamente um único toast discreto ao concluir algo; nível sobe em pílula sutil sem modal gigante
    toast(msg, undo ? { action: 'Desfazer', onAction: undo, ms: 3200, single: true } : { ms: 2800, single: true });
    if (res.levelUp) {
      emitLauncherAchievement({ kind: 'levelup', title: `Nível ${res.levelUp} · ${levelTitle(res.levelUp)}`, sub: giftText(res) || '' });
      setTimeout(() => play('levelup'), 220);
    } else if (r.xp > 0 || r.gold > 0) {
      setTimeout(() => play('coin'), 180);
    }
    return;
  }
  toast(msg, undo ? { action: 'Desfazer', onAction: undo } : {});
  if (res.levelUp) setTimeout(() => levelUp(res.levelUp, res), 450);
  else if (r.xp > 0 || r.gold > 0) setTimeout(() => play('coin'), 260);
}

export const giftText = (res) => [res.cards ? plural(res.cards, 'Carta da Sorte', 'Cartas da Sorte') : '', res.vouchers ? plural(res.vouchers, 'voucher', 'vouchers') : ''].filter(Boolean).join(' e ');
