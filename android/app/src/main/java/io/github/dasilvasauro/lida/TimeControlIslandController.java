package io.github.dasilvasauro.lida;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.animation.OvershootInterpolator;
import android.view.animation.PathInterpolator;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * "Controle de Tempo" — Dynamic Island unificada estilo iOS para o Lida Launcher:
 * - UMA única cápsula contínua (islandShell) dentro de uma janela fixa em (lp.x = 0, lp.y = 0)
 * - Toast central superior de entrada (tempo restante / limite / notificações) que se transforma
 *   fluidamente (60 FPS, ValueAnimator com curva spring) na pílula compacta no canto superior esquerdo
 * - Alinhamento vertical calibrado para o furo de câmera do Galaxy S10e (59.5% da status bar)
 * - Atualização in-place das pílulas (sem removeAllViews, zero piscar!) e swipe horizontal com fade
 */
public final class TimeControlIslandController {

    private static final String PREFS = "lida_time_control";
    private static final String KEY_PREFS = "tc_prefs";
    private static final String KEY_TIMERS = "tc_timers";
    private static final String KEY_TASKS = "tc_tasks";

    private static final int MODE_HIDDEN = 0;
    private static final int MODE_COMPACT_LEFT = 1;
    private static final int MODE_HERO_CENTER = 2;
    private static final int MODE_EXPANDED_CENTER = 3;

    private static final PathInterpolator IOS_SPRING = new PathInterpolator(0.20f, 1.0f, 0.32f, 1.0f);
    private static final OvershootInterpolator IOS_POP = new OvershootInterpolator(0.85f);

    public static final class IslandItem {
        final String key;
        final String kind; // app | timer | pomo | task | water | streak | focus | habit | info
        final String pillText;
        final String title;
        final String subtitle;
        final String actionType; // TASK | WATER | ""
        final String taskId;
        final float progress; // 0..1 (< 0 = sem barra)
        final int accentColor;
        final long expiresAt;

        IslandItem(String key, String kind, String pillText, String title, String subtitle,
                   String actionType, String taskId, float progress, int accentColor, long expiresAt) {
            this.key = key;
            this.kind = kind != null ? kind : "app";
            this.pillText = pillText != null ? pillText : "";
            this.title = title != null ? title : "";
            this.subtitle = subtitle != null ? subtitle : "";
            this.actionType = actionType != null ? actionType : "";
            this.taskId = taskId != null ? taskId : "";
            this.progress = progress;
            this.accentColor = accentColor;
            this.expiresAt = expiresAt;
        }
    }

    /** Root view silenciosa para acessibilidade (impede feedback loop em WellbeingAccessibilityService). */
    private final class StageView extends FrameLayout {
        StageView(Context ctx) {
            super(ctx);
            setClipChildren(false);
            setClipToPadding(false);
            setBackgroundColor(Color.TRANSPARENT);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }

