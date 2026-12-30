package io.github.dasilvasauro.lida;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Lógica pura de Bem-estar Digital (testável em JUnit sem emulador):
 * - Escurecimento gradual em vinheta (0.0 -> 0.92)
 * - Limites diários e por sessão com tolerância de 15s contra saída rápida
 * - Cooldown pós-bloqueio e janelas de horário bloqueado
 * - Filtro de pacotes transitórios (teclado Samsung / SystemUI / One UI Edge)
 * - Detecção de telas sensíveis de Configurações (Settings Guard)
 * - Bloqueio hardened e inalterável de termos adultos / pornografia (com exceções para WhatsApp e YouTube)
 */
public final class WellbeingLogic {

    public static final float MAX_DIM_ALPHA = 0.92f;
    public static final long SESSION_GRACE_MS = 15_000L;
    public static final long ADULT_BLOCK_COOLDOWN_MS = 15L * 60L * 1000L;

    public static final class Rule {
        public final String packageName;
        public final String label;
        public final int dailyLimitMin;
        public final int sessionLimitMin;
        public final boolean dimEnabled;
        public final int dimDurationSec;
        public final int cooldownMin;
        public final boolean enabled;
        public final String displayMode; // default | elapsed | remaining | until_dim | hidden

        public Rule(String packageName, int dailyLimitMin, int sessionLimitMin,
                    boolean dimEnabled, int dimDurationSec, int cooldownMin, boolean enabled) {
            this(packageName, packageName, dailyLimitMin, sessionLimitMin, dimEnabled, dimDurationSec, cooldownMin, enabled, "default");
        }

        public Rule(String packageName, String label, int dailyLimitMin, int sessionLimitMin,
                    boolean dimEnabled, int dimDurationSec, int cooldownMin, boolean enabled, String displayMode) {
            this.packageName = packageName;
            this.label = (label != null && !label.isEmpty()) ? label : packageName;
            this.dailyLimitMin = dailyLimitMin;
            this.sessionLimitMin = sessionLimitMin;
            this.dimEnabled = dimEnabled;
            this.dimDurationSec = Math.max(5, dimDurationSec);
            this.cooldownMin = Math.max(1, cooldownMin);
            this.enabled = enabled;
            this.displayMode = (displayMode != null && !displayMode.isEmpty()) ? displayMode : "default";
        }
    }

    public static final class DimResult {
        public static final String OK = "ok";
        public static final String DIMMING = "dimming";
        public static final String BLOCKED = "blocked";

        public final String state;
        public final float alpha;
        public final long remainingSec;
        public final long cooldownLeftSec;
        public final String reason;

        public DimResult(String state, float alpha, long remainingSec, long cooldownLeftSec, String reason) {
            this.state = state;
            this.alpha = alpha;
            this.remainingSec = remainingSec;
            this.cooldownLeftSec = cooldownLeftSec;
            this.reason = reason;
        }
    }

    private static final Set<String> TRANSIENT_SYSTEM_PACKAGES = new HashSet<>(Arrays.asList(
            "android",
            "com.android.systemui",
            "com.samsung.android.app.cocktailbarservice",
            "com.samsung.android.honeyboard",
            "com.google.android.inputmethod.latin",
            "com.google.android.permissioncontroller",
            "com.android.permissioncontroller",
            "com.samsung.android.permissioncontroller",
            "com.samsung.android.MtpApplication",
            "com.sec.android.app.soundalive"
    ));

    private static final Set<String> ADULT_FILTER_EXEMPT_PACKAGES = new HashSet<>(Arrays.asList(
            "com.whatsapp",
            "com.whatsapp.w4b",
            "com.google.android.youtube",
            "com.google.android.apps.youtube.music",
            "io.github.dasilvasauro.lida.launcher",
            "io.github.dasilvasauro.lida",
            "io.github.dasilvasauro.lida.libre",
            "com.android.settings",
            "com.samsung.android.settings",
            "com.samsung.android.incallui",
            "com.samsung.android.dialer",
            "com.google.android.dialer"
    ));

