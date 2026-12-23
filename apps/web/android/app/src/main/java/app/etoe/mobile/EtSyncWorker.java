package app.etoe.mobile;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;

/** 后台定时同步：按服务端建议（或本地缓存）的间隔拉一次 /plan 并重排闹钟 */
public class EtSyncWorker extends Worker {
    private static final String WORK_NAME = "etoe-sync";
    private static final String WORK_ONCE = "etoe-sync-once";

    /** WorkManager 对周期任务的下限就是 15 分钟，低于它没有意义 */
    public static final int MIN_MINUTES = 15;
    public static final int MAX_MINUTES = 240;

    public EtSyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        // 没登录就别重试了，否则会一直退避重跑，白耗电
        if (EtStore.token(getApplicationContext()).isEmpty()) return Result.success();
        try {
            EtScheduler.sync(getApplicationContext());
            return Result.success();
        } catch (Exception e) {
            EtStore.markSync(getApplicationContext(), false, e.getMessage());
            // 账号被停用（403）重试也没用，别每 15 分钟白跑一趟
            String msg = e.getMessage();
            if (msg != null && msg.startsWith("HTTP 403")) return Result.success();
            return Result.retry();
        }
    }

    /** 重排后台同步周期；值会被夹到 15–240 分钟 */
    public static void schedule(Context context, int minutes) {
        int m = Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, minutes));
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(EtSyncWorker.class, m, TimeUnit.MINUTES)
            .setConstraints(constraints)
            // 失败后 30 秒起指数退避重试，别干等一个周期
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(context)
            .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, req);
    }

    /**
     * 立刻补一次同步（解锁屏幕、打开 App 时用）。
     * 3 分钟内已经同步过就直接跳过，避免频繁解锁反复打网络。
     */
    public static void enqueueOnce(Context context) {
        if (EtStore.token(context).isEmpty()) return;
        if (System.currentTimeMillis() - EtStore.lastSync(context) < 3 * 60_000L) return;
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(EtSyncWorker.class)
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(context)
            .enqueueUniqueWork(WORK_ONCE, ExistingWorkPolicy.REPLACE, req);
    }
}
