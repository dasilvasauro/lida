package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.UserHandle;

/**
 * Activity auxiliar com launchMode="standard" para contornar o bug clássico de
 * Activities "singleTask" (como MainActivity de launchers) ao disparar ACTION_APPWIDGET_BIND
 * e startAppWidgetConfigureActivityForResult no Samsung One UI (Galaxy S10e).
 */
public class WidgetBindActivity extends Activity {

    public static final String EXTRA_WIDGET_ID = "lida_widget_id";
    public static final String EXTRA_PROVIDER = "lida_widget_provider";
    public static final String EXTRA_PROFILE = "lida_widget_profile";
    public static final String EXTRA_NEEDS_BIND = "lida_widget_needs_bind";

    private static final int REQ_BIND = 9301;
    private static final int REQ_CONFIG = 9302;

    private int widgetId = -1;
    private AppWidgetProviderInfo info = null;
    private boolean finished = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent src = getIntent();
        widgetId = src.getIntExtra(EXTRA_WIDGET_ID, -1);
        boolean needsBind = src.getBooleanExtra(EXTRA_NEEDS_BIND, true);
        AppWidgetManager mgr = AppWidgetManager.getInstance(this);
        info = LidaWidgetHostPlugin.getPendingInfo();

        if (widgetId == -1 || info == null) {
            finishCancelled();
            return;
        }

        if (needsBind) {
            Intent bind = new Intent(AppWidgetManager.ACTION_APPWIDGET_BIND);
            bind.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
            bind.putExtra(AppWidgetManager.EXTRA_APPWIDGET_PROVIDER, info.provider);
            if (Build.VERSION.SDK_INT >= 21) {
                UserHandle profile = src.getParcelableExtra(EXTRA_PROFILE);
                if (profile != null) {
                    bind.putExtra(AppWidgetManager.EXTRA_APPWIDGET_PROVIDER_PROFILE, profile);
                } else {
                    bind.putExtra(AppWidgetManager.EXTRA_APPWIDGET_PROVIDER_PROFILE, info.getProfile());
                }
            }
            try {
                startActivityForResult(bind, REQ_BIND);
            } catch (Exception e) {
                // Alguns ROMs bloqueiam bind explícito; tenta seguir se já estiver permitido
                if (mgr.getAppWidgetInfo(widgetId) != null) {
                    continueConfigureOrFinish();
                } else {
                    finishCancelled();
                }
            }
        } else {
            continueConfigureOrFinish();
        }
    }

    private void continueConfigureOrFinish() {
        AppWidgetHost host = LidaWidgetHostPlugin.getHost();
        if (info != null && info.configure != null && host != null) {
            try {
                host.startAppWidgetConfigureActivityForResult(this, widgetId, 0, REQ_CONFIG, null);
                return;
            } catch (Exception ignored) {
                // Se a tela de configuração falhar, adiciona o widget mesmo assim
            }
        }
        finishOk();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_BIND) {
            if (resultCode == RESULT_OK) {
                continueConfigureOrFinish();
            } else {
                finishCancelled();
            }
        } else if (requestCode == REQ_CONFIG) {
            if (resultCode == RESULT_OK) {
                finishOk();
            } else {
                finishCancelled();
            }
        }
    }

    private void finishOk() {
        if (finished) return;
        finished = true;
        LidaWidgetHostPlugin.onBindFlowFinished(this, true, widgetId, info);
        finish();
        overridePendingTransition(0, 0);
    }

    private void finishCancelled() {
        if (finished) return;
        finished = true;
        LidaWidgetHostPlugin.onBindFlowFinished(this, false, widgetId, info);
        finish();
        overridePendingTransition(0, 0);
    }
}
