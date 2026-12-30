// Retorno de uma conquista: aviso com a recompensa, moedas, subida de nível e presentes do nível.
import { fmtInt, plural } from '../lib/util.js';
import { toast } from '../ui/ui.js';
import { play } from '../core/sound.js';
import { levelUp } from '../ui/reward.js';
import { isEssential, isLauncher } from '../edition.js';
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
  if (isEssential()) {
    toast(label, undo ? { action: 'Desfazer', onAction: undo } : {});
    return;
  }
  const r = reward || {};
  const bits = [];
  if (r.xp) bits.push(`${r.xp > 0 ? '+' : ''}${fmtInt(r.xp)} XP`);
  if (r.gold) bits.push(`${r.gold > 0 ? '+' : ''}${fmtInt(r.gold)} de ouro`);
  const extra = r.parts?.length ? ` (${r.parts.join(', ')})` : '';
  if (isLauncher()) {
    if (res.levelUp) {
      emitLauncherAchievement({ kind: 'levelup', title: `Nível ${res.levelUp} · ${levelTitle(res.levelUp)}`, sub: giftText(res) || 'Constância recompensada' });
      play('levelup');
    } else if (r.xp > 0 || r.gold > 0) {
      emitLauncherAchievement({ kind: 'reward', title: label, sub: `${bits.join(' · ')}${extra}` });
      setTimeout(() => play('coin'), 180);
    }
    if (undo) toast(bits.length ? `${label} · ${bits.join(', ')}` : label, { action: 'Desfazer', onAction: undo, ms: 3200 });
    return;
  }
  toast(bits.length ? `${label} · ${bits.join(', ')}${extra}` : label, undo ? { action: 'Desfazer', onAction: undo } : {});
  if (res.levelUp) setTimeout(() => levelUp(res.levelUp, res), 450);
  else if (r.xp > 0 || r.gold > 0) setTimeout(() => play('coin'), 260);
}

export const giftText = (res) => [res.cards ? plural(res.cards, 'Carta da Sorte', 'Cartas da Sorte') : '', res.vouchers ? plural(res.vouchers, 'voucher', 'vouchers') : ''].filter(Boolean).join(' e ');
