package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.app.ActivityOptions;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Resources;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.fonts.Font;
import android.graphics.fonts.SystemFonts;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;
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
import java.io.InputStream;
import java.nio.ByteBuffer;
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
        MainActivity.markExternalAppLaunch();
        BankSafeWellbeingMonitor.onExternalAppLaunched(pkg);
        JSObject rect = call.getObject("rect");
        Activity act = getActivity();
        if (act != null) {
            act.runOnUiThread(() -> {
                try {
                    View decor = act.getWindow().getDecorView();
                    ActivityOptions opts;
                    if (rect != null && rect.optInt("w", 0) > 0 && rect.optInt("h", 0) > 0) {
                        opts = ActivityOptions.makeScaleUpAnimation(
                                decor,
                                Math.max(0, rect.optInt("x", 0)),
                                Math.max(0, rect.optInt("y", 0)),
                                Math.max(1, rect.optInt("w", 1)),
                                Math.max(1, rect.optInt("h", 1)));
                    } else {
                        opts = ActivityOptions.makeCustomAnimation(act, android.R.anim.fade_in, android.R.anim.fade_out);
                    }
                    act.startActivity(i, opts.toBundle());
                    ret.put("ok", true);
                } catch (Exception e) {
                    try {
                        getContext().startActivity(i);
                        ret.put("ok", true);
                    } catch (Exception e2) {
                        ret.put("ok", false);
                        ret.put("reason", "error");
                    }
                }
                call.resolve(ret);
            });
            return;
        }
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
                android.view.View wv = bridge != null ? bridge.getWebView() : null;
                if (show) {
                    act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER);
                    LidaRestPlugin.paintSystemBarSurfaces(act, wv, null, true, null);
                    if (Build.VERSION.SDK_INT >= 31) {
                        act.getWindow().setBackgroundBlurRadius(blurRadius);
                    }
                } else {
                    act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER);
                    LidaRestPlugin.paintSystemBarSurfaces(act, wv, null, false, null);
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
        Activity act = getActivity();
        Context baseCtx = getContext();
        if (act != null) {
            act.runOnUiThread(() -> {
                TextView tv = new TextView(act);
                Typeface activeTf = tv.getTypeface() != null ? tv.getTypeface() : Typeface.DEFAULT;
                String sig = act.getResources().getConfiguration().toString() + "#" + activeTf.hashCode();
                executor.execute(() -> resolveActiveSystemFont(baseCtx, activeTf, sig, call));
            });
        } else {
            TextView tv = new TextView(baseCtx);
            Typeface activeTf = tv.getTypeface() != null ? tv.getTypeface() : Typeface.DEFAULT;
            String sig = baseCtx.getResources().getConfiguration().toString() + "#" + activeTf.hashCode();
            executor.execute(() -> resolveActiveSystemFont(baseCtx, activeTf, sig, call));
        }
    }

    private static final int FONT_MAX_BYTES = 6_000_000;
    private static final String FONT_SAMPLE = "AgQRSg14";
    private static final int FONT_W = 168;
    private static final int FONT_H = 56;

    private static byte[] renderFontSample(Typeface tf) {
        Bitmap bmp = Bitmap.createBitmap(FONT_W, FONT_H, Bitmap.Config.ALPHA_8);
        Canvas c = new Canvas(bmp);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(Color.WHITE);
        p.setTextSize(36f);
        p.setTypeface(tf);
        c.drawText(FONT_SAMPLE, 6f, 42f, p);
        ByteBuffer buf = ByteBuffer.allocate(bmp.getByteCount());
        bmp.copyPixelsToBuffer(buf);
        bmp.recycle();
        return buf.array();
    }

    private static long diffBytes(byte[] a, byte[] b) {
        long sum = 0L;
        int len = Math.min(a.length, b.length);
        for (int i = 0; i < len; i++) {
            sum += Math.abs((a[i] & 0xff) - (b[i] & 0xff));
        }
        return sum;
    }

    private static void copyFile(File src, File dst) throws Exception {
        try (FileInputStream in = new FileInputStream(src); FileOutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
    }

    private static byte[] readFileBytes(File f) throws Exception {
        try (FileInputStream in = new FileInputStream(f); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static void resolveActiveSystemFont(Context ctx, Typeface activeTf, String sig, PluginCall call) {
        JSObject ret = new JSObject();
        try {
            SharedPreferences sp = ctx.getSharedPreferences("lida_sysfont", Context.MODE_PRIVATE);
            File cacheFile = new File(ctx.getCacheDir(), "active_sysfont.bin");
            if (sig.equals(sp.getString("sig", "")) && cacheFile.exists() && cacheFile.length() > 0 && cacheFile.length() <= FONT_MAX_BYTES) {
                String name = sp.getString("name", "system.ttf");
                byte[] bytes = readFileBytes(cacheFile);
                ret.put("name", name);
                ret.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                ret.put("mime", name.toLowerCase().endsWith(".otf") ? "font/otf" : "font/ttf");
                call.resolve(ret);
                return;
            }

            byte[] ref = renderFontSample(activeTf);
            long bestDiff = Long.MAX_VALUE;
            String bestName = null;
            File tmpFile = new File(ctx.getCacheDir(), "cand_sysfont.bin");

            // 1. Pacotes de fontes instalados (Samsung FlipFont, Monotype, zFont etc.)
            PackageManager pm = ctx.getPackageManager();
            List<ApplicationInfo> apps = pm.getInstalledApplications(0);
            for (ApplicationInfo ai : apps) {
                String pkg = ai.packageName != null ? ai.packageName.toLowerCase() : "";
                if (!pkg.startsWith("com.monotype.android.font") && !pkg.contains(".font.") && !pkg.contains("flipfont") && !pkg.contains("zfont")) continue;
                try {
                    Resources res = pm.getResourcesForApplication(ai.packageName);
                    String[] assets = res.getAssets().list("fonts");
                    if (assets == null) continue;
                    for (String asset : assets) {
                        String low = asset.toLowerCase();
                        if (!low.endsWith(".ttf") && !low.endsWith(".otf")) continue;
                        if (low.contains("bold") || low.contains("italic") || low.contains("light") || low.contains("thin")) continue;
                        try (InputStream is = res.getAssets().open("fonts/" + asset); FileOutputStream fos = new FileOutputStream(tmpFile)) {
                            byte[] buf = new byte[8192];
                            int total = 0;
                            int n;
                            boolean tooBig = false;
                            while ((n = is.read(buf)) > 0) {
                                total += n;
                                if (total > FONT_MAX_BYTES) { tooBig = true; break; }
                                fos.write(buf, 0, n);
                            }
                            if (tooBig || total == 0) continue;
                        }
                        Typeface cand = Typeface.createFromFile(tmpFile);
                        long d = diffBytes(ref, renderFontSample(cand));
                        if (d < bestDiff) {
                            bestDiff = d;
                            bestName = asset;
                            copyFile(tmpFile, cacheFile);
                        }
                        if (bestDiff == 0L) break;
                    }
                } catch (Exception ignored) {}
                if (bestDiff == 0L) break;
            }

            // 2. Fontes conhecidas do sistema Samsung / Android
            if (bestDiff > 0L) {
                String[] known = new String[] {
                        "/system/fonts/SamsungOneUI-Regular.ttf",
                        "/system/fonts/SamsungOne-Regular.ttf",
                        "/system/fonts/SEC-Regular.ttf",
                        "/system/fonts/SECRobotoLight-Regular.ttf",
                        "/system/fonts/Roboto-Regular.ttf",
                        "/system/fonts/DroidSans.ttf"
                };
                for (String path : known) {
                    File f = new File(path);
                    if (!f.exists() || !f.canRead() || f.length() == 0 || f.length() > FONT_MAX_BYTES) continue;
                    try {
                        Typeface cand = Typeface.createFromFile(f);
                        long d = diffBytes(ref, renderFontSample(cand));
                        if (d < bestDiff) {
                            bestDiff = d;
                            bestName = f.getName();
                            copyFile(f, cacheFile);
                        }
                        if (bestDiff == 0L) break;
                    } catch (Exception ignored) {}
                }
            }

            // 3. API 29+: varredura em SystemFonts caso ainda não haja correspondência exata
            if (bestDiff > 0L && Build.VERSION.SDK_INT >= 29) {
                for (Font font : SystemFonts.getAvailableFonts()) {
                    File f = font.getFile();
                    if (f == null || !f.exists() || !f.canRead() || f.length() == 0 || f.length() > FONT_MAX_BYTES) continue;
                    String low = f.getName().toLowerCase();
                    if (!low.endsWith(".ttf") && !low.endsWith(".otf")) continue;
                    if (low.contains("emoji") || low.contains("cjk") || low.contains("noto") || low.contains("mono") || low.contains("italic") || low.contains("bold")) continue;
                    if (!low.contains("regular") && !low.contains("sans") && !low.contains("sec") && !low.contains("samsung")) continue;
                    try {
                        Typeface cand = Typeface.createFromFile(f);
                        long d = diffBytes(ref, renderFontSample(cand));
                        if (d < bestDiff) {
                            bestDiff = d;
                            bestName = f.getName();
                            copyFile(f, cacheFile);
                        }
                        if (bestDiff == 0L) break;
                    } catch (Exception ignored) {}
                }
            }

            tmpFile.delete();
            if (bestName != null && cacheFile.exists() && cacheFile.length() > 0 && cacheFile.length() <= FONT_MAX_BYTES) {
                sp.edit().putString("sig", sig).putString("name", bestName).apply();
                byte[] bytes = readFileBytes(cacheFile);
                ret.put("name", bestName);
                ret.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                ret.put("mime", bestName.toLowerCase().endsWith(".otf") ? "font/otf" : "font/ttf");
            }
        } catch (Exception ignored) {}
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