    private static final Pattern ADULT_TERM_PATTERN = Pattern.compile(
            "(?<![a-z0-9])(xxx|porn|porno|pornografia|pornography|eporner|milftoon|xvideos|pornhub|xhamster|xnxx|redtube|youporn|spankbang|brazzers|chaturbate|stripchat|livejasmin|bongacams|onlyfans|fansly|nhentai|rule34|hentai|fapello|erome|motherless|tube8|beeg|hqporner|daftsex|sxyprn|javhd)(?![a-z0-9])",
            Pattern.CASE_INSENSITIVE
    );

    private static final String[] ADULT_DOMAIN_SUBSTRINGS = new String[] {
            "pornhub.", "xvideos.", "xhamster.", "eporner.", "milftoon.", "xnxx.",
            "redtube.", "youporn.", "spankbang.", "chaturbate.", "stripchat.",
            "livejasmin.", "bongacams.", "onlyfans.", "fansly.", "nhentai.",
            "rule34.", "fapello.", "erome.", "hqporner.", "daftsex.", "sxyprn.",
            "tube8.", "motherless.", "brazzers."
    };

    private static final Set<String> SENSITIVE_SETTINGS_CLASSES = new HashSet<>(Arrays.asList(
            "com.android.settings.applications.InstalledAppDetails",
            "com.android.settings.applications.appinfo.AppInfoDashboardActivity",
            "com.android.settings.accessibility.AccessibilitySettings",
            "com.android.settings.SubSettings",
            "com.samsung.android.settings.accessibility.AccessibilitySettings",
            "com.android.settings.applications.DefaultAppSettings",
            "com.android.settings.applications.ManageDefaultApps",
            "com.android.settings.DeviceAdminSettings",
            "com.android.settings.DeviceAdminAdd"
    ));

    private static final Set<String> PROTECTED_PACKAGES = new HashSet<>(Arrays.asList(
            "com.android.settings",
            "com.samsung.android.settings",
            "com.google.android.packageinstaller",
            "com.android.packageinstaller"
    ));

    private WellbeingLogic() {}

    public static boolean isTransientSystemPackage(String packageName, Set<String> activeImePackages) {
        if (packageName == null || packageName.isEmpty()) return true;
        if (TRANSIENT_SYSTEM_PACKAGES.contains(packageName)) return true;
        return activeImePackages != null && activeImePackages.contains(packageName);
    }

    /**
     * Ignora eventos de acessibilidade emitidos pelos nossos próprios overlays (Dynamic Island e Tela de Bloqueio)
     * ou por mudanças de conteúdo internas do próprio Lida. Somente transições reais de Activity do Lida
     * (TYPE_WINDOW_STATE_CHANGED) devem mudar currentPkg para o Launcher — evitando loop de piscar e congelamento!
     */
    public static boolean isOwnOverlayOrNonActivityEvent(
            String myPackageName, String eventPackageName, String eventClassName, boolean isWindowStateChanged) {
        if (myPackageName == null || eventPackageName == null || !myPackageName.equals(eventPackageName)) {
            return false;
        }
        if (!isWindowStateChanged) return true;
        if (eventClassName == null || eventClassName.isEmpty()) return true;
        boolean isLidaActivity = eventClassName.endsWith("MainActivity")
                || eventClassName.endsWith("AlarmActivity")
                || eventClassName.endsWith("QuickAddActivity")
                || eventClassName.endsWith("WidgetBindActivity");
        return !isLidaActivity;
    }

    /**
     * Calcula o Y ideal da pílula compacta na barra de status. Em aparelhos com furo de câmera (ex.: Galaxy S10e),
     * os ícones e o relógio ficam centralizados levemente abaixo do meio (~59.5% da altura total da status bar).
     */
    public static int computeCompactStatusBarTopY(int statusBarHeightPx, int pillHeightPx, int cutoutThresholdPx, int minTopPx) {
        if (statusBarHeightPx <= 0) return minTopPx;
        float centerRatio = statusBarHeightPx > cutoutThresholdPx ? 0.595f : 0.50f;
        int top = Math.round(statusBarHeightPx * centerRatio - pillHeightPx / 2f);
        int maxTop = Math.max(minTopPx, statusBarHeightPx - pillHeightPx);
        return Math.max(minTopPx, Math.min(maxTop, top));
    }

