#!/usr/bin/env node
/**
 * Android 真机热更新验证（ADB 设备）：
 *   安装 APK → 清数据 → 登录 → 等待下载/校验新界面包 → 重启生效 →
 *   校验新资源加载 + webUiReady 心跳（等待 20 秒确认看门狗未回退）→
 *   （默认）篡改新包 index.html 验证 20 秒看门狗自动回退 + 跳过失败版本。
 *
 * 需要连接一台开启 USB 调试的 Android 设备，且 adb shell 可读写 app 私有目录
 * （root / Magisk su / userdebug 均可；脚本会自动尝试直接读写或 su -c）。
 *
 * PowerShell 用法：
 *   $env:ADB="D:\mysoftware\platform-tools-latest-windows\platform-tools\adb.exe"
 *   $env:ETOE_APK="$env:TEMP\etoe-release.apk"
 *   $env:ETOE_USER="admin"; $env:ETOE_PASS="..."   # 建议从凭据文件读入，不要写进仓库
 *   node apps/web/e2e/android-hot-update.mjs
 *
 * 可选环境变量：
 *   ETOE_SERVER=https://etoe.pidexe.eu.org   服务器地址（默认线上）
 *   ETOE_TOTP=123456                         开启 TOTP 时使用
 *   ETOE_SKIP_INSTALL=1                      跳过卸载/安装，直接用设备现有 APK
 *   ETOE_TEST_ROLLBACK=0                     跳过失败回退测试（只测正常热更新）
 *   ETOE_KEEP_APP=1                          结束后保留当前 app 数据（默认 pm clear 退出登录）
 */
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const PKG = "eu.pidexe.etoe";
const ADB = process.env.ADB || "adb";
const SERVER = (process.env.ETOE_SERVER || "https://etoe.pidexe.eu.org").replace(/\/+$/, "");
const APK = process.env.ETOE_APK || "";
const USER = process.env.ETOE_USER || "";
const PASS = process.env.ETOE_PASS || "";
const TOTP = process.env.ETOE_TOTP || "";
const SKIP_INSTALL = process.env.ETOE_SKIP_INSTALL === "1";
const TEST_ROLLBACK = process.env.ETOE_TEST_ROLLBACK !== "0";
const KEEP_APP = process.env.ETOE_KEEP_APP === "1";

let serial = "";
let rootShell = false;
let tmpDir = "";
let activeConn = null;
let admin = null;

const log = (msg) => console.log(`[android-hot-update] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  throw new Error(msg);
};

function run(bin, args, opts = {}) {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 120000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (!opts.allowFail && r.status !== 0) {
    throw new Error(`${bin} ${args.join(" ")} 失败（exit ${r.status}）：${out.trim().slice(-800)}`);
  }
  return { code: r.status ?? 0, out, stdout: r.stdout ?? "" };
}

function adb(args, opts = {}) {
  if (!serial) return run(ADB, args, opts);
  return run(ADB, ["-s", serial, ...args], opts);
}

function sh(command, opts = {}) {
  return adb(["shell", command], opts).stdout.trim();
}

async function waitFor(fn, timeoutMs, intervalMs = 500, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = undefined;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时（${label}，${Math.round(timeoutMs / 1000)}s）`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function parsePrefsXml(xml) {
  const out = {};
  for (const m of xml.matchAll(/<string name="([^"]+)">([^<]*)<\/string>/g)) {
    out[m[1]] = m[2]
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
  }
  for (const m of xml.matchAll(/<long name="([^"]+)" value="([^"]*)"\s*\/>/g)) {
    out[m[1]] = Number(m[2]);
  }
  for (const m of xml.matchAll(/<int name="([^"]+)" value="([^"]*)"\s*\/>/g)) {
    out[m[1]] = Number(m[2]);
  }
  for (const m of xml.matchAll(/<boolean name="([^"]+)" value="([^"]*)"\s*\/>/g)) {
    out[m[1]] = m[2] === "true";
  }
  return out;
}

function readPrefs(name) {
  const file = `/data/data/${PKG}/shared_prefs/${name}.xml`;
  let r = adb(["shell", "cat", file], { allowFail: true });
  if (!r.stdout.includes("<map")) {
    r = adb(["shell", `su -c "cat ${file}"`], { allowFail: true });
  }
  if (!r.stdout.includes("<map")) return {};
  return parsePrefsXml(r.stdout);
}

function readBundlePrefs() {
  return readPrefs("etoe_web_bundles");
}

