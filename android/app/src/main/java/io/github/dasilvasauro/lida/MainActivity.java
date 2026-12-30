package io.github.dasilvasauro.lida;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private BroadcastReceiver screenOffReceiver;

    private boolean isLauncherFlavor() {
        return getPackageName().endsWith(".launcher");
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugins próprios do Lida (v3 + Launcher) precisam ser registrados antes da ponte iniciar.
        registerPlugin(LidaWidgetPlugin.class);
        registerPlugin(LidaTimerPlugin.class);
        registerPlugin(LidaAppPlugin.class);
        registerPlugin(LidaAlarmPlugin.class);
        registerPlugin(LidaLauncherPlugin.class);
        registerPlugin(LidaCalendarPlugin.class);
        registerPlugin(LidaWellbeingPlugin.class);
        registerPlugin(LidaWidgetHostPlugin.class);
        registerPlugin(LidaSpeechPlugin.class);
        registerPlugin(LidaRestPlugin.class);
        super.onCreate(savedInstanceState);

        if (isLauncherFlavor()) {
            // Garante barras de sistema e superfícies nativas pretas/transparentes (nunca cinza #303030) desde o primeiro quadro
            View wv = bridge != null ? bridge.getWebView() : null;
            LidaRestPlugin.paintSystemBarSurfaces(this, wv, "#000000", false, false);

            // Remove barras de rolagem nativas da WebView (principalmente abaixo dos indicator dots)
            if (wv != null) {
                wv.setHorizontalScrollBarEnabled(false);
                wv.setVerticalScrollBarEnabled(false);
                wv.setOverScrollMode(View.OVER_SCROLL_NEVER);
            }
            ViewGroup root = findViewById(android.R.id.content);
            if (root != null) LidaWidgetHostPlugin.initHost(this, root);

            // Ao pressionar botão Power (tela apagando), sai da Tela de Descanso e restaura flags normais;
            // ao religar a tela, avisa o JS para o modo opcional de tela de bloqueio.
            screenOffReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    String action = intent.getAction();
                    if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                        LidaRestPlugin.restoreNormalWindow(MainActivity.this, bridge != null ? bridge.getWebView() : null);
                        if (bridge != null && bridge.getWebView() != null) {
                            bridge.getWebView().post(() ->
                                    bridge.getWebView().evaluateJavascript("window.dispatchEvent(new CustomEvent('lida:system-screen-off'));", null));
                        }
                    } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                        if (bridge != null && bridge.getWebView() != null) {
                            bridge.getWebView().post(() ->
                                    bridge.getWebView().evaluateJavascript("window.dispatchEvent(new CustomEvent('lida:system-screen-on'));", null));
                        }
                    }
                }
            };
            IntentFilter f = new IntentFilter();
            f.addAction(Intent.ACTION_SCREEN_OFF);
            f.addAction(Intent.ACTION_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(screenOffReceiver, f, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(screenOffReceiver, f);
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (isLauncherFlavor() && bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().post(() ->
                    bridge.getWebView().evaluateJavascript("window.dispatchEvent(new CustomEvent('lida:home'));", null));
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (isLauncherFlavor() && LidaWidgetHostPlugin.handleActivityResult(this, requestCode, resultCode, data)) {
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onDestroy() {
        if (screenOffReceiver != null) {
            try {
                unregisterReceiver(screenOffReceiver);
            } catch (Exception ignored) {}
            screenOffReceiver = null;
        }
        if (isLauncherFlavor()) LidaWidgetHostPlugin.stopHost();
        super.onDestroy();
    }
}
