package eu.pidexe.etoe;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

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

    public static String get(Context c, String path) throws Exception {
        HttpURLConnection conn = open(c, path, "GET");
        try {
            int code = conn.getResponseCode();
            InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String body = read(in);
            if (code >= 400) throw new IllegalStateException("HTTP " + code + " " + body);
            return body;
        } finally {
            conn.disconnect();
        }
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
            if (code >= 400) throw new IllegalStateException("HTTP " + code + " " + body);
            return body;
        } finally {
            conn.disconnect();
        }
    }

    public static void post(Context c, String path, String json) throws Exception {
        send(c, path, "POST", json);
    }

    public static void patch(Context c, String path, String json) throws Exception {
        send(c, path, "PATCH", json);
    }

    private static void send(Context c, String path, String method, String json) throws Exception {
        HttpURLConnection conn = open(c, path, method);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        try {
            OutputStream os = conn.getOutputStream();
            os.write(json.getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code >= 400) {
                throw new IllegalStateException("HTTP " + code + " " + read(conn.getErrorStream()));
            }
            read(conn.getInputStream());
        } finally {
            conn.disconnect();
        }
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
