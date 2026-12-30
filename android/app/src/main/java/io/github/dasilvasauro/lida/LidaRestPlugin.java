package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.view.WindowManager;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Controle nativo da Tela de Descanso (modo Cafeína + Always-On com brilho reduzido + biometria).
 * Quando o botão Power desliga a tela, MainActivity restaura automaticamente os flags normais.
 */
@CapacitorPlugin(name = "LidaRest")
public class LidaRestPlugin extends Plugin {

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean awake = call.getBoolean("awake", false);
        boolean dim = call.getBoolean("dimScreen", false);
        float brightness = call.getFloat("brightness", 0.04f);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> applyWindowFlags(act, awake, dim, brightness));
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
        try {
            if (awake) {
                act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            WindowManager.LayoutParams lp = act.getWindow().getAttributes();
            if (dim) {
                lp.screenBrightness = Math.max(0.01f, Math.min(1f, brightness));
            } else {
                lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
            }
            act.getWindow().setAttributes(lp);
        } catch (Exception ignored) {}
    }
}
