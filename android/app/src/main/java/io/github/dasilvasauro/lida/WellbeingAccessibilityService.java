package io.github.dasilvasauro.lida;

import android.accessibilityservice.AccessibilityService;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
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
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Serviço de Acessibilidade do Lida Launcher:
 * - Usa TYPE_ACCESSIBILITY_OVERLAY (confiável no Android 12+, nunca bloqueia toques na vinheta!)
 * - Desenha vinheta radial suave (60 FPS) fechando das bordas para o centro
 * - Tela de Bloqueio com contagem regressiva ao bloquear app (em vez de só chutar para fora)
 * - Filtro hardened e inalterável contra termos adultos/pornografia (isenta WhatsApp e YouTube)
 * - "Controle de Tempo": Dynamic Island no canto superior esquerdo da Status Bar
 */
public class WellbeingAccessibilityService extends AccessibilityService {

    private static final String COOL_PREFS = "lida_cooldowns";
    private static final String REASON_PREFS = "lida_cooldown_reasons";
    private static final Map<String, WellbeingLogic.Rule> rulesMap = new HashMap<>();
    private static final Map<String, JSONArray> schedulesMap = new HashMap<>();
    private static final Map<String, Long> sessionStartMap = new HashMap<>();
    private static final Map<String, Long> lastSeenMap = new HashMap<>();
    private static final Set<String> customBankPkgs = new HashSet<>();
    private static boolean blockSettingsGuard = true;
    private static long strictModeUntil = 0L;

