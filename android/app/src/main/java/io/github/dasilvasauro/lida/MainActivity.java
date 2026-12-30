package io.github.dasilvasauro.lida;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private boolean isLauncherFlavor() {
        return getPackageName().endsWith(".launcher");
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugins próprios do Lida precisam ser registrados antes de a ponte iniciar.
        registerPlugin(LidaWidgetPlugin.class);
        registerPlugin(LidaTimerPlugin.class);
        registerPlugin(LidaBluetoothPlugin.class);
        registerPlugin(LidaLauncherPlugin.class);
        registerPlugin(LidaCalendarPlugin.class);
        registerPlugin(LidaAlarmPlugin.class);
        registerPlugin(LidaWellbeingPlugin.class);
        registerPlugin(LidaWidgetHostPlugin.class);
        registerPlugin(LidaLockScreenPlugin.class);
        super.onCreate(savedInstanceState);

        if (isLauncherFlavor()) {
            ViewGroup root = findViewById(android.R.id.content);
            if (root != null) LidaWidgetHostPlugin.initHost(this, root);
            if (!"off".equals(LidaLockScreenPlugin.getSavedMode(this))) {
                Intent svc = new Intent(this, LockScreenService.class);
                try {
                    if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
                    else startService(svc);
                } catch (Exception ignored) {}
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
    public void onDestroy() {
        if (isLauncherFlavor()) LidaWidgetHostPlugin.stopHost();
        super.onDestroy();
    }
}
