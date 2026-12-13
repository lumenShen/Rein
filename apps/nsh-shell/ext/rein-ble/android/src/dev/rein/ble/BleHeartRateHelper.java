package dev.rein.ble;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Build;
import android.os.ParcelUuid;
import android.util.Log;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Android 原生蓝牙心率（GATT 0x180D / 0x2A37）助手。
 *
 * 与 RunLocationService 同一路径：零第三方 Java 依赖，直接用 android.jar 编译成
 * rein-ble.jar；收到的 0x2A37 原始字节通过 nativeOnMeasurement 回调进 Rust，
 * 复用 rein-ble 既有的解析、统计、区间与本地落盘逻辑。
 */
public final class BleHeartRateHelper {
    private static final String TAG = "rein-ble";

    private static final UUID HEART_RATE_SERVICE_UUID =
            UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb");
    private static final UUID HEART_RATE_MEASUREMENT_UUID =
            UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb");
    private static final UUID BODY_SENSOR_LOCATION_UUID =
            UUID.fromString("00002a38-0000-1000-8000-00805f9b34fb");
    private static final UUID BATTERY_SERVICE_UUID =
            UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb");
    private static final UUID BATTERY_LEVEL_UUID =
            UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD_UUID =
            UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    private static final Object LOCK = new Object();
    private static BluetoothGatt activeGatt = null;
    private static String connectedId = null;
    private static String connectedName = null;
    private static int sensorLocation = -1;
    private static int batteryLevel = -1;

    private static native void nativeOnMeasurement(long atMs, byte[] payload);

    private BleHeartRateHelper() {}

    private static BluetoothAdapter getAdapter(Context context) {
        if (context == null) return null;
        BluetoothManager manager =
                (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        return manager != null ? manager.getAdapter() : null;
    }

    /** 扫描广播了心率服务（0x180D）的 BLE 设备，按信号强度降序返回 JSON 数组。 */
    @SuppressWarnings("MissingPermission")
    public static String scan(Context context, int timeoutMs) {
        BluetoothAdapter adapter = getAdapter(context);
        if (adapter == null) {
            return errorJson("设备不支持蓝牙");
        }
        if (!adapter.isEnabled()) {
            return errorJson("蓝牙未开启，请先打开蓝牙");
        }
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            return errorJson("BLE 扫描器不可用");
        }

        final Map<String, ScanEntry> found = new LinkedHashMap<>();
        final String[] scanFailure = new String[] { null };
        final CountDownLatch failLatch = new CountDownLatch(1);

        ScanCallback callback = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                if (result == null || result.getDevice() == null) return;
                BluetoothDevice device = result.getDevice();
                String id = device.getAddress();
                if (id == null || id.isEmpty()) return;
                String name = null;
                try {
                    name = device.getName();
                } catch (SecurityException ignored) {
                }
                if ((name == null || name.isEmpty()) && result.getScanRecord() != null) {
                    name = result.getScanRecord().getDeviceName();
                }
                synchronized (found) {
                    ScanEntry prev = found.get(id);
                    if (prev == null || result.getRssi() > prev.rssi) {
                        found.put(id, new ScanEntry(id, name, result.getRssi()));
                    }
                }
            }

