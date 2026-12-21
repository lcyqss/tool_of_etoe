package eu.pidexe.etoe;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.ServerPath;
import com.getcapacitor.WebViewListener;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    /** 本次启动实际加载的热更新界面包版本；空字符串 = 使用 APK 内置 assets */
    private String loadedHotVersion = "";
    /** 原生主界面带着设备令牌打开网页长尾时，先把会话写入 WebView localStorage 再刷新一次 */
    private boolean webSessionInjected = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable bootWatchdog;

    @Override
    protected void load() {
        // 在 Bridge 创建 WebView 之前决定资源目录：有完整校验过的热更新包就从本地目录加载，
        // 否则走 Capacitor 默认的 APK 内置 assets/public
        String dir = null;
        String version = "";
        try {
            dir = EtWebBundle.resolveActiveDir(this);
            if (dir != null) version = EtWebBundle.activeVersion(this);
        } catch (Exception ignored) {}
        if (dir != null) {
            loadedHotVersion = version;
            bridgeBuilder.setServerPath(new ServerPath(ServerPath.PathType.BASE_PATH, dir));
        }
        final String route = getIntent() == null ? "" : getIntent().getStringExtra("native_route");
        final String server = EtStore.server(this);
        final String token = EtStore.token(this);
        bridgeBuilder.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    if (webSessionInjected) return;
                    webSessionInjected = true;
                    try {
                        String js = "localStorage.setItem('etoe.base'," + JSONObject.quote(server) + ");";
                        if (token == null || token.isEmpty()) {
                            js += "localStorage.removeItem('etoe.token');";
                        } else {
                            js += "localStorage.setItem('etoe.token'," + JSONObject.quote(token) + ");";
                        }
                        if (route != null && !route.isEmpty()) {
                            js += "location.hash=" + JSONObject.quote("#" + route) + ";";
                        }
                        js += "location.reload();";
                        webView.evaluateJavascript(js, null);
                    } catch (Exception ignored) {}
                }
            }
        );
        super.load();
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(EtAlarmPlugin.class);
        super.onCreate(savedInstanceState);

        // 热更新包启动看门狗：20 秒内没有收到 JS 的 webUiReady 心跳就认为是坏包，自动回退内置界面
        if (!loadedHotVersion.isEmpty()) {
            EtWebBundle.markBootPending(this, loadedHotVersion);
            scheduleBootWatchdog(loadedHotVersion);
        }
        final String keepVersion = loadedHotVersion;
        new Thread(
            () -> {
                try {
                    synchronized (EtWebUpdater.LOCK) {
                        EtWebBundle.cleanupOld(getApplicationContext(), keepVersion);
                    }
                } catch (Exception ignored) {}
            },
            "etoe-web-clean"
        ).start();

        // Android 15 起 targetSdk 35+ 强制 edge-to-edge，WebView 会画到状态栏/导航栏下面，
        // 这里按系统栏实际高度给内容加内边距（WebView 里 env(safe-area-inset-*) 拿不到值）
        applySystemBarInsets();

        EtNotify.ensureChannel(this);
        scheduleBackgroundSync();
        // 常驻实时连接：后台也保持一条 SSE，改动 30 秒内到手机
        EtRealtimeService.start(this);
        requestBatteryExemptionOnce();
    }

    private void scheduleBootWatchdog(String version) {
        cancelBootWatchdog();
        bootWatchdog = () -> {
            try {
                if (!EtWebBundle.isBootPending(this, version)) return;
                EtWebBundle.markFailed(this, version);
                if (bridge != null) bridge.setServerAssetPath("public");
                Toast.makeText(this, "界面更新异常，已回退内置版本", Toast.LENGTH_LONG).show();
            } catch (Exception ignored) {}
        };
        mainHandler.postDelayed(bootWatchdog, 20_000);
    }

    private void cancelBootWatchdog() {
        if (bootWatchdog != null) {
            mainHandler.removeCallbacks(bootWatchdog);
            bootWatchdog = null;
        }
    }

    /**
     * 深度休眠会冻结网络，长连接也会被掐断。
     * 申请一次电池优化白名单（系统会弹确认框），之后锁屏也能保持同步。
     */
    private void requestBatteryExemptionOnce() {
        try {
            if (EtStore.token(this).isEmpty()) return;
            android.os.PowerManager pm =
                (android.os.PowerManager) getSystemService(android.content.Context.POWER_SERVICE);
            if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
            if (EtStore.batteryAsked(this)) return;
            EtStore.saveBatteryAsked(this, true);
            android.content.Intent i = new android.content.Intent(
                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
            );
            i.setData(android.net.Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception ignored) {
            // 有些 ROM 不认这个 action，忽略即可
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        // 每次回到前台都确保常驻连接在跑（幂等），
        // 覆盖"装完新版本后服务没被拉起"这类情况
        EtRealtimeService.start(this);
        // 后台顺带检查一次 Web 界面包更新（6 小时节流；下载安装后下次启动生效）
        EtWebUpdater.checkInBackground(this, false);
    }

    @Override
    public void onDestroy() {
        cancelBootWatchdog();
        super.onDestroy();
    }

    private void applySystemBarInsets() {
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.parseColor("#F6F5F2")));

        View root = findViewById(android.R.id.content);
        ViewCompat.setOnApplyWindowInsetsListener(
            root,
            (v, insets) -> {
                Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            }
        );

        // 浅色背景 → 状态栏/导航栏图标用深色
        WindowInsetsControllerCompat ctl = ViewCompat.getWindowInsetsController(root);
        if (ctl != null) {
            ctl.setAppearanceLightStatusBars(true);
            ctl.setAppearanceLightNavigationBars(true);
        }
    }

    /** WorkManager 最小周期是 15 分钟；这是「不打开 App 也能排上」的关键 */
    private void scheduleBackgroundSync() {
        EtSyncWorker.schedule(this, EtStore.syncMinutes(this));
    }

    @Override
    public void onStop() {
        super.onStop();
        // 退出到后台时刷一次小部件（用原生缓存，不发网络请求）
        EtWidgetProvider.refresh(this);
    }
}
