package io.github.dasilvasauro.lida;

import android.accessibilityservice.AccessibilityService;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.Calendar;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Serviço de Acessibilidade do Lida Launcher:
 * - Detecta o aplicativo em primeiro plano em tempo real
 * - Aplica escurecimento gradual (overlay preto com alpha crescente) antes do limite
 * - Bloqueia o app por X minutos ao atingir o limite (retornando para a Home)
 * - Protege janelas sensíveis de Configurações/Acessibilidade durante bloqueio/modo estrito
 */
public class WellbeingAccessibilityService extends AccessibilityService {

    private static final String COOL_PREFS = "lida_cooldowns";
    private static final Map<String, WellbeingLogic.Rule> rulesMap = new HashMap<>();
    private static final Map<String, Long> sessionStartMap = new HashMap<>();
    private static boolean blockSettingsGuard = true;
    private static long strictModeUntil = 0L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private String currentPkg = "";
    private View dimOverlay;
    private WindowManager wm;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            evaluateForeground();
            handler.postDelayed(this, 1000L);
        }
    };

    @Override
    public void onServiceConnected() {
        super.onServiceConnected();
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        reloadRules(this);
        handler.removeCallbacks(tickRunnable);
        handler.post(tickRunnable);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null || event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;
        CharSequence pkgCs = event.getPackageName();
        CharSequence clsCs = event.getClassName();
        if (pkgCs == null) return;
        String pkg = pkgCs.toString();
        String cls = clsCs != null ? clsCs.toString() : "";

        // Hardening: bloqueia acesso a Configurações/Acessibilidade/Desinstalação se modo estrito ou guarda ativa
        long now = System.currentTimeMillis();
        if (blockSettingsGuard && (strictModeUntil > now || hasAnyActiveCooldown(this, now))) {
            if (WellbeingLogic.isSensitiveSettingsWindow(pkg, cls)) {
                performGlobalAction(GLOBAL_ACTION_HOME);
                removeDimOverlay();
                return;
            }
        }

        if (!pkg.equals(currentPkg)) {
            if (!currentPkg.isEmpty()) sessionStartMap.remove(currentPkg);
            currentPkg = pkg;
            if (rulesMap.containsKey(pkg)) {
                sessionStartMap.put(pkg, now);
            } else {
                removeDimOverlay();
            }
            evaluateForeground();
        }
    }

    @Override
    public void onInterrupt() {
        removeDimOverlay();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(tickRunnable);
        removeDimOverlay();
        super.onDestroy();
    }

    private void evaluateForeground() {
        if (currentPkg.isEmpty() || currentPkg.equals(getPackageName())) {
            removeDimOverlay();
            return;
        }
        WellbeingLogic.Rule rule = rulesMap.get(currentPkg);
        if (rule == null || !rule.enabled) {
            removeDimOverlay();
            return;
        }
        long now = System.currentTimeMillis();
        long coolUntil = getCooldownUntil(this, currentPkg);
        long sessionStart = sessionStartMap.getOrDefault(currentPkg, now);
        long sessionSec = Math.max(0L, (now - sessionStart) / 1000L);
        long dailySec = queryDailyUsedSec(currentPkg);

        WellbeingLogic.DimResult res = WellbeingLogic.computeDimState(
                sessionSec, dailySec, rule, coolUntil, now, false);

        if (WellbeingLogic.DimResult.BLOCKED.equals(res.state)) {
            if (coolUntil <= now && res.cooldownLeftSec > 0) {
                setCooldownUntil(this, currentPkg, now + res.cooldownLeftSec * 1000L);
            }
            removeDimOverlay();
            performGlobalAction(GLOBAL_ACTION_HOME);
        } else if (WellbeingLogic.DimResult.DIMMING.equals(res.state)) {
            showOrUpdateDimOverlay(res.alpha);
        } else {
            removeDimOverlay();
        }
    }

    private void showOrUpdateDimOverlay(float alpha) {
        if (!FocusService.canOverlay(this) || wm == null) return;
        int alphaInt = Math.max(0, Math.min(255, Math.round(alpha * 255f)));
        int color = Color.argb(alphaInt, 0, 0, 0);
        if (dimOverlay == null) {
            dimOverlay = new View(this);
            dimOverlay.setBackgroundColor(color);
            int type = Build.VERSION.SDK_INT >= 26
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            try {
                wm.addView(dimOverlay, lp);
            } catch (Exception e) {
                dimOverlay = null;
            }
        } else {
            dimOverlay.setBackgroundColor(color);
        }
    }

    private void removeDimOverlay() {
        if (dimOverlay != null && wm != null) {
            try {
                wm.removeView(dimOverlay);
            } catch (Exception ignored) {}
            dimOverlay = null;
        }
    }

    private long queryDailyUsedSec(String pkg) {
        if (!LidaWellbeingPlugin.hasUsageAccess(this)) return 0L;
        UsageStatsManager usm = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) return 0L;
        Calendar c = Calendar.getInstance();
        long end = c.getTimeInMillis();
        c.set(Calendar.HOUR_OF_DAY, 0);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        List<UsageStats> list = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, c.getTimeInMillis(), end);
        long totalMs = 0L;
        if (list != null) {
            for (UsageStats us : list) {
                if (pkg.equals(us.getPackageName())) totalMs += us.getTotalTimeInForeground();
            }
        }
        return totalMs / 1000L;
    }

    public static void reloadRules(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(LidaWellbeingPlugin.PREFS, Context.MODE_PRIVATE);
        rulesMap.clear();
        try {
            JSONArray arr = new JSONArray(sp.getString(LidaWellbeingPlugin.KEY_RULES, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String pkg = o.optString("packageName", "");
                if (pkg.isEmpty()) continue;
                rulesMap.put(pkg, new WellbeingLogic.Rule(
                        pkg,
                        o.optInt("dailyLimitMin", 30),
                        o.optInt("sessionLimitMin", 10),
                        o.optBoolean("dimEnabled", true),
                        o.optInt("dimDurationSec", 60),
                        o.optInt("cooldownMin", 15),
                        o.optBoolean("enabled", true)
                ));
            }
        } catch (Exception ignored) {}
        try {
            JSONObject h = new JSONObject(sp.getString(LidaWellbeingPlugin.KEY_HARDENING, "{}"));
            blockSettingsGuard = h.optBoolean("blockSettingsGuard", true);
            strictModeUntil = h.optLong("strictModeUntil", 0L);
        } catch (Exception ignored) {}
    }

    public static boolean isStrictActive(Context ctx) {
        reloadRules(ctx);
        return strictModeUntil > System.currentTimeMillis();
    }

    public static long getCooldownUntil(Context ctx, String pkg) {
        return ctx.getSharedPreferences(COOL_PREFS, Context.MODE_PRIVATE).getLong(pkg, 0L);
    }

    public static void setCooldownUntil(Context ctx, String pkg, long untilMs) {
        ctx.getSharedPreferences(COOL_PREFS, Context.MODE_PRIVATE).edit().putLong(pkg, untilMs).apply();
    }

    private static boolean hasAnyActiveCooldown(Context ctx, long now) {
        Map<String, ?> all = ctx.getSharedPreferences(COOL_PREFS, Context.MODE_PRIVATE).getAll();
        for (Object v : all.values()) {
            if (v instanceof Long && (Long) v > now) return true;
        }
        return false;
    }

    public static JSArray activeBlocksJson(Context ctx) {
        JSArray arr = new JSArray();
        long now = System.currentTimeMillis();
        Map<String, ?> all = ctx.getSharedPreferences(COOL_PREFS, Context.MODE_PRIVATE).getAll();
        for (Map.Entry<String, ?> e : all.entrySet()) {
            if (e.getValue() instanceof Long && (Long) e.getValue() > now) {
                JSObject o = new JSObject();
                o.put("packageName", e.getKey());
                o.put("untilMs", (Long) e.getValue());
                arr.put(o);
            }
        }
        return arr;
    }
}
