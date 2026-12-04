package com.luces.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Puente Bluetooth nativo para el APK. Expone una API mínima a JavaScript
 * (window.LucesNative) y avisa por window.LucesNativeEvents.
 */
public class BleBridge {
  private static final int REQ_BLE = 42;
  private static final long SCAN_MS = 9000;

  private final Activity activity;
  private final WebView web;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final Map<String, String> found = new LinkedHashMap<>();

  private BluetoothAdapter adapter;
  private BluetoothLeScanner scanner;
  private BluetoothGatt gatt;
  private BluetoothGattCharacteristic characteristic;
  private boolean scanning = false;
  private boolean writeBusy = false;
  private String queuedHex = null;
  private String pendingAction = null;

  BleBridge(Activity activity, WebView web) {
    this.activity = activity;
    this.web = web;
    try {
      BluetoothManager manager = (BluetoothManager) activity.getSystemService(Context.BLUETOOTH_SERVICE);
      this.adapter = manager != null ? manager.getAdapter() : BluetoothAdapter.getDefaultAdapter();
    } catch (Exception ignored) {
      this.adapter = null;
    }
  }

  /* ---------------- API para JavaScript ---------------- */

  @JavascriptInterface
  public boolean available() {
    return adapter != null;
  }

  @JavascriptInterface
  public String status() {
    if (adapter == null) return "no-adapter";
    return adapter.isEnabled() ? "on" : "off";
  }

  @JavascriptInterface
  public void pickDevice() {
    activity.runOnUiThread(() -> {
      if (!ensurePermissions()) {
        pendingAction = "pick";
        return;
      }
      startScan();
    });
  }

  @JavascriptInterface
  public void write(String hex) {
    activity.runOnUiThread(() -> send(hex));
  }

  @JavascriptInterface
  public void disconnect() {
    activity.runOnUiThread(() -> {
      closeGatt();
      emit("onDisconnected", "");
    });
  }

  void destroy() {
    try {
      if (scanner != null && scanning) scanner.stopScan(scanCallback);
    } catch (Exception ignored) {
    }
    closeGatt();
  }

  /* ---------------- Permisos ---------------- */

  private boolean ensurePermissions() {
    List<String> need = new ArrayList<>();
    if (Build.VERSION.SDK_INT >= 31) {
      addIfMissing(need, Manifest.permission.BLUETOOTH_SCAN);
      addIfMissing(need, Manifest.permission.BLUETOOTH_CONNECT);
    } else {
      addIfMissing(need, Manifest.permission.ACCESS_FINE_LOCATION);
    }
    if (need.isEmpty()) return true;
    ActivityCompat.requestPermissions(activity, need.toArray(new String[0]), REQ_BLE);
    return false;
  }

  private void addIfMissing(List<String> list, String permission) {
    if (ContextCompat.checkSelfPermission(activity, permission) != PackageManager.PERMISSION_GRANTED) {
      list.add(permission);
    }
  }

  void onRequestPermissionsResult(int requestCode, int[] grantResults) {
    if (requestCode != REQ_BLE) return;
    boolean granted = grantResults.length > 0;
    for (int result : grantResults) {
      if (result != PackageManager.PERMISSION_GRANTED) granted = false;
    }
    if (!granted) {
      pendingAction = null;
      emit("onError", "Sin permiso de Bluetooth. Actívalo en Ajustes del teléfono > Apps > Luces > Permisos.");
      return;
    }
    if ("pick".equals(pendingAction)) {
      pendingAction = null;
      startScan();
    }
  }

  /* ---------------- Escaneo ---------------- */

  private void startScan() {
    if (adapter == null) {
      emit("onError", "Este teléfono no tiene Bluetooth.");
      return;
    }
    if (!adapter.isEnabled()) {
      emit("onError", "El Bluetooth está apagado. Actívalo e inténtalo de nuevo.");
      return;
    }
    if (scanning) return;

    found.clear();
    scanner = adapter.getBluetoothLeScanner();
    if (scanner == null) {
      emit("onError", "No se pudo iniciar el escáner Bluetooth.");
      return;
    }

    scanning = true;
    emit("onScan", "scanning");
    try {
      scanner.startScan(scanCallback);
    } catch (SecurityException err) {
      scanning = false;
      emit("onError", "Falta el permiso de Bluetooth para buscar dispositivos.");
      return;
    }
    handler.postDelayed(this::finishScan, SCAN_MS);
  }