function writeAppFile(remotePath, content) {
  const local = path.join(tmpDir, "push.bin");
  writeFileSync(local, content);
  adb(["push", local, "/data/local/tmp/etoe-test-push.bin"], { timeout: 30000 });
  const cmd = `cat /data/local/tmp/etoe-test-push.bin > ${remotePath}`;
  if (rootShell) {
    sh(cmd);
  } else {
    sh(`su -c "${cmd}"`);
  }
  sh("rm -f /data/local/tmp/etoe-test-push.bin", { allowFail: true });
}

function logcatUpdater() {
  const r = adb(["logcat", "-d", "-s", "EtWebUpdater:V"], { allowFail: true });
  return r.stdout;
}

function clearLogcat() {
  adb(["logcat", "-c"], { allowFail: true });
}

async function launch() {
  // 真机测试期间保持亮屏并解锁（否则 30 秒息屏后 WebView 暂停，定位器会超时）
  adb(["shell", "input", "keyevent", "KEYCODE_WAKEUP"], { allowFail: true });
  adb(["shell", "wm", "dismiss-keyguard"], { allowFail: true });
  adb(["shell", "svc", "power", "stayon", "true"], { allowFail: true });
  adb(["shell", "am", "start", "-W", "-n", `${PKG}/.MainActivity`], { timeout: 30000 });
}

async function stopApp() {
  adb(["shell", "am", "force-stop", PKG], { allowFail: true });
  if (activeConn) {
    await activeConn.close();
    activeConn = null;
  }
}

async function connectWebView(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    let browser = null;
    let port = 0;
    try {
      const pid = sh(`pidof ${PKG}`).split(/\s+/).find((x) => /^\d+$/.test(x));
      if (!pid) throw new Error("app 尚未启动");
      const unix = sh("cat /proc/net/unix");
      if (!unix.includes(`webview_devtools_remote_${pid}`)) throw new Error("WebView devtools 尚未就绪");
      port = await freePort();
      adb(["forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`]);
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (!res.ok) throw new Error(`devtools HTTP ${res.status}`);
      const list = await res.json();
      const target = list.find((x) => x.type === "page" && x.url.startsWith("https://localhost")) ?? list.find((x) => x.type === "page");
      if (!target) throw new Error("没有找到 WebView 页面");
      if (!target.webSocketDebuggerUrl) throw new Error("WebView 页面缺少调试地址");
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      const ctx = browser.contexts()[0];
      const page = ctx.pages().find((p) => p.url().startsWith("https://localhost")) ?? ctx.pages()[0] ?? (await ctx.waitForEvent("page"));
      const conn = {
        page,
        browser,
        port,
        close: async () => {
          try {
            await browser.close();
          } catch {
            /* 忽略 */
          }
          try {
            adb(["forward", "--remove", `tcp:${port}`], { allowFail: true });
          } catch {
            /* 忽略 */
          }
        },
      };
      activeConn = conn;
      return conn;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (browser) {
        try {
          await browser.close();
        } catch {
          /* 忽略 */
        }
      }
      if (port) adb(["forward", "--remove", `tcp:${port}`], { allowFail: true });
      await sleep(600);
    }
  }
  fail(`连接设备 WebView 调试失败：${lastError}`);
}

async function pageScriptSrc(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('script[type="module"]');
    return el ? el.getAttribute("src") || "" : "";
  });
}

async function waitSidebar(page, timeoutMs, label) {
  try {
    await page.locator(".sidebar").waitFor({ state: "visible", timeout: timeoutMs });
  } catch (e) {
    let text = "";
    let url = "";
    try {
      url = page.url();
      text = (await page.locator("body").innerText({ timeout: 3000 })).replace(/\s+/g, " ").slice(0, 400);
    } catch {
      /* 忽略 */
    }
    throw new Error(`${label} 等待 .sidebar 超时（url=${url}，页面文本=${text}）`);
  }
}

function readApkManifest(apk) {
  if (!apk || !existsSync(apk)) return null;
  const entry = "assets/public/web-bundle/manifest.json";
  const attempts =
    process.platform === "win32"
      ? [
          ["tar", ["-xOf", apk, entry]],
          ["unzip", ["-p", apk, entry]],
        ]
      : [
          ["unzip", ["-p", apk, entry]],
          ["tar", ["-xOf", apk, entry]],
        ];
  for (const [bin, args] of attempts) {
    try {
      const r = spawnSync(bin, args, { encoding: "utf8", timeout: 30000, windowsHide: true });
      if (r.status === 0 && r.stdout && r.stdout.trim().startsWith("{")) {
        return JSON.parse(r.stdout);
      }
    } catch {
      /* 尝试下一个工具 */
    }
  }
  return null;
}