            @Override
            public void onScanFailed(int errorCode) {
                scanFailure[0] = "蓝牙扫描失败（错误码 " + errorCode + "）";
                failLatch.countDown();
            }
        };

        try {
            ScanFilter filter = new ScanFilter.Builder()
                    .setServiceUuid(new ParcelUuid(HEART_RATE_SERVICE_UUID))
                    .build();
            ScanSettings settings = new ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                    .build();
            scanner.startScan(Collections.singletonList(filter), settings, callback);
        } catch (SecurityException error) {
            return errorJson("缺少蓝牙扫描权限");
        } catch (Exception error) {
            return errorJson("开始扫描失败：" + error.getMessage());
        }

        int waitMs = Math.max(500, Math.min(timeoutMs, 15_000));
        try {
            failLatch.await(waitMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            try {
                scanner.stopScan(callback);
            } catch (Exception ignored) {
            }
        }

        if (scanFailure[0] != null) {
            return errorJson(scanFailure[0]);
        }

        List<ScanEntry> entries;
        synchronized (found) {
            entries = new ArrayList<>(found.values());
        }
        Collections.sort(entries, new Comparator<ScanEntry>() {
            @Override
            public int compare(ScanEntry a, ScanEntry b) {
                return Integer.compare(b.rssi, a.rssi);
            }
        });

        StringBuilder out = new StringBuilder("[");
        for (int i = 0; i < entries.size(); i += 1) {
            if (i > 0) out.append(',');
            ScanEntry entry = entries.get(i);
            out.append(deviceJson(entry.id, entry.name, -1, entry.rssi));
        }
        out.append(']');
        return out.toString();
    }

    /** 连接指定 MAC 地址的心率带并订阅 0x2A37 通知，返回设备 JSON 或错误 JSON。 */
    @SuppressWarnings({"MissingPermission", "deprecation"})
    public static String connect(Context context, final String deviceId) {
        disconnect();
        BluetoothAdapter adapter = getAdapter(context);
        if (adapter == null) {
            return errorJson("设备不支持蓝牙");
        }
        if (!adapter.isEnabled()) {
            return errorJson("蓝牙未开启，请先打开蓝牙");
        }

        final BluetoothDevice device;
        try {
            device = adapter.getRemoteDevice(deviceId);
        } catch (IllegalArgumentException error) {
            return errorJson("无效的设备地址：" + deviceId);
        }

        final CountDownLatch readyLatch = new CountDownLatch(1);
        final String[] connectError = new String[] { null };
        final String[] resolvedName = new String[] { null };
        try {
            resolvedName[0] = device.getName();
        } catch (SecurityException ignored) {
        }

        BluetoothGattCallback callback = new BluetoothGattCallback() {
            @Override
            public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    connectError[0] = "蓝牙连接失败（状态 " + status + "）";
                    clearActiveIfSame(gatt);
                    readyLatch.countDown();
                    return;
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    try {
                        if (!gatt.discoverServices()) {
                            connectError[0] = "无法启动服务发现";
                            readyLatch.countDown();
                        }
                    } catch (SecurityException error) {
                        connectError[0] = "缺少蓝牙连接权限";
                        readyLatch.countDown();
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    clearActiveIfSame(gatt);
                    if (readyLatch.getCount() > 0) {
                        connectError[0] = "设备已断开连接";
                        readyLatch.countDown();
                    }
                }
            }

            @Override
            public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    connectError[0] = "发现服务失败（状态 " + status + "）";
                    readyLatch.countDown();
                    return;
                }
                BluetoothGattService hrService = gatt.getService(HEART_RATE_SERVICE_UUID);
                if (hrService == null) {
                    connectError[0] = "设备没有心率服务（0x180D），不是标准心率带";
                    readyLatch.countDown();
                    return;
                }
                BluetoothGattCharacteristic measurement =
                        hrService.getCharacteristic(HEART_RATE_MEASUREMENT_UUID);
                if (measurement == null) {
                    connectError[0] = "设备没有心率测量特征（0x2A37）";
                    readyLatch.countDown();
                    return;
                }
                try {
                    if (!gatt.setCharacteristicNotification(measurement, true)) {
                        connectError[0] = "启用心率通知失败";
                        readyLatch.countDown();
                        return;
                    }
                    BluetoothGattDescriptor cccd = measurement.getDescriptor(CCCD_UUID);
                    if (cccd != null) {
                        if (Build.VERSION.SDK_INT >= 33) {
                            gatt.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                        } else {
                            cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                            gatt.writeDescriptor(cccd);
                        }
                    } else {
                        // 极少数设备不暴露 CCCD，直接视为已就绪
                        markConnected(gatt, deviceId, resolvedName[0]);
                        readyLatch.countDown();
                    }
                } catch (SecurityException error) {
                    connectError[0] = "缺少蓝牙连接权限";
                    readyLatch.countDown();
                }
            }

            @Override
            public void onDescriptorWrite(
                    BluetoothGatt gatt, BluetoothGattDescriptor descriptor, int status) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    connectError[0] = "订阅心率通知失败（状态 " + status + "）";
                    readyLatch.countDown();
                    return;
                }
                markConnected(gatt, deviceId, resolvedName[0]);
                // 顺手异步读取电量（可选，不影响连接结果）
                try {
                    BluetoothGattService batterySvc = gatt.getService(BATTERY_SERVICE_UUID);
                    if (batterySvc != null) {
                        BluetoothGattCharacteristic batCh =
                                batterySvc.getCharacteristic(BATTERY_LEVEL_UUID);
                        if (batCh != null) {
                            gatt.readCharacteristic(batCh);
                        }
                    }
                } catch (Exception ignored) {
                }
                readyLatch.countDown();
            }

            @Override
            public void onCharacteristicRead(
                    BluetoothGatt gatt,
                    BluetoothGattCharacteristic characteristic,
                    byte[] value,
                    int status) {
                handleRead(characteristic, value, status);
            }

            @Override
            public void onCharacteristicRead(
                    BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                handleRead(characteristic, characteristic.getValue(), status);
            }

            @Override
            public void onCharacteristicChanged(
                    BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, byte[] value) {
                handleNotify(characteristic, value);
            }

            @Override
            public void onCharacteristicChanged(
                    BluetoothGatt gatt, BluetoothGattCharacteristic characteristic) {
                handleNotify(characteristic, characteristic.getValue());
            }
        };

        BluetoothGatt gatt;
        try {
            gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE);
        } catch (SecurityException error) {
            return errorJson("缺少蓝牙连接权限");
        } catch (Exception error) {
            return errorJson("发起蓝牙连接失败：" + error.getMessage());
        }
        if (gatt == null) {
            return errorJson("无法创建蓝牙 GATT 连接");
        }
        synchronized (LOCK) {
            activeGatt = gatt;
        }

        boolean completed;
        try {
            completed = readyLatch.await(12, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
            completed = false;
        }

        if (!completed || connectError[0] != null) {
            String err = connectError[0] != null ? connectError[0] : "连接超时，请确认心率带已佩戴并靠近手机";
            disconnect();
            return errorJson(err);
        }

        synchronized (LOCK) {
            return deviceJson(
                    connectedId != null ? connectedId : deviceId,
                    connectedName,
                    sensorLocation,
                    null);
        }
    }

    /** 断开并关闭当前 GATT 连接。 */
    @SuppressWarnings("MissingPermission")
    public static void disconnect() {
        BluetoothGatt gatt;
        synchronized (LOCK) {
            gatt = activeGatt;
            activeGatt = null;
            connectedId = null;
            connectedName = null;
            sensorLocation = -1;
            batteryLevel = -1;
        }
        if (gatt != null) {
            try {
                gatt.disconnect();
            } catch (Exception ignored) {
            }
            try {
                gatt.close();
            } catch (Exception ignored) {
            }
        }
    }

    /** 电量（0–100）；未知返回 -1。 */
    public static int battery() {
        synchronized (LOCK) {
            return batteryLevel;
        }
    }

    /** 是否仍处于已连接态。 */
    public static boolean isConnected() {
        synchronized (LOCK) {
            return activeGatt != null && connectedId != null;
        }
    }

    private static void markConnected(BluetoothGatt gatt, String id, String name) {
        synchronized (LOCK) {
            activeGatt = gatt;
            connectedId = id;
            connectedName = name;
        }
    }

    private static void clearActiveIfSame(BluetoothGatt gatt) {
        synchronized (LOCK) {
            if (activeGatt == gatt) {
                activeGatt = null;
                connectedId = null;
                connectedName = null;
                sensorLocation = -1;
                batteryLevel = -1;
            }
        }
    }

    private static void handleRead(
            BluetoothGattCharacteristic characteristic, byte[] value, int status) {
        if (status != BluetoothGatt.GATT_SUCCESS || value == null || value.length == 0) return;
        UUID uuid = characteristic.getUuid();
        if (BATTERY_LEVEL_UUID.equals(uuid)) {
            synchronized (LOCK) {
                batteryLevel = value[0] & 0xff;
            }
        } else if (BODY_SENSOR_LOCATION_UUID.equals(uuid)) {
            synchronized (LOCK) {
                sensorLocation = value[0] & 0xff;
            }
        }
    }

    private static void handleNotify(BluetoothGattCharacteristic characteristic, byte[] value) {
        if (value == null || value.length == 0) return;
        if (!HEART_RATE_MEASUREMENT_UUID.equals(characteristic.getUuid())) return;
        try {
            nativeOnMeasurement(System.currentTimeMillis(), value);
        } catch (UnsatisfiedLinkError error) {
            Log.w(TAG, "nativeOnMeasurement not linked", error);
        }
    }

    private static final class ScanEntry {
        final String id;
        final String name;
        final int rssi;

        ScanEntry(String id, String name, int rssi) {
            this.id = id;
            this.name = name;
            this.rssi = rssi;
        }
    }

    private static String deviceJson(String id, String name, int sensorLoc, Integer rssi) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\"id\":\"").append(escape(id)).append('"');
        sb.append(",\"name\":");
        if (name != null) {
            sb.append('"').append(escape(name)).append('"');
        } else {
            sb.append("null");
        }
        sb.append(",\"sensor_location\":").append(sensorLoc >= 0 ? sensorLoc : "null");
        sb.append(",\"rssi\":").append(rssi != null ? rssi : "null");
        sb.append('}');
        return sb.toString();
    }

    private static String errorJson(String message) {
        return "{\"error\":\"" + escape(message) + "\"}";
    }

    private static String escape(String value) {
        if (value == null) return "";
        StringBuilder out = new StringBuilder(value.length() + 8);
        for (int i = 0; i < value.length(); i += 1) {
            char ch = value.charAt(i);
            if (ch == '"') out.append("\\\"");
            else if (ch == '\\') out.append("\\\\");
            else if (ch == '\n') out.append("\\n");
            else if (ch == '\r') out.append("\\r");
            else if (ch == '\t') out.append("\\t");
            else if (ch >= 0x20) out.append(ch);
        }
        return out.toString();
    }
}