  private final ScanCallback scanCallback = new ScanCallback() {
    @Override
    public void onScanResult(int callbackType, ScanResult result) {
      BluetoothDevice device = result.getDevice();
      if (device == null) return;

      String name = null;
      try {
        name = device.getName();
      } catch (SecurityException ignored) {
      }
      if (name == null || name.trim().isEmpty()) {
        try {
          if (result.getScanRecord() != null) name = result.getScanRecord().getDeviceName();
        } catch (Exception ignored) {
        }
      }
      if (name == null || name.trim().isEmpty()) return;

      found.put(device.getAddress(), name.trim());
    }

    @Override
    public void onScanFailed(int errorCode) {
      scanning = false;
      emit("onError", "El escáner Bluetooth falló (código " + errorCode + "). Reinicia el Bluetooth e inténtalo otra vez.");
    }
  };

  private void finishScan() {
    if (!scanning) return;
    scanning = false;
    try {
      if (scanner != null) scanner.stopScan(scanCallback);
    } catch (Exception ignored) {
    }
    emit("onScan", "done");

    List<Map.Entry<String, String>> list = new ArrayList<>(found.entrySet());
    if (list.isEmpty()) {
      emit("onError", "No se encontró ninguna tira. Acércala, desenchúfala 5 segundos y revisa que la app del fabricante esté cerrada.");
      return;
    }
    if (list.size() == 1) {
      connect(list.get(0).getKey());
      return;
    }
    showChooser(list);
  }

  private void showChooser(List<Map.Entry<String, String>> list) {
    String[] labels = new String[list.size()];
    for (int i = 0; i < list.size(); i++) {
      labels[i] = list.get(i).getValue() + "\n" + list.get(i).getKey();
    }
    AlertDialog dialog = new AlertDialog.Builder(activity)
        .setTitle("Elige tu tira LED")
        .setItems(labels, (d, which) -> connect(list.get(which).getKey()))
        .setNegativeButton("Cancelar", (d, which) -> emit("onError", "Búsqueda cancelada."))
        .create();
    dialog.setOnCancelListener(d -> emit("onError", "Búsqueda cancelada."));
    dialog.show();
  }

  /* ---------------- Conexión GATT ---------------- */

  private void connect(String address) {
    try {
      BluetoothDevice device = adapter.getRemoteDevice(address);
      emit("onScan", "connecting");
      gatt = device.connectGatt(activity, false, gattCallback, BluetoothDevice.TRANSPORT_LE);
    } catch (Exception err) {
      emit("onError", "No se pudo conectar: " + err.getMessage());
    }
  }

