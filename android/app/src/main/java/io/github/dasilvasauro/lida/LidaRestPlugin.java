package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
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
 * - Fullscreen imersivo automático (oculta barra de status e barra de navegação)
 * - Modo Cafeína (manter tela ligada) + Always-On com brilho reduzido
 * - Biometria (digital) opcional
 */
@CapacitorPlugin(name = "LidaRest")
public class LidaRestPlugin extends Plugin {

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean awake = call.getBoolean("awake", false);
        boolean dim = call.getBoolean("dimScreen", false);
        float brightness = call.getFloat("brightness", 0.04f);
        boolean fullscreen = call.getBoolean("fullscreen", false);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> applyWindowFlags(act, awake, dim, brightness, fullscreen));
        call.resolve();
    }

    @PluginMethod
    public void setFullscreen(PluginCall call) {
        boolean fullscreen = call.getBoolean("fullscreen", false);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> applyFullscreen(act, fullscreen));
        call.resolve();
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
                BiometricPrompt prompt = new BiometricPrompt(
                        (FragmentActivity) act,
                        ContextCompat.getMainExecutor(act),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject r = new JSObject();
                                    r.put("ok", true);
                                    call.resolve(r);
                                }
                            }

                            @Override
                            public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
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
                if (resolved.compareAndSet(false, true)) {
                    JSObject r = new JSObject();
                    r.put("ok", false);
                    call.resolve(r);
                }
            }
        });
    }

    public static void applyWindowFlags(Activity act, boolean awake, boolean dim, float brightness) {
        applyWindowFlags(act, awake, dim, brightness, false);
    }

    public static void applyWindowFlags(Activity act, boolean awake, boolean dim, float brightness, boolean fullscreen) {
        try {
            Window window = act.getWindow();
            if (awake) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            WindowManager.LayoutParams lp = window.getAttributes();
            if (dim) {
                lp.screenBrightness = Math.max(0.01f, Math.min(1f, brightness));
            } else {
                lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
            }
            window.setAttributes(lp);
            applyFullscreen(act, fullscreen);
        } catch (Exception ignored) {}
    }

    @SuppressWarnings("deprecation")
    public static void applyFullscreen(Activity act, boolean fullscreen) {
        try {
            Window window = act.getWindow();
            View decor = window.getDecorView();
            WindowManager.LayoutParams lp = window.getAttributes();
            WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(window, decor);
            if (fullscreen) {
                if (Build.VERSION.SDK_INT >= 28) {
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                }
                if (ic != null) {
                    ic.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    ic.hide(WindowInsetsCompat.Type.systemBars());
                }
                decor.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                );
            } else {
                if (Build.VERSION.SDK_INT >= 28) {
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                }
                if (ic != null) {
                    ic.show(WindowInsetsCompat.Type.systemBars());
                }
                decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
            }
            window.setAttributes(lp);
        } catch (Exception ignored) {}
    }
}
