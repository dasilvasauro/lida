package io.github.dasilvasauro.lida;

import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Monitor de Bem-estar e Dynamic Island 100% livre de Acessibilidade ("Modo Compatível com Bancos / Pix").
 * - Roda automaticamente quando WellbeingAccessibilityService está DESATIVADO e o usuário concedeu
 *   Acesso de Uso + Sobrepor a outros apps.
 * - Usa UsageStatsManager.queryEvents(...) + TYPE_APPLICATION_OVERLAY (que o Android 12+ oculta
 *   automaticamente em telas sensíveis com setHideOverlayWindows).
 * - Remove completamente qualquer overlay em apps bancários/Pix, no Lida Launcher e na Tela de Descanso.
 * - Nunca chama getRootInActiveWindow() e nunca lê conteúdo de tela.
 */
public final class BankSafeWellbeingMonitor {

    private static BankSafeWellbeingMonitor instance;

    private final Context ctx;
    private final WindowManager wm;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final TimeControlIslandController island;
    private final Map<String, Long> sessionStartMap = new HashMap<>();
    private final Map<String, Long> lastSeenMap = new HashMap<>();
    private final Map<String, String> labelCache = new HashMap<>();

    private String currentPkg = "";
    private boolean screenOn = true;
    private long lastEventQueryMs = 0L;
    private long previewStartMs = 0L;
    private long previewDurationMs = 0L;