  private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
    @Override
    public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
      if (newState == BluetoothProfile.STATE_CONNECTED) {
        try {
          g.discoverServices();
        } catch (SecurityException err) {
          emit("onError", "Falta el permiso de Bluetooth para conectarse.");
        }
      } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
        characteristic = null;
        writeBusy = false;
        queuedHex = null;
        if (gatt == g) gatt = null;
        try {
          g.close();
        } catch (Exception ignored) {
        }
        emit("onDisconnected", "");
      }
    }

    @Override
    public void onServicesDiscovered(BluetoothGatt g, int status) {
      if (status != BluetoothGatt.GATT_SUCCESS) {
        emit("onError", "No se pudieron leer los servicios Bluetooth de la tira.");
        try {
          g.disconnect();
        } catch (Exception ignored) {
        }
        return;
      }

      BluetoothGattCharacteristic c = findCharacteristic(g);
      if (c == null) {
        emit("onError", "La tira conectó pero no tiene una característica LED compatible. Prueba con la app del fabricante para confirmar el modelo.");
        try {
          g.disconnect();
        } catch (Exception ignored) {
        }
        return;
      }

      characteristic = c;
      String name = "Tira LED";
      try {
        String deviceName = g.getDevice().getName();
        if (deviceName != null && !deviceName.isEmpty()) name = deviceName;
      } catch (SecurityException ignored) {
      }
      emit("onConnected", name, c.getUuid().toString());
    }

    @Override
    public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
      writeBusy = false;
      if (queuedHex != null) {
        String next = queuedHex;
        queuedHex = null;
        send(next);
      }
    }
  };

  private BluetoothGattCharacteristic findCharacteristic(BluetoothGatt g) {
    UUID[] services = {
        uuid16(0xFFF0), uuid16(0xFFE0), uuid16(0xFFE5), uuid16(0xFF00)
    };
    UUID[] preferred = { uuid16(0xFFF3), uuid16(0xFFE1) };

    for (UUID preferredId : preferred) {
      for (UUID serviceId : services) {
        BluetoothGattService service = g.getService(serviceId);
        if (service == null) continue;
        BluetoothGattCharacteristic c = service.getCharacteristic(preferredId);
        if (c != null && writable(c)) return c;
      }
    }

    for (UUID serviceId : services) {
      BluetoothGattService service = g.getService(serviceId);
      if (service == null) continue;
      for (BluetoothGattCharacteristic c : service.getCharacteristics()) {
        if (writable(c)) return c;
      }
    }

    for (BluetoothGattService service : g.getServices()) {
      for (BluetoothGattCharacteristic c : service.getCharacteristics()) {
        if (writable(c)) return c;
      }
    }
    return null;
  }

  private boolean writable(BluetoothGattCharacteristic c) {
    int properties = c.getProperties();
    return (properties & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
        || (properties & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
  }

  private void send(String hex) {
    if (gatt == null || characteristic == null || hex == null) return;

    byte[] data = hexToBytes(hex);
    if (data == null || data.length == 0) return;

    boolean noResponse = (characteristic.getProperties()
        & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;

    if (!noResponse && writeBusy) {
      queuedHex = hex;
      return;
    }

    try {
      if (noResponse) {
        characteristic.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE);
      } else {
        characteristic.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
      }
      characteristic.setValue(data);
      boolean ok = gatt.writeCharacteristic(characteristic);
      if (!noResponse) writeBusy = ok;
      if (!ok) queuedHex = hex;
    } catch (SecurityException ignored) {
    }
  }

  private void closeGatt() {
    writeBusy = false;
    queuedHex = null;
    characteristic = null;
    BluetoothGatt current = gatt;
    gatt = null;
    if (current == null) return;
    try {
      current.disconnect();
    } catch (Exception ignored) {
    }
    try {
      current.close();
    } catch (Exception ignored) {
    }
  }

  /* ---------------- Utilidades ---------------- */

  private static UUID uuid16(int number) {
    return UUID.fromString(String.format(Locale.US, "0000%04x-0000-1000-8000-00805f9b34fb", number));
  }

  private static byte[] hexToBytes(String hex) {
    String clean = hex.replaceAll("[^0-9a-fA-F]", "");
    if (clean.length() % 2 != 0) return null;
    byte[] out = new byte[clean.length() / 2];
    for (int i = 0; i < out.length; i++) {
      out[i] = (byte) Integer.parseInt(clean.substring(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  private void emit(String event, String arg) {
    emit(event, arg, null);
  }

  private void emit(String event, String first, String second) {
    StringBuilder js = new StringBuilder();
    js.append("window.LucesNativeEvents && window.LucesNativeEvents.")
        .append(event)
        .append(" && window.LucesNativeEvents.")
        .append(event)
        .append("(")
        .append(JSONObject.quote(first == null ? "" : first));
    if (second != null) js.append(", ").append(JSONObject.quote(second));
    js.append(");");

    String code = js.toString();
    web.post(() -> {
      try {
        web.evaluateJavascript(code, null);
      } catch (Exception ignored) {
      }
    });
  }
}