function expectedMainScript(manifest) {
  if (!manifest?.files) return "";
  return Object.keys(manifest.files).find((k) => /^assets\/index-.*\.js$/.test(k)) ?? "";
}

async function fetchServerManifest() {
  const res = await fetch(`${SERVER}/web-bundle/manifest.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) fail(`读取服务器界面包清单失败：HTTP ${res.status}`);
  return await res.json();
}

async function loginAdmin() {
  if (!USER || !PASS) return null;
  try {
    const res = await fetch(`${SERVER}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: USER, password: PASS, ...(TOTP ? { totp: TOTP } : {}) }),
    });
    if (!res.ok) {
      log(`管理员 API 登录失败（跳过设备清理）：HTTP ${res.status}`);
      return null;
    }
    const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
    const sid = cookies
      .map((c) => c.split(";")[0].trim())
      .find((c) => c.startsWith("sid="));
    if (!sid) return null;
    const headers = { Cookie: sid };
    const listDevices = async () => {
      const r = await fetch(`${SERVER}/api/v1/devices`, { headers });
      if (!r.ok) return [];
      return await r.json();
    };
    const before = await listDevices();
    return {
      beforeIds: new Set(before.map((d) => d.id)),
      listDevices,
      revoke: async (id) => {
        await fetch(`${SERVER}/api/v1/devices/${id}`, { method: "DELETE", headers });
      },
      logout: async () => {
        await fetch(`${SERVER}/api/v1/auth/logout`, { method: "POST", headers, body: "{}" });
      },
    };
  } catch (e) {
    log(`管理员 API 会话不可用（跳过设备清理）：${e instanceof Error ? e.message : e}`);
    return null;
  }
}

