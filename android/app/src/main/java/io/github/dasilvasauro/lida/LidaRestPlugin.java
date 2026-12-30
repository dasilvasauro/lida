package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.RenderEffect;
import android.graphics.Shader;
import android.graphics.drawable.ColorDrawable;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.view.View;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Controle nativo da Tela de Descanso:
 * - Fullscreen imersivo automático (oculta status bar e nav bar e restaura cor preta/transparente sem cinza!)
 * - Modo Cafeína + Always-On com brilho manual, do sistema (auto-brilho Android) ou sensor de luminosidade
 * - Biometria (digital) com blur nativo (RenderEffect no Android 12+ / Galaxy S10e) atrás do pop-up
 * - Modo opcional de ativar a Tela de Descanso pelo botão Power (substituindo a tela de bloqueio padrão)
 */
@CapacitorPlugin(name = "LidaRest")
public class LidaRestPlugin extends Plugin {

    private static final String REST_PREFS = "lida_rest_native";
    private static final String KEY_POWER_MODE = "power_rest_mode"; // off | wake | immediate

    private static SensorManager sensorManager;
    private static SensorEventListener lightListener;
    private static float smoothedBrightness = -1f;
    private static String lastStatusBarColor = "#000000";
    private static boolean lastTransparent = false;
    private static Boolean lastDarkIcons = null;
    private static volatile boolean nativeRestOpen = false;
    private static volatile long lastScreenOffHandledMs = 0L;

    public static boolean isNativeRestOpen() {
        return nativeRestOpen;
    }

    @PluginMethod
    public void syncRestConfig(PluginCall call) {
        String mode = call.getString("powerRestMode", "off");
        if (!"wake".equals(mode) && !"immediate".equals(mode)) mode = "off";
        getContext().getSharedPreferences(REST_PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY_POWER_MODE, mode).apply();
        call.resolve();
    }

