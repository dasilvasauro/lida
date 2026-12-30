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
            // Garante barras de sistema pretas/transparentes (nunca cinza) desde o primeiro quadro
            getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
            getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
            getWindow().setStatusBarColor(android.graphics.Color.BLACK);
            getWindow().setNavigationBarColor(android.graphics.Color.BLACK);

            // Remove barras de rolagem nativas da WebView (principalmente abaixo dos indicator dots)
            if (bridge != null && bridge.getWebView() != null) {
                View wv = bridge.getWebView();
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
                        LidaRestPlugin.applyWindowFlags(MainActivity.this, false, false, 0f, false);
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
