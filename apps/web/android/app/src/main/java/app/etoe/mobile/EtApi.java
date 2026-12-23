package app.etoe.mobile;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** 只用 HttpURLConnection，不引第三方 HTTP 库 */
public final class EtApi {
    private EtApi() {}

    private static HttpURLConnection open(Context c, String path, String method) throws Exception {
        return open(c, path, method, 15000, 20000);
    }

    private static HttpURLConnection open(Context c, String path, String method, int connectMs, int readMs)
        throws Exception {
        String server = EtStore.server(c);
        if (server.isEmpty()) throw new IllegalStateException("还没登录");
        URL url = new URL(server + "/api/v1" + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(connectMs);
        conn.setReadTimeout(readMs);
        conn.setRequestProperty("Accept", "application/json");
        String token = EtStore.token(c);
        if (!token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
        return conn;
    }

    /** 登录时还没有设备令牌，单独走一次绝对地址请求 */
    public static String login(String server, String json) throws Exception {
        String base = server.trim().replaceAll("/+$", "").replaceAll("/api/v1$", "").replaceAll("/api$", "");
        if (!base.startsWith("http://") && !base.startsWith("https://")) {
            throw new IllegalArgumentException("服务器地址要以 http(s):// 开头");
        }
        HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/v1/auth/login").openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(12000);
        conn.setReadTimeout(15000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("Content-Type", "application/json");
        try {
            OutputStream os = conn.getOutputStream();
            os.write(json.getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = read(in);
            if (code >= 400) throw new IllegalStateException("HTTP " + code + " " + friendlyError(body));
            return body;
        } finally {
            conn.disconnect();
        }
    }

    public static String postAbsolute(String server, String path, String json) throws Exception {
        String base = server.trim().replaceAll("/+$", "").replaceAll("/api/v1$", "").replaceAll("/api$", "");
        if (!base.startsWith("http://") && !base.startsWith("https://")) {
            throw new IllegalArgumentException("服务器地址要以 http(s):// 开头");
        }
        HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/v1" + path).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(12000);
        conn.setReadTimeout(15000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("Content-Type", "application/json");
        try {
            OutputStream os = conn.getOutputStream();
            os.write(json.getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = read(in);
            if (code >= 400) throw new IllegalStateException("HTTP " + code + " " + friendlyError(body));
            return body;
        } finally {
            conn.disconnect();
        }
    }

    public static String get(Context c, String path) throws Exception {
        return request(c, "GET", path, null, null);
    }

    /**
     * 超时要短的 GET：闹钟响之前核对状态用，网络慢就别等了，照常响。
     */
    public static String getQuick(Context c, String path, int timeoutMs) throws Exception {
        HttpURLConnection conn = open(c, path, "GET", timeoutMs, timeoutMs);
        try {
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = read(in);
            if (code >= 400) throw new IllegalStateException("HTTP " + code + " " + friendlyError(body));
            return body;
        } finally {
            conn.disconnect();
        }
    }

    public static String request(Context c, String method, String path, String json, String ifMatch) throws Exception {
        HttpURLConnection conn = open(c, path, method);
        try {
            if (ifMatch != null && !ifMatch.isEmpty()) conn.setRequestProperty("If-Match", ifMatch);
            if (json != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                OutputStream os = conn.getOutputStream();
                os.write(json.getBytes(StandardCharsets.UTF_8));
                os.close();
            }
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = read(in);
            if (code >= 400) throw new IllegalStateException("HTTP " + code + " " + friendlyError(body));
            return body;
        } finally {
            conn.disconnect();
        }
    }

    public static void post(Context c, String path, String json) throws Exception {
        request(c, "POST", path, json, null);
    }

    public static void patch(Context c, String path, String json) throws Exception {
        request(c, "PATCH", path, json, null);
    }

    public static String postForString(Context c, String path, String json) throws Exception {
        return request(c, "POST", path, json, null);
    }

    public static String patchForString(Context c, String path, String json, String ifMatch) throws Exception {
        return request(c, "PATCH", path, json, ifMatch);
    }

    public static String delete(Context c, String path) throws Exception {
        // 发送空 JSON 对象并显式声明 Content-Type，避免部分 Android 版本给空体 DELETE 带上默认表单类型而被服务端拒绝
        return request(c, "DELETE", path, "{}", null);
    }

    private static String friendlyError(String body) {
        if (body == null || body.isEmpty()) return "";
        try {
            JSONObject root = new JSONObject(body);
            JSONObject err = root.optJSONObject("error");
            if (err != null) {
                String msg = err.optString("message", "");
                if (!msg.isEmpty()) return msg;
                String code = err.optString("code", "");
                if (!code.isEmpty()) return code;
            }
        } catch (Exception ignored) {}
        return body.length() > 200 ? body.substring(0, 200) : body;
    }

    private static String read(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }
}
