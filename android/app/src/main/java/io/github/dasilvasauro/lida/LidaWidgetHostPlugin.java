package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Host nativo de Widgets Android (AppWidgetHost) compatível com Samsung One UI (Galaxy S10e):
 * - Usa seletor próprio listando AppWidgetManager.getInstalledProviders() com busca rápida
 * - Faz bindAppWidgetIdIfAllowed + fallback ACTION_APPWIDGET_BIND
 * - Configura via widgetHost.startAppWidgetConfigureActivityForResult(...)
 */
@CapacitorPlugin(name = "LidaWidgetHost")
public class LidaWidgetHostPlugin extends Plugin {

    private static final int HOST_ID = 2048;
    public static final int REQ_BIND_WIDGET = 9201;
    public static final int REQ_CONFIGURE_WIDGET = 9202;
    private static final String PREFS = "lida_widget_host";
    private static final String KEY_WIDGETS = "widgets_json";

    private static AppWidgetHost widgetHost;
    private static AppWidgetManager widgetManager;
    private static ScrollView containerScroll;
    private static LinearLayout containerList;

    private static int pendingWidgetId = -1;
    private static AppWidgetProviderInfo pendingInfo = null;
    private static LidaWidgetHostPlugin activeInstance = null;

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
        containerScroll.setVerticalScrollBarEnabled(false);
        containerScroll.setOverScrollMode(View.OVER_SCROLL_NEVER);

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
        activeInstance = null;
    }

    static AppWidgetHost getHost() {
        return widgetHost;
    }

    static AppWidgetProviderInfo getPendingInfo() {
        return pendingInfo;
    }

    public static void onBindFlowFinished(Activity act, boolean ok, int id, AppWidgetProviderInfo info) {
        if (ok && id != -1 && info != null) {
            finalizeAddWidget(act, id, info);
        } else {
            cleanupPending();
            if (activeInstance != null) {
                JSObject err = new JSObject();
                err.put("error", "Não foi possível vincular o widget.");
                activeInstance.notifyListeners("widgetError", err);
            }
        }
    }

    public static boolean handleActivityResult(Activity act, int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_BIND_WIDGET && requestCode != REQ_CONFIGURE_WIDGET) return false;
        int id = data != null ? data.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, pendingWidgetId) : pendingWidgetId;
        if (requestCode == REQ_BIND_WIDGET) {
            if (resultCode == Activity.RESULT_OK && id != -1 && pendingInfo != null) {
                continueConfigureOrAdd(act, id, pendingInfo);
            } else {
                onBindFlowFinished(act, false, id, pendingInfo);
            }
            return true;
        }
        if (requestCode == REQ_CONFIGURE_WIDGET) {
            if (resultCode == Activity.RESULT_OK && id != -1 && pendingInfo != null) {
                finalizeAddWidget(act, id, pendingInfo);
            } else {
                onBindFlowFinished(act, false, id, pendingInfo);
            }
            return true;
        }
        return false;
    }

    private static void cleanupPending() {
        if (pendingWidgetId != -1 && widgetHost != null) {
            try {
                widgetHost.deleteAppWidgetId(pendingWidgetId);
            } catch (Exception ignored) {}
        }
        pendingWidgetId = -1;
        pendingInfo = null;
    }

    private static void continueConfigureOrAdd(Activity act, int id, AppWidgetProviderInfo info) {
        if (info.configure != null && widgetHost != null) {
            try {
                widgetHost.startAppWidgetConfigureActivityForResult(act, id, 0, REQ_CONFIGURE_WIDGET, null);
                return;
            } catch (Exception ignored) {}
        }
        finalizeAddWidget(act, id, info);
    }

    private static void finalizeAddWidget(Activity act, int id, AppWidgetProviderInfo info) {
        String lbl = "Widget";
        try {
            lbl = info.loadLabel(act.getPackageManager());
        } catch (Exception ignored) {}
        int defaultH = Math.max(120, Math.min(320, Math.round(info.minHeight / act.getResources().getDisplayMetrics().density)));
        saveWidget(act, id, lbl, defaultH);
        pendingWidgetId = -1;
        pendingInfo = null;
        act.runOnUiThread(() -> rebuildViews(act));
        if (activeInstance != null) {
            activeInstance.notifyListeners("widgetsChanged", new JSObject());
        }
    }

    @Override
    public void load() {
        activeInstance = this;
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
        Activity act = getActivity();
        if (act == null || widgetHost == null || widgetManager == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> showNativeWidgetPicker(act));
        call.resolve();
    }

    private void showNativeWidgetPicker(Activity act) {
        PackageManager pm = act.getPackageManager();
        List<AppWidgetProviderInfo> providers = widgetManager.getInstalledProviders();
        if (providers == null || providers.isEmpty()) return;
        List<AppWidgetProviderInfo> sorted = new ArrayList<>(providers);
        Collections.sort(sorted, Comparator.comparing(p -> {
            try {
                return p.loadLabel(pm).toLowerCase();
            } catch (Exception e) {
                return "";
            }
        }));

        LinearLayout root = new LinearLayout(act);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(act, 16);
        root.setPadding(pad, pad, pad, pad);

        EditText search = new EditText(act);
        search.setHint("Buscar widget…");
        root.addView(search);

        ScrollView sc = new ScrollView(act);
        LinearLayout listEl = new LinearLayout(act);
        listEl.setOrientation(LinearLayout.VERTICAL);
        sc.addView(listEl);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(act, 420));
        slp.topMargin = dp(act, 8);
        root.addView(sc, slp);

        AlertDialog dialog = new AlertDialog.Builder(act)
                .setTitle("Adicionar widget")
                .setView(root)
                .setNegativeButton("Cancelar", null)
                .create();

        Runnable populate = () -> {
            listEl.removeAllViews();
            String q = search.getText().toString().trim().toLowerCase();
            for (AppWidgetProviderInfo info : sorted) {
                String lbl = info.provider.getClassName();
                String appLbl = info.provider.getPackageName();
                try {
                    lbl = info.loadLabel(pm);
                    appLbl = pm.getApplicationLabel(pm.getApplicationInfo(info.provider.getPackageName(), 0)).toString();
                } catch (Exception ignored) {}
                if (!q.isEmpty() && !lbl.toLowerCase().contains(q) && !appLbl.toLowerCase().contains(q)) continue;
                TextView row = new TextView(act);
                row.setText(lbl + "\n" + appLbl);
                row.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                int rpad = dp(act, 12);
                row.setPadding(rpad, rpad, rpad, rpad);
                row.setOnClickListener(v -> {
                    dialog.dismiss();
                    startBindWidget(act, info);
                });
                listEl.addView(row);
            }
        };

        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { populate.run(); }
            @Override public void afterTextChanged(Editable s) {}
        });
        populate.run();
        dialog.show();
    }

    private static void startBindWidget(Activity act, AppWidgetProviderInfo info) {
        cleanupPending();
        int id = widgetHost.allocateAppWidgetId();
        pendingWidgetId = id;
        pendingInfo = info;
        boolean bound = false;
        try {
            if (Build.VERSION.SDK_INT >= 21) {
                bound = widgetManager.bindAppWidgetIdIfAllowed(id, info.getProfile(), info.provider, null);
            } else {
                bound = widgetManager.bindAppWidgetIdIfAllowed(id, info.provider);
            }
        } catch (Exception ignored) {}
        if (bound && info.configure == null) {
            finalizeAddWidget(act, id, info);
            return;
        }
        // Sempre usa WidgetBindActivity (launchMode="standard") para evitar falha singleTask no One UI!
        Intent trampoline = new Intent(act, WidgetBindActivity.class);
        trampoline.putExtra(WidgetBindActivity.EXTRA_WIDGET_ID, id);
        trampoline.putExtra(WidgetBindActivity.EXTRA_PROVIDER, info.provider);
        trampoline.putExtra(WidgetBindActivity.EXTRA_NEEDS_BIND, !bound);
        if (Build.VERSION.SDK_INT >= 21) {
            trampoline.putExtra(WidgetBindActivity.EXTRA_PROFILE, info.getProfile());
        }
        try {
            act.startActivity(trampoline);
        } catch (Exception e) {
            onBindFlowFinished(act, false, id, info);
        }
    }

    @PluginMethod
    public void resizeWidget(PluginCall call) {
        int id = call.getInt("id", -1);
        int heightDp = Math.max(80, Math.min(520, call.getInt("heightDp", 160)));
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
        float density = act.getResources().getDisplayMetrics().density;
        int widthDp = Math.max(240, Math.round(act.getResources().getDisplayMetrics().widthPixels / density) - 28);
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
                Bundle opts = new Bundle();
                if (Build.VERSION.SDK_INT >= 16) {
                    hv.updateAppWidgetSize(opts, widthDp, hDp, widthDp, hDp);
                }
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
