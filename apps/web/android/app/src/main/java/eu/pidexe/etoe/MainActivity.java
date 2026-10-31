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
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(EtSyncWorker.class, 15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(this)
            .enqueueUniquePeriodicWork("etoe-sync", ExistingPeriodicWorkPolicy.UPDATE, req);
    }

    @Override
    public void onStop() {
        super.onStop();
        // 退出到后台时刷一次小部件（用原生缓存，不发网络请求）
        EtWidgetProvider.refresh(this);
    }
}
