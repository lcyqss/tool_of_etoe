package eu.pidexe.etoe;

import android.content.Context;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONObject;

/**
 * Android 端 Web 界面包检查 / 下载 / 校验 / 原子切换。
 * 清单与 zip 由 Web 构建脚本生成在 /web-bundle/manifest.json 与 /web-bundle/bundle.zip；
 * 下载后先校验 zip 的 sha256，再解压到临时目录逐个校验文件大小与 sha256，
 * 全部通过才原子改名到版本目录并写 active_version，重启 App 生效；
 * 新包启动 20 秒内没有从 JS 收到 webUiReady 心跳会自动回退内置界面。整个过程完全离线可用。
 */
public final class EtWebUpdater {
    private static final String TAG = "EtWebUpdater";
    static final Object LOCK = new Object();
    private static boolean backgroundChecking = false;

    public static final long CHECK_INTERVAL_MS = 6L * 3600 * 1000;
    private static final long MAX_MANIFEST_BYTES = 256L * 1024;
    private static final long MAX_ZIP_BYTES = 10L * 1024 * 1024;
    private static final long MAX_UNZIPPED_BYTES = 20L * 1024 * 1024;
    private static final int MAX_FILES = 1000;
    /** 分块下载：部分移动网络 / CDN 连接在 ~128KB 后会卡住，小分块 + 断点重试更稳 */
    private static final int DOWNLOAD_CHUNK_BYTES = 64 * 1024;
    /** 连续无任何进展的重试次数上限；只要某次连接写入过数据就清零继续续传 */
    private static final int DOWNLOAD_ATTEMPTS = 8;

    private EtWebUpdater() {}

    public static String messageOf(Throwable e) {
        if (e == null) return "未知错误";
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.toString() : m;
    }

    public static void checkInBackground(Context context, boolean force) {
        final Context app = context.getApplicationContext();
        if (EtStore.server(app).isEmpty()) return;
        if (!force && System.currentTimeMillis() - EtWebBundle.lastCheck(app) < CHECK_INTERVAL_MS) return;
        new Thread(
            () -> {
                try {
                    if (EtStore.server(app).isEmpty()) return;
                    if (!force && System.currentTimeMillis() - EtWebBundle.lastCheck(app) < CHECK_INTERVAL_MS) return;
                    synchronized (LOCK) {
                        if (backgroundChecking) return;
                        backgroundChecking = true;
                    }
                    try {
                        checkNow(app);
                    } finally {
                        synchronized (LOCK) {
                            backgroundChecking = false;
                        }
                    }
                } catch (Exception e) {
                    EtWebBundle.setLastResult(app, "error", messageOf(e));
                    Log.w(TAG, "check failed: " + messageOf(e));
                }
            },
            "etoe-web-check"
        ).start();
    }

    /** 同步检查并安装新界面包；返回是否下载并激活了新版本（下次启动生效） */
    public static boolean checkNow(Context context) throws Exception {
        synchronized (LOCK) {
            return checkNowLocked(context.getApplicationContext());
        }
    }