    @PluginMethod
    public void syncSystemBars(PluginCall call) {
        String color = call.getString("color", "#000000");
        boolean transparent = call.getBoolean("transparent", false);
        Boolean darkIcons = call.hasOption("darkIcons") ? call.getBoolean("darkIcons", false) : null;
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        View wv = bridge != null ? bridge.getWebView() : null;
        act.runOnUiThread(() -> paintSystemBarSurfaces(act, wv, color, transparent, darkIcons));
        call.resolve();
    }

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean awake = call.getBoolean("awake", false);
        boolean dim = call.getBoolean("dimScreen", false);
        float brightness = call.getFloat("brightness", 0.15f);
        String brightnessMode = call.getString("brightnessMode", "manual"); // sensor | system | manual
        boolean fullscreen = call.getBoolean("fullscreen", false);
        String statusBarColor = call.getString("statusBarColor", lastStatusBarColor);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        View wv = bridge != null ? bridge.getWebView() : null;
        act.runOnUiThread(() -> {
            applyWindowFlags(act, wv, awake, dim, brightness, brightnessMode, fullscreen, statusBarColor);
            call.resolve();
        });
    }

    @PluginMethod
    public void setFullscreen(PluginCall call) {
        boolean fullscreen = call.getBoolean("fullscreen", false);
        String statusBarColor = call.getString("statusBarColor", lastStatusBarColor);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        View wv = bridge != null ? bridge.getWebView() : null;
        act.runOnUiThread(() -> {
            applyFullscreen(act, wv, fullscreen, statusBarColor);
            call.resolve();
        });
    }

    @PluginMethod
    public void canBiometric(PluginCall call) {
        JSObject r = new JSObject();
        try {
            int res = BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK);
            r.put("available", res == BiometricManager.BIOMETRIC_SUCCESS);
        } catch (Exception e) {
            r.put("available", false);
        }
        call.resolve(r);
    }

    private static void setActivityBlur(Activity act, boolean blurred) {
        if (act == null || Build.VERSION.SDK_INT < 31) return;
        try {
            View content = act.findViewById(android.R.id.content);
            if (content == null) return;
            if (blurred) {
                content.setRenderEffect(RenderEffect.createBlurEffect(28f, 28f, Shader.TileMode.CLAMP));
            } else {
                content.setRenderEffect(null);
            }
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void authenticateBiometric(PluginCall call) {
        Activity act = getActivity();
        if (!(act instanceof FragmentActivity)) {
            JSObject r = new JSObject();
            r.put("ok", false);
            call.resolve(r);
            return;
        }
        String title = call.getString("title", "Desbloquear Lida");
        String cancel = call.getString("cancel", "Usar senha");
        AtomicBoolean resolved = new AtomicBoolean(false);
        act.runOnUiThread(() -> {
            try {
                // Blur nativo acelerado por GPU atrás do pop-up biométrico da Samsung / Android 12+
                setActivityBlur(act, true);
                BiometricPrompt prompt = new BiometricPrompt(
                        (FragmentActivity) act,
                        ContextCompat.getMainExecutor(act),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                                setActivityBlur(act, false);
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject r = new JSObject();
                                    r.put("ok", true);
                                    call.resolve(r);
                                }
                            }

                            @Override
                            public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                                setActivityBlur(act, false);
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject r = new JSObject();
                                    r.put("ok", false);
                                    call.resolve(r);
                                }
                            }
                        }
                );
                BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                        .setTitle(title)
                        .setNegativeButtonText(cancel)
                        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
                        .build();
                prompt.authenticate(info);
            } catch (Exception e) {
                setActivityBlur(act, false);
                if (resolved.compareAndSet(false, true)) {
                    JSObject r = new JSObject();
                    r.put("ok", false);
                    call.resolve(r);
                }
            }
        });
    }

    public static void setShowWhenLockedCompat(Activity act, boolean show) {
        if (act == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 27) {
                act.setShowWhenLocked(show);
            } else {
                Window w = act.getWindow();
                if (show) w.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
                else w.clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
            }
        } catch (Exception ignored) {}
    }

    private static void dismissKeyguardIfNeeded(Activity act) {
        if (act == null || Build.VERSION.SDK_INT < 26) return;
        try {
            KeyguardManager km = (KeyguardManager) act.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                km.requestDismissKeyguard(act, null);
            }
        } catch (Exception ignored) {}
    }

    private static void pauseWebViewIfPossible(MainActivity act) {
        if (act == null || act.getBridge() == null || !(act.getBridge().getWebView() instanceof WebView)) return;
        act.runOnUiThread(() -> {
            try { ((WebView) act.getBridge().getWebView()).onPause(); } catch (Exception ignored) {}
        });
    }

    private static void resumeWebViewIfPossible(MainActivity act) {
        if (act == null || act.getBridge() == null || !(act.getBridge().getWebView() instanceof WebView)) return;
        act.runOnUiThread(() -> {
            try { ((WebView) act.getBridge().getWebView()).onResume(); } catch (Exception ignored) {}
        });
    }

    /** Chamado por MainActivity e WellbeingAccessibilityService quando o botão Power apaga a tela. */
    @SuppressWarnings("deprecation")
    public static void handleSystemScreenOff(Context ctx, MainActivity act) {
        long now = System.currentTimeMillis();
        if (now - lastScreenOffHandledMs < 400L) return;
        lastScreenOffHandledMs = now;

        String mode = ctx.getSharedPreferences(REST_PREFS, Context.MODE_PRIVATE)
                .getString(KEY_POWER_MODE, "off");
        MainActivity targetAct = act != null ? act : MainActivity.getLiveInstance();

        if ("off".equals(mode)) {
            pauseWebViewIfPossible(targetAct);
            if (targetAct != null) {
                View wv = targetAct.getBridge() != null ? targetAct.getBridge().getWebView() : null;
                targetAct.runOnUiThread(() -> restoreNormalWindow(targetAct, wv));
                if (wv != null) {
                    wv.post(() -> ((WebView) wv).evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('lida:system-screen-off'));", null));
                }
            }
            return;
        }

        boolean wasAlreadyInRest = nativeRestOpen;
        nativeRestOpen = true;
        boolean goImmediateAod = "immediate".equals(mode) && !wasAlreadyInRest;

        if (targetAct != null) {
            targetAct.runOnUiThread(() -> setShowWhenLockedCompat(targetAct, true));
        }

        Intent hi = new Intent(ctx, MainActivity.class);
        hi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        hi.putExtra("fromPowerRest", true);
        hi.putExtra("powerRestImmediate", goImmediateAod);
        try { ctx.startActivity(hi); } catch (Exception ignored) {}

        if (targetAct != null && targetAct.getBridge() != null && targetAct.getBridge().getWebView() != null) {
            final String js = "window.dispatchEvent(new CustomEvent('lida:power-rest',{detail:{immediate:" + goImmediateAod + ",wasOpen:" + wasAlreadyInRest + "}}));";
            targetAct.getBridge().getWebView().post(() -> targetAct.getBridge().getWebView().evaluateJavascript(js, null));
        }

        if (wasAlreadyInRest) {
            // 2º clique no botão Power enquanto já estava na Tela de Descanso: deixa a tela apagar no bolso!
            if (targetAct != null) {
                targetAct.runOnUiThread(() -> {
                    try { targetAct.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); } catch (Exception ignored) {}
                });
            }
            pauseWebViewIfPossible(targetAct);
        } else if (goImmediateAod) {
            // 1º clique no modo imediato: reacende suavemente direto no Always-On preto puro do Lida
            final Context appCtx = ctx.getApplicationContext();
            new Handler(Looper.getMainLooper()).postDelayed(() -> {
                try {
                    PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
                    if (pm != null && !pm.isInteractive()) {
                        PowerManager.WakeLock wl = pm.newWakeLock(
                                PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                                "lida:power_rest");
                        wl.acquire(1200L);
                    }
                } catch (Exception ignored) {}
            }, 220L);
        } else {
            // Modo "wake": tela fica apagada com 0% de gasto e ao acordar cai direto na Tela de Descanso
            pauseWebViewIfPossible(targetAct);
        }
    }

    /** Chamado quando a tela liga novamente. */
    public static void handleSystemScreenOn(Context ctx, MainActivity act) {
        MainActivity targetAct = act != null ? act : MainActivity.getLiveInstance();
        resumeWebViewIfPossible(targetAct);
        if (targetAct != null && targetAct.getBridge() != null && targetAct.getBridge().getWebView() != null) {
            targetAct.getBridge().getWebView().post(() ->
                    targetAct.getBridge().getWebView().evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('lida:system-screen-on'));", null));
        }
    }

    public static void restoreNormalWindow(Activity act, View webView) {
        applyWindowFlags(act, webView, false, false, 0f, "manual", false, lastStatusBarColor);
    }

    public static void applyWindowFlags(Activity act, boolean awake, boolean dim, float brightness) {
        applyWindowFlags(act, null, awake, dim, brightness, "manual", false, lastStatusBarColor);
    }

    public static void applyWindowFlags(Activity act, boolean awake, boolean dim, float brightness, boolean fullscreen) {
        applyWindowFlags(act, null, awake, dim, brightness, "manual", fullscreen, lastStatusBarColor);
    }

    public static void applyWindowFlags(
            Activity act, boolean awake, boolean dim, float brightness,
            String brightnessMode, boolean fullscreen, String statusBarColor) {
        applyWindowFlags(act, null, awake, dim, brightness, brightnessMode, fullscreen, statusBarColor);
    }

    public static void applyWindowFlags(
            Activity act, View webView, boolean awake, boolean dim, float brightness,
            String brightnessMode, boolean fullscreen, String statusBarColor) {
        try {
            nativeRestOpen = fullscreen;
            Window window = act.getWindow();
            if (awake) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

            if (fullscreen) {
                setShowWhenLockedCompat(act, true);
            } else {
                setActivityBlur(act, false);
                setShowWhenLockedCompat(act, false);
                dismissKeyguardIfNeeded(act);
            }

            WindowManager.LayoutParams lp = window.getAttributes();
            if (dim) {
                if ("system".equals(brightnessMode)) {
                    stopLightSensor();
                    lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                    window.setAttributes(lp);
                } else if ("sensor".equals(brightnessMode)) {
                    startLightSensor(act);
                } else {
                    stopLightSensor();
                    lp.screenBrightness = Math.max(0.01f, Math.min(1f, brightness));
                    window.setAttributes(lp);
                }
            } else {
                stopLightSensor();
                lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                window.setAttributes(lp);
            }
            applyFullscreen(act, webView, fullscreen, statusBarColor);
        } catch (Exception ignored) {}
    }

    private static float luxToBrightness(float lux) {
        if (lux < 5f) return 0.02f;
        if (lux < 50f) return 0.08f;
        if (lux < 400f) return 0.22f;
        if (lux < 2500f) return 0.50f;
        return 0.88f;
    }

    private static void startLightSensor(Activity act) {
        if (lightListener != null) return;
        try {
            sensorManager = (SensorManager) act.getSystemService(Context.SENSOR_SERVICE);
            if (sensorManager == null) return;
            Sensor light = sensorManager.getDefaultSensor(Sensor.TYPE_LIGHT);
            if (light == null) {
                WindowManager.LayoutParams lp = act.getWindow().getAttributes();
                lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                act.getWindow().setAttributes(lp);
                return;
            }
            smoothedBrightness = -1f;
            lightListener = new SensorEventListener() {
                @Override
                public void onSensorChanged(SensorEvent event) {
                    if (event == null || event.values == null || event.values.length == 0) return;
                    float target = luxToBrightness(event.values[0]);
                    if (smoothedBrightness < 0f) smoothedBrightness = target;
                    else smoothedBrightness = smoothedBrightness + (target - smoothedBrightness) * 0.25f;
                    final float val = Math.max(0.02f, Math.min(1f, smoothedBrightness));
                    act.runOnUiThread(() -> {
                        try {
                            WindowManager.LayoutParams lp = act.getWindow().getAttributes();
                            lp.screenBrightness = val;
                            act.getWindow().setAttributes(lp);
                        } catch (Exception ignored) {}
                    });
                }
                @Override public void onAccuracyChanged(Sensor sensor, int accuracy) {}
            };
            sensorManager.registerListener(lightListener, light, SensorManager.SENSOR_DELAY_NORMAL);
        } catch (Exception ignored) {
            stopLightSensor();
        }
    }

    public static void stopLightSensor() {
        if (sensorManager != null && lightListener != null) {
            try { sensorManager.unregisterListener(lightListener); } catch (Exception ignored) {}
        }
        lightListener = null;
        smoothedBrightness = -1f;
    }

    public static void paintSystemBarSurfaces(
            Activity act, View webView, String colorHex, boolean transparent, Boolean darkIcons) {
        try {
            if (colorHex != null && !colorHex.isEmpty()) lastStatusBarColor = colorHex;
            lastTransparent = transparent;
            if (darkIcons != null) lastDarkIcons = darkIcons;

            Window window = act.getWindow();
            View decor = window.getDecorView();
            WindowManager.LayoutParams lp = window.getAttributes();
            boolean hasWp = (lp.flags & WindowManager.LayoutParams.FLAG_SHOW_WALLPAPER) != 0;

            int targetColor = Color.BLACK;
            if (transparent || hasWp) {
                targetColor = Color.TRANSPARENT;
            } else if (lastStatusBarColor != null && !lastStatusBarColor.isEmpty()) {
                try { targetColor = Color.parseColor(lastStatusBarColor); } catch (Exception ignored) {}
            }

            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
            window.setBackgroundDrawable(new ColorDrawable(targetColor));
            decor.setBackgroundColor(targetColor);

            View content = act.findViewById(android.R.id.content);
            if (content != null) content.setBackgroundColor(targetColor);

            if (webView != null) {
                webView.setBackgroundColor(targetColor);
                ViewParent p = webView.getParent();
                int hops = 0;
                while (p instanceof View && p != decor && hops < 12) {
                    ((View) p).setBackgroundColor(targetColor);
                    p = p.getParent();
                    hops++;
                }
            }

            window.setStatusBarColor(targetColor);
            window.setNavigationBarColor(targetColor);

            WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(window, decor);
            if (ic != null && lastDarkIcons != null) {
                ic.setAppearanceLightStatusBars(lastDarkIcons);
                ic.setAppearanceLightNavigationBars(lastDarkIcons);
            }
        } catch (Exception ignored) {}
    }

    public static void applyFullscreen(Activity act, boolean fullscreen, String statusBarColor) {
        applyFullscreen(act, null, fullscreen, statusBarColor);
    }

    public static void applyFullscreen(Activity act, View webView, boolean fullscreen, String statusBarColor) {
        try {
            Window window = act.getWindow();
            View decor = window.getDecorView();
            WindowManager.LayoutParams lp = window.getAttributes();
            if (Build.VERSION.SDK_INT >= 28) {
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(window, decor);
            if (fullscreen) {
                window.setBackgroundDrawable(new ColorDrawable(Color.BLACK));
                decor.setBackgroundColor(Color.BLACK);
                window.setStatusBarColor(Color.BLACK);
                window.setNavigationBarColor(Color.BLACK);
                if (ic != null) {
                    ic.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    ic.hide(WindowInsetsCompat.Type.systemBars());
                }
            } else {
                paintSystemBarSurfaces(act, webView, statusBarColor, lastTransparent, lastDarkIcons);
                if (ic != null) {
                    ic.show(WindowInsetsCompat.Type.systemBars());
                }
                ViewCompat.requestApplyInsets(decor);
                final String restoredColor = statusBarColor;
                final View wv = webView;
                decor.postDelayed(() -> paintSystemBarSurfaces(act, wv, restoredColor, lastTransparent, lastDarkIcons), 140L);
            }
        } catch (Exception ignored) {}
    }
}
