package app.etoe.mobile;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

/** 应用内更新检查：读取服务器 /download/android-update.json 并与当前 APK versionCode 比较。 */
public final class EtAppUpdate {
    private EtAppUpdate() {}

    public static final long CHECK_INTERVAL_MS = 24L * 3600L * 1000L;

    public static int versionCode(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    public static String versionName(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    public static JSONObject fetchLatest(Context c) throws Exception {
        String server = EtStore.server(c);
        if (server == null || server.isEmpty()) throw new IllegalStateException("还没登录");
        String base = server.replaceAll("/+$", "");
        URL url = new URL(base + "/download/android-update.json?t=" + System.currentTimeMillis());
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(10000);
        conn.setRequestProperty("Accept", "application/json");
        try {
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (in != null) {
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                in.close();
            }
            String text = out.toString("UTF-8");
            if (code >= 400) throw new IllegalStateException("HTTP " + code);
            return new JSONObject(text);
        } finally {
            conn.disconnect();
        }
    }

    public static String resolveApkUrl(Context c, JSONObject manifest) {
        String raw = manifest == null ? "" : EtNative.str(manifest, "apkUrl", "");
        if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
        String server = EtStore.server(c);
        if (server == null) server = "";
        server = server.replaceAll("/+$", "");
        if (raw.startsWith("/")) return server + raw;
        return server + "/download/" + raw;
    }
}