    private static boolean checkNowLocked(Context c) throws Exception {
        String server = EtStore.server(c);
        if (server == null) server = "";
        server = server.trim();
        while (server.endsWith("/")) server = server.substring(0, server.length() - 1);
        if (server.isEmpty()) throw new IllegalStateException("还没登录");

        URL manifestUrl = new URL(server + "/web-bundle/manifest.json?t=" + System.currentTimeMillis());
        byte[] manifestBytes = fetchBytesWithRetry(manifestUrl, MAX_MANIFEST_BYTES, 10_000, 15_000);
        JSONObject manifest = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
        if (manifest.optInt("schema", 0) != 1) throw new IllegalStateException("界面包清单版本不支持");
        String version = manifest.optString("version", "");
        if (!EtWebBundle.validVersion(version)) throw new IllegalStateException("界面包版本号不合法");
        String zipSha = manifest.optString("sha256", "").toLowerCase(Locale.ROOT);
        long zipSize = manifest.optLong("size", 0);
        if (zipSha.length() != 64 || zipSize <= 0 || zipSize > MAX_ZIP_BYTES) {
            throw new IllegalStateException("界面包校验信息不合法");
        }
        String zipPath = manifest.optString("zipUrl", "/web-bundle/bundle.zip");
        if (!zipPath.startsWith("/") || zipPath.startsWith("//")) {
            throw new IllegalStateException("界面包下载地址不合法");
        }
        JSONObject files = manifest.optJSONObject("files");
        if (files == null || files.length() == 0 || files.length() > MAX_FILES || !files.has("index.html")) {
            throw new IllegalStateException("界面包文件清单不完整");
        }

        String active = EtWebBundle.activeVersion(c);
        if (version.equals(active) && EtWebBundle.isValidBundleDir(EtWebBundle.versionDir(c, version))) {
            EtWebBundle.setLastResult(c, "latest", "");
            EtWebBundle.setLastCheck(c, System.currentTimeMillis());
            return false;
        }
        // 没有热更新缓存时，如果服务器版本和 APK 内置界面一致，直接用内置界面，不重复下载
        if (active.isEmpty() && version.equals(EtWebBundle.bundledVersion(c))) {
            EtWebBundle.setLastResult(c, "latest", "");
            EtWebBundle.setLastCheck(c, System.currentTimeMillis());
            return false;
        }
        if (version.equals(EtWebBundle.failedVersion(c))) {
            EtWebBundle.setLastResult(c, "skipped_failed", "");
            EtWebBundle.setLastCheck(c, System.currentTimeMillis());
            return false;
        }

        File root = EtWebBundle.rootDir(c);
        if (!root.exists() && !root.mkdirs()) throw new IOException("无法创建界面包目录");
        File zipFile = new File(root, ".download-" + version + "-" + System.currentTimeMillis() + ".zip");
        File staging = new File(root, ".staging-" + version + "-" + System.currentTimeMillis());
        try {
            String zipUrl =
                server + zipPath + (zipPath.contains("?") ? "&" : "?") + "v=" + URLEncoder.encode(version, "UTF-8");
            downloadToFile(new URL(zipUrl), zipFile, MAX_ZIP_BYTES, zipSize, 10_000, 15_000);
            if (zipFile.length() != zipSize) throw new IOException("界面包大小不一致");
            if (!zipSha.equals(sha256File(zipFile))) throw new IOException("界面包校验和不一致");
            extractAndVerify(zipFile, staging, files);

            FileOutputStream mark = new FileOutputStream(new File(staging, EtWebBundle.MARKER));
            try {
                mark.write(version.getBytes(StandardCharsets.UTF_8));
            } finally {
                mark.close();
            }
            File finalDir = EtWebBundle.versionDir(c, version);
            if (finalDir.exists()) EtWebBundle.deleteRecursive(finalDir);
            if (!staging.renameTo(finalDir)) throw new IOException("界面包切换失败");
            EtWebBundle.setActiveVersion(c, version);
            EtWebBundle.setLastResult(c, "downloaded", "");
            EtWebBundle.setLastCheck(c, System.currentTimeMillis());
            Log.i(TAG, "web bundle installed: " + version);
            return true;
        } catch (Exception e) {
            EtWebBundle.deleteRecursive(staging);
            EtWebBundle.setLastResult(c, "error", messageOf(e));
            throw e;
        } finally {
            //noinspection ResultOfMethodCallIgnored
            zipFile.delete();
        }
    }

    private static boolean safePath(String name) {
        if (name == null || name.isEmpty() || name.startsWith("/") || name.indexOf('\\') >= 0 || name.indexOf(':') >= 0) {
            return false;
        }
        String[] parts = name.split("/");
        for (String p : parts) {
            if (p.isEmpty() || ".".equals(p) || "..".equals(p)) return false;
        }
        return true;
    }

