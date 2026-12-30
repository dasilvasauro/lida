package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.view.WindowManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Controle nativo da Tela de Descanso (modo Cafeína + Always-On com brilho reduzido).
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
