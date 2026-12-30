package io.github.dasilvasauro.lida;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Calendar;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Alarmes independentes de tarefas usando AlarmManager.setAlarmClock() (confiável mesmo em Doze mode).
 */
@CapacitorPlugin(name = "LidaAlarm")
public class LidaAlarmPlugin extends Plugin {

    static final String PREFS = "lida_alarms";
    static final String KEY_LIST = "alarms_json";

    @PluginMethod
    public void syncAlarms(PluginCall call) {
        JSArray arr = call.getArray("alarms");
        if (arr == null) arr = new JSArray();
        Context ctx = getContext();
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        cancelAllFromJson(ctx, sp.getString(KEY_LIST, "[]"));
        sp.edit().putString(KEY_LIST, arr.toString()).apply();
        scheduleAllFromPrefs(ctx);
        call.resolve();
    }

    public static void scheduleAllFromPrefs(Context ctx) {
        String raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_LIST, "[]");
        try {
            JSONArray list = new JSONArray(raw);
            for (int i = 0; i < list.length(); i++) {
                JSONObject a = list.getJSONObject(i);
                if (!a.optBoolean("enabled", true)) continue;
                scheduleOne(ctx, a);
            }
        } catch (Exception ignored) {}
    }

    public static void scheduleOne(Context ctx, JSONObject a) {
        try {
            String id = a.getString("id");
            int hour = a.optInt("hour", 7);
            int minute = a.optInt("minute", 0);
            String label = a.optString("label", "Alarme");
            int snoozeMin = Math.max(1, a.optInt("snoozeMin", 5));
            boolean vibrate = a.optBoolean("vibrate", true);
            JSONArray days = a.optJSONArray("days");

            long triggerMs = nextTriggerMs(hour, minute, days, System.currentTimeMillis());
            if (triggerMs <= 0) return;

            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;

            Intent i = new Intent(ctx, AlarmReceiver.class);
            i.putExtra("id", id);
            i.putExtra("label", label);
            i.putExtra("snoozeMin", snoozeMin);
            i.putExtra("vibrate", vibrate);
            i.putExtra("alarmJson", a.toString());

            int reqCode = id.hashCode();
            PendingIntent pi = PendingIntent.getBroadcast(
                    ctx, reqCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            Intent showIntent = new Intent(ctx, MainActivity.class);
            PendingIntent showPi = PendingIntent.getActivity(
                    ctx, reqCode, showIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            if (Build.VERSION.SDK_INT >= 21) {
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerMs, showPi);
                am.setAlarmClock(info, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, triggerMs, pi);
            }
        } catch (Exception ignored) {}
    }

    public static void scheduleSnooze(Context ctx, String id, String label, int snoozeMin, boolean vibrate) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long triggerMs = System.currentTimeMillis() + Math.max(1, snoozeMin) * 60000L;
        Intent i = new Intent(ctx, AlarmReceiver.class);
        i.putExtra("id", id);
        i.putExtra("label", label + " (Soneca)");
        i.putExtra("snoozeMin", snoozeMin);
        i.putExtra("vibrate", vibrate);
        int reqCode = (id + "_snooze").hashCode();
        PendingIntent pi = PendingIntent.getBroadcast(
                ctx, reqCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (Build.VERSION.SDK_INT >= 21) {
            Intent showIntent = new Intent(ctx, MainActivity.class);
            PendingIntent showPi = PendingIntent.getActivity(
                    ctx, reqCode, showIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(triggerMs, showPi), pi);
        } else {
            am.setExact(AlarmManager.RTC_WAKEUP, triggerMs, pi);
        }
    }

    private static void cancelAllFromJson(Context ctx, String raw) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        try {
            JSONArray list = new JSONArray(raw);
            for (int i = 0; i < list.length(); i++) {
                String id = list.getJSONObject(i).optString("id", "");
                if (id.isEmpty()) continue;
                Intent intent = new Intent(ctx, AlarmReceiver.class);
                PendingIntent pi = PendingIntent.getBroadcast(
                        ctx, id.hashCode(), intent, PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
                if (pi != null) {
                    am.cancel(pi);
                    pi.cancel();
                }
            }
        } catch (Exception ignored) {}
    }

    static long nextTriggerMs(int hour, int minute, JSONArray days, long nowMs) {
        Calendar base = Calendar.getInstance();
        base.setTimeInMillis(nowMs);
        for (int offset = 0; offset <= 7; offset++) {
            Calendar c = (Calendar) base.clone();
            c.add(Calendar.DAY_OF_YEAR, offset);
            c.set(Calendar.HOUR_OF_DAY, hour);
            c.set(Calendar.MINUTE, minute);
            c.set(Calendar.SECOND, 0);
            c.set(Calendar.MILLISECOND, 0);
            if (c.getTimeInMillis() <= nowMs) continue;
            if (days == null || days.length() == 0) return c.getTimeInMillis();
            int jsWd = c.get(Calendar.DAY_OF_WEEK) - 1; // 0 = Domingo
            for (int j = 0; j < days.length(); j++) {
                if (days.optInt(j, -1) == jsWd) return c.getTimeInMillis();
            }
        }
        return -1;
    }
}
