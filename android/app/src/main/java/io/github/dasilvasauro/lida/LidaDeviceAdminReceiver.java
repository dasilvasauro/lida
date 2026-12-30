package io.github.dasilvasauro.lida;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Device Admin do Lida Launcher para dificultar desinstalação acidental (hardening).
 */
public class LidaDeviceAdminReceiver extends DeviceAdminReceiver {
    @Override
    public CharSequence onDisableRequested(Context context, Intent intent) {
        return "Desativar esta proteção permite desinstalar o Lida Launcher e remover seus limites de uso.";
    }
}
