package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Plugin nativo do Lida Launcher:
 * - Lista instantânea de apps + cache em disco (WebP 144x144) em background
 * - Wallpaper real do sistema + blur nativo no Android 12+ (S10e)
 * - Detecção de fonte do sistema para uso na interface
 */
@CapacitorPlugin(name = "LidaLauncher")
public class LidaLauncherPlugin extends Plugin {

    private static final int ICON_PX = 144;
    private BroadcastReceiver pkgReceiver;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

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

        // Pré-aquece cache de ícones em disco em background para abertura instantânea
        executor.execute(() -> prewarmIconCache(getContext()));
    }

    @Override
    protected void handleOnDestroy() {
        if (pkgReceiver != null) {
            try {
                getContext().unregisterReceiver(pkgReceiver);
            } catch (Exception ignored) {}
            pkgReceiver = null;
        }
        executor.shutdownNow();
    }

    @PluginMethod
    public void listInstalledApps(PluginCall call) {
        boolean includeIcons = call.getBoolean("includeIcons", false);
        executor.execute(() -> {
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
                    String b64 = getOrCacheIcon(ctx, pm, pkg, ri);
                    if (b64 != null) obj.put("icon", b64);
                }
                arr.put(obj);
            }
            JSObject ret = new JSObject();
            ret.put("apps", arr);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getAppIcons(PluginCall call) {
        JSArray pkgs = call.getArray("packages", new JSArray());
        executor.execute(() -> {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            JSObject icons = new JSObject();
            for (int i = 0; i < pkgs.length(); i++) {
                String pkg = pkgs.optString(i, "");
                if (pkg.isEmpty()) continue;
                String b64 = getOrCacheIcon(ctx, pm, pkg, null);
                if (b64 != null) icons.put(pkg, b64);
            }
            JSObject ret = new JSObject();
            ret.put("icons", icons);
            call.resolve(ret);
        });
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
    public void setWallpaperMode(PluginCall call) {
        boolean show = call.getBoolean("showSystemWallpaper", false);
        int blurRadius = Math.max(0, Math.min(80, call.getInt("blurRadius", 32)));
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            try {
                if (show) {
                    act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER);
                    if (bridge != null && bridge.getWebView() != null) {
                        bridge.getWebView().setBackgroundColor(Color.TRANSPARENT);
                    }
                    if (Build.VERSION.SDK_INT >= 31) {
                        act.getWindow().setBackgroundBlurRadius(blurRadius);
                    }
                } else {
                    act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER);
                    if (Build.VERSION.SDK_INT >= 31) {
                        act.getWindow().setBackgroundBlurRadius(0);
                    }
                }
            } catch (Exception ignored) {}
        });
        call.resolve();
    }

    @PluginMethod
    public void getSystemFont(PluginCall call) {
        JSObject ret = new JSObject();
        // Verifica arquivos comuns de fonte de sistema no Android/Samsung One UI
        String[] candidates = new String[] {
                "/system/fonts/SamsungOne-Regular.ttf",
                "/system/fonts/SEC-Regular.ttf",
                "/system/fonts/Roboto-Regular.ttf"
        };
        for (String path : candidates) {
            File f = new File(path);
            if (f.exists() && f.canRead()) {
                ret.put("name", f.getName());
                ret.put("path", path);
                break;
            }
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

    private static void prewarmIconCache(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            Intent intent = new Intent(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> list = pm.queryIntentActivities(intent, 0);
            for (ResolveInfo ri : list) {
                getOrCacheIcon(ctx, pm, ri.activityInfo.packageName, ri);
            }
        } catch (Exception ignored) {}
    }

    private static String getOrCacheIcon(Context ctx, PackageManager pm, String pkg, ResolveInfo ri) {
        try {
            File dir = new File(ctx.getCacheDir(), "app_icons");
            if (!dir.exists()) dir.mkdirs();
            long ver = 0;
            try {
                PackageInfo pi = pm.getPackageInfo(pkg, 0);
                ver = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            } catch (Exception ignored) {}
            File cached = new File(dir, pkg + "_" + ver + ".webp");
            if (cached.exists() && cached.length() > 0) {
                try (FileInputStream fis = new FileInputStream(cached)) {
                    byte[] data = new byte[(int) cached.length()];
                    int read = fis.read(data);
                    if (read > 0) return Base64.encodeToString(data, 0, read, Base64.NO_WRAP);
                }
            }
            Drawable d = ri != null ? ri.loadIcon(pm) : pm.getApplicationIcon(pkg);
            byte[] bytes = drawableToWebp(d, ICON_PX);
            try (FileOutputStream fos = new FileOutputStream(cached)) {
                fos.write(bytes);
            }
            return Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    private static byte[] drawableToWebp(Drawable d, int sizePx) {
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
        if (Build.VERSION.SDK_INT >= 30) {
            bmp.compress(Bitmap.CompressFormat.WEBP_LOSSY, 88, out);
        } else {
            bmp.compress(Bitmap.CompressFormat.WEBP, 88, out);
        }
        return out.toByteArray();
    }
}