async function main() {
  if (!APK || !existsSync(APK)) fail("请通过 ETOE_APK 指定存在的 APK 文件路径");
  if (!USER || !PASS) fail("请通过环境变量 ETOE_USER / ETOE_PASS 提供登录账号（勿写入仓库）");
  tmpDir = mkdtempSync(path.join(os.tmpdir(), "etoe-android-hot-"));

  const devices = adb(["devices", "-l"], { allowFail: true }).stdout
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean);
  if (devices.length === 0) fail("没有检测到已授权的 ADB 设备");
  if (devices.length > 1 && !process.env.ANDROID_SERIAL) {
    fail(`检测到多台设备，请设置 ANDROID_SERIAL：\n${devices.join("\n")}`);
  }
  serial = process.env.ANDROID_SERIAL || devices[0].split(/\s+/)[0];
  log(`设备：${devices.find((d) => d.startsWith(serial))}`);
  adb(["shell", "svc", "power", "stayon", "true"], { allowFail: true });

  const uid = Number(sh("id -u"));
  rootShell = uid === 0;
  if (!rootShell) {
    try {
      rootShell = /uid=0/.test(sh("su -c id"));
    } catch {
      rootShell = false;
    }
  }
  log(`adb shell root：${rootShell ? "是" : "否"}`);

  const manifest = await fetchServerManifest();
  const expectedVersion = manifest.version;
  const expectedScript = expectedMainScript(manifest);
  if (!expectedVersion || !expectedScript) fail("服务器 manifest 缺少 version / assets/index-*.js");
  const apkManifest = SKIP_INSTALL ? null : readApkManifest(APK);
  const bundledVersion = apkManifest?.version ?? "";
  const bundledScript = expectedMainScript(apkManifest);
  log(`服务器界面包 ${expectedVersion}（${expectedScript}）；APK 内置 ${bundledVersion || "未知"}${bundledScript ? `（${bundledScript}）` : ""}`);
  if (!SKIP_INSTALL && bundledVersion && bundledVersion === expectedVersion) {
    fail("服务器界面包与 APK 内置版本相同，无法验证下载切换；请部署更新版本或重打 APK 后再测试");
  }

  admin = await loginAdmin();

  if (!SKIP_INSTALL) {
    log("安装 APK（先卸载旧版本以清空数据）");
    adb(["uninstall", PKG], { allowFail: true });
    adb(["install", "-r", APK], { timeout: 180000 });
  }
  adb(["shell", "pm", "clear", PKG], { allowFail: true });
  adb(["shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS"], { allowFail: true });
  adb(["shell", "dumpsys", "deviceidle", "whitelist", `+${PKG}`], { allowFail: true });

  log("首次启动 → 登录（登录后会触发界面包检查）");
  clearLogcat();
  await launch();
  let conn = await connectWebView();
  const loginCard = conn.page.locator(".auth-card");
  await loginCard.waitFor({ state: "visible", timeout: 25000 });
  const inputs = loginCard.locator("input");
  await inputs.nth(0).fill(SERVER);
  await inputs.nth(1).fill(USER);
  await inputs.nth(2).fill(PASS);
  const totpInput = loginCard.locator('input[autocomplete="one-time-code"]');
  if (TOTP && (await totpInput.count())) await totpInput.fill(TOTP);
  await loginCard.locator(".auth-submit").click();
  await waitSidebar(conn.page, 90000, "登录后");
  const nativePrefs = readPrefs("etoe");
  log(
    `登录成功（原生 server=${nativePrefs.server || "未写入"}，device token=${nativePrefs.token ? "已写入" : "未写入"}）`,
  );

  // 受手机网络 / Cloudflare 延迟影响，下载 165KB 可能要几十秒；最长等 3 分钟，
  // 若原生侧已明确报错（last_result=error）则立即失败并打印原因。
  const dlDeadline = Date.now() + 300000;
  let dlError = "";
  while (Date.now() < dlDeadline) {
    const p = readBundlePrefs();
    if (p.active_version === expectedVersion) break;
    if (p.last_result === "error") {
      dlError = p.last_error || "未知错误";
      break;
    }
    if (logcatUpdater().includes(`web bundle installed: ${expectedVersion}`)) break;
    await sleep(800);
  }
  if (dlError) fail(`界面包下载失败：${dlError}`);
  const afterDownload = readBundlePrefs();
  if (afterDownload.active_version !== expectedVersion) {
    fail(
      `等待下载并激活界面包 ${expectedVersion} 超时：prefs=${JSON.stringify(afterDownload)}；logcat=${logcatUpdater().slice(-400)}`,
    );
  }
  if (afterDownload.last_result !== "downloaded" && afterDownload.last_result !== "latest") {
    fail(`下载后 last_result 应为 downloaded/latest，实际 ${afterDownload.last_result}`);
  }
  const bundleDir = `/data/data/${PKG}/files/web-bundles/${expectedVersion}`;
  const ls = sh(`ls -la ${bundleDir}`);
  if (!ls.includes("index.html") || !ls.includes(".ok")) fail(`版本目录文件不完整：\n${ls}`);
  const logs1 = logcatUpdater();
  if (!logs1.includes(`web bundle installed: ${expectedVersion}`)) {
    fail(`logcat 未出现安装日志：\n${logs1.slice(-500)}`);
  }
  log(`下载校验并激活成功：active_version=${expectedVersion}，last_result=downloaded`);
  await stopApp();
  conn = null;

  log("重启 App → 验证加载热更新界面与 webUiReady 心跳（等 22 秒确认看门狗不回退）");
  clearLogcat();
  await launch();
  conn = await connectWebView();
  await waitSidebar(conn.page, 90000, "热更新重启后");
  const scriptHot = await pageScriptSrc(conn.page);
  if (!scriptHot.endsWith(expectedScript)) {
    fail(`重启后加载的脚本不是热更新包：期望 ${expectedScript}，实际 ${scriptHot}`);
  }
  await waitFor(
    () => {
      const p = readBundlePrefs();
      return !p.boot_pending;
    },
    10000,
    300,
    "webUiReady 清除 boot_pending",
  );
  await sleep(22000);
  const afterBoot = readBundlePrefs();
  if (afterBoot.active_version !== expectedVersion) fail(`启动后 active_version 被改动：${JSON.stringify(afterBoot)}`);
  if (afterBoot.failed_version) fail(`20 秒后出现 failed_version：${JSON.stringify(afterBoot)}`);
  if (afterBoot.boot_pending) fail(`webUiReady 后 boot_pending 仍存在：${JSON.stringify(afterBoot)}`);
  if (afterBoot.last_result === "rolled_back") fail("看门狗误判回退");
  const visible = await conn.page.locator(".sidebar").isVisible();
  if (!visible) fail("等待 22 秒后页面不再可见");
  log(`热更新生效验证通过：页面脚本 ${scriptHot}，boot_pending 已清除，20 秒看门狗未回退`);
  await stopApp();
  conn = null;

  if (TEST_ROLLBACK) {
    if (!rootShell) {
      log("当前 adb shell 无法写 app 私有目录，跳过失败回退测试");
    } else {
      log("回退测试：篡改热更新包 index.html 为无心跳页面，验证 20 秒看门狗自动回退内置版本");
      const broken = '<!doctype html><html><head><meta charset="utf-8"><title>broken-bundle</title></head><body>broken-bundle</body></html>';
      writeAppFile(`${bundleDir}/index.html`, broken);
      clearLogcat();
      await launch();
      await waitFor(
        () => {
          const p = readBundlePrefs();
          return p.last_result === "rolled_back" && p.failed_version === expectedVersion && !p.active_version;
        },
        40000,
        500,
        "20 秒看门狗回退",
      );
      const rolled = readBundlePrefs();
      log(`回退成功：last_result=${rolled.last_result}，failed_version=${rolled.failed_version}，active_version 已清空`);
      conn = await connectWebView(15000);
      await sleep(3000);
      const immediateVisible = await conn.page.locator(".sidebar").isVisible().catch(() => false);
      if (immediateVisible) {
        if (bundledScript) {
          const attemptScript = await pageScriptSrc(conn.page);
          log(`看门狗回退后页面已切换：${attemptScript}`);
        }
      } else {
        log("看门狗回退后 3 秒内未看到侧栏，继续用重启验证内置界面");
      }
      await stopApp();
      conn = null;

      log("重启验证回退到内置界面，并重置 last_check 验证跳过失败版本");
      const prefsFile = `/data/data/${PKG}/shared_prefs/etoe_web_bundles.xml`;
      adb(["shell", `sed -i 's/name="last_check" value="[0-9]*"/name="last_check" value="0"/' ${prefsFile}`], {
        allowFail: true,
      });
      clearLogcat();
      await launch();
      conn = await connectWebView();
      await waitSidebar(conn.page, 90000, "回退重启后");
      if (bundledScript) {
        const scriptRollback = await pageScriptSrc(conn.page);
        if (!scriptRollback.endsWith(bundledScript)) {
          fail(`回退重启后应加载内置脚本 ${bundledScript}，实际 ${scriptRollback}`);
        }
        log(`回退重启后页面已加载内置界面：${scriptRollback}`);
      }
      await waitFor(
        () => {
          const p = readBundlePrefs();
          return p.last_result === "skipped_failed";
        },
        30000,
        500,
        "skipped_failed",
      );
      const skipped = readBundlePrefs();
      if (skipped.active_version) fail(`失败版本不应被重新激活：${JSON.stringify(skipped)}`);
      log("失败版本跳过验证通过：last_result=skipped_failed，active_version 保持为空");
      await stopApp();
      conn = null;
    }
  }

  log("全部真机热更新验证通过");
}

