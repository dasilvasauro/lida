package io.github.dasilvasauro.lida;

import android.Manifest;
import android.app.AppOpsManager;
import android.app.admin.DevicePolicyManager;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Plugin de Bem-estar Digital, Hardening e "Controle de Tempo" (Dynamic Island) do Lida Launcher.
 */
@CapacitorPlugin(
        name = "LidaWellbeing",
        permissions = {
                @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
                @Permission(strings = { Manifest.permission.READ_CALENDAR }, alias = "calendar")
        }
)
public class LidaWellbeingPlugin extends Plugin {

    static final String PREFS = "lida_wellbeing";
    static final String KEY_RULES = "rules_json";
    static final String KEY_HARDENING = "hardening_json";
    static final String KEY_BANK_APPS = "bank_apps_json";
    private static final String ACTION_PREFS = "lida_island_actions";
    private static final String KEY_ACTIONS = "queue";

    private static LidaWellbeingPlugin activeInstance = null;

    @Override
    public void load() {
        activeInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) activeInstance = null;
    }

    public static void emitIslandAction(Context ctx, String action, String taskId) {
        JSObject data = new JSObject();
        data.put("action", action != null ? action : "");
        data.put("taskId", taskId != null ? taskId : "");
        data.put("at", System.currentTimeMillis());
        if (activeInstance != null) {
            activeInstance.notifyListeners("islandAction", data);
            return;
        }
        SharedPreferences sp = ctx.getSharedPreferences(ACTION_PREFS, Context.MODE_PRIVATE);
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_ACTIONS, "[]"));
            arr.put(new JSONObject(data.toString()));
            sp.edit().putString(KEY_ACTIONS, arr.toString()).apply();
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void drainIslandActions(PluginCall call) {
        SharedPreferences sp = getContext().getSharedPreferences(ACTION_PREFS, Context.MODE_PRIVATE);
        JSArray out = new JSArray();
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_ACTIONS, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                JSObject item = new JSObject();
                item.put("action", o.optString("action", ""));
                item.put("taskId", o.optString("taskId", ""));
                item.put("at", o.optLong("at", 0L));
                out.put(item);
            }
            sp.edit().remove(KEY_ACTIONS).apply();
        } catch (Exception ignored) {}
        JSObject ret = new JSObject();
        ret.put("actions", out);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncTimeControl(PluginCall call) {
        JSObject prefs = call.getObject("prefs");
        JSArray timers = call.getArray("timers");
        JSArray tasks = call.getArray("scheduledTasks");
        JSONObject pJson = null;
        JSONArray tmJson = null;
        JSONArray tkJson = null;
        try { if (prefs != null) pJson = new JSONObject(prefs.toString()); } catch (Exception ignored) {}
        try { if (timers != null) tmJson = new JSONArray(timers.toString()); } catch (Exception ignored) {}
        try { if (tasks != null) tkJson = new JSONArray(tasks.toString()); } catch (Exception ignored) {}
        TimeControlIslandController.saveSync(getContext(), pJson, tmJson, tkJson);
        WellbeingAccessibilityService.refreshIslandConfig();
        call.resolve();
    }

    @PluginMethod
    public void pushIslandNotification(PluginCall call) {
        String key = call.getString("key", "");
        String kind = call.getString("kind", "task");
        String title = call.getString("title", "Lida");
        String body = call.getString("body", "");
        String actionType = call.getString("actions", "");
        String taskId = call.getString("taskId", "");
        WellbeingAccessibilityService.pushIslandNotification(key, kind, title, body, actionType, taskId);
        JSObject ret = new JSObject();
        ret.put("shown", WellbeingAccessibilityService.isIslandChannelActive());
        call.resolve(ret);
    }

    @PluginMethod
    public void syncRules(PluginCall call) {
        JSArray rules = call.getArray("rules");
        JSObject hardening = call.getObject("hardening");
        JSArray bankApps = call.getArray("bankApps");
        SharedPreferences sp = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = sp.edit();
        if (rules != null) ed.putString(KEY_RULES, rules.toString());
        if (hardening != null) ed.putString(KEY_HARDENING, hardening.toString());
        if (bankApps != null) ed.putString(KEY_BANK_APPS, bankApps.toString());
        ed.apply();
        WellbeingAccessibilityService.reloadRules(getContext());
        call.resolve();
    }

    @PluginMethod
    public void syncBankShield(PluginCall call) {
        JSArray bankApps = call.getArray("bankApps");
        if (bankApps != null) {
            getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putString(KEY_BANK_APPS, bankApps.toString()).apply();
            WellbeingAccessibilityService.reloadRules(getContext());
        }
        call.resolve();
    }

    @PluginMethod
    public void disableAccessibilityForBanking(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (!WellbeingAccessibilityService.canDisableProtectionNow(ctx)) {
            ret.put("ok", false);
            ret.put("reason", "strict");
            call.resolve(ret);
            return;
        }
        boolean disabled = WellbeingAccessibilityService.disableSelfService();
        BankSafeWellbeingMonitor.onAccessibilityStateChanged(false);
        ret.put("ok", disabled);
        ret.put("reason", disabled ? "disabled" : "manual");
        call.resolve(ret);
    }

    @PluginMethod
    public void removeDeviceAdmin(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (!WellbeingAccessibilityService.canDisableProtectionNow(ctx)) {
            ret.put("ok", false);
            ret.put("reason", "strict");
            call.resolve(ret);
            return;
        }
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ComponentName cn = new ComponentName(ctx, LidaDeviceAdminReceiver.class);
            if (dpm != null && dpm.isAdminActive(cn)) {
                dpm.removeActiveAdmin(cn);
            }
            ret.put("ok", true);
        } catch (Exception e) {
            ret.put("ok", false);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void previewDimming(PluginCall call) {
        int durationSec = Math.max(4, Math.min(30, call.getInt("durationSec", 8)));
        boolean ok = WellbeingAccessibilityService.startPreview(durationSec);
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        ret.put("overlayGranted", FocusService.canOverlay(getContext()));
        ret.put("accessibilityEnabled", isAccessibilityEnabled(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void getUsageStats(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (!hasUsageAccess(ctx)) {
            ret.put("totalMs", 0);
            ret.put("apps", new JSArray());
            call.resolve(ret);
            return;
        }
        int days = Math.max(1, Math.min(7, call.getInt("days", 1)));
        UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) {
            ret.put("totalMs", 0);
            ret.put("apps", new JSArray());
            call.resolve(ret);
            return;
        }

        Calendar cal = Calendar.getInstance();
        long end = cal.getTimeInMillis();
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (days > 1) cal.add(Calendar.DAY_OF_YEAR, -(days - 1));
        long start = cal.getTimeInMillis();

        List<UsageStats> raw = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, start, end);
        Map<String, Long> totals = new HashMap<>();
        long grandTotal = 0;
        String myPkg = ctx.getPackageName();

        if (raw != null) {
            for (UsageStats us : raw) {
                long fg = us.getTotalTimeInForeground();
                if (fg <= 0) continue;
                String pkg = us.getPackageName();
                if (myPkg.equals(pkg)) continue;
                totals.put(pkg, totals.getOrDefault(pkg, 0L) + fg);
                grandTotal += fg;
            }
        }

        List<Map.Entry<String, Long>> sorted = new ArrayList<>(totals.entrySet());
        sorted.sort(Comparator.<Map.Entry<String, Long>>comparingLong(Map.Entry::getValue).reversed());

        PackageManager pm = ctx.getPackageManager();
        JSArray arr = new JSArray();
        int limit = Math.min(30, sorted.size());
        for (int i = 0; i < limit; i++) {
            Map.Entry<String, Long> e = sorted.get(i);
            String label = e.getKey();
            try {
                label = pm.getApplicationLabel(pm.getApplicationInfo(e.getKey(), 0)).toString();
            } catch (Exception ignored) {}
            JSObject row = new JSObject();
            row.put("packageName", e.getKey());
            row.put("label", label);
            row.put("totalMs", e.getValue());
            arr.put(row);
        }

        ret.put("totalMs", grandTotal);
        ret.put("apps", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void getGuardStatus(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("isDefaultLauncher", LidaLauncherPlugin.isDefaultHome(ctx));
        ret.put("usageAccess", hasUsageAccess(ctx));
        ret.put("overlay", FocusService.canOverlay(ctx));
        ret.put("accessibility", isAccessibilityEnabled(ctx));
        ret.put("deviceAdmin", isDeviceAdminActive(ctx));
        ret.put("batteryUnrestricted", isBatteryUnrestricted(ctx));
        ret.put("calendar", ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED);
        ret.put("microphone", ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
        ret.put("strictActive", WellbeingAccessibilityService.isStrictActive(ctx));
        ret.put("bankSafeModeActive", !isAccessibilityEnabled(ctx) && hasUsageAccess(ctx) && FocusService.canOverlay(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void getActiveBlocks(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("blocks", WellbeingAccessibilityService.activeBlocksJson(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void openPermissionSettings(PluginCall call) {
        String kind = call.getString("kind", "");
        if ("microphone".equals(kind) && getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "permCallback");
            return;
        }
        if ("calendar".equals(kind) && getPermissionState("calendar") != PermissionState.GRANTED) {
            requestPermissionForAlias("calendar", call, "permCallback");
            return;
        }
        Context ctx = getContext();
        Intent i = null;
        try {
            if ("defaultLauncher".equals(kind)) {
                i = new Intent(Settings.ACTION_HOME_SETTINGS);
            } else if ("usage".equals(kind)) {
                i = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
            } else if ("overlay".equals(kind)) {
                i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx.getPackageName()));
            } else if ("accessibility".equals(kind)) {
                i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            } else if ("battery".equals(kind) && Build.VERSION.SDK_INT >= 23) {
                i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.getPackageName()));
            } else if ("admin".equals(kind)) {
                i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
                i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, new ComponentName(ctx, LidaDeviceAdminReceiver.class));
                i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, ctx.getString(R.string.device_admin_desc));
            } else if ("calendar".equals(kind) || "microphone".equals(kind)) {
                i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            }
            if (i != null) {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            }
        } catch (Exception e) {
            Intent fallback = new Intent(Settings.ACTION_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(fallback);
        }
        call.resolve();
    }

    @PermissionCallback
    private void permCallback(PluginCall call) {
        call.resolve();
    }

    static boolean hasUsageAccess(Context ctx) {
        try {
            AppOpsManager appOps = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
            if (appOps == null) return false;
            int mode = Build.VERSION.SDK_INT >= 29
                    ? appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), ctx.getPackageName())
                    : appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), ctx.getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isAccessibilityEnabled(Context ctx) {
        String expected = new ComponentName(ctx, WellbeingAccessibilityService.class).flattenToString();
        String enabled = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        return enabled != null && enabled.toLowerCase().contains(expected.toLowerCase());
    }

    private static boolean isDeviceAdminActive(Context ctx) {
        DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
        if (dpm == null) return false;
        return dpm.isAdminActive(new ComponentName(ctx, LidaDeviceAdminReceiver.class));
    }

    private static boolean isBatteryUnrestricted(Context ctx) {
        if (Build.VERSION.SDK_INT < 23) return true;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }
}
