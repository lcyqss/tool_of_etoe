package eu.pidexe.etoe;

import android.os.Bundle;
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

        EtNotify.ensureChannel(this);
        scheduleBackgroundSync();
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
}
