package app.etoe.mobile;

import android.app.Application;
import androidx.appcompat.app.AppCompatDelegate;

/** 应用入口：启动时按本机外观偏好设置深浅色模式，并刷新原生配色。 */
public class EtApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        AppCompatDelegate.setDefaultNightMode(EtNative.nightModeForPref(this));
        EtNative.applyTheme(this);
    }
}