try {
  await main();
} catch (e) {
  console.error(`[android-hot-update] 失败：${e instanceof Error ? e.message : e}`);
  try {
    console.error(`[android-hot-update] 诊断 prefs=${JSON.stringify(readBundlePrefs())}`);
    const recent = adb(["logcat", "-d", "-t", "300"], { allowFail: true }).stdout
      .split(/\r?\n/)
      .filter((l) => /EtWebUpdater|EtWebBundle|eu\.pidexe\.etoe|Capacitor/i.test(l))
      .slice(-25)
      .join("\n");
    if (recent) console.error(`[android-hot-update] 诊断 logcat：\n${recent}`);
  } catch {
    /* 忽略 */
  }
  process.exitCode = 1;
} finally {
  if (activeConn) {
    try {
      await activeConn.close();
    } catch {
      /* 忽略 */
    }
    activeConn = null;
  }
  if (rootShell || serial) {
    try {
      adb(["shell", "am", "force-stop", PKG], { allowFail: true });
    } catch {
      /* 忽略 */
    }
  }
  if (admin) {
    try {
      const after = await admin.listDevices();
      let revoked = 0;
      for (const d of after) {
        if (!admin.beforeIds.has(d.id) && d.platform === "android" && d.name === "我的手机") {
          await admin.revoke(d.id);
          revoked++;
        }
      }
      if (revoked > 0) log(`已吊销本次测试创建的手机设备令牌 ${revoked} 个`);
      await admin.logout();
    } catch {
      /* 忽略清理失败 */
    }
  }
  if (serial) {
    adb(["shell", "svc", "power", "stayon", "false"], { allowFail: true });
    if (!KEEP_APP) {
      try {
        adb(["shell", "pm", "clear", PKG], { allowFail: true });
        log("已清空测试 app 数据（设备保持安装但退出登录）");
      } catch {
        /* 忽略 */
      }
    }
  }
  if (tmpDir) {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
  }
}
