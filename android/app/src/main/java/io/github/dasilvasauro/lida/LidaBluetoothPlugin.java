package io.github.dasilvasauro.lida;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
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
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Ponte Bluetooth RFCOMM para sincronização direta do Lida Essential (Android <-> Windows/Linux)
 * sem depender de nuvem, Wi-Fi ou OAuth.
 */
@CapacitorPlugin(
    name = "LidaBluetooth",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT })
    }
)
public class LidaBluetoothPlugin extends Plugin {

    private static final String DEFAULT_UUID = "7a6b3e10-9c4f-4d8a-b2e1-6c5f8a9d0e11";
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private BluetoothAdapter adapter() {
        BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return bm != null ? bm.getAdapter() : BluetoothAdapter.getDefaultAdapter();
    }

    private boolean hasBtPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.BLUETOOTH_CONNECT)
            == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        BluetoothAdapter a = adapter();
        JSObject out = new JSObject();
        out.put("supported", a != null);
        out.put("enabled", a != null && a.isEnabled());
        out.put("granted", hasBtPermission());
        call.resolve(out);
    }

    @PluginMethod
    public void requestBtPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || hasBtPermission()) {
            JSObject out = new JSObject();
            out.put("granted", true);
            call.resolve(out);
            return;
        }
        requestPermissionForAlias("bluetooth", call, "btPermCallback");
    }

    @PermissionCallback
    private void btPermCallback(PluginCall call) {
        JSObject out = new JSObject();
        out.put("granted", getPermissionState("bluetooth") == PermissionState.GRANTED);
        call.resolve(out);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void listPaired(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) {
            call.reject("Este aparelho não tem Bluetooth.");
            return;
        }
        if (!hasBtPermission()) {
            call.reject("Permissão de Bluetooth necessária.");
            return;
        }
        JSArray arr = new JSArray();
        Set<BluetoothDevice> bonded = a.getBondedDevices();
        if (bonded != null) {
            for (BluetoothDevice d : bonded) {
                JSObject item = new JSObject();
                item.put("name", d.getName() != null ? d.getName() : d.getAddress());
                item.put("address", d.getAddress());
                arr.put(item);
            }
        }
        JSObject out = new JSObject();
        out.put("devices", arr);
        call.resolve(out);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void exchange(PluginCall call) {
        String address = call.getString("address", "");
        String uuidStr = call.getString("uuid", DEFAULT_UUID);
        int channel = call.getInt("channel", 4);
        String payload = call.getString("payload", "");

        if (address == null || address.isEmpty()) {
            call.reject("Endereço Bluetooth ausente.");
            return;
        }
        BluetoothAdapter a = adapter();
        if (a == null || !a.isEnabled()) {
            call.reject("Bluetooth desligado.");
            return;
        }
        if (!hasBtPermission()) {
            call.reject("Permissão de Bluetooth negada.");
            return;
        }

        io.execute(() -> {
            BluetoothSocket sock = null;
            try {
                BluetoothDevice dev = a.getRemoteDevice(address);
                sock = connectRfcomm(dev, uuidStr, channel);
                OutputStream os = sock.getOutputStream();
                os.write((payload + "\n").getBytes(StandardCharsets.UTF_8));
                os.flush();
                BufferedReader br = new BufferedReader(
                    new InputStreamReader(sock.getInputStream(), StandardCharsets.UTF_8)
                );
                String line = br.readLine();
                if (line == null || line.isEmpty()) {
                    call.reject("Sem resposta do computador via Bluetooth.");
                    return;
                }
                JSObject out = new JSObject();
                out.put("response", line);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("Bluetooth: " + (e.getMessage() != null ? e.getMessage() : e.toString()));
            } finally {
                if (sock != null) {
                    try {
                        sock.close();
                    } catch (IOException ignored) {
                    }
                }
            }
        });
    }

    @SuppressLint("MissingPermission")
    private BluetoothSocket connectRfcomm(BluetoothDevice dev, String uuidStr, int channel) throws IOException {
        IOException firstErr = null;
        // Primeiro tenta canal RFCOMM direto (compatível com socket.AF_BLUETOOTH do Windows/Python).
        if (channel > 0) {
            try {
                Method m = dev.getClass().getMethod("createRfcommSocket", int.class);
                BluetoothSocket s = (BluetoothSocket) m.invoke(dev, channel);
                if (s != null) {
                    s.connect();
                    return s;
                }
            } catch (Exception e) {
                firstErr = e instanceof IOException ? (IOException) e : new IOException(e.getMessage(), e);
            }
        }
        // Fallback: conexão por UUID SDP padrão.
        try {
            BluetoothSocket s = dev.createRfcommSocketToServiceRecord(UUID.fromString(uuidStr));
            s.connect();
            return s;
        } catch (IOException e) {
            throw firstErr != null ? firstErr : e;
        }
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
        super.handleOnDestroy();
    }
}
