package io.github.dasilvasauro.lida;

import android.accessibilityservice.AccessibilityService;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Serviço de Acessibilidade do Lida Launcher:
 * - Usa TYPE_ACCESSIBILITY_OVERLAY (confiável no Android 12+, nunca bloqueia toques!)
 * - Desenha uma vinheta radial suave (60 FPS) fechando das bordas para o centro
 * - Ignora teclado Samsung / SystemUI / Edge para nunca resetar sessões nem sumir o escurecimento
 * - Tolerância de 15s contra sair por 1s e voltar ao app
 */
public class WellbeingAccessibilityService extends AccessibilityService {

    private static final String COOL_PREFS = "lida_cooldowns";
    private static final Map<String, WellbeingLogic.Rule> rulesMap = new HashMap<>();
    private static final Map<String, JSONArray> schedulesMap = new HashMap<>();
    private static final Map<String, Long> sessionStartMap = new HashMap<>();
    private static final Map<String, Long> lastSeenMap = new HashMap<>();
    private static boolean blockSettingsGuard = true;
    private static long strictModeUntil = 0L;

    private static WellbeingAccessibilityService instance;
    private static long previewStartMs = 0L;
    private static long previewDurationMs = 0L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private String currentPkg = "";
    private VignetteOverlayView dimOverlay;
    private WindowManager wm;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            evaluateForeground();
            handler.postDelayed(this, 250L);
        }
    };

    private static final class VignetteOverlayView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private float targetProgress = 0f;
        private float currentProgress = 0f;
        private int lastW = -1;
        private int lastH = -1;
        private int lastStep = -1;

        VignetteOverlayView(Context ctx) {
            super(ctx);
            setClickable(false);
            setFocusable(false);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        void setTargetProgress(float p) {
            float clamped = Math.max(0f, Math.min(1f, p));
            if (Math.abs(clamped - targetProgress) > 0.001f) {
                targetProgress = clamped;
                postInvalidateOnAnimation();
            }
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth();
            int h = getHeight();
            if (w <= 0 || h <= 0) return;

            float delta = targetProgress - currentProgress;
            boolean animating = Math.abs(delta) > 0.002f;
            if (animating) {
                float step = delta * 0.16f;
                if (Math.abs(step) < 0.002f) step = Math.copySign(0.002f, delta);
                currentProgress = Math.max(0f, Math.min(1f, currentProgress + step));
            } else {
                currentProgress = targetProgress;
            }

            int pStep = Math.round(currentProgress * 200f);
            if (w != lastW || h != lastH || pStep != lastStep) {
                lastW = w;
                lastH = h;
                lastStep = pStep;
                float p = currentProgress;
                float edgeAlpha = Math.min(0.95f, p * 1.15f);
                float midAlpha = Math.min(0.90f, Math.max(0f, (p - 0.14f) / 0.86f) * 0.92f);
                float centerAlpha = Math.max(0f, (p - 0.35f) / 0.65f) * 0.86f;
                int eA = Math.round(edgeAlpha * 255f);
                int mA = Math.round(midAlpha * 255f);
                int cA = Math.round(centerAlpha * 255f);
                float radius = Math.max(1f, Math.max(w, h) * (0.95f - 0.38f * p));
                paint.setShader(new RadialGradient(
                        w * 0.5f,
                        h * 0.48f,
                        radius,
                        new int[]{
                                Color.argb(cA, 0, 0, 0),
                                Color.argb(mA, 0, 0, 0),
                                Color.argb(eA, 0, 0, 0)
                        },
                        new float[]{0f, 0.58f, 1f},
                        Shader.TileMode.CLAMP
                ));
            }

            canvas.drawRect(0, 0, w, h, paint);
            if (animating) postInvalidateOnAnimation();
        }
    }

    @Override
    public void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        reloadRules(this);
        handler.removeCallbacks(tickRunnable);
        handler.post(tickRunnable);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        int type = event.getEventType();
        if (type != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && type != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) return;
        CharSequence pkgCs = event.getPackageName();
        CharSequence clsCs = event.getClassName();
        if (pkgCs == null) return;
        String pkg = pkgCs.toString();
        String cls = clsCs != null ? clsCs.toString() : "";

        // Ignora pacotes transitórios (teclado, barra de status, Edge, permissões)
        if (WellbeingLogic.isTransientSystemPackage(pkg, getActiveImePackages(this))) return;

        long now = System.currentTimeMillis();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                && blockSettingsGuard
                && (strictModeUntil > now || hasAnyActiveCooldown(this, now))) {
            if (WellbeingLogic.isSensitiveSettingsWindow(pkg, cls)) {
                performGlobalAction(GLOBAL_ACTION_HOME);
                removeDimOverlay();
                return;
            }
        }

        if (!pkg.equals(currentPkg)) {
            if (!currentPkg.isEmpty()) {
                lastSeenMap.put(currentPkg, now);
            }
            currentPkg = pkg;
            if (rulesMap.containsKey(pkg)) {
                Long last = lastSeenMap.get(pkg);
                if (last == null || (now - last) > WellbeingLogic.SESSION_GRACE_MS) {
                    sessionStartMap.put(pkg, now);
                }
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
        instance = null;
        handler.removeCallbacks(tickRunnable);
        removeDimOverlay();
        super.onDestroy();
    }

    public static boolean startPreview(int durationSec) {
        if (instance == null) return false;
        previewStartMs = System.currentTimeMillis();
        previewDurationMs = Math.max(4, durationSec) * 1000L;
        instance.handler.post(instance::evaluateForeground);
        return true;
    }

    private void evaluateForeground() {
        long now = System.currentTimeMillis();
        if (previewDurationMs > 0) {
            long elapsed = now - previewStartMs;
            if (elapsed >= previewDurationMs) {
                previewDurationMs = 0L;
                removeDimOverlay();
            } else {
                float p = Math.min(1f, Math.max(0f, (float) elapsed / (float) previewDurationMs));
                showOrUpdateDimOverlay(p);
                return;
            }
        }

        if (currentPkg.isEmpty() || currentPkg.equals(getPackageName())) {
            removeDimOverlay();
            return;
        }
        WellbeingLogic.Rule rule = rulesMap.get(currentPkg);
        if (rule == null || !rule.enabled) {
            removeDimOverlay();
            return;
        }
        long coolUntil = getCooldownUntil(this, currentPkg);
        long sessionStart = sessionStartMap.getOrDefault(currentPkg, now);
        long sessionSec = Math.max(0L, (now - sessionStart) / 1000L);
        long dailySec = queryDailyUsedSec(currentPkg);
        boolean inSchedule = checkSchedule(schedulesMap.get(currentPkg));

        WellbeingLogic.DimResult res = WellbeingLogic.computeDimState(
                sessionSec, dailySec, rule, coolUntil, now, inSchedule);

        if (WellbeingLogic.DimResult.BLOCKED.equals(res.state)) {
            if (coolUntil <= now && res.cooldownLeftSec > 0) {
                setCooldownUntil(this, currentPkg, now + res.cooldownLeftSec * 1000L);
            }
            sessionStartMap.remove(currentPkg);
            removeDimOverlay();
            performGlobalAction(GLOBAL_ACTION_HOME);
        } else if (WellbeingLogic.DimResult.DIMMING.equals(res.state)) {
            float p = Math.min(1f, Math.max(0f, res.alpha / WellbeingLogic.MAX_DIM_ALPHA));
            showOrUpdateDimOverlay(p);
        } else {
            removeDimOverlay();
        }
    }

    private boolean checkSchedule(JSONArray schedules) {
        if (schedules == null || schedules.length() == 0) return false;
        Calendar cal = Calendar.getInstance();
        int curMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);
        int wd = cal.get(Calendar.DAY_OF_WEEK) - 1;
        for (int i = 0; i < schedules.length(); i++) {
            JSONObject s = schedules.optJSONObject(i);
            if (s == null) continue;
            int start = parseHHMM(s.optString("start", "00:00"));
            int end = parseHHMM(s.optString("end", "00:00"));
            JSONArray dArr = s.optJSONArray("days");
            int[] days = null;
            if (dArr != null && dArr.length() > 0) {
                days = new int[dArr.length()];
                for (int j = 0; j < dArr.length(); j++) days[j] = dArr.optInt(j, 0);
            }
            if (WellbeingLogic.isInSchedule(curMin, wd, start, end, days)) return true;
        }
        return false;
    }

    private static int parseHHMM(String s) {
        try {
            String[] p = s.split(":");
            return Integer.parseInt(p[0]) * 60 + Integer.parseInt(p[1]);
        } catch (Exception e) {
            return 0;
        }
    }

    private static Set<String> getActiveImePackages(Context ctx) {
        Set<String> out = new HashSet<>();
        try {
            InputMethodManager imm = (InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                for (InputMethodInfo info : imm.getInputMethodList()) {
                    out.add(info.getPackageName());
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    private void showOrUpdateDimOverlay(float progress) {
        if (wm == null) return;
        if (dimOverlay == null) {
            VignetteOverlayView v = new VignetteOverlayView(this);
            int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                    | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    flags,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            if (Build.VERSION.SDK_INT >= 28) {
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            }
            try {
                wm.addView(v, lp);
                dimOverlay = v;
            } catch (Exception e) {
                // Fallback seguro caso TYPE_ACCESSIBILITY_OVERLAY falhe: abaixo do limite 0.8f do Android 12
                if (FocusService.canOverlay(this)) {
                    try {
                        int type = Build.VERSION.SDK_INT >= 26
                                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                                : WindowManager.LayoutParams.TYPE_PHONE;
                        WindowManager.LayoutParams fb = new WindowManager.LayoutParams(
                                WindowManager.LayoutParams.MATCH_PARENT,
                                WindowManager.LayoutParams.MATCH_PARENT,
                                type,
                                flags,
                                PixelFormat.TRANSLUCENT);
                        fb.gravity = Gravity.TOP | Gravity.START;
                        fb.alpha = 0.78f;
                        if (Build.VERSION.SDK_INT >= 28) {
                            fb.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                        }
                        wm.addView(v, fb);
                        dimOverlay = v;
                    } catch (Exception ignored) {
                        dimOverlay = null;
                    }
                } else {
                    dimOverlay = null;
                }
            }
        }
        if (dimOverlay != null) {
            dimOverlay.setTargetProgress(progress);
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
        schedulesMap.clear();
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
                JSONArray sc = o.optJSONArray("schedules");
                if (sc != null) schedulesMap.put(pkg, sc);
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
