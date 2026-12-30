package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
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
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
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
 * - Fullscreen imersivo automático (sem barra de status cinza!)
 * - Modo Cafeína + Always-On (apenas após dimAfterSec) com brilho manual, do sistema ou sensor de luz
 * - Biometria/desbloqueio unificado (usa requestDismissKeyguard quando o Keyguard está ativo para
 *   nunca puxar a tela de bloqueio do sistema uma segunda vez!) com blur nativo no Android 12+
 * - Botão Power opcional: abre sempre a Tela de Descanso normal já bloqueada (sem piscar a Home),
 *   com cortina preta até o primeiro quadro ficar pronto; 2º clique apaga a tela para o bolso.
 */
@CapacitorPlugin(name = "LidaRest")
public class LidaRestPlugin extends Plugin {

    private static final String REST_PREFS = "lida_rest_native";
    private static final String KEY_POWER_ENABLED = "power_rest_enabled";

    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static SensorManager sensorManager;
    private static SensorEventListener lightListener;
    private static SensorManager proxSensorManager;
    private static SensorEventListener proximityListener;
    private static float smoothedBrightness = -1f;
    private static String lastStatusBarColor = "#000000";
    private static boolean lastTransparent = false;
    private static Boolean lastDarkIcons = null;
    private static volatile boolean nativeRestOpen = false;
    private static volatile boolean aodActive = false;
    private static volatile boolean proximityCovered = false;
    private static volatile long proximityUncoveredAtMs = 0L;
    private static volatile long lastScreenOffHandledMs = 0L;
    private static View powerCurtain = null;
    private static Runnable pendingWakeRunnable = null;
    private static volatile boolean revealStarted = false;

    public static boolean isNativeRestOpen() {
        return nativeRestOpen;
    }

    public static boolean isAodActive() {
        return aodActive;
    }

    public static boolean isPocketLocked() {
        return aodActive && (proximityCovered || (System.currentTimeMillis() - proximityUncoveredAtMs < 320L));
    }

    /**
     * Rejeita toques de bolso, palma ou braço enquanto mantém o toque livre com ponta de dedo.
     * - multi-toque (pointerCount > 1)
     * - ferramenta identificada como palma (API 33+)
     * - área larga em dp (touchMajorDp > 82f) ou fração alta (0.30f < size <= 1.0f)
     */
    public static boolean isAccidentalAodTouch(int pointerCount, float touchMajorDp, float size, boolean isPalmTool) {
        if (pointerCount > 1) return true;
        if (isPalmTool) return true;
        if (touchMajorDp > 82f) return true;
        if (size > 0.30f && size <= 1.0f) return true;
        return false;
    }

    @PluginMethod
    public void syncRestConfig(PluginCall call) {
        boolean enabled;
        if (call.hasOption("powerRestEnabled")) {
            enabled = call.getBoolean("powerRestEnabled", false);
        } else {
            String legacy = call.getString("powerRestMode", "off");
            enabled = !"off".equals(legacy);
        }
        getContext().getSharedPreferences(REST_PREFS, Context.MODE_PRIVATE)
                .edit().putBoolean(KEY_POWER_ENABLED, enabled).apply();
        call.resolve();
    }

