package eu.pidexe.etoe;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import android.view.View;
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
import java.util.concurrent.TimeUnit;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(EtAlarmPlugin.class);
        super.onCreate(savedInstanceState);

        // Android 15 起 targetSdk 35+ 强制 edge-to-edge，WebView 会画到状态栏/导航栏下面，
        // 这里按系统栏实际高度给内容加内边距（WebView 里 env(safe-area-inset-*) 拿不到值）
        applySystemBarInsets();

        EtNotify.ensureChannel(this);
        scheduleBackgroundSync();
        // 常驻实时连接：后台也保持一条 SSE，改动 30 秒内到手机
        EtRealtimeService.start(this);
        requestBatteryExemptionOnce();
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
