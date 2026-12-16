package dev.rein.run;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import java.util.List;

/**
 * 跑步前台服务：锁屏/切后台后仍保持 GPS 与运动传感器。
 *
 * 定位点与 IMU 原始样本都不经过 Java 队列，直接回调 Rust 的 `nativeOnFix` /
 * `nativeOnImu`；Rust 侧后台 worker 是唯一真源，独立消费队列入账/落盘并
 * 把 IMU 样本放进内存环形缓冲（不写文件、不逐样本传 JS）。通知是 Android 的
 * 硬性要求（foregroundServiceType=location），文案只说明“正在记录”，不显示配速。
 */
public final class RunLocationService extends Service implements LocationListener {
    public static final String ACTION_START = "dev.rein.run.START";
    public static final String ACTION_STOP = "dev.rein.run.STOP";

    private static final String CHANNEL_ID = "rein_run_location";
    private static final int NOTIFICATION_ID = 4102;
    private static final String TAG = "rein-run";

    private LocationManager manager;
    private SensorManager sensorManager;
    private PowerManager.WakeLock wakeLock;
    private boolean sensorsRegistered;
    private boolean imuLinkWarned;

    // 最近一次传感器读数；加速度与陀螺仪事件各更新一半，合成一条样本交给 native。
    // 尚未收到某一传感器时对应轴保持 NaN（Rust 侧会忽略全非有限样本）。
    private float ax = Float.NaN;
    private float ay = Float.NaN;
    private float az = Float.NaN;
    private float gx = Float.NaN;
    private float gy = Float.NaN;
    private float gz = Float.NaN;

    private final SensorEventListener sensorListener = new SensorEventListener() {
        @Override
        public void onSensorChanged(SensorEvent event) {
            if (event == null || event.values == null || event.values.length < 3) {
                return;
            }
            int type = event.sensor.getType();
            if (type == Sensor.TYPE_GYROSCOPE) {
                gx = event.values[0];
                gy = event.values[1];
                gz = event.values[2];
            } else if (type == Sensor.TYPE_LINEAR_ACCELERATION
                    || type == Sensor.TYPE_ACCELEROMETER) {
                ax = event.values[0];
                ay = event.values[1];
                az = event.values[2];
            } else {
                return;
            }
            dispatchImu();
        }

        @Override
        public void onAccuracyChanged(Sensor sensor, int accuracy) {}
    };

    private static native void nativeOnFix(
            long timeMs, double lat, double lon, float accuracy, double altitude, float altitudeAccuracy);

    private static native void nativeOnImu(
            long timeMs, float ax, float ay, float az, float gx, float gy, float gz);

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager notifications = getSystemService(NotificationManager.class);
        if (notifications != null) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "跑步记录", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("跑步时保持定位与运动传感器记录");
            notifications.createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // 系统因 START_STICKY 重建服务时 intent 为 null：按 ACTION_START 重新启动。
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                            | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                        != PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION)
                        != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "location permission not granted");
            stopSelf();
            return START_NOT_STICKY;
        }
        if (manager == null) {
            manager = (LocationManager) getSystemService(LOCATION_SERVICE);
        }
        if (manager == null) {
            Log.w(TAG, "LocationManager unavailable");
            stopSelf();
            return START_NOT_STICKY;
        }
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        if (wakeLock == null && power != null) {
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rein:run");
            wakeLock.setReferenceCounted(false);
        }
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire();
        }
        boolean registered = false;
        List<String> providers = manager.getAllProviders();
        for (String provider : new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            if (!providers.contains(provider)) {
                continue;
            }
            try {
                manager.requestLocationUpdates(provider, 1_000L, 0f, this, Looper.getMainLooper());
                registered = true;
            } catch (SecurityException | IllegalArgumentException error) {
                Log.w(TAG, "requestLocationUpdates failed for " + provider, error);
            }
        }
        if (!registered) {
            Log.w(TAG, "no location provider registered");
            stopSelf();
            return START_NOT_STICKY;
        }
        registerSensors();
        return START_STICKY;
    }

    private void registerSensors() {
        unregisterSensors();
        sensorManager = (SensorManager) getSystemService(SENSOR_SERVICE);
        if (sensorManager == null) {
            Log.w(TAG, "SensorManager unavailable");
            return;
        }
        // 首选线性加速度（已去重力）；不可用时退回原始加速度计，暂不做重力处理，
        // 直接上报原始值（后续由 Rust 运动算法侧处理或注明）。
        Sensor accel = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
        boolean usingRawAccelerometer = false;
        if (accel == null) {
            accel = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            usingRawAccelerometer = accel != null;
            if (usingRawAccelerometer) {
                Log.i(TAG, "linear acceleration unavailable; using raw accelerometer (gravity included)");
            }
        }
        Sensor gyro = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
        boolean registered = false;
        if (accel != null) {
            registered |= sensorManager.registerListener(
                    sensorListener, accel, SensorManager.SENSOR_DELAY_GAME);
        } else {
            Log.w(TAG, "accelerometer unavailable");
        }
        if (gyro != null) {
            registered |= sensorManager.registerListener(
                    sensorListener, gyro, SensorManager.SENSOR_DELAY_GAME);
        } else {
            Log.w(TAG, "gyroscope unavailable");
        }
        sensorsRegistered = registered;
    }

    private void unregisterSensors() {
        if (sensorManager != null && sensorsRegistered) {
            sensorManager.unregisterListener(sensorListener);
        }
        sensorsRegistered = false;
        ax = ay = az = gx = gy = gz = Float.NaN;
    }

    private void dispatchImu() {
        try {
            // 与 location.getTime() / 轨迹时间同一 epoch 毫秒基准。
            nativeOnImu(System.currentTimeMillis(), ax, ay, az, gx, gy, gz);
        } catch (UnsatisfiedLinkError error) {
            if (!imuLinkWarned) {
                imuLinkWarned = true;
                Log.w(TAG, "nativeOnImu not linked yet", error);
            }
        }
    }

    @Override
    public void onLocationChanged(Location location) {
        double altitude = location.hasAltitude() ? location.getAltitude() : Double.NaN;
        float altitudeAccuracy =
                location.hasVerticalAccuracy() ? location.getVerticalAccuracyMeters() : Float.NaN;
        try {
            nativeOnFix(
                    location.getTime(),
                    location.getLatitude(),
                    location.getLongitude(),
                    location.getAccuracy(),
                    altitude,
                    altitudeAccuracy);
        } catch (UnsatisfiedLinkError error) {
            Log.w(TAG, "nativeOnFix not linked yet", error);
        }
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {}

    @Override
    public void onProviderDisabled(String provider) {}

    @Override
    public void onDestroy() {
        if (manager != null) {
            manager.removeUpdates(this);
        }
        unregisterSensors();
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    private Notification buildNotification() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        Notification.Builder builder = new Notification.Builder(this, CHANNEL_ID)
                .setContentTitle("正在记录跑步")
                .setContentText("定位与运动传感器运行中；回到 App 结束后保存")
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setOngoing(true);
        if (launch != null) {
            PendingIntent pending = PendingIntent.getActivity(
                    this,
                    0,
                    launch,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.setContentIntent(pending);
        }
        return builder.build();
    }
}
