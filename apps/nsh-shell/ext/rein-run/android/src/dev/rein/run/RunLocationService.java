package dev.rein.run;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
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
 * 跑步前台服务：锁屏/切后台后仍保持 GPS。
 *
 * 定位点不经过 Java 队列，直接回调 Rust 的 `nativeOnFix`；Rust 侧把点推进
 * `RunTracker` 的 FixQueue，由 1 Hz poll 入引擎。通知是 Android 的硬性要求
 * （foregroundServiceType=location），文案只说明“正在记录”，不显示配速。
 */
public final class RunLocationService extends Service implements LocationListener {
    public static final String ACTION_START = "dev.rein.run.START";
    public static final String ACTION_STOP = "dev.rein.run.STOP";

    private static final String CHANNEL_ID = "rein_run_location";
    private static final int NOTIFICATION_ID = 4102;
    private static final String TAG = "rein-run";

    private LocationManager manager;
    private PowerManager.WakeLock wakeLock;

    private static native void nativeOnFix(
            long timeMs, double lat, double lon, float accuracy, double altitude, float altitudeAccuracy);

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
                    CHANNEL_ID, "跑步定位", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("跑步时保持 GPS 记录");
            notifications.createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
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
        return START_NOT_STICKY;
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
                .setContentText("定位运行中；回到 App 结束后保存")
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