    public static String tr(String lang, String pt, String en, String es) {
        if (lang != null) {
            String l = lang.toLowerCase(Locale.ROOT);
            if (l.startsWith("es")) return es;
            if (l.startsWith("en")) return en;
        }
        return pt;
    }

    public static boolean isAdultFilterExempt(String packageName, Set<String> activeImePackages) {
        if (packageName == null || packageName.isEmpty()) return true;
        if (ADULT_FILTER_EXEMPT_PACKAGES.contains(packageName)) return true;
        return isTransientSystemPackage(packageName, activeImePackages);
    }

    public static boolean containsBlockedAdultTerm(String text) {
        if (text == null || text.isEmpty()) return false;
        String lower = text.toLowerCase(Locale.ROOT);
        for (String sub : ADULT_DOMAIN_SUBSTRINGS) {
            if (lower.contains(sub)) return true;
        }
        return ADULT_TERM_PATTERN.matcher(lower).find();
    }

    public static DimResult computeDimState(
            long sessionElapsedSec,
            long dailyUsedSec,
            Rule rule,
            long cooldownUntilMs,
            long nowMs,
            boolean inBlockedSchedule) {

        if (rule == null || !rule.enabled) {
            return new DimResult(DimResult.OK, 0f, -1, 0, "");
        }
        if (cooldownUntilMs > nowMs) {
            long left = (long) Math.ceil((cooldownUntilMs - nowMs) / 1000.0);
            return new DimResult(DimResult.BLOCKED, MAX_DIM_ALPHA, 0, left, "cooldown");
        }
        if (inBlockedSchedule) {
            return new DimResult(DimResult.BLOCKED, MAX_DIM_ALPHA, 0, 0, "schedule");
        }

        long dailyLimitSec = rule.dailyLimitMin > 0 ? rule.dailyLimitMin * 60L : Long.MAX_VALUE / 4;
        long sessionLimitSec = rule.sessionLimitMin > 0 ? rule.sessionLimitMin * 60L : Long.MAX_VALUE / 4;
        long dailyRem = dailyLimitSec - dailyUsedSec;
        long sessionRem = sessionLimitSec - sessionElapsedSec;
        long rem = Math.min(dailyRem, sessionRem);
        String reason = dailyRem <= sessionRem ? "daily" : "session";

        if (rem <= 0) {
            return new DimResult(DimResult.BLOCKED, MAX_DIM_ALPHA, 0, rule.cooldownMin * 60L, reason);
        }

        if (rule.dimEnabled && rem <= rule.dimDurationSec) {
            float progress = Math.min(1f, Math.max(0f, (float) (rule.dimDurationSec - rem) / (float) rule.dimDurationSec));
            float alpha = Math.round(progress * MAX_DIM_ALPHA * 1000f) / 1000f;
            return new DimResult(DimResult.DIMMING, alpha, rem, 0, reason);
        }

        return new DimResult(DimResult.OK, 0f, rem, 0, "");
    }

    public static boolean isInSchedule(int currentMinuteOfDay, int dayOfWeek, int startMin, int endMin, int[] days) {
        if (startMin == endMin) return false;
        boolean todayAllowed = containsDay(days, dayOfWeek);
        if (startMin < endMin) {
            return todayAllowed && currentMinuteOfDay >= startMin && currentMinuteOfDay < endMin;
        }
        int prevDay = (dayOfWeek + 6) % 7;
        return (todayAllowed && currentMinuteOfDay >= startMin) || (containsDay(days, prevDay) && currentMinuteOfDay < endMin);
    }

    private static boolean containsDay(int[] days, int d) {
        if (days == null || days.length == 0) return true;
        for (int x : days) if (x == d) return true;
        return false;
    }

    public static boolean isSensitiveSettingsWindow(String packageName, String className) {
        if (packageName == null || !PROTECTED_PACKAGES.contains(packageName)) return false;
        if (packageName.contains("packageinstaller")) return true;
        if (className == null) return false;
        if (SENSITIVE_SETTINGS_CLASSES.contains(className)) return true;
        String lower = className.toLowerCase(Locale.ROOT);
        return lower.contains("accessibility")
                || lower.contains("deviceadmin")
                || lower.contains("appinfo")
                || lower.contains("defaultapp")
                || lower.contains("manageapplications");
    }
}