        @Override public void sendAccessibilityEvent(int eventType) {}
        @Override public boolean dispatchPopulateAccessibilityEvent(AccessibilityEvent event) { return false; }

        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            if (ev.getAction() == MotionEvent.ACTION_DOWN
                    && (mode == MODE_EXPANDED_CENTER || mode == MODE_HERO_CENTER)
                    && islandShell != null) {
                float x = ev.getX();
                float y = ev.getY();
                float sx = islandShell.getTranslationX();
                float sy = islandShell.getTranslationY();
                boolean outside = x < sx || x > sx + curW || y < sy || y > sy + curH;
                if (outside) {
                    collapseToCompact();
                    return false;
                }
            }
            return false;
        }
    }

    private final Context ctx;
    private final WindowManager wm;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private StageView stageRoot;
    private FrameLayout islandShell;
    private GradientDrawable shellBg;
    private HorizontalScrollView compactLayer;
    private LinearLayout pillRow;
    private LinearLayout heroLayer;
    private MiniIconView heroIcon;
    private TextView heroTitle;
    private TextView heroBadge;
    private TextView heroClose;
    private TextView heroSub;
    private LinearLayout heroActions;
    private WindowManager.LayoutParams lp;

    private final LinkedHashMap<String, CompactChipView> chipViews = new LinkedHashMap<>();
    private final List<IslandItem> notifQueue = new ArrayList<>();
    private final List<String> alertedTaskKeys = new ArrayList<>();
    private List<IslandItem> latestItems = new ArrayList<>();
    private JSONArray syncedTimers = new JSONArray();
    private JSONArray syncedTasks = new JSONArray();

    private boolean enabled = true;
    private String defaultDisplayMode = "remaining";
    private boolean showEntrySummary = true;
    private boolean showTaskAlerts = true;
    private boolean useAsNotifChannel = true;
    private final boolean allowAccessibilityFallback;

    private boolean attached = false;
    private boolean stageWindowActive = false;
    private int mode = MODE_HIDDEN;
    private IslandItem heroItem = null;
    private long heroCollapseAtMs = 0L;
    private String lastHeroBoundKey = "";

    // Geometria animada da cápsula única (sempre relativa à origem fixa lp.x=0, lp.y=0)
    private float curX = 0f, curY = 0f, curW = 0f, curH = 0f, curR = 0f;
    private int curAccent = Color.parseColor("#8B98FF");
    private ValueAnimator morphAnim = null;
    private ValueAnimator widthAnim = null;

    public TimeControlIslandController(Context ctx, WindowManager wm) {
        this(ctx, wm, true);
    }

    public TimeControlIslandController(Context ctx, WindowManager wm, boolean allowAccessibilityFallback) {
        this.ctx = ctx;
        this.wm = wm;
        this.allowAccessibilityFallback = allowAccessibilityFallback;
        reloadPrefs();
    }

    public void reloadPrefs() {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            JSONObject p = new JSONObject(sp.getString(KEY_PREFS, "{}"));
            enabled = p.optBoolean("enabled", true);
            defaultDisplayMode = p.optString("defaultDisplayMode", "remaining");
            showEntrySummary = p.optBoolean("showEntrySummary", true);
            showTaskAlerts = p.optBoolean("showTaskAlerts", true);
            useAsNotifChannel = p.optBoolean("useAsNotificationChannel", true);
        } catch (Exception ignored) {}
        try {
            syncedTimers = new JSONArray(sp.getString(KEY_TIMERS, "[]"));
        } catch (Exception ignored) {
            syncedTimers = new JSONArray();
        }
        try {
            syncedTasks = new JSONArray(sp.getString(KEY_TASKS, "[]"));
        } catch (Exception ignored) {
            syncedTasks = new JSONArray();
        }
    }

    public static void saveSync(Context ctx, JSONObject prefs, JSONArray timers, JSONArray tasks) {
        SharedPreferences.Editor ed = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        if (prefs != null) ed.putString(KEY_PREFS, prefs.toString());
        if (timers != null) ed.putString(KEY_TIMERS, timers.toString());
        if (tasks != null) ed.putString(KEY_TASKS, tasks.toString());
        ed.apply();
    }

    public boolean isUseAsNotifChannel() {
        return enabled && useAsNotifChannel;
    }

    /**
     * Dispara o toast central superior ao entrar em um app com regra.
     * Depois de 2,5s, a MESMA cápsula se transforma suavemente na Dynamic Island no canto superior esquerdo.
     */
    public void showAppEntryToast(String appLabel, WellbeingLogic.Rule rule, WellbeingLogic.DimResult dim) {
        if (!enabled || !showEntrySummary || rule == null) return;
        String lang = Locale.getDefault().getLanguage();
        String safeLabel = (appLabel != null && !appLabel.isEmpty()) ? appLabel : rule.label;
        String title;
        if (dim != null && dim.remainingSec >= 0 && dim.remainingSec < 86_400L) {
            title = safeLabel + " · " + formatCompactSec(dim.remainingSec)
                    + WellbeingLogic.tr(lang, " rest.", " left", " rest.");
        } else {
            title = safeLabel;
        }
        String sub;
        if (rule.sessionLimitMin > 0) {
            sub = WellbeingLogic.tr(lang, "Sessão ", "Session ", "Sesión ")
                    + rule.sessionLimitMin + "m"
                    + (rule.dimEnabled ? WellbeingLogic.tr(lang, " · escurece ", " · dims ", " · oscurece ") + rule.dimDurationSec + "s" : "");
        } else if (rule.dailyLimitMin > 0) {
            sub = WellbeingLogic.tr(lang, "Limite ", "Limit ", "Límite ")
                    + rule.dailyLimitMin + "m"
                    + (rule.dimEnabled ? WellbeingLogic.tr(lang, " · escurece ", " · dims ", " · oscurece ") + rule.dimDurationSec + "s" : "");
        } else {
            sub = rule.dimEnabled
                    ? (WellbeingLogic.tr(lang, "Escurece ", "Dims ", "Oscurece ") + rule.dimDurationSec + "s")
                    : WellbeingLogic.tr(lang, "Controle de Tempo ativo", "Time Control active", "Control de Tiempo activo");
        }

        int accent = (dim != null && WellbeingLogic.DimResult.DIMMING.equals(dim.state))
                ? Color.parseColor("#F2C14E")
                : Color.parseColor("#8B98FF");
        IslandItem entry = new IslandItem(
                "entry:" + rule.packageName, "app", "", title, sub, "", "",
                dim != null && rule.sessionLimitMin > 0 && dim.remainingSec >= 0
                        ? Math.max(0f, Math.min(1f, 1f - ((float) dim.remainingSec / (float) (rule.sessionLimitMin * 60L))))
                        : -1f,
                accent, 0L
        );
        if (Looper.myLooper() == Looper.getMainLooper()) {
            presentHero(entry, MODE_HERO_CENTER, 2500L);
        } else {
            handler.post(() -> presentHero(entry, MODE_HERO_CENTER, 2500L));
        }
    }

    public void pushNotification(String key, String kind, String title, String body, String actionType, String taskId) {
        if (!enabled) return;
        long now = System.currentTimeMillis();
        int accent = colorForKind(kind);
        String shortPill = shorten(title != null && !title.isEmpty() ? title : body, 11);
        IslandItem item = new IslandItem(
                key != null && !key.isEmpty() ? key : ("n_" + now),
                kind != null ? kind : "task",
                shortPill,
                title != null ? title : "Lida",
                body != null ? body : "",
                actionType,
                taskId,
                -1f,
                accent,
                now + 120_000L
        );
        synchronized (notifQueue) {
            notifQueue.removeIf(x -> x.key.equals(item.key));
            notifQueue.add(0, item);
            while (notifQueue.size() > 8) notifQueue.remove(notifQueue.size() - 1);
        }
        handler.post(() -> {
            syncCompactChips(mergeActiveItems(null));
            presentHero(item, MODE_HERO_CENTER, 4600L);
        });
    }

    public void checkDueScheduledTasks(String todayIso, String nowHHMM) {
        if (!enabled || !showTaskAlerts || syncedTasks == null) return;
        String lang = Locale.getDefault().getLanguage();
        for (int i = 0; i < syncedTasks.length(); i++) {
            JSONObject t = syncedTasks.optJSONObject(i);
            if (t == null) continue;
            String id = t.optString("id", "");
            String due = t.optString("due", "");
            String time = t.optString("time", "");
            String title = t.optString("title", "");
            if (id.isEmpty() || !todayIso.equals(due) || !nowHHMM.equals(time)) continue;
            String key = "due:" + id + ":" + due + ":" + time;
            if (alertedTaskKeys.contains(key)) continue;
            alertedTaskKeys.add(key);
            if (alertedTaskKeys.size() > 80) alertedTaskKeys.remove(0);
            String sub = WellbeingLogic.tr(lang, "Agendada para ", "Scheduled for ", "Programada para ") + time;
            pushNotification(key, "task", title, sub, "TASK", id);
        }
    }

    public IslandItem buildDefaultAppTimeItem(String pkg, String appLabel, long sessionElapsedSec) {
        if (!enabled || "hidden".equals(defaultDisplayMode)) return null;
        String lang = Locale.getDefault().getLanguage();
        String pill = formatCompactSec(sessionElapsedSec);
        String label = (appLabel != null && !appLabel.isEmpty()) ? appLabel : pkg;
        String sub = WellbeingLogic.tr(lang, "Nesta sessão: ", "This session: ", "Esta sesión: ") + pill;
        return new IslandItem(
                "app:" + pkg,
                "app",
                pill,
                label,
                sub,
                "",
                "",
                -1f,
                Color.parseColor("#8B98FF"),
                0L
        );
    }

    public IslandItem buildAppTimeItem(WellbeingLogic.Rule rule, long sessionElapsedSec, WellbeingLogic.DimResult dim) {
        if (!enabled || rule == null || !rule.enabled) return null;
        String modeStr = "default".equals(rule.displayMode) ? defaultDisplayMode : rule.displayMode;
        if ("hidden".equals(modeStr)) return null;

        String lang = Locale.getDefault().getLanguage();
        String pill;
        float prog = -1f;
        int accent = Color.parseColor("#8B98FF");
        if (dim != null && WellbeingLogic.DimResult.DIMMING.equals(dim.state)) {
            accent = Color.parseColor("#F2C14E");
        }
        if ("elapsed".equals(modeStr)) {
            pill = formatCompactSec(sessionElapsedSec);
        } else if ("until_dim".equals(modeStr)) {
            long dimWin = rule.dimEnabled ? Math.max(5, rule.dimDurationSec) : 0;
            long untilDim = (dim != null && dim.remainingSec >= 0) ? Math.max(0L, dim.remainingSec - dimWin) : -1L;
            pill = untilDim >= 0 ? (untilDim > 0 ? formatCompactSec(untilDim) : WellbeingLogic.tr(lang, "Esc.", "Dim", "Osc.")) : formatCompactSec(sessionElapsedSec);
        } else {
            if (dim != null && dim.remainingSec >= 0 && dim.remainingSec < 86_400L) {
                pill = formatCompactSec(dim.remainingSec);
                long cap = rule.sessionLimitMin > 0 ? rule.sessionLimitMin * 60L : (rule.dailyLimitMin > 0 ? rule.dailyLimitMin * 60L : 0L);
                if (cap > 0) prog = Math.max(0f, Math.min(1f, 1f - ((float) dim.remainingSec / (float) cap)));
            } else {
                pill = formatCompactSec(sessionElapsedSec);
            }
        }
        String sub = WellbeingLogic.tr(lang, "Sessão ", "Session ", "Sesión ")
                + formatCompactSec(sessionElapsedSec)
                + ((dim != null && dim.remainingSec >= 0 && dim.remainingSec < 86_400L)
                ? (WellbeingLogic.tr(lang, " · rest. ", " · left ", " · rest. ") + formatCompactSec(dim.remainingSec))
                : "");
        return new IslandItem(
                "app:" + rule.packageName,
                "app",
                pill,
                rule.label,
                sub,
                "",
                "",
                prog,
                accent,
                0L
        );
    }

    public void update(IslandItem appItem, boolean hideCompletely) {
        long now = System.currentTimeMillis();
        if (!enabled || hideCompletely) {
            latestItems = new ArrayList<>();
            hideIslandSmooth();
            return;
        }

        List<IslandItem> items = mergeActiveItems(appItem);
        latestItems = items;

        if (items.isEmpty() && heroItem == null) {
            hideIslandSmooth();
            return;
        }

        ensureAttached();
        if (!attached) return;

        syncCompactChips(items);

        // Mantém o subtítulo/progresso atualizado se o cartão expandido for do app atual
        if (heroItem != null && (mode == MODE_HERO_CENTER || mode == MODE_EXPANDED_CENTER)) {
            if (appItem != null && heroItem.key.equals(appItem.key)) {
                heroItem = appItem;
                bindHeroContent(appItem, mode == MODE_EXPANDED_CENTER);
            }
            if (now >= heroCollapseAtMs) {
                collapseToCompact();
            }
            return;
        }

        if (items.isEmpty()) {
            hideIslandSmooth();
            return;
        }

        int targetW = measureCompactShellWidth();
        int targetAccent = items.get(0).accentColor;
        if (mode == MODE_HIDDEN) {
            animateAppearCompact(targetW, targetAccent);
        } else if (mode == MODE_COMPACT_LEFT) {
            applyAccentTint(targetAccent);
            if (morphAnim == null || !morphAnim.isRunning()) {
                int compactY = getCompactTopY();
                if (Math.abs(targetW - curW) >= dp(2)) {
                    animateCompactWidth(targetW, compactY);
                } else if (Math.abs(compactY - curY) >= 1f) {
                    curY = compactY;
                    islandShell.setTranslationY(curY);
                }
            }
        }
    }

    private List<IslandItem> mergeActiveItems(IslandItem appItem) {
        long now = System.currentTimeMillis();
        List<IslandItem> items = new ArrayList<>();
        synchronized (notifQueue) {
            Iterator<IslandItem> it = notifQueue.iterator();
            while (it.hasNext()) {
                IslandItem ni = it.next();
                if (ni.expiresAt > 0 && ni.expiresAt < now) it.remove();
            }
            items.addAll(notifQueue);
        }
        if (appItem != null && !appItem.pillText.isEmpty()) {
            items.add(0, appItem);
        }
        if (syncedTimers != null) {
            for (int i = 0; i < syncedTimers.length(); i++) {
                JSONObject tm = syncedTimers.optJSONObject(i);
                if (tm == null) continue;
                String kind = tm.optString("kind", "timer");
                String label = tm.optString("label", "Timer");
                long endsAt = tm.optLong("endsAt", 0L);
                long startedAt = tm.optLong("startedAt", 0L);
                long totalMs = Math.max(1000L, tm.optLong("totalMs", 1000L));
                String text;
                float prog = -1f;
                if (endsAt > now) {
                    long leftSec = Math.max(0L, (endsAt - now) / 1000L);
                    text = formatCompactSec(leftSec);
                    prog = Math.max(0f, Math.min(1f, 1f - ((float) (endsAt - now) / (float) totalMs)));
                } else if (startedAt > 0L) {
                    long elapsedSec = Math.max(0L, (now - startedAt) / 1000L);
                    text = formatCompactSec(elapsedSec);
                } else {
                    continue;
                }
                items.add(new IslandItem("tm:" + kind + ":" + i, kind, text, label, text, "", "", prog, colorForKind(kind), 0L));
            }
        }
        return items;
    }

    /** Reconciliação in-place das pílulas compactas (sem removeAllViews, zero piscar!). */
    private void syncCompactChips(List<IslandItem> items) {
        if (pillRow == null) return;
        List<String> validKeys = new ArrayList<>();
        for (IslandItem x : items) validKeys.add(x.key);

        Iterator<Map.Entry<String, CompactChipView>> it = chipViews.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, CompactChipView> e = it.next();
            if (!validKeys.contains(e.getKey())) {
                pillRow.removeView(e.getValue());
                it.remove();
            }
        }

        for (int i = 0; i < items.size(); i++) {
            IslandItem item = items.get(i);
            CompactChipView chip = chipViews.get(item.key);
            if (chip == null) {
                chip = new CompactChipView(ctx);
                chip.setOnClickListener(v -> onChipClicked(v.getTag() instanceof IslandItem ? (IslandItem) v.getTag() : item));
                chipViews.put(item.key, chip);
                LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, dp(22));
                if (i > 0) plp.leftMargin = dp(4);
                pillRow.addView(chip, Math.min(i, pillRow.getChildCount()), plp);
            } else {
                int curIdx = pillRow.indexOfChild(chip);
                if (curIdx != i) {
                    pillRow.removeView(chip);
                    pillRow.addView(chip, Math.min(i, pillRow.getChildCount()));
                }
                LinearLayout.LayoutParams plp = (LinearLayout.LayoutParams) chip.getLayoutParams();
                int wantMargin = i > 0 ? dp(4) : 0;
                if (plp.leftMargin != wantMargin) {
                    plp.leftMargin = wantMargin;
                    chip.setLayoutParams(plp);
                }
            }
            chip.setTag(item);
            chip.bind(item);
        }
    }

    private void onChipClicked(IslandItem item) {
        if (item == null) return;
        if ((mode == MODE_EXPANDED_CENTER || mode == MODE_HERO_CENTER)
                && heroItem != null && heroItem.key.equals(item.key)) {
            collapseToCompact();
            return;
        }
        presentHero(item, MODE_EXPANDED_CENTER, 8500L);
    }

    private void presentHero(IslandItem item, int targetMode, long holdMs) {
        if (!enabled || item == null) return;
        ensureAttached();
        if (!attached) return;

        cancelAnimations();
        boolean fromHidden = (mode == MODE_HIDDEN || stageRoot.getVisibility() != View.VISIBLE);
        int prevMode = mode;
        heroItem = item;
        heroCollapseAtMs = System.currentTimeMillis() + holdMs;
        mode = targetMode;

        bindHeroContent(item, targetMode == MODE_EXPANDED_CENTER);

        int screenW = getScreenWidth();
        int sbH = getStatusBarHeight();
        int heroW = Math.min(screenW - dp(32), dp(276));
        heroLayer.measure(
                View.MeasureSpec.makeMeasureSpec(heroW, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(dp(200), View.MeasureSpec.AT_MOST));
        int heroH = Math.max(dp(44), heroLayer.getMeasuredHeight());
        float heroX = (screenW - heroW) / 2f;
        float heroY = sbH + dp(6);
        float heroR = dp(20);

        ensureStageWindow(Math.max(sbH + dp(120), Math.round(heroY + heroH + dp(16))));
        stageRoot.setVisibility(View.VISIBLE);
        heroLayer.setVisibility(View.VISIBLE);
        applyAccentTint(item.accentColor);

        final float startX, startY, startW, startH, startR, startAlpha;
        if (fromHidden) {
            startW = heroW * 0.56f;
            startH = dp(24);
            startX = (screenW - startW) / 2f;
            startY = Math.max(dp(4), heroY - dp(10));
            startR = dp(12);
            startAlpha = 0f;
            compactLayer.setVisibility(View.GONE);
            compactLayer.setAlpha(0f);
            heroLayer.setAlpha(0f);
            islandShell.setAlpha(0f);
            islandShell.setScaleX(1f);
            islandShell.setScaleY(1f);
        } else {
            startX = curX;
            startY = curY;
            startW = Math.max(dp(28), curW);
            startH = Math.max(dp(22), curH);
            startR = curR;
            startAlpha = 1f;
            if (prevMode == MODE_COMPACT_LEFT) compactLayer.setVisibility(View.VISIBLE);
        }

        applyShellGeometry(startX, startY, startW, startH, startR);

        morphAnim = ValueAnimator.ofFloat(0f, 1f);
        morphAnim.setDuration(fromHidden ? 360L : 380L);
        morphAnim.setInterpolator(fromHidden ? IOS_POP : IOS_SPRING);
        morphAnim.addUpdateListener(va -> {
            float raw = (float) va.getAnimatedValue();
            float t = Math.max(0f, Math.min(1f, raw));
            float x = lerp(startX, heroX, raw);
            float y = lerp(startY, heroY, raw);
            float w = Math.max(dp(24), lerp(startW, heroW, raw));
            float h = Math.max(dp(22), lerp(startH, heroH, raw));
            float r = Math.max(dp(11), lerp(startR, heroR, t));
            applyShellGeometry(x, y, w, h, r);
            islandShell.setAlpha(lerp(startAlpha, 1f, Math.min(1f, t * 2.2f)));
            if (!fromHidden) {
                compactLayer.setAlpha(Math.max(0f, 1f - t * 3.0f));
            }
            heroLayer.setAlpha(Math.max(0f, Math.min(1f, (t - 0.24f) / 0.60f)));
        });
        morphAnim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (mode == MODE_HERO_CENTER || mode == MODE_EXPANDED_CENTER) {
                    applyShellGeometry(heroX, heroY, heroW, heroH, heroR);
                    islandShell.setAlpha(1f);
                    compactLayer.setAlpha(0f);
                    compactLayer.setVisibility(View.GONE);
                    heroLayer.setAlpha(1f);
                }
            }
        });
        morphAnim.start();
    }

    /** Animação assinatura: a cápsula central superior se transforma fluidamente na pílula do canto superior esquerdo. */
    private void collapseToCompact() {
        if (!attached) return;
        cancelAnimations();
        heroItem = null;
        heroCollapseAtMs = 0L;

        if (latestItems == null || latestItems.isEmpty()) {
            hideIslandSmooth();
            return;
        }

        mode = MODE_COMPACT_LEFT;
        syncCompactChips(latestItems);
        int targetW = measureCompactShellWidth();
        int targetH = dp(22);
        float targetX = dp(10);
        float targetY = getCompactTopY();
        float targetR = targetH / 2f;

        ensureStageWindow(Math.max(getStatusBarHeight() + dp(96), Math.round(curY + curH + dp(16))));
        compactLayer.setVisibility(View.VISIBLE);
        applyAccentTint(latestItems.get(0).accentColor);

        final float startX = curX;
        final float startY = curY;
        final float startW = Math.max(dp(24), curW);
        final float startH = Math.max(dp(22), curH);
        final float startR = curR;

        morphAnim = ValueAnimator.ofFloat(0f, 1f);
        morphAnim.setDuration(460L);
        morphAnim.setInterpolator(IOS_SPRING);
        morphAnim.addUpdateListener(va -> {
            float t = (float) va.getAnimatedValue();
            float x = lerp(startX, targetX, t);
            float y = lerp(startY, targetY, t);
            float w = Math.max(dp(24), lerp(startW, targetW, t));
            float h = Math.max(dp(22), lerp(startH, targetH, t));
            float r = lerp(startR, targetR, t);
            applyShellGeometry(x, y, w, h, r);
            heroLayer.setAlpha(Math.max(0f, 1f - t * 3.0f));
            compactLayer.setAlpha(Math.max(0f, Math.min(1f, (t - 0.34f) / 0.56f)));
        });
        morphAnim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (mode == MODE_COMPACT_LEFT) {
                    applyShellGeometry(targetX, targetY, targetW, targetH, targetR);
                    heroLayer.setAlpha(0f);
                    heroLayer.setVisibility(View.GONE);
                    compactLayer.setAlpha(1f);
                    shrinkToTightWindow(Math.round(targetX) + targetW + dp(6), Math.round(targetY) + targetH + dp(4));
                }
            }
        });
        morphAnim.start();
    }

    private void animateAppearCompact(int targetW, int accent) {
        cancelAnimations();
        mode = MODE_COMPACT_LEFT;
        int targetH = dp(22);
        float targetX = dp(10);
        float targetY = getCompactTopY();
        float targetR = targetH / 2f;

        stageRoot.setVisibility(View.VISIBLE);
        heroLayer.setVisibility(View.GONE);
        heroLayer.setAlpha(0f);
        compactLayer.setVisibility(View.VISIBLE);
        compactLayer.setAlpha(1f);
        applyAccentTint(accent);

        shrinkToTightWindow(Math.round(targetX) + targetW + dp(6), Math.round(targetY) + targetH + dp(4));
        final float startW = Math.min(targetW, dp(24));
        applyShellGeometry(targetX, targetY, startW, targetH, targetR);
        islandShell.setAlpha(0f);
        islandShell.setScaleX(0.76f);
        islandShell.setScaleY(0.76f);

        morphAnim = ValueAnimator.ofFloat(0f, 1f);
        morphAnim.setDuration(290L);
        morphAnim.setInterpolator(IOS_POP);
        morphAnim.addUpdateListener(va -> {
            float raw = (float) va.getAnimatedValue();
            float t = Math.max(0f, Math.min(1f, raw));
            float w = Math.max(dp(22), lerp(startW, targetW, raw));
            applyShellGeometry(targetX, targetY, w, targetH, targetR);
            islandShell.setAlpha(Math.min(1f, t * 1.8f));
            float sc = lerp(0.76f, 1f, raw);
            islandShell.setScaleX(sc);
            islandShell.setScaleY(sc);
        });
        morphAnim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (mode == MODE_COMPACT_LEFT) {
                    applyShellGeometry(targetX, targetY, targetW, targetH, targetR);
                    islandShell.setAlpha(1f);
                    islandShell.setScaleX(1f);
                    islandShell.setScaleY(1f);
                }
            }
        });
        morphAnim.start();
    }

    private void animateCompactWidth(int targetW, int targetY) {
        if (widthAnim != null) widthAnim.cancel();
        int targetH = dp(22);
        float targetX = dp(10);
        final float startW = curW;
        if (targetW > startW) {
            shrinkToTightWindow(Math.round(targetX) + targetW + dp(6), targetY + targetH + dp(4));
        }
        widthAnim = ValueAnimator.ofFloat(startW, targetW);
        widthAnim.setDuration(190L);
        widthAnim.setInterpolator(IOS_SPRING);
        widthAnim.addUpdateListener(va -> {
            float w = (float) va.getAnimatedValue();
            applyShellGeometry(targetX, targetY, w, targetH, targetH / 2f);
        });
        widthAnim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (mode == MODE_COMPACT_LEFT) {
                    shrinkToTightWindow(Math.round(targetX) + targetW + dp(6), targetY + targetH + dp(4));
                }
            }
        });
        widthAnim.start();
    }

    private void hideIslandSmooth() {
        if (!attached || mode == MODE_HIDDEN) return;
        cancelAnimations();
        mode = MODE_HIDDEN;
        heroItem = null;
        heroCollapseAtMs = 0L;

        morphAnim = ValueAnimator.ofFloat(1f, 0f);
        morphAnim.setDuration(190L);
        morphAnim.setInterpolator(IOS_SPRING);
        final float startScale = islandShell.getScaleX();
        morphAnim.addUpdateListener(va -> {
            float t = (float) va.getAnimatedValue();
            islandShell.setAlpha(t);
            float sc = lerp(0.68f, startScale, t);
            islandShell.setScaleX(sc);
            islandShell.setScaleY(sc);
        });
        morphAnim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (mode == MODE_HIDDEN) {
                    detach();
                }
            }
        });
        morphAnim.start();
    }

    private void bindHeroContent(IslandItem item, boolean showCloseAndActions) {
        if (heroLayer == null || item == null) return;
        String lang = Locale.getDefault().getLanguage();
        heroIcon.setStyle(item.kind, item.accentColor);
        setTextIfChanged(heroTitle, item.title);
        if (item.pillText != null && !item.pillText.isEmpty() && !showCloseAndActions) {
            heroBadge.setVisibility(View.VISIBLE);
            setTextIfChanged(heroBadge, item.pillText);
        } else {
            heroBadge.setVisibility(View.GONE);
        }
        heroClose.setVisibility(showCloseAndActions ? View.VISIBLE : View.GONE);
        heroClose.setOnClickListener(v -> dismissItem(item));

        if (item.subtitle != null && !item.subtitle.isEmpty()) {
            heroSub.setVisibility(View.VISIBLE);
            setTextIfChanged(heroSub, item.subtitle);
        } else {
            heroSub.setVisibility(View.GONE);
        }

        boolean hasActions = "TASK".equals(item.actionType) || "WATER".equals(item.actionType);
        String sig = item.key + "|" + item.actionType + "|" + hasActions;
        if (hasActions) {
            if (!sig.equals(lastHeroBoundKey)) {
                lastHeroBoundKey = sig;
                heroActions.removeAllViews();
                if ("TASK".equals(item.actionType)) {
                    heroActions.addView(actionBtn(
                            WellbeingLogic.tr(lang, "Concluir", "Done", "Listo"),
                            item.accentColor, Color.BLACK, v -> {
                                LidaWellbeingPlugin.emitIslandAction(ctx, "done", item.taskId);
                                dismissItem(item);
                            }));
                    heroActions.addView(new View(ctx), new LinearLayout.LayoutParams(dp(6), 1));
                    heroActions.addView(actionBtn("+1h", Color.parseColor("#252B36"), Color.WHITE, v -> {
                        LidaWellbeingPlugin.emitIslandAction(ctx, "snooze", item.taskId);
                        dismissItem(item);
                    }));
                } else {
                    heroActions.addView(actionBtn(
                            WellbeingLogic.tr(lang, "Bebi um copo", "Drank a glass", "Bebí un vaso"),
                            item.accentColor, Color.BLACK, v -> {
                                LidaWellbeingPlugin.emitIslandAction(ctx, "water", item.taskId);
                                dismissItem(item);
                            }));
                }
            }
            heroActions.setVisibility(View.VISIBLE);
        } else {
            lastHeroBoundKey = sig;
            heroActions.setVisibility(View.GONE);
        }
    }

    private TextView actionBtn(String label, int bgColor, int fgColor, View.OnClickListener onClick) {
        TextView b = new TextView(ctx);
        b.setText(label);
        b.setTextColor(fgColor);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setPadding(dp(11), dp(5), dp(11), dp(5));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(dp(999));
        b.setBackground(bg);
        b.setOnClickListener(onClick);
        return b;
    }

    private void dismissItem(IslandItem item) {
        synchronized (notifQueue) {
            notifQueue.removeIf(x -> x.key.equals(item.key));
        }
        collapseToCompact();
    }

    private void applyShellGeometry(float x, float y, float w, float h, float r) {
        curX = x;
        curY = y;
        curW = w;
        curH = h;
        curR = r;
        islandShell.setTranslationX(x);
        islandShell.setTranslationY(y);
        FrameLayout.LayoutParams slp = (FrameLayout.LayoutParams) islandShell.getLayoutParams();
        int wi = Math.max(1, Math.round(w));
        int hi = Math.max(1, Math.round(h));
        if (slp.width != wi || slp.height != hi) {
            slp.width = wi;
            slp.height = hi;
            islandShell.setLayoutParams(slp);
        }
        shellBg.setCornerRadius(Math.max(0f, r));
    }

    private void applyAccentTint(int accent) {
        if (accent == curAccent) return;
        curAccent = accent;
        shellBg.setStroke(dp(1), Color.argb(72, Color.red(accent), Color.green(accent), Color.blue(accent)));
    }

    private int measureCompactShellWidth() {
        int maxW = Math.round(getScreenWidth() * 0.39f);
        if (pillRow == null) return dp(48);
        pillRow.measure(
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
                View.MeasureSpec.makeMeasureSpec(dp(22), View.MeasureSpec.EXACTLY));
        return Math.max(dp(42), Math.min(maxW, pillRow.getMeasuredWidth()));
    }

    private void ensureAttached() {
        if (attached || wm == null) return;
        stageRoot = new StageView(ctx);
        stageRoot.setVisibility(View.GONE);

        islandShell = new FrameLayout(ctx);
        islandShell.setClipChildren(true);
        islandShell.setClipToPadding(true);
        shellBg = new GradientDrawable();
        shellBg.setColor(Color.parseColor("#F4090B0F"));
        shellBg.setCornerRadius(dp(11));
        shellBg.setStroke(dp(1), Color.argb(72, Color.red(curAccent), Color.green(curAccent), Color.blue(curAccent)));
        islandShell.setBackground(shellBg);
        islandShell.setOnClickListener(v -> {
            if (mode == MODE_HERO_CENTER || mode == MODE_EXPANDED_CENTER) {
                collapseToCompact();
            } else if (latestItems != null && !latestItems.isEmpty()) {
                presentHero(latestItems.get(0), MODE_EXPANDED_CENTER, 8500L);
            }
        });

        compactLayer = new HorizontalScrollView(ctx);
        compactLayer.setHorizontalScrollBarEnabled(false);
        compactLayer.setHorizontalFadingEdgeEnabled(true);
        compactLayer.setFadingEdgeLength(dp(14));
        compactLayer.setOverScrollMode(View.OVER_SCROLL_NEVER);
        compactLayer.setBackgroundColor(Color.TRANSPARENT);
        pillRow = new LinearLayout(ctx);
        pillRow.setOrientation(LinearLayout.HORIZONTAL);
        pillRow.setGravity(Gravity.CENTER_VERTICAL);
        compactLayer.addView(pillRow, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));
        islandShell.addView(compactLayer, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        heroLayer = new LinearLayout(ctx);
        heroLayer.setOrientation(LinearLayout.VERTICAL);
        heroLayer.setGravity(Gravity.CENTER_VERTICAL);
        heroLayer.setPadding(dp(13), dp(10), dp(13), dp(10));
        heroLayer.setVisibility(View.GONE);
        heroLayer.setAlpha(0f);

        LinearLayout head = new LinearLayout(ctx);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        heroIcon = new MiniIconView(ctx, "app", curAccent);
        LinearLayout.LayoutParams icLp = new LinearLayout.LayoutParams(dp(15), dp(15));
        icLp.rightMargin = dp(8);
        head.addView(heroIcon, icLp);

        heroTitle = new TextView(ctx);
        heroTitle.setTextColor(Color.WHITE);
        heroTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        heroTitle.setTypeface(Typeface.DEFAULT_BOLD);
        heroTitle.setSingleLine(true);
        heroTitle.setEllipsize(TextUtils.TruncateAt.END);
        head.addView(heroTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        heroBadge = new TextView(ctx);
        heroBadge.setTextColor(Color.parseColor("#D6DCE8"));
        heroBadge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
        heroBadge.setTypeface(Typeface.DEFAULT_BOLD);
        heroBadge.setPadding(dp(6), 0, 0, 0);
        head.addView(heroBadge);

        heroClose = new TextView(ctx);
        heroClose.setText("✕");
        heroClose.setTextColor(Color.parseColor("#9AA2B0"));
        heroClose.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        heroClose.setPadding(dp(8), dp(2), dp(2), dp(2));
        head.addView(heroClose);
        heroLayer.addView(head);

        heroSub = new TextView(ctx);
        heroSub.setTextColor(Color.parseColor("#B5BCC9"));
        heroSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
        heroSub.setMaxLines(2);
        heroSub.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.topMargin = dp(2);
        heroLayer.addView(heroSub, slp);

        heroActions = new LinearLayout(ctx);
        heroActions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.topMargin = dp(8);
        heroLayer.addView(heroActions, alp);

        islandShell.addView(heroLayer, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL));

        stageRoot.addView(islandShell, new FrameLayout.LayoutParams(dp(48), dp(22), Gravity.TOP | Gravity.START));

        // Prefere TYPE_APPLICATION_OVERLAY sempre que permitido: no Android 12+,
        // apps bancários que usam setHideOverlayWindows(true) ocultam essa janela nativamente.
        int overlayType;
        if (FocusService.canOverlay(ctx)) {
            overlayType = Build.VERSION.SDK_INT >= 26
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
        } else if (allowAccessibilityFallback) {
            overlayType = WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY;
        } else {
            return;
        }

        lp = new WindowManager.LayoutParams(
                1, 1,
                overlayType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        // Origem INVARIANTE: toda animação usa translationX/Y dentro desta janela (zero salto no SurfaceFlinger!)
        lp.x = 0;
        lp.y = 0;
        if (Build.VERSION.SDK_INT >= 28) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        try {
            wm.addView(stageRoot, lp);
            attached = true;
            stageWindowActive = false;
        } catch (Exception ignored) {
            attached = false;
        }
    }

    private void ensureStageWindow(int heightPx) {
        if (!attached || lp == null || stageRoot == null) return;
        int w = getScreenWidth();
        int h = Math.max(dp(120), heightPx);
        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
        if (!stageWindowActive || lp.width != w || lp.height < h || lp.flags != flags) {
            lp.width = w;
            lp.height = h;
            lp.flags = flags;
            stageWindowActive = true;
            safeUpdateWindow();
        }
    }

    private void shrinkToTightWindow(int widthPx, int heightPx) {
        if (!attached || lp == null || stageRoot == null) return;
        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
        int w = Math.max(dp(48), widthPx);
        int h = Math.max(dp(28), heightPx);
        if (stageWindowActive || lp.width != w || lp.height != h || lp.flags != flags) {
            lp.width = w;
            lp.height = h;
            lp.flags = flags;
            stageWindowActive = false;
            safeUpdateWindow();
        }
    }

    private void parkHiddenWindow() {
        if (!attached || lp == null || stageRoot == null) return;
        lp.width = 1;
        lp.height = 1;
        lp.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
        stageWindowActive = false;
        safeUpdateWindow();
    }

    private void safeUpdateWindow() {
        try {
            wm.updateViewLayout(stageRoot, lp);
        } catch (Exception ignored) {}
    }

    private void cancelAnimations() {
        if (morphAnim != null) { morphAnim.cancel(); morphAnim = null; }
        if (widthAnim != null) { widthAnim.cancel(); widthAnim = null; }
    }

    /** Remove totalmente a janela do WindowManager (nenhuma janela 1x1 fantasma em bancos, Lida ou Descanso). */
    public void hideImmediately() {
        cancelAnimations();
        detach();
    }

    public void detach() {
        cancelAnimations();
        if (!attached || wm == null || stageRoot == null) return;
        try {
            wm.removeView(stageRoot);
        } catch (Exception ignored) {}
        attached = false;
        stageWindowActive = false;
        mode = MODE_HIDDEN;
        heroItem = null;
        chipViews.clear();
        stageRoot = null;
        islandShell = null;
        compactLayer = null;
        pillRow = null;
        heroLayer = null;
        lastHeroBoundKey = "";
    }

    private int getScreenWidth() {
        return ctx.getResources().getDisplayMetrics().widthPixels;
    }

    private int getStatusBarHeight() {
        int id = ctx.getResources().getIdentifier("status_bar_height", "dimen", "android");
        if (id > 0) {
            int px = ctx.getResources().getDimensionPixelSize(id);
            if (px > 0) return px;
        }
        return dp(28);
    }

    private int getCompactTopY() {
        return WellbeingLogic.computeCompactStatusBarTopY(getStatusBarHeight(), dp(22), dp(28), dp(2));
    }

    private static float lerp(float a, float b, float t) {
        return a + (b - a) * t;
    }

    private static void setTextIfChanged(TextView tv, String text) {
        if (tv == null || text == null) return;
        CharSequence cur = tv.getText();
        if (cur == null || !text.equals(cur.toString())) tv.setText(text);
    }

    private static int colorForKind(String kind) {
        if ("water".equals(kind)) return Color.parseColor("#38BDF8");
        if ("streak".equals(kind)) return Color.parseColor("#FB923C");
        if ("focus".equals(kind) || "pomo".equals(kind)) return Color.parseColor("#A78BFA");
        if ("timer".equals(kind)) return Color.parseColor("#5FE3B5");
        if ("habit".equals(kind)) return Color.parseColor("#4ADE80");
        return Color.parseColor("#8B98FF");
    }

    private static String shorten(String s, int max) {
        if (s == null) return "";
        String clean = s.trim();
        return clean.length() > max ? clean.substring(0, max - 1) + "…" : clean;
    }

    private static String formatCompactSec(long sec) {
        long s = Math.max(0L, sec);
        if (s < 60L) return s + "s";
        long m = s / 60L;
        if (m < 60L) return m + "m";
        long h = m / 60L;
        long rm = m % 60L;
        return rm > 0 ? (h + "h" + rm) : (h + "h");
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics());
    }

    /** Pílula compacta atualizada in-place (zero reconstrução de view por segundo). */
    private final class CompactChipView extends LinearLayout {
        private final MiniIconView iconView;
        private final TextView textView;
        private final View progressBar;
        private int lastProgressPx = -1;
        private int lastColor = 0;

        CompactChipView(Context ctx) {
            super(ctx);
            setOrientation(VERTICAL);
            setGravity(Gravity.CENTER_VERTICAL);
            setPadding(dp(8), dp(1), dp(8), dp(1));

            LinearLayout row = new LinearLayout(ctx);
            row.setOrientation(HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);

            iconView = new MiniIconView(ctx, "app", Color.parseColor("#8B98FF"));
            LinearLayout.LayoutParams icLp = new LinearLayout.LayoutParams(dp(10), dp(10));
            icLp.rightMargin = dp(4);
            row.addView(iconView, icLp);

            textView = new TextView(ctx);
            textView.setTextColor(Color.WHITE);
            textView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
            textView.setTypeface(Typeface.DEFAULT_BOLD);
            textView.setSingleLine(true);
            textView.setEllipsize(TextUtils.TruncateAt.END);
            row.addView(textView);
            addView(row);

            progressBar = new View(ctx);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(dp(10), dp(2));
            blp.topMargin = dp(1);
            addView(progressBar, blp);
        }

        void bind(IslandItem item) {
            iconView.setStyle(item.kind, item.accentColor);
            setTextIfChanged(textView, item.pillText);
            if (item.progress >= 0f) {
                progressBar.setVisibility(VISIBLE);
                int w = Math.max(dp(6), Math.round(dp(34) * item.progress));
                if (w != lastProgressPx) {
                    lastProgressPx = w;
                    ViewGroup.LayoutParams blp = progressBar.getLayoutParams();
                    blp.width = w;
                    progressBar.setLayoutParams(blp);
                }
                int barColor = Color.argb(145, Color.red(item.accentColor), Color.green(item.accentColor), Color.blue(item.accentColor));
                if (barColor != lastColor) {
                    lastColor = barColor;
                    progressBar.setBackgroundColor(barColor);
                }
            } else {
                progressBar.setVisibility(GONE);
            }
        }
    }

    /** Ícone vetorial minimalista (sem depender de recursos XML). */
    private static final class MiniIconView extends View {
        private String kind;
        private int color;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        MiniIconView(Context ctx, String kind, int color) {
            super(ctx);
            this.kind = kind != null ? kind : "app";
            this.color = color;
            paint.setColor(color);
            paint.setStyle(Paint.Style.FILL);
        }

        void setStyle(String newKind, int newColor) {
            String k = newKind != null ? newKind : "app";
            if (k.equals(this.kind) && newColor == this.color) return;
            this.kind = k;
            this.color = newColor;
            paint.setColor(newColor);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth();
            float h = getHeight();
            float cx = w / 2f;
            float cy = h / 2f;
            if ("water".equals(kind)) {
                Path p = new Path();
                p.moveTo(cx, h * 0.08f);
                p.cubicTo(w * 0.92f, h * 0.55f, w * 0.85f, h * 0.95f, cx, h * 0.95f);
                p.cubicTo(w * 0.15f, h * 0.95f, w * 0.08f, h * 0.55f, cx, h * 0.08f);
                c.drawPath(p, paint);
            } else if ("streak".equals(kind)) {
                Path p = new Path();
                p.moveTo(cx, h * 0.06f);
                p.quadTo(w * 0.94f, h * 0.52f, cx, h * 0.94f);
                p.quadTo(w * 0.06f, h * 0.52f, cx, h * 0.06f);
                c.drawPath(p, paint);
            } else if ("focus".equals(kind) || "pomo".equals(kind)) {
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(Math.max(1.5f, w * 0.14f));
                c.drawCircle(cx, cy, w * 0.36f, paint);
                paint.setStyle(Paint.Style.FILL);
                c.drawCircle(cx, cy, w * 0.14f, paint);
            } else {
                c.drawCircle(cx, cy, w * 0.36f, paint);
            }
        }
    }
}
