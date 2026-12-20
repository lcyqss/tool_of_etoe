package eu.pidexe.etoe;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Android 端版本化 Web 界面包（热更新）的本地存储。
 * 每个版本一个不可变目录：filesDir/web-bundles/<version>/；
 * 下载解压校验通过后才写入 active_version，下次启动由 MainActivity.load() 直接加载。
 * 目录不完整或启动验证失败时回退 APK 内置 assets/public。
 */
public final class EtWebBundle {
    private static final String PREF = "etoe_web_bundles";
    private static final String KEY_ACTIVE = "active_version";
    private static final String KEY_FAILED = "failed_version";
    private static final String KEY_LAST_CHECK = "last_check";
    private static final String KEY_LAST_RESULT = "last_result";
    private static final String KEY_LAST_ERROR = "last_error";
    private static final String KEY_BOOT_PENDING = "boot_pending";
    private static final String KEY_BUNDLED = "bundled_version";

    public static final String ROOT_DIR = "web-bundles";
    public static final String MARKER = ".ok";

    private EtWebBundle() {}

    public static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static File rootDir(Context c) {
        return new File(c.getApplicationContext().getFilesDir(), ROOT_DIR);
    }

    /** 版本号只用字母数字开头 + 字母数字._-，避免路径穿越 */
    public static boolean validVersion(String v) {
        return v != null && v.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}");
    }

    public static File versionDir(Context c, String version) {
        return new File(rootDir(c), version);
    }

    public static boolean isValidBundleDir(File dir) {
        return dir != null
            && dir.isDirectory()
            && new File(dir, "index.html").isFile()
            && new File(dir, MARKER).isFile();
    }

    public static String activeVersion(Context c) {
        String v = prefs(c).getString(KEY_ACTIVE, "");
        return validVersion(v) ? v : "";
    }

    /**
     * APK 内置界面（cap sync 时一起打包进来的 web-bundle/manifest.json）的版本号。
     * 旧 APK 没有这个文件时返回空字符串。
     */
    public static String bundledVersion(Context c) {
        try {
            InputStream in = c.getApplicationContext().getAssets().open("public/web-bundle/manifest.json");
            try {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                int total = 0;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > 64 * 1024) break;
                    bos.write(buf, 0, n);
                }
                JSONObject obj = new JSONObject(new String(bos.toByteArray(), StandardCharsets.UTF_8));
                String v = obj.optString("version", "");
                return validVersion(v) ? v : "";
            } finally {
                in.close();
            }
        } catch (Exception e) {
            return "";
        }
    }

    /** APK 升级后内置界面变了：清掉旧热更新缓存标记，优先用新 APK 的内置界面 */
    public static void syncBundledVersion(Context c) {
        String bundled = bundledVersion(c);
        if (bundled.isEmpty()) return;
        SharedPreferences p = prefs(c);
        String seen = p.getString(KEY_BUNDLED, "");
        if (!bundled.equals(seen)) {
            p.edit()
                .putString(KEY_BUNDLED, bundled)
                .remove(KEY_ACTIVE)
                .remove(KEY_FAILED)
                .remove(KEY_BOOT_PENDING)
                .remove(KEY_LAST_CHECK)
                .apply();
        }
    }

    /** 启动时决定从哪个目录加载界面；目录损坏会自动清掉 active 标记，回退内置 assets */
    public static String resolveActiveDir(Context c) {
        syncBundledVersion(c);
        String v = activeVersion(c);
        if (v.isEmpty()) return null;
        File dir = versionDir(c, v);
        if (isValidBundleDir(dir)) return dir.getAbsolutePath();
        prefs(c)
            .edit()
            .remove(KEY_ACTIVE)
            .putString(KEY_LAST_RESULT, "rolled_back")
            .putString(KEY_LAST_ERROR, "界面包文件不完整，已回退内置版本")
            .apply();
        deleteRecursive(dir);
        return null;
    }

    public static void setActiveVersion(Context c, String version) {
        prefs(c).edit().putString(KEY_ACTIVE, version).remove(KEY_FAILED).apply();
    }

    public static String failedVersion(Context c) {
        String v = prefs(c).getString(KEY_FAILED, "");
        return validVersion(v) ? v : "";
    }

    /** 启动验证超时：标记该版本失败并清掉 active，下次不再重复下载坏包 */
    public static void markFailed(Context c, String version) {
        prefs(c)
            .edit()
            .putString(KEY_FAILED, validVersion(version) ? version : "")
            .remove(KEY_ACTIVE)
            .remove(KEY_BOOT_PENDING)
            .putString(KEY_LAST_RESULT, "rolled_back")
            .putString(KEY_LAST_ERROR, "界面包启动验证失败，已回退内置版本")
            .apply();
    }

    public static void markBootPending(Context c, String version) {
        prefs(c).edit().putString(KEY_BOOT_PENDING, version == null ? "" : version).apply();
    }

    public static String bootPending(Context c) {
        return prefs(c).getString(KEY_BOOT_PENDING, "");
    }

    public static boolean isBootPending(Context c, String version) {
        return validVersion(version) && version.equals(bootPending(c));
    }

    public static void markBootReady(Context c) {
        if (!bootPending(c).isEmpty()) prefs(c).edit().remove(KEY_BOOT_PENDING).apply();
    }

    public static long lastCheck(Context c) {
        return prefs(c).getLong(KEY_LAST_CHECK, 0L);
    }

    public static void setLastCheck(Context c, long ms) {
        prefs(c).edit().putLong(KEY_LAST_CHECK, ms).apply();
    }

    public static String lastResult(Context c) {
        return prefs(c).getString(KEY_LAST_RESULT, "");
    }

    public static String lastError(Context c) {
        return prefs(c).getString(KEY_LAST_ERROR, "");
    }

    public static void setLastResult(Context c, String result, String error) {
        String err = error == null ? "" : error;
        if (err.length() > 300) err = err.substring(0, 300);
        prefs(c)
            .edit()
            .putString(KEY_LAST_RESULT, result == null ? "" : result)
            .putString(KEY_LAST_ERROR, err)
            .apply();
    }

    /**
     * 启动后清理旧版本与残留临时文件（只保留本次正在使用的版本）。
     * 当前运行中的 WebView 可能还在从旧目录取资源，所以只在下次启动时清理，下载阶段不删。
     */
    public static void cleanupOld(Context c, String keepActive) {
        File root = rootDir(c);
        if (!root.isDirectory()) return;
        File[] children = root.listFiles();
        if (children == null) return;
        // 同时保留「本次启动正在用的版本」和「刚下载等待下次启动的新版本」，
        // 防止启动清理线程与后台下载线程交错时把新包删掉
        String activeNow = activeVersion(c);
        for (File f : children) {
            String name = f.getName();
            if (f.isDirectory()) {
                boolean keep = validVersion(name) && (name.equals(keepActive) || name.equals(activeNow));
                if (!keep) deleteRecursive(f);
            } else if (name.startsWith(".download-") || name.startsWith(".staging-") || name.endsWith(".zip")) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    public static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursive(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
