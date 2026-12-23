package app.etoe.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 常驻实时同步服务。
 *
 * 为什么要有它：WebView 里的长连接只在 App 前台活着，App 一关就断，
 * 后台只能靠 15 分钟一轮的定时任务。要做到「任何场景 30 秒内同步」，
 * 就必须让一个后台进程一直握着连接。
 *
 * 实现：前台服务 + SSE（普通 HTTP 长连接），不依赖任何 WebSocket 库。
 * 服务端每 20 秒发一个心跳，有变更就推一个版本号，这边收到就重排闹钟 + 刷小部件。
 *
 * 代价：通知栏常驻一条「实时同步中」，耗电会有所增加。
 */
public class EtRealtimeService extends Service {
    public static final String ACTION_START = "app.etoe.mobile.realtime.START";
    public static final String ACTION_STOP = "app.etoe.mobile.realtime.STOP";

    private static final String CHANNEL = "etoe-live";
    private static final int NOTIFY_ID = 990001;
    /** 心跳 20 秒，读超时给 45 秒：网络抖动时不至于立刻重连 */
    private static final int READ_TIMEOUT_MS = 45_000;

    private volatile boolean running = false;
    private Thread worker;
    private HttpURLConnection conn;
    private long lastSyncAt = 0;
    private long lastVersion = -1;

    public static void start(Context c) {
        if (EtStore.token(c).isEmpty()) return;
        Intent i = new Intent(c, EtRealtimeService.class).setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            c.startForegroundService(i);
        } else {
            c.startService(i);
        }
    }

    public static void stop(Context c) {
        c.stopService(new Intent(c, EtRealtimeService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startInForeground();
        if (!running) {
            running = true;
            worker = new Thread(this::loop, "etoe-realtime");
            worker.setDaemon(true);
            worker.start();
        }
        // 被系统杀掉后自动重启（有 START_STICKY 才可靠）
        return START_STICKY;
    }

    private void startInForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL, "实时同步", NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("保持与服务器的连接，改动几秒内同步到手机");
            ch.setShowBadge(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }

        Intent open = new Intent(this, NativeHomeActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Intent stop = new Intent(this, EtRealtimeService.class)
            .setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(
            this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification n = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_etoe)
            .setContentTitle("eToe 实时同步中")
            .setContentText("其他设备上的改动会立刻同步过来")
            .setOngoing(true)
            .setShowWhen(false)
            .setPriority(Notification.PRIORITY_LOW)
            .setContentIntent(openPi)
            .addAction(new Notification.Action.Builder(null, "停止", stopPi).build())
            .build();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIFY_ID, n);
            }
        } catch (Exception e) {
            // 某些 ROM 不认 specialUse：退回不带类型的写法，好歹让服务活着
            try {
                startForeground(NOTIFY_ID, n);
            } catch (Exception ignored) {
                // 彻底起不来：记下原因，界面上能看到
                EtStore.saveRealtimeOn(this, false);
                EtStore.markSync(this, false, "常驻服务启动失败: " + e.getMessage());
            }
        }
    }

    private void loop() {
        long backoff = 3_000;
        while (running) {
            String server = EtStore.server(this);
            String token = EtStore.token(this);
            if (server.isEmpty() || token.isEmpty()) {
                sleep(5_000);
                continue;
            }
            try {
                String url = server + "/api/v1/events?token=" + java.net.URLEncoder.encode(token, "UTF-8");
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(10_000);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.connect();

                if (conn.getResponseCode() != 200) {
                    // 401/403：令牌失效，别死循环重连
                    int code = conn.getResponseCode();
                    close();
                    if (code == 401 || code == 403) {
                        EtStore.markSync(this, false, "HTTP " + code);
                        sleep(60_000);
                        continue;
                    }
                    throw new IllegalStateException("HTTP " + code);
                }

                backoff = 3_000;
                EtStore.saveRealtimeOn(this, true);
                EtStore.markSync(this, true, null);
                BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"));
                String line;
                while (running && (line = reader.readLine()) != null) {
                    if (!line.startsWith("data:")) continue;
                    handlePayload(line.substring(5).trim());
                }
            } catch (Exception e) {
                // 断线：退避后重连（3s → 6s → … → 30s）
                if (running) {
                    EtStore.saveRealtimeOn(this, false);
                    EtStore.markSync(this, false, e.getMessage());
                    sleep(backoff);
                    backoff = Math.min(30_000, backoff * 2);
                }
            } finally {
                close();
            }
        }
    }

    /** 收到版本号：比本地新就同步一次（2 秒内最多一次，避免连续改动打爆网络） */
    private void handlePayload(String text) {
        try {
            org.json.JSONObject msg = new org.json.JSONObject(text);
            if (!"plan".equals(msg.optString("type"))) return;
            long version = msg.optLong("version", -1);
            if (version < 0) return;
            if (version == lastVersion) return;
            lastVersion = version;
            long now = System.currentTimeMillis();
            if (now - lastSyncAt < 2_000) return;
            lastSyncAt = now;
            EtScheduler.sync(getApplicationContext());
        } catch (Exception ignored) {
            // 坏报文忽略
        }
    }

    private void close() {
        try {
            if (conn != null) conn.disconnect();
        } catch (Exception ignored) {
        }
        conn = null;
    }

    private void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        close();
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