    private static void extractAndVerify(File zipFile, File stagingDir, JSONObject files) throws Exception {
        if (!stagingDir.mkdirs()) throw new IOException("无法创建临时目录");
        String stagingPrefix = stagingDir.getCanonicalPath() + File.separator;
        Set<String> seen = new HashSet<>();
        long total = 0;
        ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile));
        try {
            byte[] buf = new byte[8192];
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (entry.isDirectory()) {
                    zis.closeEntry();
                    continue;
                }
                if (!safePath(name)) throw new IOException("界面包路径不合法");
                JSONObject expected = files.optJSONObject(name);
                if (expected == null) throw new IOException("界面包包含未声明文件：" + name);
                if (!seen.add(name)) throw new IOException("界面包包含重复文件：" + name);
                long expectedSize = expected.optLong("size", -1);
                String expectedSha = expected.optString("sha256", "");
                File out = new File(stagingDir, name);
                String canonicalOut = out.getCanonicalPath();
                if (!canonicalOut.startsWith(stagingPrefix)) throw new IOException("界面包路径不合法");
                File parent = out.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) throw new IOException("无法创建目录");
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                long size = 0;
                FileOutputStream fos = new FileOutputStream(out);
                try {
                    int n;
                    while ((n = zis.read(buf)) > 0) {
                        size += n;
                        total += n;
                        if (size > MAX_UNZIPPED_BYTES || total > MAX_UNZIPPED_BYTES) {
                            throw new IOException("界面包解压后过大");
                        }
                        fos.write(buf, 0, n);
                        md.update(buf, 0, n);
                    }
                } finally {
                    fos.close();
                }
                if (size != expectedSize) throw new IOException("文件大小不一致：" + name);
                if (!toHex(md.digest()).equalsIgnoreCase(expectedSha)) {
                    throw new IOException("文件校验和不一致：" + name);
                }
                zis.closeEntry();
            }
        } finally {
            try {
                zis.close();
            } catch (Exception ignored) {}
        }
        if (seen.size() != files.length() || !seen.contains("index.html")) {
            throw new IOException("界面包文件不完整");
        }
    }

    private static byte[] fetchBytesWithRetry(URL url, long maxBytes, int connectMs, int readMs) throws Exception {
        Exception last = null;
        for (int attempt = 0; attempt < 4; attempt++) {
            try {
                return fetchBytes(url, maxBytes, connectMs, readMs);
            } catch (Exception e) {
                last = e;
                if (attempt < 3) {
                    try {
                        Thread.sleep(600L * (attempt + 1));
                    } catch (InterruptedException ignored) {
                        break;
                    }
                }
            }
        }
        throw new IOException("界面包清单下载失败：" + messageOf(last), last);
    }

    private static byte[] fetchBytes(URL url, long maxBytes, int connectMs, int readMs) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(connectMs);
        conn.setReadTimeout(readMs);
        conn.setRequestMethod("GET");
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("Accept-Encoding", "identity");
        conn.setRequestProperty("Cache-Control", "no-cache");
        conn.setRequestProperty("User-Agent", "eToe-Android");
        try {
            int code = conn.getResponseCode();
            if (code != 200) throw new IOException("HTTP " + code);
            if (conn.getContentLength() > maxBytes) throw new IOException("响应过大");
            InputStream in = conn.getInputStream();
            try {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                long total = 0;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > maxBytes) throw new IOException("响应过大");
                    bos.write(buf, 0, n);
                }
                return bos.toByteArray();
            } finally {
                in.close();
            }
        } finally {
            conn.disconnect();
        }
    }

    /**
     * 分块下载界面包 zip：每次请求 64KB Range，连接中断 / 超时后保留已写入前缀并从新偏移续传；
     * 连续无进展重试若干次才失败。服务端不支持 Range 时回退整包下载。
     */
    private static void downloadToFile(
        URL url, File dest, long maxBytes, long expectedSize, int connectMs, int readMs
    ) throws Exception {
        RandomAccessFile raf = new RandomAccessFile(dest, "rw");
        try {
            raf.setLength(0);
            long offset = 0;
            int failures = 0;
            boolean rangeSupported = true;
            Exception last = null;
            while (offset < expectedSize) {
                long before = offset;
                long end = Math.min(expectedSize - 1, offset + DOWNLOAD_CHUNK_BYTES - 1);
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(connectMs);
                    conn.setReadTimeout(readMs);
                    conn.setRequestMethod("GET");
                    conn.setRequestProperty("Accept", "application/zip");
                    conn.setRequestProperty("Accept-Encoding", "identity");
                    conn.setRequestProperty("Cache-Control", "no-cache");
                    conn.setRequestProperty("User-Agent", "eToe-Android");
                    conn.setRequestProperty("Range", "bytes=" + offset + "-" + end);
                    int code = conn.getResponseCode();
                    if (code == 206) {
                        long want = end - offset + 1;
                        long got = copyToFile(conn.getInputStream(), raf, offset, want, maxBytes - offset);
                        if (got <= 0) throw new IOException("界面包分块无数据");
                        offset += got;
                        failures = 0;
                    } else if (code == 200) {
                        // 服务端忽略 Range：从头整包下载
                        rangeSupported = false;
                        raf.setLength(0);
                        offset = 0;
                        long got = copyToFile(conn.getInputStream(), raf, 0, expectedSize, maxBytes);
                        if (got <= 0) throw new IOException("界面包无数据");
                        offset = got;
                        failures = 0;
                    } else {
                        throw new IOException("HTTP " + code);
                    }
                } catch (Exception e) {
                    last = e;
                    if (rangeSupported) {
                        // 失败前已经写入的字节是当前 Range 请求的连续前缀：保留并从该偏移继续
                        long fileLen = raf.length();
                        if (fileLen > offset && fileLen <= expectedSize) {
                            offset = fileLen;
                        } else if (fileLen > offset) {
                            raf.setLength(offset);
                        }
                        if (offset > before) {
                            failures = 0;
                        } else {
                            failures++;
                        }
                    } else {
                        raf.setLength(0);
                        offset = 0;
                        failures++;
                    }
                    if (failures >= DOWNLOAD_ATTEMPTS) {
                        throw new IOException(
                            "界面包下载失败（已下载 " + offset + "/" + expectedSize + "）：" + messageOf(last),
                            last
                        );
                    }
                    if (failures > 0) {
                        try {
                            Thread.sleep(400L * failures);
                        } catch (InterruptedException ignored) {
                            break;
                        }
                    }
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
            if (raf.length() != expectedSize) throw new IOException("界面包下载不完整");
        } finally {
            try {
                raf.close();
            } catch (Exception ignored) {}
        }
    }

    /** 从输入流读取最多 limit 字节写入 raf 的 fileOffset 处；返回实际读取字节数 */
    private static long copyToFile(
        InputStream in, RandomAccessFile raf, long fileOffset, long limit, long maxTotal
    ) throws Exception {
        long got = 0;
        try {
            raf.seek(fileOffset);
            byte[] buf = new byte[16384];
            while (got < limit) {
                int want = (int) Math.min(buf.length, limit - got);
                int n = in.read(buf, 0, want);
                if (n < 0) break;
                if (n == 0) continue;
                if (got + n > maxTotal) throw new IOException("界面包过大");
                raf.write(buf, 0, n);
                got += n;
            }
            return got;
        } finally {
            try {
                in.close();
            } catch (Exception ignored) {}
        }
    }

    private static String sha256File(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        FileInputStream in = new FileInputStream(f);
        try {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        } finally {
            in.close();
        }
        return toHex(md.digest());
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return sb.toString();
    }
}
