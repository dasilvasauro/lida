package io.github.dasilvasauro.lida;

import android.app.Activity;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Tela cheia exibida quando um alarme independente dispara (sobre a tela bloqueada).
 */
public class AlarmActivity extends Activity {

    private MediaPlayer player;
    private Vibrator vibrator;
    private String alarmId;
    private String label;
    private int snoozeMin;
    private boolean vibrate;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        alarmId = getIntent().getStringExtra("id");
        label = getIntent().getStringExtra("label");
        snoozeMin = getIntent().getIntExtra("snoozeMin", 5);
        vibrate = getIntent().getBooleanExtra("vibrate", true);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.BLACK);
        int pad = dp(28);
        root.setPadding(pad, pad, pad, pad);

        TextView timeView = new TextView(this);
        timeView.setText(new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date()));
        timeView.setTextColor(Color.WHITE);
        timeView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 68);
        root.addView(timeView);

        TextView lblView = new TextView(this);
        lblView.setText(label != null ? label : "Alarme");
        lblView.setTextColor(Color.parseColor("#B0B5C0"));
        lblView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        lblView.setPadding(0, dp(8), 0, dp(48));
        root.addView(lblView);

        Button snoozeBtn = new Button(this);
        snoozeBtn.setText("Soneca (" + snoozeMin + " min)");
        snoozeBtn.setOnClickListener(v -> {
            LidaAlarmPlugin.scheduleSnooze(this, alarmId != null ? alarmId : "alm", label != null ? label : "Alarme", snoozeMin, vibrate);
            stopAlarm();
            finish();
        });
        root.addView(snoozeBtn);

        Button stopBtn = new Button(this);
        stopBtn.setText("Desligar");
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(16);
        stopBtn.setLayoutParams(lp);
        stopBtn.setOnClickListener(v -> {
            stopAlarm();
            finish();
        });
        root.addView(stopBtn);

        setContentView(root);
        startAlarmSound();
    }

    private void startAlarmSound() {
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.sino_bicicleta);
            player = new MediaPlayer();
            player.setDataSource(this, uri);
            if (Build.VERSION.SDK_INT >= 21) {
                player.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build());
            }
            player.setLooping(true);
            player.prepare();
            player.start();
        } catch (Exception ignored) {}

        if (vibrate) {
            try {
                vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
                long[] pattern = new long[] { 0, 500, 500 };
                if (vibrator != null) {
                    if (Build.VERSION.SDK_INT >= 26) {
                        vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                    } else {
                        vibrator.vibrate(pattern, 0);
                    }
                }
            } catch (Exception ignored) {}
        }
    }

    private void stopAlarm() {
        try {
            if (player != null) {
                player.stop();
                player.release();
                player = null;
            }
        } catch (Exception ignored) {}
        try {
            if (vibrator != null) vibrator.cancel();
        } catch (Exception ignored) {}
    }

    @Override
    protected void onDestroy() {
        stopAlarm();
        super.onDestroy();
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }
}