    @PluginMethod
    public void notifyRestReady(PluginCall call) {
        if (pendingWakeRunnable != null) {
            mainHandler.removeCallbacks(pendingWakeRunnable);
            pendingWakeRunnable = null;
        }
        Context appCtx = getContext().getApplicationContext();
        Activity act = getActivity();
        mainHandler.post(() -> revealFromPowerCurtain(appCtx, act));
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
    public void getBatteryStatus(PluginCall call) {
        JSObject r = new JSObject();
        try {
            IntentFilter filter = new IntentFilter(Intent.ACTION_BATTERY_CHANGED);
            Intent bat = getContext().registerReceiver(null, filter);
            if (bat != null) {
                int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                int pct = (level >= 0 && scale > 0) ? Math.max(0, Math.min(100, (level * 100) / scale)) : -1;
                int status = bat.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                int plugged = bat.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
                boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                        || (status == BatteryManager.BATTERY_STATUS_FULL && plugged != 0);
                String pluggedStr = "none";
                if (plugged == BatteryManager.BATTERY_PLUGGED_AC) pluggedStr = "ac";
                else if (plugged == BatteryManager.BATTERY_PLUGGED_USB) pluggedStr = "usb";
                else if (plugged == BatteryManager.BATTERY_PLUGGED_WIRELESS) pluggedStr = "wireless";
                r.put("level", pct);
                r.put("charging", charging);
                r.put("plugged", pluggedStr);
            } else {
                r.put("level", -1);
                r.put("charging", false);
                r.put("plugged", "none");
            }
        } catch (Exception e) {
            r.put("level", -1);
            r.put("charging", false);
            r.put("plugged", "none");
        }
        call.resolve(r);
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

    private static void showPowerCurtain(Activity act) {
        if (act == null) return;
        try {
            ViewGroup content = act.findViewById(android.R.id.content);
            if (content == null) return;
            if (powerCurtain == null || powerCurtain.getParent() != content) {
                if (powerCurtain != null && powerCurtain.getParent() instanceof ViewGroup) {
                    ((ViewGroup) powerCurtain.getParent()).removeView(powerCurtain);
                }
                powerCurtain = new View(act);
                powerCurtain.setBackgroundColor(Color.BLACK);
                powerCurtain.setClickable(true);
                powerCurtain.setFocusable(false);
                if (Build.VERSION.SDK_INT >= 21) powerCurtain.setElevation(1000f);
                content.addView(powerCurtain, new ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }
            revealStarted = false;
            powerCurtain.animate().cancel();
            powerCurtain.setAlpha(1f);
            powerCurtain.setVisibility(View.VISIBLE);
            powerCurtain.bringToFront();
        } catch (Exception ignored) {}
    }

    private static void hidePowerCurtain(Activity act) {
        if (powerCurtain == null) return;
        try {
            powerCurtain.animate().cancel();
            powerCurtain.setVisibility(View.GONE);
            powerCurtain.setAlpha(0f);
        } catch (Exception ignored) {}
    }

    private static void dispatchRestReveal(Activity act) {
        MainActivity m = act instanceof MainActivity ? (MainActivity) act : MainActivity.getLiveInstance();
        if (m == null || m.getBridge() == null || m.getBridge().getWebView() == null) return;
        final WebView wv = m.getBridge().getWebView();
        wv.post(() -> wv.evaluateJavascript("window.dispatchEvent(new CustomEvent('lida:rest-reveal'));", null));
    }

    /**
     * Acende a tela e revela a Tela de Descanso: a cortina preta some suavemente enquanto o JS
     * executa o zoom de entrada dos elementos (lida:rest-reveal), sincronizados no mesmo instante.
     */
    @SuppressWarnings("deprecation")
    private static void revealFromPowerCurtain(Context appCtx, Activity act) {
        if (revealStarted) return;
        revealStarted = true;
        boolean wasOff = false;
        try {
            PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                wasOff = true;
                PowerManager.WakeLock wl = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                        "lida:power_rest");
                wl.acquire(1200L);
            }
        } catch (Exception ignored) {}
        // Pequena espera para o painel OLED terminar de acender antes de começar a animação
        mainHandler.postDelayed(() -> {
            dispatchRestReveal(act);
            if (powerCurtain != null && powerCurtain.getVisibility() == View.VISIBLE) {
                try {
                    final View curtain = powerCurtain;
                    curtain.animate().cancel();
                    curtain.animate()
                            .alpha(0f)
                            .setDuration(280L)
                            .setInterpolator(new DecelerateInterpolator(1.6f))
                            .withEndAction(() -> {
                                curtain.setVisibility(View.GONE);
                                curtain.setAlpha(0f);
                            })
                            .start();
                } catch (Exception ignored) {
                    hidePowerCurtain(act);
                }
            }
        }, wasOff ? 90L : 16L);
    }

    @PluginMethod
    public void dismissKeyguard(PluginCall call) {
        Activity act = getActivity();
        if (act == null || Build.VERSION.SDK_INT < 26) {
            JSObject r = new JSObject();
            r.put("ok", true);
            r.put("wasLocked", false);
            call.resolve(r);
            return;
        }
        KeyguardManager km = (KeyguardManager) act.getSystemService(Context.KEYGUARD_SERVICE);
        if (km == null || !km.isKeyguardLocked()) {
            JSObject r = new JSObject();
            r.put("ok", true);
            r.put("wasLocked", false);
            call.resolve(r);
            return;
        }
        AtomicBoolean resolved = new AtomicBoolean(false);
        act.runOnUiThread(() -> {
            try {
                setActivityBlur(act, true);
                km.requestDismissKeyguard(act, new KeyguardManager.KeyguardDismissCallback() {
                    @Override
                    public void onDismissSucceeded() {
                        setActivityBlur(act, false);
                        if (resolved.compareAndSet(false, true)) {
                            JSObject r = new JSObject();
                            r.put("ok", true);
                            r.put("wasLocked", true);
                            call.resolve(r);
                        }
                    }

                    @Override
                    public void onDismissCancelled() {
                        setActivityBlur(act, false);
                        if (resolved.compareAndSet(false, true)) {
                            JSObject r = new JSObject();
                            r.put("ok", false);
                            call.resolve(r);
                        }
                    }

                    @Override
                    public void onDismissError() {
                        setActivityBlur(act, false);
                        if (resolved.compareAndSet(false, true)) {
                            JSObject r = new JSObject();
                            r.put("ok", false);
                            call.resolve(r);
                        }
                    }
                });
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

                // Se o Keyguard do Android estiver travado (após apertar botão Power), desbloqueia
                // o sistema + o Lida em UM único toque de digital (evita pedir bloqueio 2 vezes!).
                if (Build.VERSION.SDK_INT >= 26) {
                    KeyguardManager km = (KeyguardManager) act.getSystemService(Context.KEYGUARD_SERVICE);
                    if (km != null && km.isKeyguardLocked()) {
                        km.requestDismissKeyguard(act, new KeyguardManager.KeyguardDismissCallback() {
                            @Override
                            public void onDismissSucceeded() {
                                setActivityBlur(act, false);
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject r = new JSObject();
                                    r.put("ok", true);
                                    call.resolve(r);
                                }
                            }

                            @Override
                            public void onDismissCancelled() {
                                setActivityBlur(act, false);
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject r = new JSObject();
                                    r.put("ok", false);
                                    call.resolve(r);
                                }
                            }

                            @Override
                            public void onDismissError() {
                                setActivityBlur(act, false);
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject r = new JSObject();
                                    r.put("ok", false);
                                    call.resolve(r);
                                }
                            }
                        });
                        return;
                    }
                }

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

    /**
     * Comportamento único do botão Power quando ativado:
     * - 1º clique: cobre a tela com cortina preta (zero flash da Home), monta a Tela de Descanso NORMAL
     *   já em modo bloqueado e só então acende a tela suavemente.
     * - 2º clique (com a Tela de Descanso já aberta): deixa a tela apagar completamente para o bolso.
     */
    public static void handleSystemScreenOff(Context ctx, MainActivity act) {
        long now = System.currentTimeMillis();
        if (now - lastScreenOffHandledMs < 400L) return;
        lastScreenOffHandledMs = now;

        boolean enabled = ctx.getSharedPreferences(REST_PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_POWER_ENABLED, false);
        MainActivity targetAct = act != null ? act : MainActivity.getLiveInstance();

        if (!enabled) {
            if (targetAct != null) {
                View wv = targetAct.getBridge() != null ? targetAct.getBridge().getWebView() : null;
                targetAct.runOnUiThread(() -> {
                    hidePowerCurtain(targetAct);
                    restoreNormalWindow(targetAct, wv);
                });
                if (wv != null) {
                    wv.post(() -> ((WebView) wv).evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('lida:system-screen-off'));", null));
                }
            }
            pauseWebViewIfPossible(targetAct);
            stopProximitySensor(targetAct);
            return;
        }

        boolean wasAlreadyInRest = nativeRestOpen;
        nativeRestOpen = true;
        WellbeingAccessibilityService.onLauncherVisibilityChanged(true);
        if (!wasAlreadyInRest) revealStarted = false;

        if (wasAlreadyInRest) {
            if (pendingWakeRunnable != null) {
                mainHandler.removeCallbacks(pendingWakeRunnable);
                pendingWakeRunnable = null;
            }
            if (targetAct != null) {
                targetAct.runOnUiThread(() -> {
                    try { targetAct.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); } catch (Exception ignored) {}
                });
            }
            pauseWebViewIfPossible(targetAct);
            stopProximitySensor(targetAct);
            return;
        }

        // 1º clique: prepara a cortina preta e o modo bloqueado ANTES de renderizar a Tela de Descanso normal
        if (targetAct != null) {
            View wv = targetAct.getBridge() != null ? targetAct.getBridge().getWebView() : null;
            targetAct.runOnUiThread(() -> {
                showPowerCurtain(targetAct);
                setShowWhenLockedCompat(targetAct, true);
                applyFullscreen(targetAct, wv, true, "#000000");
                if (wv instanceof WebView) {
                    try { ((WebView) wv).onResume(); } catch (Exception ignored) {}
                }
            });
        }

        Intent hi = new Intent(ctx, MainActivity.class);
        hi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        hi.putExtra("fromPowerRest", true);
        try { ctx.startActivity(hi); } catch (Exception ignored) {}

        if (targetAct != null && targetAct.getBridge() != null && targetAct.getBridge().getWebView() != null) {
            targetAct.getBridge().getWebView().post(() ->
                    targetAct.getBridge().getWebView().evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('lida:power-rest'));", null));
        }

        // Fallback de segurança caso o JS demore para chamar notifyRestReady
        final Context appCtx = ctx.getApplicationContext();
        final Activity safeAct = targetAct;
        if (pendingWakeRunnable != null) mainHandler.removeCallbacks(pendingWakeRunnable);
        pendingWakeRunnable = () -> {
            pendingWakeRunnable = null;
            revealFromPowerCurtain(appCtx, safeAct);
        };
        mainHandler.postDelayed(pendingWakeRunnable, 280L);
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
                WellbeingAccessibilityService.onLauncherVisibilityChanged(true);
                setShowWhenLockedCompat(act, true);
            } else {
                hidePowerCurtain(act);
                setActivityBlur(act, false);
                setShowWhenLockedCompat(act, false);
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
            aodActive = dim && fullscreen;
            if (aodActive) startProximitySensor(act);
            else stopProximitySensor(act);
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

    private static void dispatchProximityEvent(Activity act, boolean covered) {
        MainActivity m = act instanceof MainActivity ? (MainActivity) act : MainActivity.getLiveInstance();
        if (m == null || m.getBridge() == null || m.getBridge().getWebView() == null) return;
        final WebView wv = m.getBridge().getWebView();
        final String js = "window.dispatchEvent(new CustomEvent('lida:aod-proximity',{detail:{covered:" + covered + "}}));";
        wv.post(() -> wv.evaluateJavascript(js, null));
    }

    private static void startProximitySensor(Activity act) {
        if (proximityListener != null || act == null) return;
        try {
            proxSensorManager = (SensorManager) act.getSystemService(Context.SENSOR_SERVICE);
            if (proxSensorManager == null) return;
            Sensor prox = proxSensorManager.getDefaultSensor(Sensor.TYPE_PROXIMITY);
            if (prox == null) return;
            final float maxRange = prox.getMaximumRange();
            final float nearThresh = maxRange > 0f ? Math.min(maxRange, 4.0f) : 1.0f;
            proximityListener = new SensorEventListener() {
                @Override
                public void onSensorChanged(SensorEvent event) {
                    if (event == null || event.values == null || event.values.length == 0) return;
                    boolean covered = event.values[0] < nearThresh;
                    if (covered == proximityCovered) return;
                    proximityCovered = covered;
                    if (!covered) proximityUncoveredAtMs = System.currentTimeMillis();
                    dispatchProximityEvent(act, covered);
                }

                @Override
                public void onAccuracyChanged(Sensor sensor, int accuracy) {}
            };
            proxSensorManager.registerListener(proximityListener, prox, SensorManager.SENSOR_DELAY_NORMAL);
        } catch (Exception ignored) {
            stopProximitySensor(act);
        }
    }

    public static void stopProximitySensor(Activity act) {
        boolean wasCovered = proximityCovered;
        if (proxSensorManager != null && proximityListener != null) {
            try { proxSensorManager.unregisterListener(proximityListener); } catch (Exception ignored) {}
        }
        proximityListener = null;
        proximityCovered = false;
        proximityUncoveredAtMs = 0L;
        if (wasCovered) {
            dispatchProximityEvent(act, false);
        }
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
