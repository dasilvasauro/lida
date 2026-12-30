package io.github.dasilvasauro.lida;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Serviço leve em primeiro plano que escuta ACTION_SCREEN_OFF para exibir
 * a LockScreenActivity quando a tela do celular acende novamente.
 */
public class LockScreenService extends Service {

    private static final String CHANNEL_ID = "lida_lockscreen_ch";
    private static final int NOTIF_ID = 734200;
    private BroadcastReceiver screenReceiver;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setContentTitle("Lida Launcher")
                .setContentText("Tela de bloqueio opcional ativa")
                .setSmallIcon(R.drawable.ic_stat_lida)
                .setOngoing(true);
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIF_ID, b.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTIF_ID, b.build());
        } catch (Exception ignored) {}

        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!Intent.ACTION_SCREEN_ON.equals(intent.getAction())) return;
                String mode = LidaLockScreenPlugin.getSavedMode(context);
                if ("off".equals(mode)) return;
                Intent lock = new Intent(context, LockScreenActivity.class);
                lock.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                context.startActivity(lock);
            }
        };
        IntentFilter f = new IntentFilter(Intent.ACTION_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(screenReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(screenReceiver, f);
        }
    }

    @Override
    public void onDestroy() {
        if (screenReceiver != null) {
            try {
                unregisterReceiver(screenReceiver);
            } catch (Exception ignored) {}
            screenReceiver = null;
        }
        super.onDestroy();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Tela de bloqueio", NotificationManager.IMPORTANCE_MIN);
        nm.createNotificationChannel(ch);
    }
}