    private VignetteOverlayView dimOverlay;
    private LinearLayout blockOverlay;
    private TextView blockTitleTv;
    private TextView blockSubTv;
    private TextView blockTimerTv;
    private TextView blockBtnTv;
    private BroadcastReceiver screenReceiver;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            try {
                if (!screenOn || WellbeingAccessibilityService.isRunning()) {
                    tearDownOverlays();
                    return;
                }
                pollAndEvaluate();
            } catch (Throwable ignored) {
            } finally {
                handler.removeCallbacks(this);
                if (screenOn && !WellbeingAccessibilityService.isRunning()) {
                    handler.postDelayed(this, 650L);
                }
            }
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
                float radius = Math.max(1f, Math.max(w, h) * (0.95f - 0.38f * p));
                paint.setShader(new RadialGradient(
                        w * 0.5f, h * 0.48f, radius,
                        new int[]{
                                Color.argb(Math.round(centerAlpha * 255f), 0, 0, 0),
                                Color.argb(Math.round(midAlpha * 255f), 0, 0, 0),
                                Color.argb(Math.round(edgeAlpha * 255f), 0, 0, 0)
                        },
                        new float[]{ 0f, 0.58f, 1f },
                        Shader.TileMode.CLAMP
                ));
            }
            canvas.drawRect(0, 0, w, h, paint);
            if (animating) postInvalidateOnAnimation();
        }
    }

    private BankSafeWellbeingMonitor(Context appCtx) {
        this.ctx = appCtx;
        this.wm = (WindowManager) appCtx.getSystemService(Context.WINDOW_SERVICE);
        // Nunca usa TYPE_ACCESSIBILITY_OVERLAY aqui: somente TYPE_APPLICATION_OVERLAY seguro
        this.island = new TimeControlIslandController(appCtx, wm, false);
        registerScreenReceiver();
        WellbeingAccessibilityService.reloadRules(appCtx);
        if (!WellbeingAccessibilityService.isRunning()) {
            handler.post(tickRunnable);
        }
    }

    public static synchronized void init(Context context) {
        if (instance != null || context == null) return;
        instance = new BankSafeWellbeingMonitor(context.getApplicationContext());
    }

    public static void onAccessibilityStateChanged(boolean enabled) {
        if (instance == null) return;
        instance.handler.post(() -> {
            if (enabled) {
                instance.handler.removeCallbacks(instance.tickRunnable);
                instance.tearDownOverlays();
            } else {
                instance.handler.removeCallbacks(instance.tickRunnable);
                if (instance.screenOn) instance.handler.post(instance.tickRunnable);
            }
        });
    }

    public static void onLauncherVisibilityChanged(boolean inLauncher) {
        if (instance == null) return;
        if (inLauncher) {
            instance.currentPkg = instance.ctx.getPackageName();
            FocusService.setBankShieldActive(instance.ctx, false);
            instance.handler.post(instance::tearDownOverlays);
        } else if (!WellbeingAccessibilityService.isRunning() && instance.screenOn) {
            instance.handler.removeCallbacks(instance.tickRunnable);
            instance.handler.post(instance.tickRunnable);
        }
    }

    public static void onExternalAppLaunched(String pkg) {
        if (instance == null || pkg == null || pkg.isEmpty() || WellbeingAccessibilityService.isRunning()) return;
        instance.handler.post(() -> instance.switchForegroundApp(pkg, System.currentTimeMillis()));
    }

    public static void refreshIslandConfig() {
        if (instance == null) return;
        instance.island.reloadPrefs();
        if (!WellbeingAccessibilityService.isRunning()) {
            instance.handler.post(instance::pollAndEvaluate);
        }
    }

    public static void pushIslandNotification(String key, String kind, String title, String body, String actionType, String taskId) {
        if (instance == null || WellbeingAccessibilityService.isRunning()) return;
        if (MainActivity.isLauncherResumed() || LidaRestPlugin.isNativeRestOpen()) return;
        if (WellbeingLogic.isProtectedFinancialPackage(instance.currentPkg, WellbeingAccessibilityService.getCustomBankPackages())) return;
        instance.island.pushNotification(key, kind, title, body, actionType, taskId);
    }

    public static boolean isIslandChannelActive() {
        return instance != null && !WellbeingAccessibilityService.isRunning() && instance.island.isUseAsNotifChannel();
    }

    public static boolean startPreview(int durationSec) {
        if (instance == null || !FocusService.canOverlay(instance.ctx)) return false;
        instance.previewStartMs = System.currentTimeMillis();
        instance.previewDurationMs = Math.max(4, durationSec) * 1000L;
        instance.handler.post(instance::pollAndEvaluate);
        return true;
    }

    private void registerScreenReceiver() {
        if (screenReceiver != null) return;
        screenReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent.getAction();
                long now = System.currentTimeMillis();
                if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                    screenOn = false;
                    if (!currentPkg.isEmpty()) lastSeenMap.put(currentPkg, now);
                    handler.removeCallbacks(tickRunnable);
                    tearDownOverlays();
                    LidaRestPlugin.handleSystemScreenOff(context, MainActivity.getLiveInstance());
                } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                    screenOn = true;
                    if (!currentPkg.isEmpty()) {
                        Long last = lastSeenMap.get(currentPkg);
                        if (last != null && (now - last) > WellbeingLogic.SESSION_GRACE_MS) {
                            sessionStartMap.put(currentPkg, now);
                        }
                    }
                    if (!WellbeingAccessibilityService.isRunning()) {
                        handler.removeCallbacks(tickRunnable);
                        handler.post(tickRunnable);
                    }
                    LidaRestPlugin.handleSystemScreenOn(context, MainActivity.getLiveInstance());
                }
            }
        };
        IntentFilter f = new IntentFilter();
        f.addAction(Intent.ACTION_SCREEN_OFF);
        f.addAction(Intent.ACTION_SCREEN_ON);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                ctx.registerReceiver(screenReceiver, f, Context.RECEIVER_NOT_EXPORTED);
            } else {
                ctx.registerReceiver(screenReceiver, f);
            }
        } catch (Exception ignored) {}
    }

    private void pollAndEvaluate() {
        long now = System.currentTimeMillis();

        if (previewDurationMs > 0) {
            long elapsed = now - previewStartMs;
            if (elapsed >= previewDurationMs) {
                previewDurationMs = 0L;
                removeDimOverlay();
            } else {
                showOrUpdateDimOverlay(Math.min(1f, Math.max(0f, (float) elapsed / (float) previewDurationMs)));
                return;
            }
        }

        if (!LidaWellbeingPlugin.hasUsageAccess(ctx) || !FocusService.canOverlay(ctx)) {
            tearDownOverlays();
            return;
        }

        String detected = queryLatestForegroundPackage(now);
        if (detected != null && !detected.isEmpty() && !detected.equals(currentPkg)) {
            switchForegroundApp(detected, now);
        }

        if (MainActivity.isLauncherResumed()
                || LidaRestPlugin.isNativeRestOpen()
                || currentPkg.isEmpty()
                || currentPkg.equals(ctx.getPackageName())) {
            FocusService.setBankShieldActive(ctx, false);
            tearDownOverlays();
            return;
        }

        // Escudo automático: em apps bancários/Pix/carteiras/Gov.br/2FA, ZERO overlays ativos!
        if (WellbeingLogic.isProtectedFinancialPackage(currentPkg, WellbeingAccessibilityService.getCustomBankPackages())) {
            FocusService.setBankShieldActive(ctx, true);
            tearDownOverlays();
            return;
        }
        FocusService.setBankShieldActive(ctx, false);

        Calendar cal = Calendar.getInstance();
        String todayIso = String.format(Locale.US, "%04d-%02d-%02d",
                cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH));
        String nowHHMM = String.format(Locale.US, "%02d:%02d",
                cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE));
        island.checkDueScheduledTasks(todayIso, nowHHMM);

        long coolUntil = WellbeingAccessibilityService.getCooldownUntil(ctx, currentPkg);
        String coolReason = WellbeingAccessibilityService.getCooldownReason(ctx, currentPkg);
        String lang = Locale.getDefault().getLanguage();
        if (coolUntil > now) {
            long leftSec = (long) Math.ceil((coolUntil - now) / 1000.0);
            removeDimOverlay();
            island.detach();
            String title = "protection".equals(coolReason)
                    ? WellbeingLogic.tr(lang, "Bloqueio de proteção", "Protection block", "Bloqueo de protección")
                    : WellbeingLogic.tr(lang, "App pausado", "App paused", "App pausada");
            String sub = WellbeingLogic.tr(lang, "Volte com calma quando o tempo zerar", "Come back calmly when the timer ends", "Vuelve con calma cuando termine el tiempo");
            showOrUpdateBlockOverlay(title, sub, leftSec);
            return;
        }

        WellbeingLogic.Rule rule = WellbeingAccessibilityService.getRuleFor(currentPkg);
        Long startObj = sessionStartMap.get(currentPkg);
        long sessionStart = startObj != null ? startObj : now;
        if (startObj == null) sessionStartMap.put(currentPkg, now);
        long sessionSec = Math.max(0L, (now - sessionStart) / 1000L);

        if (rule == null || !rule.enabled) {
            removeDimOverlay();
            removeBlockOverlay();
            island.update(island.buildDefaultAppTimeItem(currentPkg, resolveAppLabel(currentPkg), sessionSec), false);
            return;
        }

        long dailySec = WellbeingAccessibilityService.queryDailyUsedSecStatic(ctx, currentPkg);
        boolean inSchedule = WellbeingAccessibilityService.checkScheduleStatic(WellbeingAccessibilityService.getSchedulesFor(currentPkg));
        WellbeingLogic.DimResult res = WellbeingLogic.computeDimState(sessionSec, dailySec, rule, 0L, now, inSchedule);

        if (WellbeingLogic.DimResult.BLOCKED.equals(res.state)) {
            if (res.cooldownLeftSec > 0) {
                WellbeingAccessibilityService.setCooldownUntil(ctx, currentPkg, now + res.cooldownLeftSec * 1000L, res.reason);
            }
            sessionStartMap.remove(currentPkg);
            removeDimOverlay();
            island.detach();
            String title = WellbeingLogic.tr(lang, "Tempo esgotado", "Time is up", "Tiempo agotado");
            String sub = "schedule".equals(res.reason)
                    ? (rule.label + WellbeingLogic.tr(lang, " bloqueado neste horário", " blocked during this schedule", " bloqueada en este horario"))
                    : (rule.label + WellbeingLogic.tr(lang, " atingiu o limite", " reached the limit", " alcanzó el límite"));
            showOrUpdateBlockOverlay(title, sub, res.cooldownLeftSec);
        } else if (WellbeingLogic.DimResult.DIMMING.equals(res.state)) {
            removeBlockOverlay();
            showOrUpdateDimOverlay(Math.min(1f, Math.max(0f, res.alpha / WellbeingLogic.MAX_DIM_ALPHA)));
            island.update(island.buildAppTimeItem(rule, sessionSec, res), false);
        } else {
            removeDimOverlay();
            removeBlockOverlay();
            island.update(island.buildAppTimeItem(rule, sessionSec, res), false);
        }
    }

    private void switchForegroundApp(String pkg, long now) {
        if (!currentPkg.isEmpty()) lastSeenMap.put(currentPkg, now);
        currentPkg = pkg;
        if (pkg.equals(ctx.getPackageName())) {
            FocusService.setBankShieldActive(ctx, false);
            tearDownOverlays();
            return;
        }
        if (WellbeingLogic.isProtectedFinancialPackage(pkg, WellbeingAccessibilityService.getCustomBankPackages())) {
            FocusService.setBankShieldActive(ctx, true);
            tearDownOverlays();
            return;
        }
        FocusService.setBankShieldActive(ctx, false);
        Long last = lastSeenMap.get(pkg);
        boolean newSession = !sessionStartMap.containsKey(pkg) || (last != null && (now - last) > WellbeingLogic.SESSION_GRACE_MS);
        if (newSession) sessionStartMap.put(pkg, now);

        WellbeingLogic.Rule r = WellbeingAccessibilityService.getRuleFor(pkg);
        if (r != null && r.enabled && newSession && WellbeingAccessibilityService.getCooldownUntil(ctx, pkg) <= now) {
            WellbeingLogic.DimResult initRes = WellbeingLogic.computeDimState(
                    0L,
                    WellbeingAccessibilityService.queryDailyUsedSecStatic(ctx, pkg),
                    r, 0L, now,
                    WellbeingAccessibilityService.checkScheduleStatic(WellbeingAccessibilityService.getSchedulesFor(pkg)));
            if (!WellbeingLogic.DimResult.BLOCKED.equals(initRes.state)) {
                island.showAppEntryToast(resolveAppLabel(pkg), r, initRes);
            }
        }
    }

    private String queryLatestForegroundPackage(long now) {
        try {
            UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
            if (usm == null) return null;
            long start = lastEventQueryMs > 0L ? Math.max(now - 15_000L, lastEventQueryMs - 1_500L) : (now - 10_000L);
            lastEventQueryMs = now;
            UsageEvents events = usm.queryEvents(start, now);
            if (events == null) return null;
            UsageEvents.Event ev = new UsageEvents.Event();
            String latestPkg = null;
            long latestTs = 0L;
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                int type = ev.getEventType();
                if (type == UsageEvents.Event.ACTIVITY_RESUMED || type == UsageEvents.Event.MOVE_TO_FOREGROUND) {
                    String p = ev.getPackageName();
                    if (p == null || WellbeingLogic.isTransientSystemPackage(p, Collections.emptySet())) continue;
                    if (ev.getTimeStamp() >= latestTs) {
                        latestTs = ev.getTimeStamp();
                        latestPkg = p;
                    }
                }
            }
            return latestPkg;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void showOrUpdateDimOverlay(float progress) {
        if (wm == null || !FocusService.canOverlay(ctx)) return;
        if (dimOverlay == null) {
            VignetteOverlayView v = new VignetteOverlayView(ctx);
            int type = Build.VERSION.SDK_INT >= 26
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                            | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            lp.alpha = 0.78f; // Android 12+: nunca bloqueia toques na vinheta
            if (Build.VERSION.SDK_INT >= 28) {
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            }
            try {
                wm.addView(v, lp);
                dimOverlay = v;
            } catch (Exception ignored) {
                dimOverlay = null;
            }
        }
        if (dimOverlay != null) dimOverlay.setTargetProgress(progress);
    }

    private void removeDimOverlay() {
        if (dimOverlay != null && wm != null) {
            try { wm.removeView(dimOverlay); } catch (Exception ignored) {}
            dimOverlay = null;
        }
    }

    private void showOrUpdateBlockOverlay(String title, String sub, long leftSec) {
        if (wm == null || !FocusService.canOverlay(ctx)) return;
        String lang = Locale.getDefault().getLanguage();
        String btnText = WellbeingLogic.tr(lang, "Voltar ao início", "Back to Home", "Volver al inicio");
        if (blockOverlay == null) {
            blockOverlay = new LinearLayout(ctx);
            blockOverlay.setOrientation(LinearLayout.VERTICAL);
            blockOverlay.setGravity(Gravity.CENTER);
            blockOverlay.setBackgroundColor(Color.parseColor("#FA050608"));
            blockOverlay.setClickable(true);
            blockOverlay.setFocusable(true);
            int pad = dp(28);
            blockOverlay.setPadding(pad, pad, pad, pad);

            blockTitleTv = new TextView(ctx);
            blockTitleTv.setTextColor(Color.WHITE);
            blockTitleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
            blockTitleTv.setTypeface(Typeface.DEFAULT_BOLD);
            blockTitleTv.setGravity(Gravity.CENTER);
            blockOverlay.addView(blockTitleTv);

            blockSubTv = new TextView(ctx);
            blockSubTv.setTextColor(Color.parseColor("#9AA2B0"));
            blockSubTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            blockSubTv.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.topMargin = dp(8);
            blockOverlay.addView(blockSubTv, slp);

            blockTimerTv = new TextView(ctx);
            blockTimerTv.setTextColor(Color.parseColor("#F2C14E"));
            blockTimerTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 44);
            blockTimerTv.setTypeface(Typeface.DEFAULT_BOLD);
            blockTimerTv.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tlp.topMargin = dp(24);
            blockOverlay.addView(blockTimerTv, tlp);

            blockBtnTv = new TextView(ctx);
            blockBtnTv.setText(btnText);
            blockBtnTv.setTextColor(Color.BLACK);
            blockBtnTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            blockBtnTv.setTypeface(Typeface.DEFAULT_BOLD);
            blockBtnTv.setPadding(dp(26), dp(12), dp(26), dp(12));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(Color.WHITE);
            bg.setCornerRadius(dp(999));
            blockBtnTv.setBackground(bg);
            blockBtnTv.setOnClickListener(v -> {
                removeBlockOverlay();
                Intent hi = new Intent(Intent.ACTION_MAIN);
                hi.addCategory(Intent.CATEGORY_HOME);
                hi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try { ctx.startActivity(hi); } catch (Exception ignored) {}
            });
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            blp.topMargin = dp(32);
            blockOverlay.addView(blockBtnTv, blp);

            int type = Build.VERSION.SDK_INT >= 26
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    type,
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                            | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            if (Build.VERSION.SDK_INT >= 28) {
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            }
            try {
                wm.addView(blockOverlay, lp);
            } catch (Exception ignored) {
                blockOverlay = null;
                return;
            }
        }
        if (blockTitleTv != null && !title.equals(String.valueOf(blockTitleTv.getText()))) blockTitleTv.setText(title);
        if (blockSubTv != null && !sub.equals(String.valueOf(blockSubTv.getText()))) blockSubTv.setText(sub);
        if (blockBtnTv != null && !btnText.equals(String.valueOf(blockBtnTv.getText()))) blockBtnTv.setText(btnText);
        if (blockTimerTv != null) {
            String timerStr = leftSec > 0
                    ? String.format(Locale.US, "%02d:%02d", leftSec / 60L, leftSec % 60L)
                    : WellbeingLogic.tr(lang, "Bloqueado", "Blocked", "Bloqueada");
            if (!timerStr.equals(String.valueOf(blockTimerTv.getText()))) blockTimerTv.setText(timerStr);
        }
    }

    private void removeBlockOverlay() {
        if (blockOverlay != null && wm != null) {
            try { wm.removeView(blockOverlay); } catch (Exception ignored) {}
            blockOverlay = null;
            blockTitleTv = null;
            blockSubTv = null;
            blockTimerTv = null;
            blockBtnTv = null;
        }
    }

    private void tearDownOverlays() {
        removeDimOverlay();
        removeBlockOverlay();
        island.detach();
    }

    private String resolveAppLabel(String pkg) {
        if (pkg == null || pkg.isEmpty()) return "";
        String cached = labelCache.get(pkg);
        if (cached != null) return cached;
        String label = pkg;
        try {
            PackageManager pm = ctx.getPackageManager();
            CharSequence cs = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0));
            if (cs != null && cs.length() > 0) label = cs.toString();
        } catch (Exception ignored) {}
        labelCache.put(pkg, label);
        return label;
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics());
    }
}