    private static WellbeingAccessibilityService instance;
    private static long previewStartMs = 0L;
    private static long previewDurationMs = 0L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Map<String, String> labelCache = new HashMap<>();
    private String currentPkg = "";
    private boolean screenOn = true;
    private BroadcastReceiver screenReceiver;
    private VignetteOverlayView dimOverlay;
    private LinearLayout blockOverlay;
    private TextView blockTitleTv;
    private TextView blockSubTv;
    private TextView blockTimerTv;
    private TextView blockBtnTv;
    private WindowManager wm;
    private TimeControlIslandController island;
    private long lastAdultScanMs = 0L;

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            try {
                if (screenOn) evaluateForeground();
            } catch (Throwable ignored) {
            } finally {
                handler.removeCallbacks(this);
                if (screenOn) handler.postDelayed(this, 500L);
            }
        }
    };

    private static final class QuietLinearLayout extends LinearLayout {
        QuietLinearLayout(Context ctx) {
            super(ctx);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }
        @Override public void sendAccessibilityEvent(int eventType) {}
        @Override public boolean dispatchPopulateAccessibilityEvent(AccessibilityEvent event) { return false; }
    }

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
                        w * 0.5f, h * 0.48f, radius,
                        new int[]{ Color.argb(cA, 0, 0, 0), Color.argb(mA, 0, 0, 0), Color.argb(eA, 0, 0, 0) },
                        new float[]{ 0f, 0.58f, 1f },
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
        screenOn = true;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        island = new TimeControlIslandController(this, wm);
        reloadRules(this);
        BankSafeWellbeingMonitor.onAccessibilityStateChanged(true);

        if (screenReceiver == null) {
            screenReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    String action = intent.getAction();
                    long now = System.currentTimeMillis();
                    if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                        screenOn = false;
                        if (!currentPkg.isEmpty()) lastSeenMap.put(currentPkg, now);
                        handler.removeCallbacks(tickRunnable);
                        LidaRestPlugin.handleSystemScreenOff(context, MainActivity.getLiveInstance());
                    } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                        screenOn = true;
                        if (!currentPkg.isEmpty()) {
                            Long last = lastSeenMap.get(currentPkg);
                            if (last != null && (now - last) > WellbeingLogic.SESSION_GRACE_MS) {
                                sessionStartMap.put(currentPkg, now);
                            }
                        }
                        handler.removeCallbacks(tickRunnable);
                        handler.post(tickRunnable);
                        LidaRestPlugin.handleSystemScreenOn(context, MainActivity.getLiveInstance());
                    }
                }
            };
            IntentFilter f = new IntentFilter();
            f.addAction(Intent.ACTION_SCREEN_OFF);
            f.addAction(Intent.ACTION_SCREEN_ON);
            try {
                if (Build.VERSION.SDK_INT >= 33) {
                    registerReceiver(screenReceiver, f, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    registerReceiver(screenReceiver, f);
                }
            } catch (Exception ignored) {}
        }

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
        boolean isStateChanged = (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED);

        // Ignora imediatamente eventos dos nossos próprios overlays (Dynamic Island / Tela de Bloqueio)
        // ou mudanças de conteúdo internas do próprio Lida (causa raiz do piscar e do contador parado).
        if (WellbeingLogic.isOwnOverlayOrNonActivityEvent(getPackageName(), pkg, cls, isStateChanged)) return;
        if (cls.contains("Toast")) return;

        Set<String> imes = getActiveImePackages(this);
        if (WellbeingLogic.isTransientSystemPackage(pkg, imes)) return;

        long now = System.currentTimeMillis();
        if (isStateChanged
                && blockSettingsGuard
                && (strictModeUntil > now || hasAnyActiveCooldown(this, now))) {
            if (WellbeingLogic.isSensitiveSettingsWindow(pkg, cls)) {
                performGlobalAction(GLOBAL_ACTION_HOME);
                removeDimOverlay();
                removeBlockOverlay();
                return;
            }
        }

        // Apenas TYPE_WINDOW_STATE_CHANGED troca o app em primeiro plano (ou bind inicial se currentPkg estiver vazio)
        boolean shouldSwitchPkg = isStateChanged || (currentPkg.isEmpty() && !pkg.equals(getPackageName()));
        if (shouldSwitchPkg && !pkg.equals(currentPkg)) {
            if (!currentPkg.isEmpty()) lastSeenMap.put(currentPkg, now);
            currentPkg = pkg;
            if (!pkg.equals(getPackageName())) {
                Long last = lastSeenMap.get(pkg);
                boolean newSession = !sessionStartMap.containsKey(pkg) || (last != null && (now - last) > WellbeingLogic.SESSION_GRACE_MS);
                if (newSession) sessionStartMap.put(pkg, now);

                WellbeingLogic.Rule r = rulesMap.get(pkg);
                boolean isBank = WellbeingLogic.isProtectedFinancialPackage(pkg, customBankPkgs);
                FocusService.setBankShieldActive(this, isBank);
                if (!isBank && r != null && r.enabled && newSession && island != null && getCooldownUntil(this, pkg) <= now) {
                    WellbeingLogic.DimResult initRes = WellbeingLogic.computeDimState(
                            0L, queryDailyUsedSec(pkg), r, 0L, now, checkSchedule(schedulesMap.get(pkg)));
                    if (!WellbeingLogic.DimResult.BLOCKED.equals(initRes.state)) {
                        island.showAppEntryToast(resolveAppLabel(pkg), r, initRes);
                    }
                }
            } else {
                FocusService.setBankShieldActive(this, false);
            }
            evaluateForeground();
        }

        // Nunca executa getRootInActiveWindow() dentro de bancos, carteiras, Pix, Gov.br ou autenticadores!
        if (WellbeingLogic.isProtectedFinancialPackage(currentPkg, customBankPkgs)
                || WellbeingLogic.isProtectedFinancialPackage(pkg, customBankPkgs)) {
            return;
        }

        // Filtro hardened e inalterável de conteúdo adulto (isenta WhatsApp, YouTube, Lida e sistema)
        // Não executa de novo enquanto o app já estiver sob cooldown (mantém a tela de bloqueio 100% fixa).
        if (!pkg.equals(getPackageName())
                && pkg.equals(currentPkg)
                && getCooldownUntil(this, currentPkg) <= now
                && !WellbeingLogic.isAdultFilterExempt(currentPkg, imes)
                && (now - lastAdultScanMs) >= 500L) {
            lastAdultScanMs = now;
            if (scanWindowForBlockedAdultContent()) {
                setCooldownUntil(this, currentPkg, now + WellbeingLogic.ADULT_BLOCK_COOLDOWN_MS, "protection");
                removeDimOverlay();
                evaluateForeground();
            }
        }
    }

    private boolean scanWindowForBlockedAdultContent() {
        AccessibilityNodeInfo root = null;
        try {
            root = getRootInActiveWindow();
            if (root == null) return false;
            int[] visited = new int[]{0};
            return scanNodeRecursive(root, visited, 120);
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean scanNodeRecursive(AccessibilityNodeInfo node, int[] visited, int limit) {
        if (node == null || visited[0] >= limit) return false;
        visited[0]++;
        CharSequence txt = node.getText();
        if (txt != null && WellbeingLogic.containsBlockedAdultTerm(txt.toString())) return true;
        CharSequence desc = node.getContentDescription();
        if (desc != null && WellbeingLogic.containsBlockedAdultTerm(desc.toString())) return true;
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = null;
            try {
                child = node.getChild(i);
                if (scanNodeRecursive(child, visited, limit)) return true;
            } catch (Exception ignored) {
            } finally {
                if (child != null) {
                    try { child.recycle(); } catch (Exception ignored) {}
                }
            }
        }
        return false;
    }

    @Override
    public void onInterrupt() {
        removeDimOverlay();
        removeBlockOverlay();
        if (island != null) island.detach();
    }

    @Override
    public void onDestroy() {
        instance = null;
        handler.removeCallbacks(tickRunnable);
        if (screenReceiver != null) {
            try { unregisterReceiver(screenReceiver); } catch (Exception ignored) {}
            screenReceiver = null;
        }
        removeDimOverlay();
        removeBlockOverlay();
        if (island != null) island.detach();
        BankSafeWellbeingMonitor.onAccessibilityStateChanged(false);
        super.onDestroy();
    }

    public static boolean isRunning() {
        return instance != null;
    }

    public static boolean disableSelfService() {
        if (Build.VERSION.SDK_INT >= 24 && instance != null) {
            try {
                instance.disableSelf();
                return true;
            } catch (Exception ignored) {}
        }
        return false;
    }

    public static boolean canDisableProtectionNow(Context ctx) {
        return !isStrictActive(ctx) && !hasAnyActiveCooldown(ctx, System.currentTimeMillis());
    }

    public static WellbeingLogic.Rule getRuleFor(String pkg) {
        return pkg != null ? rulesMap.get(pkg) : null;
    }

    public static JSONArray getSchedulesFor(String pkg) {
        return pkg != null ? schedulesMap.get(pkg) : null;
    }

    public static Set<String> getCustomBankPackages() {
        return customBankPkgs;
    }

    public static boolean startPreview(int durationSec) {
        if (instance != null) {
            previewStartMs = System.currentTimeMillis();
            previewDurationMs = Math.max(4, durationSec) * 1000L;
            instance.handler.post(instance::evaluateForeground);
            return true;
        }
        return BankSafeWellbeingMonitor.startPreview(durationSec);
    }

    public static void refreshIslandConfig() {
        if (instance != null && instance.island != null) {
            instance.island.reloadPrefs();
            instance.handler.post(instance::evaluateForeground);
        } else {
            BankSafeWellbeingMonitor.refreshIslandConfig();
        }
    }

    public static void onLauncherVisibilityChanged(boolean inLauncher) {
        if (instance != null) {
            if (inLauncher) {
                instance.currentPkg = instance.getPackageName();
                FocusService.setBankShieldActive(instance, false);
                instance.handler.post(() -> {
                    instance.removeDimOverlay();
                    instance.removeBlockOverlay();
                    if (instance.island != null) instance.island.hideImmediately();
                });
            }
        } else {
            BankSafeWellbeingMonitor.onLauncherVisibilityChanged(inLauncher);
        }
    }

    public static void pushIslandNotification(String key, String kind, String title, String body, String actionType, String taskId) {
        // Nunca exibe a Dynamic Island por cima do Lida Launcher, Tela de Descanso ou apps bancários
        if (MainActivity.isLauncherResumed() || LidaRestPlugin.isNativeRestOpen()) return;
        if (instance != null) {
            if (WellbeingLogic.isProtectedFinancialPackage(instance.currentPkg, customBankPkgs)) return;
            if (instance.island != null) instance.island.pushNotification(key, kind, title, body, actionType, taskId);
        } else {
            BankSafeWellbeingMonitor.pushIslandNotification(key, kind, title, body, actionType, taskId);
        }
    }

    public static boolean isIslandChannelActive() {
        if (instance != null && instance.island != null) return instance.island.isUseAsNotifChannel();
        return BankSafeWellbeingMonitor.isIslandChannelActive();
    }

    private void evaluateForeground() {
        long now = System.currentTimeMillis();

        // A Dynamic Island e overlays nunca devem aparecer no Lida, Tela de Descanso ou apps bancários / Pix
        if (MainActivity.isLauncherResumed()
                || LidaRestPlugin.isNativeRestOpen()
                || currentPkg.isEmpty()
                || currentPkg.equals(getPackageName())) {
            FocusService.setBankShieldActive(this, false);
            removeDimOverlay();
            removeBlockOverlay();
            if (island != null) island.hideImmediately();
            return;
        }

        if (WellbeingLogic.isProtectedFinancialPackage(currentPkg, customBankPkgs)) {
            FocusService.setBankShieldActive(this, true);
            removeDimOverlay();
            removeBlockOverlay();
            if (island != null) island.detach();
            return;
        }
        FocusService.setBankShieldActive(this, false);

        // Verifica tarefas agendadas que chegaram na hora para a Ilha de Controle de Tempo
        if (island != null) {
            Calendar cal = Calendar.getInstance();
            String todayIso = String.format(Locale.US, "%04d-%02d-%02d",
                    cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH));
            String nowHHMM = String.format(Locale.US, "%02d:%02d",
                    cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE));
            island.checkDueScheduledTasks(todayIso, nowHHMM);
        }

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

        long coolUntil = getCooldownUntil(this, currentPkg);
        String coolReason = getCooldownReason(this, currentPkg);
        String lang = Locale.getDefault().getLanguage();
        if (coolUntil > now) {
            long leftSec = (long) Math.ceil((coolUntil - now) / 1000.0);
            removeDimOverlay();
            if (island != null) island.update(null, true);
            String title = "protection".equals(coolReason)
                    ? WellbeingLogic.tr(lang, "Bloqueio de proteção", "Protection block", "Bloqueo de protección")
                    : WellbeingLogic.tr(lang, "App pausado", "App paused", "App pausada");
            String sub = "protection".equals(coolReason)
                    ? WellbeingLogic.tr(lang, "Conteúdo adulto bloqueado automaticamente", "Adult content blocked automatically", "Contenido adulto bloqueado automáticamente")
                    : WellbeingLogic.tr(lang, "Volte com calma quando o tempo zerar", "Come back calmly when the timer ends", "Vuelve con calma cuando termine el tiempo");
            showOrUpdateBlockOverlay(title, sub, leftSec);
            return;
        }

        WellbeingLogic.Rule rule = rulesMap.get(currentPkg);
        if (rule == null || !rule.enabled) {
            removeDimOverlay();
            removeBlockOverlay();
            Long startObj = sessionStartMap.get(currentPkg);
            long sessionStart = startObj != null ? startObj : now;
            if (startObj == null) sessionStartMap.put(currentPkg, now);
            long sessionSec = Math.max(0L, (now - sessionStart) / 1000L);
            if (island != null) {
                island.update(island.buildDefaultAppTimeItem(currentPkg, resolveAppLabel(currentPkg), sessionSec), false);
            }
            return;
        }

        Long startObj = sessionStartMap.get(currentPkg);
        long sessionStart = startObj != null ? startObj : now;
        if (startObj == null) sessionStartMap.put(currentPkg, now);
        long sessionSec = Math.max(0L, (now - sessionStart) / 1000L);
        long dailySec = queryDailyUsedSec(currentPkg);
        boolean inSchedule = checkSchedule(schedulesMap.get(currentPkg));

        WellbeingLogic.DimResult res = WellbeingLogic.computeDimState(
                sessionSec, dailySec, rule, 0L, now, inSchedule);

        if (WellbeingLogic.DimResult.BLOCKED.equals(res.state)) {
            if (res.cooldownLeftSec > 0) {
                setCooldownUntil(this, currentPkg, now + res.cooldownLeftSec * 1000L, res.reason);
            }
            sessionStartMap.remove(currentPkg);
            removeDimOverlay();
            if (island != null) island.update(null, true);
            String title = WellbeingLogic.tr(lang, "Tempo esgotado", "Time is up", "Tiempo agotado");
            String sub = "schedule".equals(res.reason)
                    ? (rule.label + WellbeingLogic.tr(lang, " bloqueado neste horário", " blocked during this schedule", " bloqueada en este horario"))
                    : (rule.label + WellbeingLogic.tr(lang, " atingiu o limite", " reached the limit", " alcanzó el límite"));
            showOrUpdateBlockOverlay(title, sub, res.cooldownLeftSec);
        } else if (WellbeingLogic.DimResult.DIMMING.equals(res.state)) {
            removeBlockOverlay();
            float p = Math.min(1f, Math.max(0f, res.alpha / WellbeingLogic.MAX_DIM_ALPHA));
            showOrUpdateDimOverlay(p);
            if (island != null) island.update(island.buildAppTimeItem(rule, sessionSec, res), false);
        } else {
            removeDimOverlay();
            removeBlockOverlay();
            if (island != null) island.update(island.buildAppTimeItem(rule, sessionSec, res), false);
        }
    }

    private String resolveAppLabel(String pkg) {
        if (pkg == null || pkg.isEmpty()) return "";
        String cached = labelCache.get(pkg);
        if (cached != null) return cached;
        String label = pkg;
        try {
            PackageManager pm = getPackageManager();
            CharSequence cs = pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0));
            if (cs != null && cs.length() > 0) label = cs.toString();
        } catch (Exception ignored) {}
        labelCache.put(pkg, label);
        return label;
    }

    private void showOrUpdateBlockOverlay(String title, String sub, long leftSec) {
        if (wm == null) return;
        String lang = Locale.getDefault().getLanguage();
        String btnText = WellbeingLogic.tr(lang, "Voltar ao início", "Back to Home", "Volver al inicio");
        if (blockOverlay == null) {
            blockOverlay = new QuietLinearLayout(this);
            blockOverlay.setOrientation(LinearLayout.VERTICAL);
            blockOverlay.setGravity(Gravity.CENTER);
            blockOverlay.setBackgroundColor(Color.parseColor("#FA050608"));
            blockOverlay.setClickable(true);
            blockOverlay.setFocusable(true);
            int pad = dp(28);
            blockOverlay.setPadding(pad, pad, pad, pad);

            blockTitleTv = new TextView(this);
            blockTitleTv.setTextColor(Color.WHITE);
            blockTitleTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
            blockTitleTv.setTypeface(Typeface.DEFAULT_BOLD);
            blockTitleTv.setGravity(Gravity.CENTER);
            blockOverlay.addView(blockTitleTv);

            blockSubTv = new TextView(this);
            blockSubTv.setTextColor(Color.parseColor("#9AA2B0"));
            blockSubTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            blockSubTv.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.topMargin = dp(8);
            blockOverlay.addView(blockSubTv, slp);

            blockTimerTv = new TextView(this);
            blockTimerTv.setTextColor(Color.parseColor("#F2C14E"));
            blockTimerTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 44);
            blockTimerTv.setTypeface(Typeface.DEFAULT_BOLD);
            blockTimerTv.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tlp.topMargin = dp(24);
            blockOverlay.addView(blockTimerTv, tlp);

            blockBtnTv = new TextView(this);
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
                performGlobalAction(GLOBAL_ACTION_HOME);
            });
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            blp.topMargin = dp(32);
            blockOverlay.addView(blockBtnTv, blp);

            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                            | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            if (Build.VERSION.SDK_INT >= 28) {
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            }
            try {
                wm.addView(blockOverlay, lp);
            } catch (Exception e) {
                blockOverlay = null;
                return;
            }
        }
        setTextIfChanged(blockTitleTv, title);
        setTextIfChanged(blockSubTv, sub);
        setTextIfChanged(blockBtnTv, btnText);
        if (blockTimerTv != null) {
            String timerStr;
            if (leftSec > 0) {
                long m = leftSec / 60L;
                long s = leftSec % 60L;
                timerStr = String.format(Locale.US, "%02d:%02d", m, s);
            } else {
                timerStr = WellbeingLogic.tr(lang, "Bloqueado", "Blocked", "Bloqueada");
            }
            setTextIfChanged(blockTimerTv, timerStr);
        }
    }

    private static void setTextIfChanged(TextView tv, String text) {
        if (tv == null || text == null) return;
        CharSequence cur = tv.getText();
        if (cur == null || !text.equals(cur.toString())) {
            tv.setText(text);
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

    private boolean checkSchedule(JSONArray schedules) {
        return checkScheduleStatic(schedules);
    }

    static boolean checkScheduleStatic(JSONArray schedules) {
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
                for (InputMethodInfo info : imm.getInputMethodList()) out.add(info.getPackageName());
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
                if (FocusService.canOverlay(this)) {
                    try {
                        int type = Build.VERSION.SDK_INT >= 26
                                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                                : WindowManager.LayoutParams.TYPE_PHONE;
                        WindowManager.LayoutParams fb = new WindowManager.LayoutParams(
                                WindowManager.LayoutParams.MATCH_PARENT,
                                WindowManager.LayoutParams.MATCH_PARENT,
                                type, flags, PixelFormat.TRANSLUCENT);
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
        if (dimOverlay != null) dimOverlay.setTargetProgress(progress);
    }

    private void removeDimOverlay() {
        if (dimOverlay != null && wm != null) {
            try { wm.removeView(dimOverlay); } catch (Exception ignored) {}
            dimOverlay = null;
        }
    }

    private long queryDailyUsedSec(String pkg) {
        return queryDailyUsedSecStatic(this, pkg);
    }

    static long queryDailyUsedSecStatic(Context ctx, String pkg) {
        if (!LidaWellbeingPlugin.hasUsageAccess(ctx)) return 0L;
        UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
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
        customBankPkgs.clear();
        try {
            JSONArray ba = new JSONArray(sp.getString(LidaWellbeingPlugin.KEY_BANK_APPS, "[]"));
            for (int i = 0; i < ba.length(); i++) {
                String p = ba.optString(i, "").trim();
                if (!p.isEmpty() && !WellbeingLogic.isBrowserPackage(p)) customBankPkgs.add(p);
            }
        } catch (Exception ignored) {}
        try {
            JSONArray arr = new JSONArray(sp.getString(LidaWellbeingPlugin.KEY_RULES, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String pkg = o.optString("packageName", "");
                if (pkg.isEmpty()) continue;
                rulesMap.put(pkg, new WellbeingLogic.Rule(
                        pkg,
                        o.optString("label", pkg),
                        o.optInt("dailyLimitMin", 30),
                        o.optInt("sessionLimitMin", 10),
                        o.optBoolean("dimEnabled", true),
                        o.optInt("dimDurationSec", 60),
                        o.optInt("cooldownMin", 15),
                        o.optBoolean("enabled", true),
                        o.optString("displayMode", "default")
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

    public static String getCooldownReason(Context ctx, String pkg) {
        return ctx.getSharedPreferences(REASON_PREFS, Context.MODE_PRIVATE).getString(pkg, "");
    }

    public static void setCooldownUntil(Context ctx, String pkg, long untilMs) {
        setCooldownUntil(ctx, pkg, untilMs, "cooldown");
    }

    public static void setCooldownUntil(Context ctx, String pkg, long untilMs, String reason) {
        ctx.getSharedPreferences(COOL_PREFS, Context.MODE_PRIVATE).edit().putLong(pkg, untilMs).apply();
        ctx.getSharedPreferences(REASON_PREFS, Context.MODE_PRIVATE).edit().putString(pkg, reason != null ? reason : "").apply();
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
                o.put("reason", getCooldownReason(ctx, e.getKey()));
                arr.put(o);
            }
        }
        return arr;
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }
}
