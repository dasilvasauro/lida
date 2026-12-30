package io.github.dasilvasauro.lida;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Plugin nativo do Lida Launcher para listar/abrir apps instalados,
 * checar/definir launcher padrão e monitorar instalação/remoção de apps.
 */
@CapacitorPlugin(name = "LidaLauncher")
public class LidaLauncherPlugin extends Plugin {

    private BroadcastReceiver pkgReceiver;

    @Override
    public void load() {
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_PACKAGE_ADDED);
        filter.addAction(Intent.ACTION_PACKAGE_REMOVED);
        filter.addDataScheme("package");
        pkgReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                JSObject data = new JSObject();
                data.put("action", intent.getAction());
                data.put("packageName", intent.getData() != null ? intent.getData().getSchemeSpecificPart() : "");
                notifyListeners("packagesChanged", data);
            }
        };
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                getContext().registerReceiver(pkgReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                getContext().registerReceiver(pkgReceiver, filter);
            }
        } catch (Exception ignored) {}
    }

    @Override
    protected void handleOnDestroy() {
        if (pkgReceiver != null) {
            try {
                getContext().unregisterReceiver(pkgReceiver);
            } catch (Exception ignored) {}
            pkgReceiver = null;
        }
    }

    @PluginMethod
    public void listInstalledApps(PluginCall call) {
        boolean includeIcons = call.getBoolean("includeIcons", true);
        Context ctx = getContext();
        PackageManager pm = ctx.getPackageManager();
        Intent intent = new Intent(Intent.ACTION_MAIN);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> list = pm.queryIntentActivities(intent, 0);
        String myPkg = ctx.getPackageName();
        Set<String> seen = new HashSet<>();

        Collections.sort(list, Comparator.comparing(r -> r.loadLabel(pm).toString().toLowerCase()));
        JSArray arr = new JSArray();
        for (ResolveInfo ri : list) {
            String pkg = ri.activityInfo.packageName;
            if (pkg.equals(myPkg) || seen.contains(pkg)) continue;
            seen.add(pkg);
            JSObject obj = new JSObject();
            obj.put("packageName", pkg);
            obj.put("label", ri.loadLabel(pm).toString());
            if (includeIcons) {
                try {
                    obj.put("icon", drawableToBase64(ri.loadIcon(pm), 96));
                } catch (Exception ignored) {}
            }
            arr.put(obj);
        }
        JSObject ret = new JSObject();
        ret.put("apps", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void launchApp(PluginCall call) {
        String pkg = call.getString("packageName");
        JSObject ret = new JSObject();
        if (pkg == null || pkg.isEmpty()) {
            ret.put("ok", false);
            ret.put("reason", "empty");
            call.resolve(ret);
            return;
        }
        // Verifica cooldown ativo do bem-estar digital antes de abrir
        long coolUntil = WellbeingAccessibilityService.getCooldownUntil(getContext(), pkg);
        long now = System.currentTimeMillis();
        if (coolUntil > now) {
            ret.put("ok", false);
            ret.put("reason", "blocked");
            ret.put("cooldownLeftSec", (long) Math.ceil((coolUntil - now) / 1000.0));
            call.resolve(ret);
            return;
        }
        PackageManager pm = getContext().getPackageManager();
        Intent i = pm.getLaunchIntentForPackage(pkg);
        if (i == null) {
            ret.put("ok", false);
            ret.put("reason", "not_found");
            call.resolve(ret);
            return;
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
            ret.put("ok", true);
        } catch (Exception e) {
            ret.put("ok", false);
            ret.put("reason", "error");
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void isDefaultLauncher(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("isDefault", isDefaultHome(getContext()));
        call.resolve(ret);
    }

    public static boolean isDefaultHome(Context ctx) {
        Intent i = new Intent(Intent.ACTION_MAIN);
        i.addCategory(Intent.CATEGORY_HOME);
        ResolveInfo ri = ctx.getPackageManager().resolveActivity(i, PackageManager.MATCH_DEFAULT_ONLY);
        return ri != null && ri.activityInfo != null && ctx.getPackageName().equals(ri.activityInfo.packageName);
    }

    @PluginMethod
    public void openDefaultLauncherSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_HOME_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
        } catch (Exception e) {
            Intent fallback = new Intent(Settings.ACTION_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(fallback);
        }
        call.resolve();
    }

    @PluginMethod
    public void openAppInfo(PluginCall call) {
        String pkg = call.getString("packageName");
        if (pkg != null && !pkg.isEmpty()) {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    private static String drawableToBase64(Drawable d, int sizePx) {
        Bitmap bmp;
        if (d instanceof BitmapDrawable && ((BitmapDrawable) d).getBitmap() != null) {
            bmp = Bitmap.createScaledBitmap(((BitmapDrawable) d).getBitmap(), sizePx, sizePx, true);
        } else {
            bmp = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(bmp);
            d.setBounds(0, 0, c.getWidth(), c.getHeight());
            d.draw(c);
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.PNG, 85, out);
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
    }
}
