package io.github.dasilvasauro.lida;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Recebe o disparo do alarme, reagenda se for recorrente e abre a tela cheia AlarmActivity.
 */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String id = intent.getStringExtra("id");
        String label = intent.getStringExtra("label");
        int snoozeMin = intent.getIntExtra("snoozeMin", 5);
        boolean vibrate = intent.getBooleanExtra("vibrate", true);
        String alarmJson = intent.getStringExtra("alarmJson");

        if (alarmJson != null) {
            try {
                JSONObject a = new JSONObject(alarmJson);
                JSONArray days = a.optJSONArray("days");
                if (days != null && days.length() > 0 && a.optBoolean("enabled", true)) {
                    LidaAlarmPlugin.scheduleOne(ctx, a);
                }
            } catch (Exception ignored) {}
        }

        Intent ui = new Intent(ctx, AlarmActivity.class);
        ui.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        ui.putExtra("id", id != null ? id : "alm");
        ui.putExtra("label", label != null ? label : "Alarme");
        ui.putExtra("snoozeMin", snoozeMin);
        ui.putExtra("vibrate", vibrate);
        ctx.startActivity(ui);
    }
}
