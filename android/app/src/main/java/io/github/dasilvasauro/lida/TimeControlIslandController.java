package io.github.dasilvasauro.lida;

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
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * "Controle de Tempo" — Dynamic Island dedicada ao Lida no canto superior esquerdo da Status Bar
 * (projetada para o espaço livre à esquerda do relógio central no Galaxy S10e).
 * - Container horizontal invisível com fade nas bordas e swipe lateral quando há múltiplos avisos
 * - Suporta: tempo de uso/restante/até escurecer do app, timers/Pomodoro ao vivo com barra de progresso,
 *   chegada de tarefa agendada e notificações do Lida (água, ofensiva, foco, lembretes) com ações rápidas
 */
public final class TimeControlIslandController {

    private static final String PREFS = "lida_time_control";
    private static final String KEY_PREFS = "tc_prefs";
    private static final String KEY_TIMERS = "tc_timers";
    private static final String KEY_TASKS = "tc_tasks";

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
            this.kind = kind;
            this.pillText = pillText;
            this.title = title;
            this.subtitle = subtitle;
            this.actionType = actionType != null ? actionType : "";
            this.taskId = taskId != null ? taskId : "";
            this.progress = progress;
            this.accentColor = accentColor;
            this.expiresAt = expiresAt;
        }
    }

    private final Context ctx;
    private final WindowManager wm;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private LinearLayout rootWrap;
    private HorizontalScrollView scrollRow;
    private LinearLayout pillContainer;
    private LinearLayout expandedCard;
    private WindowManager.LayoutParams lp;

    private boolean enabled = true;
    private String defaultDisplayMode = "remaining"; // elapsed | remaining | until_dim | hidden
    private boolean showEntrySummary = true;
    private boolean showTaskAlerts = true;
    private boolean useAsNotifChannel = true;

    private final List<IslandItem> notifQueue = new ArrayList<>();
    private final List<String> alertedTaskKeys = new ArrayList<>();
    private JSONArray syncedTimers = new JSONArray();
    private JSONArray syncedTasks = new JSONArray();

    private IslandItem expandedItem = null;
    private long expandedUntilMs = 0L;
    private String lastSignature = "";
    private boolean attached = false;

    public TimeControlIslandController(Context ctx, WindowManager wm) {
        this.ctx = ctx;
        this.wm = wm;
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

    public void showAppEntrySummary(String appLabel, int sessionLimitMin, int dimDurationSec, boolean dimEnabled) {
        if (!enabled || !showEntrySummary) return;
        String sub = sessionLimitMin > 0
                ? ("Sessão " + sessionLimitMin + "m" + (dimEnabled ? " · escurece " + dimDurationSec + "s" : ""))
                : (dimEnabled ? ("Escurece " + dimDurationSec + "s") : "Limite diário ativo");
        expandedItem = new IslandItem(
                "entry:" + appLabel, "app", "", appLabel, sub, "", "", -1f, Color.parseColor("#8B98FF"), 0L
        );
        expandedUntilMs = System.currentTimeMillis() + 3600L;
        lastSignature = "";
    }

    public void pushNotification(String key, String kind, String title, String body, String actionType, String taskId) {
        if (!enabled) return;
        long now = System.currentTimeMillis();
        int accent = colorForKind(kind);
        String shortPill = shorten(title != null && !title.isEmpty() ? title : body, 12);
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
        expandedItem = item;
        expandedUntilMs = now + 4800L;
        lastSignature = "";
        handler.post(() -> update(null, false));
    }

    public void checkDueScheduledTasks(String todayIso, String nowHHMM) {
        if (!enabled || !showTaskAlerts || syncedTasks == null) return;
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
            pushNotification(key, "task", title, "Agendada para " + time, "TASK", id);
        }
    }

    public void update(IslandItem appItem, boolean hideCompletely) {
        long now = System.currentTimeMillis();
        if (!enabled || hideCompletely) {
            detach();
            return;
        }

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

        // Timers e Pomodoros ao vivo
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

        if (expandedItem != null && now > expandedUntilMs) {
            expandedItem = null;
        }

        if (items.isEmpty() && expandedItem == null) {
            detach();
            return;
        }

        StringBuilder sig = new StringBuilder();
        for (IslandItem x : items) {
            sig.append(x.key).append(':').append(x.pillText).append(':').append(Math.round(x.progress * 20)).append('|');
        }
        sig.append('#').append(expandedItem != null ? expandedItem.key : "");
        String curSig = sig.toString();

        ensureAttached();
        if (curSig.equals(lastSignature)) return;
        lastSignature = curSig;

        int maxIslandWidth = Math.round(ctx.getResources().getDisplayMetrics().widthPixels * 0.42f);
        if (scrollRow != null) {
            ViewGroup.LayoutParams slp = scrollRow.getLayoutParams();
            slp.width = ViewGroup.LayoutParams.WRAP_CONTENT;
            scrollRow.setLayoutParams(slp);
        }

        if (pillContainer != null) {
            pillContainer.removeAllViews();
            for (int i = 0; i < items.size(); i++) {
                IslandItem item = items.get(i);
                View pill = buildPillView(item);
                LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, dp(22));
                if (i > 0) plp.leftMargin = dp(4);
                pillContainer.addView(pill, plp);
            }
        }

        if (expandedCard != null) {
            expandedCard.removeAllViews();
            if (expandedItem != null) {
                expandedCard.setVisibility(View.VISIBLE);
                expandedCard.addView(buildExpandedCard(expandedItem, maxIslandWidth));
            } else {
                expandedCard.setVisibility(View.GONE);
            }
        }

        if (scrollRow != null) {
            scrollRow.measure(
                    View.MeasureSpec.makeMeasureSpec(maxIslandWidth, View.MeasureSpec.AT_MOST),
                    View.MeasureSpec.makeMeasureSpec(dp(24), View.MeasureSpec.AT_MOST));
            int desiredW = Math.min(maxIslandWidth, scrollRow.getMeasuredWidth());
            ViewGroup.LayoutParams slp = scrollRow.getLayoutParams();
            slp.width = Math.max(dp(24), desiredW);
            scrollRow.setLayoutParams(slp);
        }
    }

    public IslandItem buildAppTimeItem(WellbeingLogic.Rule rule, long sessionElapsedSec, WellbeingLogic.DimResult dim) {
        if (rule == null || !rule.enabled) return null;
        String mode = "default".equals(rule.displayMode) ? defaultDisplayMode : rule.displayMode;
        if ("hidden".equals(mode)) return null;

        String pill = "";
        float prog = -1f;
        int accent = Color.parseColor("#8B98FF");
        if (WellbeingLogic.DimResult.DIMMING.equals(dim.state)) {
            accent = Color.parseColor("#F2C14E");
        }
        if ("elapsed".equals(mode)) {
            pill = formatCompactSec(sessionElapsedSec);
        } else if ("until_dim".equals(mode)) {
            long dimWin = rule.dimEnabled ? Math.max(5, rule.dimDurationSec) : 0;
            long untilDim = dim.remainingSec >= 0 ? Math.max(0L, dim.remainingSec - dimWin) : -1L;
            pill = untilDim >= 0 ? (untilDim > 0 ? formatCompactSec(untilDim) : "Esc.") : formatCompactSec(sessionElapsedSec);
        } else {
            // remaining (padrão)
            if (dim.remainingSec >= 0 && dim.remainingSec < 86_400L) {
                pill = formatCompactSec(dim.remainingSec);
                long cap = rule.sessionLimitMin > 0 ? rule.sessionLimitMin * 60L : (rule.dailyLimitMin > 0 ? rule.dailyLimitMin * 60L : 0L);
                if (cap > 0) prog = Math.max(0f, Math.min(1f, 1f - ((float) dim.remainingSec / (float) cap)));
            } else {
                pill = formatCompactSec(sessionElapsedSec);
            }
        }
        return new IslandItem(
                "app:" + rule.packageName,
                "app",
                pill,
                rule.label,
                "Sessão " + formatCompactSec(sessionElapsedSec) + (dim.remainingSec >= 0 ? " · rest. " + formatCompactSec(dim.remainingSec) : ""),
                "",
                "",
                prog,
                accent,
                0L
        );
    }

    private View buildPillView(IslandItem item) {
        LinearLayout pill = new LinearLayout(ctx);
        pill.setOrientation(LinearLayout.VERTICAL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#EB0E1015"));
        bg.setCornerRadius(dp(999));
        bg.setStroke(dp(1), Color.argb(65, Color.red(item.accentColor), Color.green(item.accentColor), Color.blue(item.accentColor)));
        pill.setBackground(bg);
        pill.setPadding(dp(7), dp(2), dp(8), dp(2));

        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);

        MiniIconView ic = new MiniIconView(ctx, item.kind, item.accentColor);
        LinearLayout.LayoutParams icLp = new LinearLayout.LayoutParams(dp(11), dp(11));
        icLp.rightMargin = dp(4);
        row.addView(ic, icLp);

        TextView tv = new TextView(ctx);
        tv.setText(item.pillText);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setSingleLine(true);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(tv);
        pill.addView(row);

        if (item.progress >= 0f) {
            View barBg = new View(ctx);
            barBg.setBackgroundColor(Color.argb(90, Color.red(item.accentColor), Color.green(item.accentColor), Color.blue(item.accentColor)));
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                    Math.max(dp(10), Math.round(dp(34) * item.progress)), dp(2));
            blp.topMargin = dp(1);
            pill.addView(barBg, blp);
        }

        pill.setOnClickListener(v -> {
            if (expandedItem != null && expandedItem.key.equals(item.key)) {
                expandedItem = null;
            } else {
                expandedItem = item;
                expandedUntilMs = System.currentTimeMillis() + 8500L;
            }
            lastSignature = "";
            update(null, false);
        });
        return pill;
    }

    private View buildExpandedCard(IslandItem item, int maxWidth) {
        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#F511141B"));
        bg.setCornerRadius(dp(14));
        bg.setStroke(dp(1), Color.argb(90, Color.red(item.accentColor), Color.green(item.accentColor), Color.blue(item.accentColor)));
        card.setBackground(bg);
        int pad = dp(10);
        card.setPadding(pad, dp(8), pad, dp(8));

        int w = Math.max(maxWidth, dp(220));
        int screenW = ctx.getResources().getDisplayMetrics().widthPixels;
        w = Math.min(w, screenW - dp(24));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(w, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.topMargin = dp(4);
        card.setLayoutParams(clp);

        LinearLayout head = new LinearLayout(ctx);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        MiniIconView ic = new MiniIconView(ctx, item.kind, item.accentColor);
        LinearLayout.LayoutParams icLp = new LinearLayout.LayoutParams(dp(15), dp(15));
        icLp.rightMargin = dp(7);
        head.addView(ic, icLp);

        TextView title = new TextView(ctx);
        title.setText(item.title);
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        head.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView close = new TextView(ctx);
        close.setText("✕");
        close.setTextColor(Color.parseColor("#9AA2B0"));
        close.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        close.setPadding(dp(6), dp(2), dp(2), dp(2));
        close.setOnClickListener(v -> dismissItem(item));
        head.addView(close);
        card.addView(head);

        if (item.subtitle != null && !item.subtitle.isEmpty()) {
            TextView sub = new TextView(ctx);
            sub.setText(item.subtitle);
            sub.setTextColor(Color.parseColor("#B5BCC9"));
            sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            sub.setMaxLines(2);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.topMargin = dp(2);
            card.addView(sub, slp);
        }

        if ("TASK".equals(item.actionType) || "WATER".equals(item.actionType)) {
            LinearLayout acts = new LinearLayout(ctx);
            acts.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            alp.topMargin = dp(7);
            if ("TASK".equals(item.actionType)) {
                acts.addView(actionBtn("Concluir", item.accentColor, Color.BLACK, v -> {
                    LidaWellbeingPlugin.emitIslandAction(ctx, "done", item.taskId);
                    dismissItem(item);
                }));
                View sp = new View(ctx);
                acts.addView(sp, new LinearLayout.LayoutParams(dp(6), 1));
                acts.addView(actionBtn("+1h", Color.parseColor("#252B36"), Color.WHITE, v -> {
                    LidaWellbeingPlugin.emitIslandAction(ctx, "snooze", item.taskId);
                    dismissItem(item);
                }));
            } else {
                acts.addView(actionBtn("Bebi um copo", item.accentColor, Color.BLACK, v -> {
                    LidaWellbeingPlugin.emitIslandAction(ctx, "water", item.taskId);
                    dismissItem(item);
                }));
            }
            card.addView(acts, alp);
        }
        return card;
    }

    private TextView actionBtn(String label, int bgColor, int fgColor, View.OnClickListener onClick) {
        TextView b = new TextView(ctx);
        b.setText(label);
        b.setTextColor(fgColor);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setPadding(dp(10), dp(5), dp(10), dp(5));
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
        if (expandedItem != null && expandedItem.key.equals(item.key)) expandedItem = null;
        lastSignature = "";
        update(null, false);
    }

    private void ensureAttached() {
        if (attached || wm == null) return;
        rootWrap = new LinearLayout(ctx);
        rootWrap.setOrientation(LinearLayout.VERTICAL);
        rootWrap.setBackgroundColor(Color.TRANSPARENT);

        scrollRow = new HorizontalScrollView(ctx);
        scrollRow.setHorizontalScrollBarEnabled(false);
        scrollRow.setHorizontalFadingEdgeEnabled(true);
        scrollRow.setFadingEdgeLength(dp(18));
        scrollRow.setOverScrollMode(View.OVER_SCROLL_NEVER);
        scrollRow.setBackgroundColor(Color.TRANSPARENT);

        pillContainer = new LinearLayout(ctx);
        pillContainer.setOrientation(LinearLayout.HORIZONTAL);
        pillContainer.setGravity(Gravity.CENTER_VERTICAL);
        scrollRow.addView(pillContainer);
        rootWrap.addView(scrollRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(24)));

        expandedCard = new LinearLayout(ctx);
        expandedCard.setOrientation(LinearLayout.VERTICAL);
        expandedCard.setVisibility(View.GONE);
        rootWrap.addView(expandedCard, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
        lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                flags,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.x = dp(6);
        lp.y = dp(4);
        if (Build.VERSION.SDK_INT >= 28) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        try {
            wm.addView(rootWrap, lp);
            attached = true;
        } catch (Exception ignored) {
            attached = false;
        }
    }

    public void detach() {
        if (!attached || wm == null || rootWrap == null) return;
        try {
            wm.removeView(rootWrap);
        } catch (Exception ignored) {}
        attached = false;
        rootWrap = null;
        scrollRow = null;
        pillContainer = null;
        expandedCard = null;
        lastSignature = "";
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

    /** Ícone vetorial minimalista (sem depender de recursos XML). */
    private static final class MiniIconView extends View {
        private final String kind;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        MiniIconView(Context ctx, String kind, int color) {
            super(ctx);
            this.kind = kind != null ? kind : "app";
            paint.setColor(color);
            paint.setStyle(Paint.Style.FILL);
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
