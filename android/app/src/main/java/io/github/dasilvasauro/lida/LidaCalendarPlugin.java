package io.github.dasilvasauro.lida;

import android.Manifest;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Leitura do Calendário nativo do Android (Google, Samsung, Outlook sincronizados).
 */
@CapacitorPlugin(
    name = "LidaCalendar",
    permissions = {
        @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR })
    }
)
public class LidaCalendarPlugin extends Plugin {

    @PluginMethod
    public void hasPermission(PluginCall call) {
        boolean granted = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED;
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState("calendar") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
        } else {
            requestPermissionForAlias("calendar", call, "calendarPermCallback");
        }
    }

    @PermissionCallback
    private void calendarPermCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("calendar") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void getEvents(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) {
            JSObject ret = new JSObject();
            ret.put("events", new JSArray());
            call.resolve(ret);
            return;
        }
        int days = Math.max(1, Math.min(30, call.getInt("days", 14)));
        long startMs = System.currentTimeMillis() - 86400000L;
        long endMs = System.currentTimeMillis() + days * 86400000L;

        Uri.Builder builder = CalendarContract.Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(builder, startMs);
        ContentUris.appendId(builder, endMs);

        String[] proj = new String[] {
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY
        };

        SimpleDateFormat dateFmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        SimpleDateFormat timeFmt = new SimpleDateFormat("HH:mm", Locale.US);
        JSArray arr = new JSArray();
        Cursor c = null;
        try {
            c = getContext().getContentResolver().query(
                    builder.build(), proj, null, null, CalendarContract.Instances.BEGIN + " ASC");
            if (c != null) {
                int count = 0;
                while (c.moveToNext() && count < 80) {
                    String title = c.getString(0);
                    long begin = c.getLong(1);
                    long end = c.getLong(2);
                    boolean allDay = c.getInt(3) == 1;
                    JSObject ev = new JSObject();
                    ev.put("title", title != null ? title : "(Sem título)");
                    ev.put("date", dateFmt.format(new Date(begin)));
                    ev.put("startTime", allDay ? "" : timeFmt.format(new Date(begin)));
                    ev.put("endTime", allDay ? "" : timeFmt.format(new Date(end)));
                    ev.put("allDay", allDay);
                    arr.put(ev);
                    count++;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        JSObject ret = new JSObject();
        ret.put("events", arr);
        call.resolve(ret);
    }
}
