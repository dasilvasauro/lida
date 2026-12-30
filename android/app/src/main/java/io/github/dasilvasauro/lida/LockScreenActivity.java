package io.github.dasilvasauro.lida;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Tela de bloqueio opcional do Lida Launcher:
 * - Modo "overlay": sobrepõe a tela de bloqueio do sistema e oferece desbloqueio por digital real (BiometricPrompt).
 * - Modo "standalone": tela própria sem bloqueio do sistema (botão desbloquear ou PIN SHA-256).
 */
public class LockScreenActivity extends AppCompatActivity {

    private BroadcastReceiver unlockReceiver;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }

        String mode = LidaLockScreenPlugin.getSavedMode(this);
        SharedPreferences sp = getSharedPreferences(LidaLockScreenPlugin.PREFS, Context.MODE_PRIVATE);
        int done = sp.getInt(LidaLockScreenPlugin.KEY_SUMMARY_DONE, 0);
        int total = sp.getInt(LidaLockScreenPlugin.KEY_SUMMARY_TOTAL, 0);
        String nextTask = sp.getString(LidaLockScreenPlugin.KEY_SUMMARY_NEXT, "");
        String weather = sp.getString(LidaLockScreenPlugin.KEY_SUMMARY_WEATHER, "");

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(Color.BLACK);
        int pad = dp(28);
        root.setPadding(pad, dp(96), pad, dp(48));

        TextView clock = new TextView(this);
        clock.setText(new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date()));
        clock.setTextColor(Color.WHITE);
        clock.setTextSize(TypedValue.COMPLEX_UNIT_SP, 64);
        root.addView(clock);

        TextView date = new TextView(this);
        date.setText(new SimpleDateFormat("EEEE, d 'de' MMMM", new Locale("pt", "BR")).format(new Date()));
        date.setTextColor(Color.parseColor("#9499A6"));
        date.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        root.addView(date);

        if (!weather.isEmpty() || total > 0) {
            TextView summary = new TextView(this);
            String text = (weather.isEmpty() ? "" : weather + "  ·  ")
                    + (total > 0 ? done + "/" + total + " tarefas hoje" : "Dia livre");
            summary.setText(text);
            summary.setTextColor(Color.parseColor("#D5D8E0"));
            summary.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            summary.setPadding(0, dp(24), 0, dp(8));
            root.addView(summary);
        }

        if (!nextTask.isEmpty()) {
            TextView next = new TextView(this);
            next.setText("Próxima: " + nextTask);
            next.setTextColor(Color.parseColor("#7C8CFF"));
            next.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            next.setPadding(0, dp(4), 0, dp(32));
            root.addView(next);
        }

        if ("overlay".equals(mode)) {
            Button bioBtn = new Button(this);
            bioBtn.setText("Desbloquear com digital");
            bioBtn.setOnClickListener(v -> promptBiometric());
            root.addView(bioBtn);
            unlockReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (Intent.ACTION_USER_PRESENT.equals(intent.getAction())) finish();
                }
            };
            IntentFilter uf = new IntentFilter(Intent.ACTION_USER_PRESENT);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(unlockReceiver, uf, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(unlockReceiver, uf);
            }
        } else {
            String pinHash = LidaLockScreenPlugin.getPinHash(this);
            if (!pinHash.isEmpty()) {
                EditText pinInput = new EditText(this);
                pinInput.setHint("PIN");
                pinInput.setTextColor(Color.WHITE);
                pinInput.setHintTextColor(Color.parseColor("#666B78"));
                pinInput.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
                pinInput.setGravity(Gravity.CENTER);
                root.addView(pinInput);

                Button unlockBtn = new Button(this);
                unlockBtn.setText("Entrar");
                unlockBtn.setOnClickListener(v -> {
                    String entered = pinInput.getText().toString().trim();
                    if (LidaLockScreenPlugin.sha256(entered).equals(pinHash)) finish();
                    else pinInput.setError("PIN incorreto");
                });
                root.addView(unlockBtn);
            } else {
                Button unlockBtn = new Button(this);
                unlockBtn.setText("Desbloquear");
                unlockBtn.setOnClickListener(v -> finish());
                root.addView(unlockBtn);
            }
        }

        setContentView(root);
    }

    private void promptBiometric() {
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle("Desbloquear Lida Launcher")
                .setNegativeButtonText("Cancelar")
                .build();
        BiometricPrompt bp = new BiometricPrompt(this, ContextCompat.getMainExecutor(this),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                        KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
                        if (km != null && Build.VERSION.SDK_INT >= 26) {
                            km.requestDismissKeyguard(LockScreenActivity.this, null);
                        }
                        finish();
                    }
                });
        bp.authenticate(info);
    }

    @Override
    protected void onDestroy() {
        if (unlockReceiver != null) {
            try {
                unregisterReceiver(unlockReceiver);
            } catch (Exception ignored) {}
            unlockReceiver = null;
        }
        super.onDestroy();
    }

    private int dp(int v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }
}
