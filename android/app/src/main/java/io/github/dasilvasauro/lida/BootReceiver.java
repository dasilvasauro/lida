package io.github.dasilvasauro.lida;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/**
 * Reagenda alarmes e reinicia o serviço de tela de bloqueio (se ativo) após reiniciar o celular.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (!ctx.getPackageName().endsWith(".launcher")) return;
        LidaAlarmPlugin.scheduleAllFromPrefs(ctx);
        String lockMode = LidaLockScreenPlugin.getSavedMode(ctx);
        if (!"off".equals(lockMode)) {
            Intent s = new Intent(ctx, LockScreenService.class);
            try {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(s);
                else ctx.startService(s);
            } catch (Exception ignored) {}
        }
    }
}
