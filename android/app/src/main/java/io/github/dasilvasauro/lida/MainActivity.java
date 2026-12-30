package io.github.dasilvasauro.lida;

import android.content.BroadcastReceiver;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static volatile MainActivity liveInstance = null;
    private static volatile boolean externalAppLaunched = false;
    private static volatile boolean launcherResumed = false;

    private BroadcastReceiver screenOffReceiver;
    private boolean wasStoppedWhileInteractive = false;
    private boolean aodGestureRejected = false;

    public static MainActivity getLiveInstance() {
        return liveInstance;
    }

    public static boolean isLauncherResumed() {
        return launcherResumed;
    }

    public static void markExternalAppLaunch() {
        externalAppLaunched = true;
    }

    private boolean isLauncherFlavor() {
        return getPackageName().endsWith(".launcher");
    }

    private boolean isScreenInteractive() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isInteractive();
        } catch (Exception ignored) {
            return true;
        }
    }

    private boolean handlePowerRestIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("fromPowerRest", false)) return false;
        intent.removeExtra("fromPowerRest");
        intent.removeExtra("powerRestImmediate");
        LidaRestPlugin.setShowWhenLockedCompat(this, true);
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().post(() -> bridge.getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('lida:power-rest'));", null));
        }
        return true;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        liveInstance = this;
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
            View wv = bridge != null ? bridge.getWebView() : null;
            LidaRestPlugin.paintSystemBarSurfaces(this, wv, "#000000", false, false);

            // Mantém o processo renderizador quente em memória (evita tela preta de ~2s ao voltar para a Home)
            if (wv != null) {
                wv.setHorizontalScrollBarEnabled(false);
                wv.setVerticalScrollBarEnabled(false);
                wv.setOverScrollMode(View.OVER_SCROLL_NEVER);
                if (wv instanceof WebView) {
                    WebView webView = (WebView) wv;
                    if (Build.VERSION.SDK_INT >= 26) {
                        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
                    }
                    if (Build.VERSION.SDK_INT >= 23) {
                        webView.getSettings().setOffscreenPreRaster(true);
                    }
                }
            }
            ViewGroup root = findViewById(android.R.id.content);
            if (root != null) LidaWidgetHostPlugin.initHost(this, root);
            BankSafeWellbeingMonitor.init(getApplicationContext());

            // Intercepta tela apagando/ligando para o modo opcional de Tela de Descanso pelo botão Power.
            screenOffReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    String action = intent.getAction();
                    if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                        LidaRestPlugin.handleSystemScreenOff(MainActivity.this, MainActivity.this);
                    } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                        LidaRestPlugin.handleSystemScreenOn(MainActivity.this, MainActivity.this);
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

            handlePowerRestIntent(getIntent());
        }
    }

    @Override
    public void onPause() {
        launcherResumed = false;
        if (isLauncherFlavor()) {
            WellbeingAccessibilityService.onLauncherVisibilityChanged(false);
        }
        super.onPause();
        // Enquanto a tela estiver ligada e o usuário estiver em outro app, mantém o compositor GPU
        // do WebView ativo para que voltar ao Launcher seja instantâneo (0ms, zero tela preta!).
        if (isLauncherFlavor() && isScreenInteractive() && bridge != null && bridge.getWebView() instanceof WebView) {
            try {
                ((WebView) bridge.getWebView()).onResume();
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onStop() {
        super.onStop();
        if (isLauncherFlavor() && isScreenInteractive()) {
            wasStoppedWhileInteractive = true;
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        launcherResumed = true;
        if (isLauncherFlavor()) {
            WellbeingAccessibilityService.onLauncherVisibilityChanged(true);
            if (externalAppLaunched || wasStoppedWhileInteractive) {
                externalAppLaunched = false;
                wasStoppedWhileInteractive = false;
                if (!LidaRestPlugin.isNativeRestOpen()) {
                    overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
                    if (bridge != null && bridge.getWebView() != null) {
                        bridge.getWebView().post(() ->
                                bridge.getWebView().evaluateJavascript("window.dispatchEvent(new CustomEvent('lida:return-from-app'));", null));
                    }
                }
            }
        }
    }

    @Override
    public void onTrimMemory(int level) {
        if (isLauncherFlavor() && level <= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            return;
        }
        super.onTrimMemory(level);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (!isLauncherFlavor()) return;
        if (handlePowerRestIntent(intent)) return;
        boolean fromApp = externalAppLaunched || wasStoppedWhileInteractive;
        externalAppLaunched = false;
        wasStoppedWhileInteractive = false;
        if (fromApp) {
            overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
        }
        if (bridge != null && bridge.getWebView() != null) {
            final String js = "window.dispatchEvent(new CustomEvent('lida:home',{detail:{fromApp:" + fromApp + "}}));";
            bridge.getWebView().post(() -> bridge.getWebView().evaluateJavascript(js, null));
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
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev == null || !isLauncherFlavor() || !LidaRestPlugin.isAodActive()) {
            aodGestureRejected = false;
            return super.dispatchTouchEvent(ev);
        }
        int action = ev.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            aodGestureRejected = false;
        }
        if (LidaRestPlugin.isPocketLocked()) {
            if (!aodGestureRejected) {
                aodGestureRejected = true;
                MotionEvent cancel = MotionEvent.obtain(ev);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                super.dispatchTouchEvent(cancel);
                cancel.recycle();
            }
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                aodGestureRejected = false;
            }
            return true;
        }
        if (!aodGestureRejected && ev.getPointerCount() > 0) {
            float density = getResources().getDisplayMetrics().density;
            float majorDp = ev.getTouchMajor(0) / Math.max(1f, density);
            float size = ev.getSize(0);
            boolean isPalm = Build.VERSION.SDK_INT >= 33 && ev.getToolType(0) == MotionEvent.TOOL_TYPE_PALM;
            if (LidaRestPlugin.isAccidentalAodTouch(ev.getPointerCount(), majorDp, size, isPalm)) {
                aodGestureRejected = true;
                MotionEvent cancel = MotionEvent.obtain(ev);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                super.dispatchTouchEvent(cancel);
                cancel.recycle();
                return true;
            }
        }
        if (aodGestureRejected) {
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                aodGestureRejected = false;
            }
            return true;
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    public void onDestroy() {
        LidaRestPlugin.stopProximitySensor(this);
        if (liveInstance == this) {
            liveInstance = null;
            launcherResumed = false;
        }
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
