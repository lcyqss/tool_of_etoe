package app.etoe.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 解锁屏幕时补一次同步。
 *
 * 为什么需要：App 关着的时候长连接是断的，只能靠 WorkManager 的周期任务，
 * 而它的下限是 15 分钟——你换了台设备加任务，手机上的小部件要等十几分钟才变。
 *
 * 这里在解锁时触发一次一次性同步：
 * - 3 分钟内已经同步过就不重复跑（EtSyncWorker.enqueueOnce 内部判断）
 * - 用 WorkManager 而不是直接开线程，避免 BroadcastReceiver 里做网络导致 ANR
 */
public class EtWakeReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        if (!Intent.ACTION_USER_PRESENT.equals(intent.getAction())) return;
        EtSyncWorker.enqueueOnce(context);
    }
}
