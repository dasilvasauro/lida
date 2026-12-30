package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Host nativo de Widgets Android (AppWidgetHost) exibido em uma tela dedicada do Lida Launcher.
 */
@CapacitorPlugin(name = "LidaWidgetHost")
public class LidaWidgetHostPlugin extends Plugin {

    private static final int HOST_ID = 2048;
    private static final String PREFS = "lida_widget_host";
    private static final String KEY_WIDGETS = "widgets_json";

    private static AppWidgetHost widgetHost;
    private static AppWidgetManager widgetManager;
    private static ScrollView containerScroll;
    private static LinearLayout containerList;

    private int pendingWidgetId = -1;

    public static void initHost(Activity activity, ViewGroup root) {
        if (widgetHost != null) return;
        widgetManager = AppWidgetManager.getInstance(activity);
        widgetHost = new AppWidgetHost(activity, HOST_ID);
        try {
            widgetHost.startListening();
        } catch (Exception ignored) {}

        containerScroll = new ScrollView(activity);
        containerScroll.setVisibility(View.GONE);
        containerScroll.setBackgroundColor(Color.TRANSPARENT);
        containerList = new LinearLayout(activity);
        containerList.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(activity, 14);
        containerList.setPadding(pad, pad, pad, pad);
        containerScroll.addView(containerList);

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT);
        root.addView(containerScroll, lp);
        rebuildViews(activity);
    }

    public static void stopHost() {
        if (widgetHost != null) {
            try {
                widgetHost.stopListening();
            } catch (Exception ignored) {}
        }
        widgetHost = null;
        containerScroll = null;
        containerList = null;
    }

    @PluginMethod
    public void setVisible(PluginCall call) {
        boolean visible = call.getBoolean("visible", false);
        int topPx = call.getInt("topPx", 0);
        int bottomPx = call.getInt("bottomPx", 0);
        Activity act = getActivity();
        if (act == null || containerScroll == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (!visible) {
                containerScroll.setVisibility(View.GONE);
            } else {
                ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) containerScroll.getLayoutParams();
                lp.topMargin = Math.max(0, topPx);
                lp.bottomMargin = Math.max(0, bottomPx);
                containerScroll.setLayoutParams(lp);
                containerScroll.setVisibility(View.VISIBLE);
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void listWidgets(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("widgets", loadSavedJs(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void pickWidget(PluginCall call) {
        if (widgetHost == null || widgetManager == null) {
            call.resolve();
            return;
        }
        pendingWidgetId = widgetHost.allocateAppWidgetId();
        Intent pickIntent = new Intent(AppWidgetManager.ACTION_APPWIDGET_PICK);
        pickIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, pendingWidgetId);
        startActivityForResult(call, pickIntent, "onWidgetPicked");
    }

    @ActivityCallback
    private void onWidgetPicked(PluginCall call, ActivityResult result) {
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            if (pendingWidgetId != -1 && widgetHost != null) widgetHost.deleteAppWidgetId(pendingWidgetId);
            pendingWidgetId = -1;
            call.resolve();
            return;
        }
        int id = result.getData().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, pendingWidgetId);
        AppWidgetProviderInfo info = widgetManager.getAppWidgetInfo(id);
        if (info == null) {
            call.resolve();
            return;
        }
        if (info.configure != null) {
            Intent cfg = new Intent(AppWidgetManager.ACTION_APPWIDGET_CONFIGURE);
            cfg.setComponent(info.configure);
            cfg.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
            startActivityForResult(call, cfg, "onWidgetConfigured");
        } else {
            saveWidget(getContext(), id, info.loadLabel(getContext().getPackageManager()), 160);
            getActivity().runOnUiThread(() -> rebuildViews(getActivity()));
            pendingWidgetId = -1;
            call.resolve();
        }
    }

    @ActivityCallback
    private void onWidgetConfigured(PluginCall call, ActivityResult result) {
        int id = result.getData() != null
                ? result.getData().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, pendingWidgetId)
                : pendingWidgetId;
        if (result.getResultCode() == Activity.RESULT_OK && id != -1) {
            AppWidgetProviderInfo info = widgetManager.getAppWidgetInfo(id);
            String lbl = info != null ? info.loadLabel(getContext().getPackageManager()) : "Widget";
            saveWidget(getContext(), id, lbl, 160);
            getActivity().runOnUiThread(() -> rebuildViews(getActivity()));
        } else if (id != -1 && widgetHost != null) {
            widgetHost.deleteAppWidgetId(id);
        }
        pendingWidgetId = -1;
        call.resolve();
    }

    @PluginMethod
    public void resizeWidget(PluginCall call) {
        int id = call.getInt("id", -1);
        int heightDp = Math.max(80, Math.min(500, call.getInt("heightDp", 160)));
        updateHeight(getContext(), id, heightDp);
        Activity act = getActivity();
        if (act != null) act.runOnUiThread(() -> rebuildViews(act));
        call.resolve();
    }

    @PluginMethod
    public void removeWidget(PluginCall call) {
        int id = call.getInt("id", -1);
        if (id != -1 && widgetHost != null) {
            try {
                widgetHost.deleteAppWidgetId(id);
            } catch (Exception ignored) {}
        }
        deleteWidget(getContext(), id);
        Activity act = getActivity();
        if (act != null) act.runOnUiThread(() -> rebuildViews(act));
        call.resolve();
    }

    private static void rebuildViews(Activity act) {
        if (containerList == null || widgetHost == null || widgetManager == null) return;
        containerList.removeAllViews();
        try {
            JSONArray arr = new JSONArray(act.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_WIDGETS, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                int id = o.getInt("id");
                int hDp = o.optInt("heightDp", 160);
                AppWidgetProviderInfo info = widgetManager.getAppWidgetInfo(id);
                if (info == null) continue;
                AppWidgetHostView hv = widgetHost.createView(act, id, info);
                hv.setAppWidget(id, info);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, dp(act, hDp));
                lp.bottomMargin = dp(act, 12);
                lp.gravity = Gravity.CENTER_HORIZONTAL;
                containerList.addView(hv, lp);
            }
        } catch (Exception ignored) {}
    }

    private static void saveWidget(Context ctx, int id, String label, int heightDp) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_WIDGETS, "[]"));
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("label", label != null ? label : "Widget");
            o.put("heightDp", heightDp);
            arr.put(o);
            sp.edit().putString(KEY_WIDGETS, arr.toString()).apply();
        } catch (Exception ignored) {}
    }

    private static void updateHeight(Context ctx, int id, int heightDp) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_WIDGETS, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                if (o.getInt("id") == id) o.put("heightDp", heightDp);
            }
            sp.edit().putString(KEY_WIDGETS, arr.toString()).apply();
        } catch (Exception ignored) {}
    }

    private static void deleteWidget(Context ctx, int id) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            JSONArray arr = new JSONArray(sp.getString(KEY_WIDGETS, "[]"));
            JSONArray next = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                if (o.getInt("id") != id) next.put(o);
            }
            sp.edit().putString(KEY_WIDGETS, next.toString()).apply();
        } catch (Exception ignored) {}
    }

    private static JSArray loadSavedJs(Context ctx) {
        JSArray out = new JSArray();
        try {
            JSONArray arr = new JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_WIDGETS, "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                JSObject item = new JSObject();
                item.put("id", o.optInt("id"));
                item.put("label", o.optString("label", "Widget"));
                item.put("heightDp", o.optInt("heightDp", 160));
                out.put(item);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static int dp(Context ctx, int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.getResources().getDisplayMetrics());
    }
}
