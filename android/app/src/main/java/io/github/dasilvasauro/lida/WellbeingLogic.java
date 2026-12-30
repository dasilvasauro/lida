package io.github.dasilvasauro.lida;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Lógica pura de Bem-estar Digital (testável em JUnit sem emulador):
 * - Escurecimento gradual (0.0 -> 0.92)
 * - Limites diários e por sessão com tolerância de 15s contra saída rápida
 * - Cooldown pós-bloqueio e janelas de horário bloqueado
 * - Filtro de pacotes transitórios (teclado Samsung / SystemUI / One UI Edge)
 * - Detecção de telas sensíveis de Configurações (Settings Guard)
 */
public final class WellbeingLogic {

    public static final float MAX_DIM_ALPHA = 0.92f;
    public static final long SESSION_GRACE_MS = 15_000L;

    public static final class Rule {
        public final String packageName;
        public final int dailyLimitMin;
        public final int sessionLimitMin;
        public final boolean dimEnabled;
        public final int dimDurationSec;
        public final int cooldownMin;
        public final boolean enabled;

        public Rule(String packageName, int dailyLimitMin, int sessionLimitMin,
                    boolean dimEnabled, int dimDurationSec, int cooldownMin, boolean enabled) {
            this.packageName = packageName;
            this.dailyLimitMin = dailyLimitMin;
            this.sessionLimitMin = sessionLimitMin;
            this.dimEnabled = dimEnabled;
            this.dimDurationSec = Math.max(5, dimDurationSec);
            this.cooldownMin = Math.max(1, cooldownMin);
            this.enabled = enabled;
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
        String lower = className.toLowerCase();
        return lower.contains("accessibility")
                || lower.contains("deviceadmin")
                || lower.contains("appinfo")
                || lower.contains("defaultapp")
                || lower.contains("manageapplications");
    }
}
