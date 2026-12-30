package io.github.dasilvasauro.lida;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Configura a tela de bloqueio opcional do Lida Launcher:
 * - "off": apenas bloqueio padrão do Android
 * - "overlay": tela do Lida sobre o bloqueio do sistema (mantém digital do S10e via BiometricPrompt)
 * - "standalone": tela própria do Lida sem bloqueio do sistema (PIN SHA-256 opcional ou deslizar)
 */
@CapacitorPlugin(name = "LidaLockScreen")
public class LidaLockScreenPlugin extends Plugin {

    static final String PREFS = "lida_lockscreen";
    static final String KEY_MODE = "mode";
    static final String KEY_PIN_HASH = "pin_hash";
    static final String KEY_SUMMARY_DONE = "sum_done";
    static final String KEY_SUMMARY_TOTAL = "sum_total";
    static final String KEY_SUMMARY_NEXT = "sum_next";
    static final String KEY_SUMMARY_WEATHER = "sum_weather";

    @PluginMethod
    public void getMode(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("mode", getSavedMode(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void setMode(PluginCall call) {
        String mode = call.getString("mode", "off");
        if (!"overlay".equals(mode) && !"standalone".equals(mode)) mode = "off";
        String pin = call.getString("pin", "");
        Context ctx = getContext();
        SharedPreferences.Editor ed = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        ed.putString(KEY_MODE, mode);
        if ("standalone".equals(mode)) {
            ed.putString(KEY_PIN_HASH, pin != null && !pin.isEmpty() ? sha256(pin) : "");
        }
        ed.apply();

        Intent svc = new Intent(ctx, LockScreenService.class);
        if ("off".equals(mode)) {
            ctx.stopService(svc);
        } else {
            try {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(svc);
                else ctx.startService(svc);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void updateSummary(PluginCall call) {
        SharedPreferences.Editor ed = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        ed.putInt(KEY_SUMMARY_DONE, call.getInt("done", 0));
        ed.putInt(KEY_SUMMARY_TOTAL, call.getInt("total", 0));
        ed.putString(KEY_SUMMARY_NEXT, call.getString("nextTask", ""));
        ed.putString(KEY_SUMMARY_WEATHER, call.getString("weather", ""));
        ed.apply();
        call.resolve();
    }

    public static String getSavedMode(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_MODE, "off");
    }

    public static String getPinHash(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_PIN_HASH, "");
    }

    public static String sha256(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] b = md.digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte x : b) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }
}
