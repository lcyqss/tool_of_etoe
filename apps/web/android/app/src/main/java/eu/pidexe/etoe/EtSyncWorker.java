package eu.pidexe.etoe;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** 后台定时同步：每 15 分钟拉一次 /plan 并重排闹钟 */
public class EtSyncWorker extends Worker {
    public EtSyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        try {
            EtScheduler.sync(getApplicationContext());
            return Result.success();
        } catch (Exception e) {
            EtStore.markSync(getApplicationContext(), false, e.getMessage());
            return Result.retry();
        }
    }
}
