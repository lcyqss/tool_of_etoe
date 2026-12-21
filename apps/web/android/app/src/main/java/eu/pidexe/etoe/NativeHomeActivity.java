package eu.pidexe.etoe;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.Dialog;
import android.app.TimePickerDialog;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Android 原生主界面：今日 / 日程 / 收集箱 / 更多。
 * 高频操作在原生层完成，设置、复盘、模板、完整日历等长尾功能通过 MainActivity WebView 打开。
 */
public class NativeHomeActivity extends AppCompatActivity {
    private static final int REQ_NOTIFY = 9101;
    private static final String DEFAULT_SERVER = "https://etoe.pidexe.eu.org";
    private static final String[] TAB_LABELS = { "今日", "日程", "收集箱", "更多" };

    private JSONObject boot = new JSONObject();
    private JSONObject blocksRoot = new JSONObject();
    private String today = "";
    private String selectedDate = "";
    private int tab = 0;
    private boolean syncing = false;
    private boolean loginBusy = false;
    private boolean destroyed = false;
    private String inboxDraft = "";
    private long tempSeq = 0;

    private TextView titleView;
    private TextView subtitleView;
    private TextView loginError;
    private TextView loginBtn;
    private View loginView;
    private View shellView;
    private FrameLayout contentView;
    private LinearLayout bottomNav;
    private LinearLayout focusBar;
    private TextView focusText;
    private final TextView[] tabViews = new TextView[TAB_LABELS.length];

    private EditText loginServer;
    private EditText loginUsername;
    private EditText loginPassword;
    private EditText loginTotp;
    private View loginTotpBox;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean focusRunning = false;
    private long focusStartMs = 0;
    private int focusTargetMinutes = 0;
    private String focusMode = "stopwatch";
    private long focusTaskId = 0;
    private String focusTitle = "";
    private Runnable focusTicker;
    private ConnectivityManager.NetworkCallback networkCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_native_home);
        applyInsets();
        bindViews();
        registerNetworkRetry();
        if (EtStore.token(this).isEmpty()) {
            showLogin();
        } else {
            showShell();
            loadCache();
            render();
            refreshFromServer(true);
        }
    }

    /** 断网恢复后自动补交离线队列并刷新缓存，不用用户手动点同步 */
    private void registerNetworkRetry() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    runOnUiThread(() -> {
                        if (destroyed || EtStore.token(NativeHomeActivity.this).isEmpty()) return;
                        loadCacheKeepingSelection();
                        render();
                        refreshFromServer(false);
                    });
                }
            };
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception ignored) {}
    }

    private void applyInsets() {
        getWindow().setBackgroundDrawable(new ColorDrawable(EtNative.BG));
        View root = findViewById(R.id.native_root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        WindowInsetsControllerCompat ctl = ViewCompat.getWindowInsetsController(root);
        if (ctl != null) {
            ctl.setAppearanceLightStatusBars(true);
            ctl.setAppearanceLightNavigationBars(true);
        }
    }

    private void bindViews() {
        titleView = findViewById(R.id.native_title);
        subtitleView = findViewById(R.id.native_subtitle);
        loginError = findViewById(R.id.login_error);
        loginBtn = findViewById(R.id.login_btn);
        loginView = findViewById(R.id.native_login);
        shellView = findViewById(R.id.native_shell);
        contentView = findViewById(R.id.native_content);
        bottomNav = findViewById(R.id.native_bottom);
        focusBar = findViewById(R.id.native_focus_bar);
        focusText = findViewById(R.id.native_focus_text);
        loginServer = findViewById(R.id.login_server);
        loginUsername = findViewById(R.id.login_username);
        loginPassword = findViewById(R.id.login_password);
        loginTotp = findViewById(R.id.login_totp);
        loginTotpBox = findViewById(R.id.login_totp_box);

        findViewById(R.id.native_web_btn).setOnClickListener(v -> openWeb(""));
        findViewById(R.id.native_add_btn).setOnClickListener(v -> showQuickAdd(tab == 1 && !selectedDate.isEmpty() ? selectedDate : today));
        loginBtn.setOnClickListener(v -> attemptLogin());
        findViewById(R.id.native_focus_stop).setOnClickListener(v -> stopFocus(true, "已结束专注"));

        bottomNav.removeAllViews();
        for (int i = 0; i < TAB_LABELS.length; i++) {
            final int idx = i;
            TextView tv = EtNative.text(this, TAB_LABELS[i], 13, EtNative.MUTED, false);
            tv.setGravity(Gravity.CENTER);
            tv.setClickable(true);
            tv.setFocusable(true);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, EtNative.dp(this, 40), 1f);
            lp.setMargins(EtNative.dp(this, 4), EtNative.dp(this, 10), EtNative.dp(this, 4), EtNative.dp(this, 10));
            tv.setLayoutParams(lp);
            tv.setOnClickListener(v -> {
                if (tab == idx) return;
                tab = idx;
                if (tab == 1 && selectedDate.isEmpty()) selectedDate = today;
                render();
            });
            tabViews[i] = tv;
            bottomNav.addView(tv);
        }
    }

    private void showLogin() {
        loginView.setVisibility(View.VISIBLE);
        shellView.setVisibility(View.GONE);
        focusBar.setVisibility(View.GONE);
        String server = EtStore.server(this);
        loginServer.setText(server.isEmpty() ? DEFAULT_SERVER : server);
        loginUsername.setText(EtStore.username(this));
        loginPassword.setText("");
        loginTotp.setText("");
        loginError.setVisibility(View.GONE);
        loginTotpBox.setVisibility(View.GONE);
        loginBtn.setText("登录");
        loginBusy = false;
    }

    private void showShell() {
        loginView.setVisibility(View.GONE);
        shellView.setVisibility(View.VISIBLE);
        restoreFocusRun();
    }

    private void attemptLogin() {
        if (loginBusy) return;
        String server = loginServer.getText().toString().trim();
        String username = loginUsername.getText().toString().trim();
        String password = loginPassword.getText().toString();
        String totp = loginTotp.getText().toString().trim();
        if (!server.startsWith("http://") && !server.startsWith("https://")) {
            showLoginError("服务器地址要以 http:// 或 https:// 开头");
            return;
        }
        if (username.isEmpty()) {
            showLoginError("请输入用户名");
            return;
        }
        if (password.isEmpty()) {
            showLoginError("请输入密码");
            return;
        }
        loginBusy = true;
        loginError.setVisibility(View.GONE);
        loginBtn.setText("登录中…");
        hideKeyboard();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("username", username);
                body.put("password", password);
                if (!totp.isEmpty()) body.put("totp", totp);
                JSONObject dev = new JSONObject();
                dev.put("name", "Android 手机");
                dev.put("platform", "android");
                body.put("device", dev);
                String raw = EtApi.login(server, body.toString());
                JSONObject root = new JSONObject(raw);
                JSONObject device = root.optJSONObject("device");
                String token = device == null ? "" : device.optString("token", "");
                if (token.isEmpty()) throw new IllegalStateException("服务器没有返回设备令牌");
                String normalized = server.replaceAll("/+$", "").replaceAll("/api/v1$", "").replaceAll("/api$", "");
                EtStore.saveCredentials(getApplicationContext(), normalized, token);
                EtStore.saveUsername(getApplicationContext(), username);
                EtStore.savePlan(getApplicationContext(), "");
                try {
                    EtNotify.ensureChannel(getApplicationContext());
                    EtRealtimeService.start(getApplicationContext());
                    EtSyncWorker.schedule(getApplicationContext(), EtStore.syncMinutes(getApplicationContext()));
                } catch (Exception ignored) {}
                try {
                    EtWebUpdater.checkInBackground(getApplicationContext(), false);
                } catch (Exception ignored) {}
                runOnUiThread(() -> {
                    if (destroyed) return;
                    loginBusy = false;
                    loginBtn.setText("登录");
                    requestNotificationPermission();
                    showShell();
                    loadCache();
                    render();
                    requestBatteryExemptionOnce();
                    refreshFromServer(true);
                });
            } catch (Exception e) {
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    loginBusy = false;
                    loginBtn.setText("登录");
                    if (msg.contains("两步验证") || msg.contains("验证码") || msg.contains("TOTP")) {
                        loginTotpBox.setVisibility(View.VISIBLE);
                    }
                    showLoginError(msg);
                });
            }
        }, "etoe-native-login").start();
    }

    private void showLoginError(String msg) {
        loginError.setText(msg);
        loginError.setVisibility(View.VISIBLE);
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
        }
    }

    private void requestBatteryExemptionOnce() {
        try {
            if (EtStore.token(this).isEmpty() || EtStore.batteryAsked(this)) return;
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
            if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
            EtStore.saveBatteryAsked(this, true);
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            i.setData(Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception ignored) {}
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (EtStore.token(this).isEmpty()) return;
        loadCache();
        render();
        if (!syncing && System.currentTimeMillis() - EtStore.lastSync(this) > 15_000) {
            refreshFromServer(true);
        }
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        stopFocusTicker();
        if (networkCallback != null) {
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
                if (cm != null) cm.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {}
            networkCallback = null;
        }
        super.onDestroy();
    }

    // ---------------- 数据与同步 ----------------

    private void loadCache() {
        try {
            String raw = EtStore.bootstrap(this);
            boot = raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception e) {
            boot = new JSONObject();
        }
        try {
            String raw = EtStore.blocks(this);
            blocksRoot = raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception e) {
            blocksRoot = new JSONObject();
        }
        today = EtNative.str(boot, "today", EtNative.todayKey(this));
        if (selectedDate.isEmpty()) selectedDate = today;
    }

    private void saveLocalCache() {
        try {
            EtStore.saveBootstrap(this, boot.toString());
            JSONObject instances = boot.optJSONObject("instances");
            if (instances != null) EtStore.saveToday(this, instances.toString());
            EtWidgetProvider.refresh(this);
        } catch (Exception ignored) {}
    }

    private void refreshFromServer(boolean showErrors) {
        if (syncing || EtStore.token(this).isEmpty()) return;
        syncing = true;
        updateHeader();
        new Thread(() -> {
            try {
                JSONObject fresh = EtNativeSync.syncNow(getApplicationContext());
                runOnUiThread(() -> {
                    if (destroyed) return;
                    syncing = false;
                    boot = fresh;
                    loadCacheKeepingSelection();
                    render();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "refresh failed: " + e, e);
                final String rawMsg = e.getMessage() == null ? "" : e.getMessage();
                final String msg = EtNative.messageOf(e);
                EtStore.markSync(getApplicationContext(), false, msg);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    syncing = false;
                    if (rawMsg.startsWith("HTTP 401") || rawMsg.startsWith("HTTP 403")) {
                        EtStore.saveCredentials(getApplicationContext(), "", "");
                        EtStore.savePlan(getApplicationContext(), "");
                        EtStore.saveToday(getApplicationContext(), "{}");
                        EtStore.clearNativeCache(getApplicationContext());
                        showLogin();
                        toast("登录已失效，请重新登录");
                        return;
                    }
                    loadCacheKeepingSelection();
                    render();
                    if (showErrors && !msg.contains("还没登录")) toast("离线 · 已显示缓存");
                });
            }
        }, "etoe-native-sync").start();
    }

    private void loadCacheKeepingSelection() {
        String keep = selectedDate;
        loadCache();
        if (keep != null && !keep.isEmpty()) selectedDate = keep;
        try {
            String raw = EtStore.blocks(this);
            blocksRoot = raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception ignored) {}
    }

    private void saveBlocks() {
        try {
            EtStore.saveBlocks(this, blocksRoot.toString());
        } catch (Exception ignored) {}
    }

    private void refreshAfterRemote() {
        new Thread(() -> {
            try {
                JSONObject fresh = EtNativeSync.syncNow(getApplicationContext());
                runOnUiThread(() -> {
                    if (destroyed) return;
                    boot = fresh;
                    loadCacheKeepingSelection();
                    render();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (destroyed) return;
                    toast("已离线保存，稍后自动同步");
                });
            }
        }, "etoe-native-refresh").start();
    }

    /** 写接口已经成功后的刷新：刷新失败不能把同一条写操作再塞进离线队列 */
    private void syncAfterWriteFromBg(String fallbackToast) {
        try {
            JSONObject fresh = EtNativeSync.syncNow(getApplicationContext());
            runOnUiThread(() -> {
                if (destroyed) return;
                boot = fresh;
                loadCacheKeepingSelection();
                render();
            });
        } catch (Exception e) {
            Log.w("EtNativeSync", "post-write refresh failed", e);
            runOnUiThread(() -> {
                if (!destroyed && fallbackToast != null && !fallbackToast.isEmpty()) toast(fallbackToast);
            });
        }
    }

    private long newTempId() {
        tempSeq++;
        return -(Math.abs((System.currentTimeMillis() % 800000000L) * 1000L + tempSeq) + 1);
    }

    private JSONObject findTask(long taskId) {
        JSONArray tasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && t.optLong("id", 0) == taskId) return t;
        }
        return null;
    }

    private JSONArray instances() {
        JSONObject inst = boot.optJSONObject("instances");
        JSONArray arr = inst == null ? null : inst.optJSONArray("items");
        return arr == null ? new JSONArray() : arr;
    }

    private void saveInstances(JSONArray items) {
        try {
            JSONObject inst = boot.optJSONObject("instances");
            if (inst == null) {
                inst = new JSONObject();
                inst.put("today", today);
                boot.put("instances", inst);
            }
            inst.put("items", items);
        } catch (Exception ignored) {}
    }

    private JSONObject bootstrapObject() {
        return boot;
    }

    private String projectName(JSONObject task) {
        if (task == null) return "";
        int pid = task.optInt("projectId", 0);
        if (pid <= 0) return "";
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p != null && p.optInt("id", 0) == pid) return p.optString("name", "");
        }
        return "";
    }

    private String projectColor(JSONObject task) {
        if (task == null) return "#7A776F";
        int pid = task.optInt("projectId", 0);
        if (pid <= 0) return "#7A776F";
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p != null && p.optInt("id", 0) == pid) return p.optString("color", "#7A776F");
        }
        return "#7A776F";
    }

    private void toast(String msg) {
        if (!destroyed) Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
    }

    private void hideKeyboard() {
        try {
            View v = getCurrentFocus();
            if (v != null) {
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(v.getWindowToken(), 0);
            }
        } catch (Exception ignored) {}
    }

    private boolean isNetworkFailure(Throwable e) {
        String m = e == null ? null : e.getMessage();
        if (m == null) return true;
        if (m.startsWith("HTTP ")) return false;
        return true;
    }

    // ---------------- 头部与导航 ----------------

    private void updateHeader() {
        if (titleView == null) return;
        titleView.setText(TAB_LABELS[Math.max(0, Math.min(TAB_LABELS.length - 1, tab))]);
        String sync;
        if (syncing) sync = "同步中…";
        else if (!EtStore.lastError(this).isEmpty()) sync = "离线 · 显示缓存";
        else if (EtStore.lastSync(this) > 0) {
            sync = "已同步 " + new SimpleDateFormat("HH:mm", Locale.US).format(new Date(EtStore.lastSync(this)));
        } else sync = "尚未同步";
        int pending = EtNativeOutbox.count(this) + EtPendingActions.count(this);
        if (pending > 0) sync += " · " + pending + " 项待同步";
        String left = tab == 0 ? EtNative.dateLabel(today, "") : tab == 1 ? "手机优先日程" : tab == 2 ? "随手记下的想法" : "原生主界面 + 网页长尾";
        subtitleView.setText(left + " · " + sync);
        for (int i = 0; i < tabViews.length; i++) {
            TextView tv = tabViews[i];
            if (tv == null) continue;
            boolean on = i == tab;
            tv.setTextColor(on ? EtNative.ACCENT : EtNative.MUTED);
            tv.setTypeface(on ? android.graphics.Typeface.DEFAULT_BOLD : android.graphics.Typeface.DEFAULT);
            tv.setBackgroundResource(on ? R.drawable.native_nav_item_on : 0);
        }
    }

    private void render() {
        if (shellView.getVisibility() != View.VISIBLE) return;
        updateHeader();
        contentView.removeAllViews();
        if (tab == 0) renderToday();
        else if (tab == 1) renderSchedule();
        else if (tab == 2) renderInbox();
        else renderMore();
        updateFocusBar();
    }

    private ScrollView newScroll() {
        ScrollView sv = new ScrollView(this);
        sv.setFillViewport(true);
        sv.setClipToPadding(false);
        sv.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 2), EtNative.dp(this, 14), EtNative.dp(this, 14));
        return sv;
    }

    private LinearLayout newColumn() {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setLayoutParams(new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return col;
    }

    private void addSectionHeader(LinearLayout parent, String title, int count, int color) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(EtNative.dp(this, 4), EtNative.dp(this, 14), EtNative.dp(this, 4), EtNative.dp(this, 7));
        row.setLayoutParams(lp);
        TextView label = EtNative.text(this, title, 13, color, true);
        row.addView(label);
        TextView num = EtNative.text(this, String.valueOf(count), 12, EtNative.MUTED, false);
        LinearLayout.LayoutParams numLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        numLp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
        num.setLayoutParams(numLp);
        row.addView(num);
        parent.addView(row);
    }

    private void addEmptyCard(LinearLayout parent, String text) {
        TextView tv = EtNative.text(this, text, 13, EtNative.MUTED, false);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 22), EtNative.dp(this, 16), EtNative.dp(this, 22));
        tv.setBackgroundResource(R.drawable.native_card);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        tv.setLayoutParams(lp);
        parent.addView(tv);
    }

    // ---------------- 今日 ----------------

    private void renderToday() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();

        // 概览卡
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.native_card_soft);
        card.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 14), EtNative.dp(this, 16), EtNative.dp(this, 14));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
        card.setLayoutParams(clp);

        JSONArray items = instances();
        List<JSONObject> overdue = new ArrayList<>();
        List<JSONObject> pending = new ArrayList<>();
        List<JSONObject> done = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            String st = it.optString("status", "pending");
            String due = it.optString("dueDate", "");
            if ("pending".equals(st)) {
                if (due.compareTo(today) < 0) overdue.add(it);
                else if (due.equals(today)) pending.add(it);
            } else if ("done".equals(st) || "skipped".equals(st)) {
                if (due.equals(today) || (it.optString("doneAt", "").length() > 0 && "done".equals(st) && sameLocalDay(it.optString("doneAt", ""), today))) done.add(it);
            }
        }
        Comparator<JSONObject> byTime = (a, b) -> {
            String ta = EtNative.str(a, "dueAt", "");
            String tb = EtNative.str(b, "dueAt", "");
            return ta.compareTo(tb);
        };
        Collections.sort(overdue, byTime);
        Collections.sort(pending, byTime);
        Collections.sort(done, (a, b) -> EtNative.str(b, "doneAt", "").compareTo(EtNative.str(a, "doneAt", "")));

        TextView date = EtNative.text(this, EtNative.dateLabel(today, ""), 18, EtNative.INK, true);
        card.addView(date);
        TextView stats = EtNative.text(
            this,
            "今天 " + pending.size() + " 件 · 逾期 " + overdue.size() + " 件 · 已完成 " + done.size() + " 件",
            12,
            EtNative.MUTED,
            false
        );
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        stats.setLayoutParams(slp);
        card.addView(stats);

        LinearLayout quickRow = new LinearLayout(this);
        quickRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams qlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qlp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        quickRow.setLayoutParams(qlp);
        TextView quickBtn = pillButton("＋ 快速记一条", true);
        quickBtn.setOnClickListener(v -> showQuickAdd(today));
        quickRow.addView(quickBtn);
        TextView focusBtn = pillButton("开始专注", false);
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        flp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        focusBtn.setLayoutParams(flp);
        focusBtn.setOnClickListener(v -> showFocusDialog());
        quickRow.addView(focusBtn);
        card.addView(quickRow);
        col.addView(card);

        if (boot.length() == 0) {
            addEmptyCard(col, "还没有同步数据。点右上角「网页」登录或稍后重试。");
        }

        if (!overdue.isEmpty()) {
            addSectionHeader(col, "逾期", overdue.size(), EtNative.WARN);
            for (JSONObject it : overdue) addTaskRow(col, it);
        }
        addSectionHeader(col, "今天", pending.size(), EtNative.INK);
        if (pending.isEmpty()) {
            addEmptyCard(col, overdue.isEmpty() ? "今天空着。点右上角 ＋ 记一条。" : "今天没有待办了。");
        } else {
            for (JSONObject it : pending) addTaskRow(col, it);
        }
        if (!done.isEmpty()) {
            addSectionHeader(col, "今天已完成 / 跳过", done.size(), EtNative.MUTED);
            for (JSONObject it : done) addTaskRow(col, it);
        }

        sv.addView(col);
        contentView.addView(sv);
    }

    private boolean sameLocalDay(String iso, String dateKey) {
        String local = EtNative.isoToLocalTime(iso, "yyyy-MM-dd");
        return dateKey.equals(local);
    }

    private TextView pillButton(String text, boolean primary) {
        TextView tv = EtNative.text(this, text, 13, primary ? Color.WHITE : EtNative.INK, primary);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 10), EtNative.dp(this, 12), EtNative.dp(this, 10));
        tv.setBackgroundResource(primary ? R.drawable.native_btn_primary : R.drawable.native_btn_ghost);
        tv.setClickable(true);
        tv.setFocusable(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tv.setLayoutParams(lp);
        return tv;
    }

    // ---------------- 任务行与实例操作 ----------------

    private void addTaskRow(LinearLayout parent, JSONObject inst) {
        long taskId = inst.optLong("taskId", 0);
        JSONObject foundTask = findTask(taskId);
        final JSONObject task = foundTask == null ? new JSONObject() : foundTask;
        long instId = inst.optLong("id", 0);
        String status = inst.optString("status", "pending");
        boolean done = "done".equals(status);
        boolean skipped = "skipped".equals(status);
        boolean overdue = "pending".equals(status) && EtNative.str(inst, "dueDate", "").compareTo(today) < 0;

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackgroundResource(R.drawable.native_card);
        row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 10), EtNative.dp(this, 8), EtNative.dp(this, 10));
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        row.setLayoutParams(rlp);
        row.setClickable(true);
        row.setOnClickListener(v -> showTaskDetail(task));

        TextView check = EtNative.text(this, done ? "✓" : skipped ? "–" : "", 15, done ? Color.WHITE : EtNative.MUTED, true);
        check.setGravity(Gravity.CENTER);
        check.setBackgroundResource(done ? R.drawable.native_circle_on : skipped ? R.drawable.native_circle_skip : R.drawable.native_circle);
        LinearLayout.LayoutParams chlp = new LinearLayout.LayoutParams(EtNative.dp(this, 30), EtNative.dp(this, 30));
        check.setLayoutParams(chlp);
        check.setClickable(true);
        check.setContentDescription(done ? "撤销完成" : "标记完成");
        check.setOnClickListener(v -> toggleInstance(inst, task));
        row.addView(check);

        LinearLayout main = new LinearLayout(this);
        main.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        mlp.setMargins(EtNative.dp(this, 11), 0, EtNative.dp(this, 6), 0);
        main.setLayoutParams(mlp);

        String title = EtNative.str(task, "title", EtNative.str(inst, "title", "未命名任务"));
        TextView titleView = EtNative.text(this, title, 15, done || skipped ? EtNative.MUTED : EtNative.INK, false);
        if (done || skipped) titleView.setPaintFlags(titleView.getPaintFlags() | android.graphics.Paint.STRIKE_THRU_TEXT_FLAG);
        main.addView(titleView);

        StringBuilder meta = new StringBuilder();
        if (task.optLong("id", 0) < 0) meta.append("待同步");
        String pname = projectName(task);
        if (!pname.isEmpty()) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append(pname);
        }
        String dueDate = EtNative.str(inst, "dueDate", "");
        if (!dueDate.isEmpty() && !dueDate.equals(today) && !done && !skipped) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append(EtNative.dateShort(dueDate, today));
        }
        String time = EtNative.str(task, "dueTime", "");
        if (time.isEmpty()) {
            String dueAt = EtNative.str(inst, "dueAt", "");
            if (!dueAt.isEmpty()) time = EtNative.isoToLocalTime(dueAt, "HH:mm");
        }
        if (!time.isEmpty()) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append(time);
        }
        int est = task.optInt("estimateMinutes", 0);
        if (est > 0) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("预计 ").append(EtNative.durationLabel(est));
        }
        JSONArray subtasks = task.optJSONArray("subtasks");
        if (subtasks != null && subtasks.length() > 0) {
            int dn = 0;
            for (int i = 0; i < subtasks.length(); i++) {
                JSONObject s = subtasks.optJSONObject(i);
                if (s != null && s.optBoolean("done", false)) dn++;
            }
            if (meta.length() > 0) meta.append(" · ");
            meta.append("子任务 ").append(dn).append("/").append(subtasks.length());
        }
        String rep = EtNative.repeatLabel(task);
        if (!rep.isEmpty()) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append(rep);
        }
        JSONArray tags = task.optJSONArray("tags");
        if (tags != null) {
            for (int i = 0; i < tags.length() && i < 2; i++) {
                if (meta.length() > 0) meta.append(" · ");
                meta.append("#").append(tags.optString(i, ""));
            }
        }
        if (skipped) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("已跳过");
        }
        TextView metaView = EtNative.text(this, meta.toString(), 11.5f, overdue ? EtNative.WARN : EtNative.MUTED, false);
        LinearLayout.LayoutParams mtlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mtlp.setMargins(0, EtNative.dp(this, 4), 0, 0);
        metaView.setLayoutParams(mtlp);
        metaView.setMaxLines(2);
        metaView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        main.addView(metaView);
        row.addView(main);

        TextView more = EtNative.text(this, "⋯", 20, EtNative.MUTED, false);
        more.setGravity(Gravity.CENTER);
        more.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 34), EtNative.dp(this, 34)));
        more.setClickable(true);
        more.setContentDescription("更多操作");
        more.setOnClickListener(v -> showInstanceActions(inst, task));
        row.addView(more);

        parent.addView(row);
    }

    private List<JSONObject> taskInstances(long taskId) {
        List<JSONObject> list = new ArrayList<>();
        JSONArray arr = instances();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject it = arr.optJSONObject(i);
            if (it != null && it.optLong("taskId", 0) == taskId) list.add(it);
        }
        return list;
    }

    private void toggleInstance(JSONObject inst, JSONObject task) {
        long instId = inst.optLong("id", 0);
        long taskId = inst.optLong("taskId", 0);
        String status = inst.optString("status", "pending");
        boolean wasDone = "done".equals(status);
        boolean wasSkipped = "skipped".equals(status);
        String next;
        if ("done".equals(status)) next = "pending";
        else if ("skipped".equals(status)) next = "pending";
        else next = "done";
        try {
            inst.put("status", next);
            if ("done".equals(next)) inst.put("doneAt", EtNative.isoNow());
            else {
                inst.put("doneAt", JSONObject.NULL);
                inst.put("skipReason", JSONObject.NULL);
            }
        } catch (Exception ignored) {}
        if (taskId < 0) {
            try {
                if ("done".equals(next)) EtNativeOutbox.markTempTaskIntent(this, taskId, "done");
                else EtNativeOutbox.markTempTaskIntent(this, taskId, "");
            } catch (Exception ignored) {}
            saveLocalCache();
            render();
            toast("已更新本地任务，联网后自动同步");
            return;
        }
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                if ("done".equals(next)) EtApi.post(getApplicationContext(), "/instances/" + instId + "/done", "{\"by\":\"android\"}");
                else EtApi.post(getApplicationContext(), "/instances/" + instId + "/undone", "{}");
            } catch (Exception e) {
                Log.w("EtNativeSync", "toggle instance failed", e);
                if (isNetworkFailure(e)) {
                    JSONObject a = EtNativeOutbox.action("done".equals(next) ? "instance-done" : "instance-undone");
                    try {
                        a.put("instanceId", instId);
                    } catch (Exception ignored) {}
                    EtNativeOutbox.enqueue(getApplicationContext(), a);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast(msg);
                        refreshFromServer(false);
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
        }, "etoe-native-toggle").start();
    }

    private void skipInstance(JSONObject inst, JSONObject task) {
        long instId = inst.optLong("id", 0);
        long taskId = inst.optLong("taskId", 0);
        try {
            inst.put("status", "skipped");
            inst.put("skipReason", "user");
        } catch (Exception ignored) {}
        if (taskId < 0) {
            EtNativeOutbox.markTempTaskIntent(this, taskId, "skip");
            saveLocalCache();
            render();
            toast("已跳过，联网后自动同步");
            return;
        }
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                EtApi.post(getApplicationContext(), "/instances/" + instId + "/skip", "{\"reason\":\"user\"}");
            } catch (Exception e) {
                Log.w("EtNativeSync", "skip instance failed", e);
                if (isNetworkFailure(e)) {
                    JSONObject a = EtNativeOutbox.action("instance-skip");
                    try {
                        a.put("instanceId", instId);
                    } catch (Exception ignored) {}
                    EtNativeOutbox.enqueue(getApplicationContext(), a);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast(msg);
                        refreshFromServer(false);
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
        }, "etoe-native-skip").start();
    }

    private void postponeInstance(JSONObject inst, JSONObject task, String date) {
        long instId = inst.optLong("id", 0);
        long taskId = inst.optLong("taskId", 0);
        if (taskId < 0) {
            toast("待同步任务联网后再改期");
            return;
        }
        try {
            inst.put("dueDate", date);
            inst.put("isOverridden", true);
            String time = task.optString("dueTime", "");
            if (time.isEmpty()) time = task.optString("remindAt", "09:00");
            inst.put("dueAt", EtNative.atTimeIso(this, date, time));
        } catch (Exception ignored) {}
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("dueDate", date);
                EtApi.patch(getApplicationContext(), "/instances/" + instId, body.toString());
            } catch (Exception e) {
                Log.w("EtNativeSync", "postpone instance failed", e);
                if (isNetworkFailure(e)) {
                    JSONObject a = EtNativeOutbox.action("instance-postpone");
                    try {
                        a.put("instanceId", instId);
                        a.put("dueDate", date);
                    } catch (Exception ignored) {}
                    EtNativeOutbox.enqueue(getApplicationContext(), a);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast(msg);
                        refreshFromServer(false);
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
        }, "etoe-native-postpone").start();
    }

    private void muteInstance(JSONObject inst, JSONObject task) {
        long instId = inst.optLong("id", 0);
        if (inst.optLong("taskId", 0) < 0) {
            toast("待同步任务联网后再操作");
            return;
        }
        try {
            inst.put("muteUntil", EtNative.isoNow());
        } catch (Exception ignored) {}
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                EtApi.post(getApplicationContext(), "/instances/" + instId + "/mute", "{\"via\":\"native\"}");
            } catch (Exception e) {
                Log.w("EtNativeSync", "mute instance failed", e);
                if (isNetworkFailure(e)) {
                    JSONObject a = EtNativeOutbox.action("instance-mute");
                    try {
                        a.put("instanceId", instId);
                    } catch (Exception ignored) {}
                    EtNativeOutbox.enqueue(getApplicationContext(), a);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast(msg);
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
        }, "etoe-native-mute").start();
    }

    private void showInstanceActions(JSONObject inst, JSONObject task) {
        String status = inst.optString("status", "pending");
        List<String> labels = new ArrayList<>();
        List<Runnable> actions = new ArrayList<>();
        labels.add("编辑任务");
        actions.add(() -> showTaskDetail(task));
        labels.add("开始专注");
        actions.add(() -> startFocusForTask(task));
        if ("pending".equals(status)) {
            String due = inst.optString("dueDate", today);
            String tomorrow = EtNative.addDays(today, 1);
            if (!tomorrow.equals(due)) {
                labels.add("改期到明天（只改这一次）");
                actions.add(() -> postponeInstance(inst, task, tomorrow));
            }
            if (!today.equals(due)) {
                labels.add("改期到今天（只改这一次）");
                actions.add(() -> postponeInstance(inst, task, today));
            }
            labels.add("跳过这次");
            actions.add(() -> skipInstance(inst, task));
            if (today.equals(due)) {
                labels.add("今天不再提醒");
                actions.add(() -> muteInstance(inst, task));
            }
        }
        labels.add("在网页中打开");
        actions.add(() -> openWeb(""));
        showActionSheet(task.optString("title", "任务"), labels, actions);
    }

    private void showActionSheet(String title, List<String> labels, List<Runnable> actions) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackgroundResource(R.drawable.native_sheet);
        box.setPadding(EtNative.dp(this, 18), EtNative.dp(this, 16), EtNative.dp(this, 18), EtNative.dp(this, 18));
        TextView head = EtNative.text(this, title, 13, EtNative.MUTED, true);
        head.setPadding(EtNative.dp(this, 4), 0, 0, EtNative.dp(this, 8));
        box.addView(head);
        final Dialog[] holder = new Dialog[1];
        for (int i = 0; i < labels.size(); i++) {
            final Runnable act = actions.get(i);
            TextView btn = actionRowView(labels.get(i), false);
            btn.setOnClickListener(v -> {
                if (holder[0] != null) holder[0].dismiss();
                act.run();
            });
            box.addView(btn);
        }
        TextView cancel = actionRowView("取消", false);
        cancel.setGravity(Gravity.CENTER);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        box.addView(cancel);
        holder[0] = showSheet(box, 0.0f);
    }

    private TextView actionRowView(String text, boolean danger) {
        TextView tv = EtNative.text(this, text, 15, danger ? EtNative.DANGER : EtNative.INK, false);
        tv.setGravity(Gravity.CENTER_VERTICAL);
        tv.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 13), EtNative.dp(this, 14), EtNative.dp(this, 13));
        tv.setBackgroundResource(R.drawable.native_card);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, EtNative.dp(this, 7));
        tv.setLayoutParams(lp);
        tv.setClickable(true);
        return tv;
    }

    // ---------------- 日程 ----------------

    private void renderSchedule() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();

        HorizontalScrollView hsv = new HorizontalScrollView(this);
        hsv.setHorizontalScrollBarEnabled(false);
        LinearLayout dateRow = new LinearLayout(this);
        dateRow.setOrientation(LinearLayout.HORIZONTAL);
        for (int i = 0; i < 7; i++) {
            final String date = EtNative.addDays(today, i);
            boolean on = date.equals(selectedDate);
            TextView chip = EtNative.text(this, (i == 0 ? "今天" : i == 1 ? "明天" : EtNative.dateShort(date, today)), 12, on ? EtNative.ACCENT : EtNative.INK, on);
            chip.setGravity(Gravity.CENTER);
            chip.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 8), EtNative.dp(this, 14), EtNative.dp(this, 8));
            chip.setBackgroundResource(on ? R.drawable.native_chip_on : R.drawable.native_chip);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, 0, EtNative.dp(this, 7), 0);
            chip.setLayoutParams(lp);
            chip.setClickable(true);
            chip.setOnClickListener(v -> {
                selectedDate = date;
                render();
            });
            dateRow.addView(chip);
        }
        hsv.addView(dateRow);
        col.addView(hsv);

        // 选中日期标题
        TextView dayTitle = EtNative.text(this, EtNative.dateLabel(selectedDate, today), 18, EtNative.INK, true);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.setMargins(EtNative.dp(this, 4), EtNative.dp(this, 14), 0, 0);
        dayTitle.setLayoutParams(dlp);
        col.addView(dayTitle);

        // 时间块
        List<JSONObject> dayBlocks = new ArrayList<>();
        JSONArray blocks = blocksRoot.optJSONArray("blocks");
        if (blocks != null) {
            for (int i = 0; i < blocks.length(); i++) {
                JSONObject b = blocks.optJSONObject(i);
                if (b != null && selectedDate.equals(b.optString("date", ""))) dayBlocks.add(b);
            }
        }
        Collections.sort(dayBlocks, (a, b) -> EtNative.str(a, "startTime", "").compareTo(EtNative.str(b, "startTime", "")));
        addSectionHeader(col, "时间块", dayBlocks.size(), EtNative.MUTED);
        if (dayBlocks.isEmpty()) {
            addEmptyCard(col, "这一天还没有时间块。");
        } else {
            for (JSONObject b : dayBlocks) {
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackgroundResource(R.drawable.native_card);
                row.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 10), EtNative.dp(this, 14), EtNative.dp(this, 10));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(0, 0, 0, EtNative.dp(this, 7));
                row.setLayoutParams(lp);
                TextView time = EtNative.text(
                    this,
                    b.optString("startTime", "") + "–" + b.optString("endTime", ""),
                    12,
                    EtNative.ACCENT,
                    true
                );
                LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(EtNative.dp(this, 92), ViewGroup.LayoutParams.WRAP_CONTENT);
                time.setLayoutParams(tlp);
                row.addView(time);
                row.addView(EtNative.text(this, b.optString("title", "时间块"), 14, EtNative.INK, false));
                col.addView(row);
            }
        }

        // 当天任务
        List<JSONObject> dayInsts = new ArrayList<>();
        JSONArray items = instances();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it != null && selectedDate.equals(it.optString("dueDate", ""))) dayInsts.add(it);
        }
        Collections.sort(dayInsts, (a, b) -> EtNative.str(a, "dueAt", "").compareTo(EtNative.str(b, "dueAt", "")));
        addSectionHeader(col, "任务", dayInsts.size(), EtNative.INK);
        if (dayInsts.isEmpty()) {
            addEmptyCard(col, "这一天没有安排任务。");
        } else {
            for (JSONObject it : dayInsts) addTaskRow(col, it);
        }

        TextView webCal = pillButton("打开完整日历 / 外部订阅（网页）", false);
        LinearLayout.LayoutParams wlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wlp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        webCal.setLayoutParams(wlp);
        webCal.setOnClickListener(v -> openWeb("calendar"));
        col.addView(webCal);

        sv.addView(col);
        contentView.addView(sv);
    }

    // ---------------- 收集箱 ----------------

    private void renderInbox() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();

        LinearLayout capture = new LinearLayout(this);
        capture.setOrientation(LinearLayout.VERTICAL);
        capture.setBackgroundResource(R.drawable.native_card);
        capture.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 14), EtNative.dp(this, 12));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 6));
        capture.setLayoutParams(clp);

        TextView head = EtNative.text(this, "记一条速记", 14, EtNative.INK, true);
        capture.addView(head);
        EditText input = new EditText(this);
        input.setBackgroundResource(R.drawable.native_input);
        input.setHint("想到什么先记下来…");
        input.setTextColor(EtNative.INK);
        input.setHintTextColor(Color.parseColor("#A6A197"));
        input.setTextSize(15);
        input.setMinLines(2);
        input.setMaxLines(4);
        input.setText(inboxDraft);
        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                inboxDraft = s.toString();
            }

            @Override
            public void afterTextChanged(Editable s) {}
        });
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ilp.setMargins(0, EtNative.dp(this, 8), 0, EtNative.dp(this, 8));
        input.setLayoutParams(ilp);
        capture.addView(input);
        TextView saveBtn = pillButton("记下", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        saveBtn.setLayoutParams(slp);
        capture.addView(saveBtn);
        saveBtn.setOnClickListener(v -> {
            String content = input.getText().toString().trim();
            if (content.isEmpty()) {
                toast("先写点内容");
                return;
            }
            inboxDraft = "";
            input.setText("");
            hideKeyboard();
            addInboxItem(content);
        });
        col.addView(capture);

        JSONArray inbox = EtNative.arr(boot, "inbox");
        addSectionHeader(col, "速记", inbox.length(), EtNative.MUTED);
        if (inbox.length() == 0) {
            addEmptyCard(col, "收集箱是空的。");
        } else {
            for (int i = 0; i < inbox.length(); i++) {
                JSONObject item = inbox.optJSONObject(i);
                if (item != null) addInboxRow(col, item);
            }
        }

        sv.addView(col);
        contentView.addView(sv);
    }

    private void addInboxRow(LinearLayout parent, JSONObject item) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.native_card);
        card.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 11), EtNative.dp(this, 14), EtNative.dp(this, 9));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        card.setLayoutParams(clp);

        String content = item.optString("content", "");
        long id = item.optLong("id", 0);
        TextView tv = EtNative.text(this, content, 14.5f, EtNative.INK, false);
        tv.setLineSpacing(EtNative.dp(this, 2), 1f);
        card.addView(tv);

        TextView meta = EtNative.text(
            this,
            (id < 0 ? "待同步 · " : "") + EtNative.isoToLocalTime(item.optString("createdAt", ""), "M月d日 HH:mm"),
            11,
            EtNative.MUTED,
            false
        );
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mlp.setMargins(0, EtNative.dp(this, 5), 0, EtNative.dp(this, 6));
        meta.setLayoutParams(mlp);
        card.addView(meta);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        TextView convert = EtNative.text(this, "转为任务", 12, EtNative.ACCENT, true);
        convert.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 6), EtNative.dp(this, 12), EtNative.dp(this, 6));
        convert.setBackgroundResource(R.drawable.native_chip_on);
        convert.setClickable(true);
        convert.setOnClickListener(v -> convertInbox(item));
        row.addView(convert);
        TextView del = EtNative.text(this, "删除", 12, EtNative.DANGER, false);
        del.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 6), EtNative.dp(this, 8), EtNative.dp(this, 6));
        del.setClickable(true);
        del.setOnClickListener(v -> deleteInbox(item));
        row.addView(del);
        card.addView(row);
        parent.addView(card);
    }

    private void addInboxItem(String content) {
        final long tempId = newTempId();
        // 先本地乐观插入，网络慢时也能立刻看到
        try {
            JSONObject item = new JSONObject();
            item.put("id", tempId);
            item.put("content", content);
            item.put("createdAt", EtNative.isoNow());
            item.put("updatedAt", EtNative.isoNow());
            item.put("convertedAt", JSONObject.NULL);
            JSONArray inbox = EtNative.arr(boot, "inbox");
            JSONArray next = new JSONArray();
            next.put(item);
            for (int i = 0; i < inbox.length(); i++) next.put(inbox.opt(i));
            boot.put("inbox", next);
        } catch (Exception ignored) {}
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("content", content);
                String createdRaw = EtApi.postForString(getApplicationContext(), "/inbox", body.toString());
                JSONObject created = new JSONObject(createdRaw);
                final long realId = created.optLong("id", 0);
                if (realId > 0) {
                    JSONArray inbox = EtNative.arr(boot, "inbox");
                    for (int i = 0; i < inbox.length(); i++) {
                        JSONObject it = inbox.optJSONObject(i);
                        if (it != null && it.optLong("id", 0) == tempId) it.put("id", realId);
                    }
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        saveLocalCache();
                        render();
                    });
                }
            } catch (Exception e) {
                Log.w("EtNativeSync", "inbox create failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject action = EtNativeOutbox.action("inbox-create");
                        action.put("tempId", tempId);
                        action.put("content", content);
                        EtNativeOutbox.enqueue(getApplicationContext(), action);
                        runOnUiThread(() -> {
                            if (!destroyed) toast("已离线记下，联网后自动同步");
                        });
                    } catch (Exception ignored) {}
                } else {
                    removeInboxLocal(tempId);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        saveLocalCache();
                        render();
                        toast(msg);
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
            runOnUiThread(() -> {
                if (!destroyed) toast("已记下");
            });
        }, "etoe-native-inbox").start();
    }

    private void deleteInbox(JSONObject item) {
        final long id = item.optLong("id", 0);
        removeInboxLocal(id);
        saveLocalCache();
        render();
        if (id < 0) {
            EtNativeOutbox.removeTempAction(this, "inbox-create", id);
            return;
        }
        new Thread(() -> {
            try {
                EtApi.delete(getApplicationContext(), "/inbox/" + id);
            } catch (Exception e) {
                Log.w("EtNativeSync", "inbox delete failed", e);
                if (isNetworkFailure(e)) {
                    JSONObject a = EtNativeOutbox.action("inbox-delete");
                    try {
                        a.put("inboxId", id);
                        a.put("hard", false);
                    } catch (Exception ignored) {}
                    EtNativeOutbox.enqueue(getApplicationContext(), a);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已删除，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) {
                            toast(msg);
                            refreshFromServer(false);
                        }
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
        }, "etoe-native-inbox-del").start();
    }

    private void removeInboxLocal(long id) {
        try {
            JSONArray inbox = EtNative.arr(boot, "inbox");
            JSONArray next = new JSONArray();
            for (int i = 0; i < inbox.length(); i++) {
                JSONObject it = inbox.optJSONObject(i);
                if (it != null && it.optLong("id", 0) != id) next.put(it);
            }
            boot.put("inbox", next);
        } catch (Exception ignored) {}
    }

    private void convertInbox(JSONObject item) {
        long id = item.optLong("id", 0);
        String content = item.optString("content", "");
        EtNativeQuickAdd.Parsed parsed = EtNativeQuickAdd.parse(content, today, EtNative.arr(boot, "projects"));
        if (parsed.title == null || parsed.title.trim().isEmpty()) {
            toast("内容里没有可用的任务标题");
            return;
        }
        JSONObject body = EtNativeQuickAdd.toTaskBody(parsed, today, EtNative.arr(boot, "projects"));
        new Thread(() -> {
            try {
                EtApi.post(getApplicationContext(), "/tasks", body.toString());
            } catch (Exception e) {
                Log.w("EtNativeSync", "inbox convert task create failed", e);
                if (isNetworkFailure(e)) {
                    runOnUiThread(() -> {
                        if (!destroyed) toast("离线时先保留在收集箱，联网后再转为任务");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast(msg);
                    });
                }
                return;
            }
            // 任务已经创建成功：清理收集箱条目失败只入队，不再重复创建任务
            if (id > 0) {
                try {
                    EtApi.delete(getApplicationContext(), "/inbox/" + id + "?hard=1");
                } catch (Exception e) {
                    Log.w("EtNativeSync", "inbox convert inbox delete failed", e);
                    if (isNetworkFailure(e)) {
                        try {
                            JSONObject a = EtNativeOutbox.action("inbox-delete");
                            a.put("inboxId", id);
                            a.put("hard", true);
                            EtNativeOutbox.enqueue(getApplicationContext(), a);
                        } catch (Exception ignored) {}
                    }
                }
            } else {
                EtNativeOutbox.removeTempAction(getApplicationContext(), "inbox-create", id);
            }
            removeInboxLocal(id);
            runOnUiThread(() -> {
                if (destroyed) return;
                saveLocalCache();
                render();
            });
            syncAfterWriteFromBg("已转为任务，稍后自动同步");
            runOnUiThread(() -> {
                if (!destroyed) toast("已转为任务");
            });
        }, "etoe-native-inbox-convert").start();
    }

    // ---------------- 更多 ----------------

    private void renderMore() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();

        JSONObject user = boot.optJSONObject("user");
        String username = user != null ? user.optString("username", "") : "";
        if (username.isEmpty()) username = EtStore.username(this);
        LinearLayout profile = new LinearLayout(this);
        profile.setOrientation(LinearLayout.VERTICAL);
        profile.setBackgroundResource(R.drawable.native_card_soft);
        profile.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 14), EtNative.dp(this, 16), EtNative.dp(this, 14));
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        plp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 8));
        profile.setLayoutParams(plp);
        profile.addView(EtNative.text(this, username.isEmpty() ? "已登录" : username, 19, EtNative.INK, true));
        TextView server = EtNative.text(this, EtStore.server(this), 11.5f, EtNative.MUTED, false);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.setMargins(0, EtNative.dp(this, 5), 0, 0);
        server.setLayoutParams(slp);
        profile.addView(server);
        int pending = EtNativeOutbox.count(this) + EtPendingActions.count(this);
        String syncText = EtStore.lastSync(this) > 0
            ? "上次同步 " + new SimpleDateFormat("M月d日 HH:mm", Locale.US).format(new Date(EtStore.lastSync(this)))
            : "尚未同步";
        if (!EtStore.lastError(this).isEmpty()) syncText = "离线 · " + EtStore.lastError(this);
        if (pending > 0) syncText += " · " + pending + " 项待同步";
        profile.addView(EtNative.text(this, syncText, 12, EtNative.MUTED, false));
        col.addView(profile);

        addSectionHeader(col, "专注与回顾", 0, EtNative.MUTED);
        addMoreItem(col, "专注计时", "番茄钟 / 正计时，结束后自动记录", false, v -> showFocusDialog());
        addMoreItem(col, "每日规划与日终收尾", "容量、重点任务、收尾记录（网页视图）", false, v -> openWeb("ritual"));
        addMoreItem(col, "统计与复盘", "周期复盘、专注趋势与历史记录（网页视图）", false, v -> openWeb("stats"));
        addMoreItem(col, "模板新建", "从模板快速创建任务（网页视图）", false, v -> openWeb("templates"));

        addSectionHeader(col, "完整能力", 0, EtNative.MUTED);
        addMoreItem(col, "完整日历 / 外部订阅", "月历、时间块编辑、外部 ICS 日历（网页视图）", false, v -> openWeb("calendar"));
        addMoreItem(col, "回收站", "恢复或彻底删除任务/项目/目标等（网页视图）", false, v -> openWeb("trash"));
        addMoreItem(col, "设置与高级功能", "账号安全、提醒策略、令牌、Webhook、导入导出（网页视图）", false, v -> openWeb("settings"));

        addSectionHeader(col, "同步与权限", 0, EtNative.MUTED);
        addMoreItem(col, "立即同步", "刷新任务、收件箱、日程并补交离线队列", false, v -> refreshFromServer(true));
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            addMoreItem(col, "允许通知", "Android 13+ 需要通知权限才能到点提醒", false, v -> requestNotificationPermission());
        }
        if (Build.VERSION.SDK_INT >= 31) {
            android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
            if (am != null && !am.canScheduleExactAlarms()) {
                addMoreItem(col, "开启精确闹钟", "允许 eToe 使用精确闹钟，避免提醒被系统推迟", false, v -> {
                    try {
                        Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName()));
                        startActivity(i);
                    } catch (Exception e) {
                        toast("请在系统设置中允许精确闹钟");
                    }
                });
            }
        }
        addMoreItem(col, "同步与提醒状态", "原生提醒、小部件与实时连接仍由本机统一维护", false, v -> toast(
            "上次同步：" + (EtStore.lastSync(this) > 0 ? new SimpleDateFormat("HH:mm", Locale.US).format(new Date(EtStore.lastSync(this))) : "尚未")
        ));
        addMoreItem(col, "退出登录", "清除本机令牌和缓存，停止提醒与后台同步", true, v -> confirmLogout());

        TextView foot = EtNative.text(
            this,
            "核心流程已原生化；网页视图用于低频高级功能，并随服务器自动热更新。",
            11.5f,
            EtNative.MUTED,
            false
        );
        foot.setPadding(EtNative.dp(this, 4), EtNative.dp(this, 12), EtNative.dp(this, 4), 0);
        col.addView(foot);

        sv.addView(col);
        contentView.addView(sv);
    }

    private void addMoreItem(LinearLayout parent, String title, String subtitle, boolean danger, View.OnClickListener onClick) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackgroundResource(R.drawable.native_card);
        row.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 11), EtNative.dp(this, 12), EtNative.dp(this, 11));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, EtNative.dp(this, 7));
        row.setLayoutParams(lp);
        row.setClickable(true);
        row.setOnClickListener(onClick);

        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        texts.addView(EtNative.text(this, title, 14.5f, danger ? EtNative.DANGER : EtNative.INK, false));
        TextView sub = EtNative.text(this, subtitle, 11.5f, EtNative.MUTED, false);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.setMargins(0, EtNative.dp(this, 3), 0, 0);
        sub.setLayoutParams(slp);
        texts.addView(sub);
        row.addView(texts);
        row.addView(EtNative.text(this, "›", 20, EtNative.MUTED, false));
        parent.addView(row);
    }

    private void confirmLogout() {
        new AlertDialog.Builder(this)
            .setTitle("退出登录")
            .setMessage("会清除本机令牌和缓存、停止本地提醒与后台同步。服务器上的数据不会受影响。")
            .setNegativeButton("取消", null)
            .setPositiveButton("退出", (d, w) -> logout())
            .show();
    }

    private void logout() {
        stopFocus(false, "");
        EtStore.saveCredentials(this, "", "");
        EtStore.savePlan(this, "");
        EtStore.saveToday(this, "{}");
        EtStore.clearNativeCache(this);
        try {
            EtScheduler.cancelAll(this);
            EtRealtimeService.stop(this);
            EtWidgetProvider.refresh(this);
        } catch (Exception ignored) {}
        boot = new JSONObject();
        blocksRoot = new JSONObject();
        today = EtNative.todayKey(this);
        selectedDate = "";
        inboxDraft = "";
        tab = 0;
        showLogin();
    }

    // ---------------- 快记 / 新任务 ----------------

    private void showQuickAdd(String defaultDate) {
        final String baseDate = defaultDate == null || defaultDate.isEmpty() ? today : defaultDate;
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("快速记一条"));
        EditText input = new EditText(this);
        input.setBackgroundResource(R.drawable.native_input);
        input.setHint("今天 18点 写周报 #工作 90分钟");
        input.setTextColor(EtNative.INK);
        input.setHintTextColor(Color.parseColor("#A6A197"));
        input.setTextSize(16);
        input.setSingleLine(false);
        input.setMaxLines(3);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ilp.setMargins(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 8));
        input.setLayoutParams(ilp);
        box.addView(input);

        TextView preview = EtNative.text(this, "支持：今天/明天、18点/下午3点半、#标签、@项目、90分钟、每天/工作日/每周一、!高", 11.5f, EtNative.MUTED, false);
        preview.setLineSpacing(EtNative.dp(this, 2), 1f);
        box.addView(preview);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        buttons.setLayoutParams(blp);
        TextView inboxBtn = pillButton("记到收集箱", false);
        buttons.addView(inboxBtn);
        TextView addBtn = pillButton("添加任务", true);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        alp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        addBtn.setLayoutParams(alp);
        buttons.addView(addBtn);
        box.addView(buttons);

        Dialog d = showSheet(box, 0.0f);
        input.requestFocus();
        d.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                EtNativeQuickAdd.Parsed p = EtNativeQuickAdd.parse(s.toString(), baseDate, EtNative.arr(boot, "projects"));
                List<String> parts = new ArrayList<>();
                String date = p.date == null || p.date.isEmpty() ? baseDate : p.date;
                parts.add(EtNative.dateLabel(date, today));
                if (p.time != null) parts.add(p.time);
                if (p.estimateMinutes > 0) parts.add("预计 " + EtNative.durationLabel(p.estimateMinutes));
                if (p.priority == 2) parts.add("高优先级");
                if (p.priority == 0) parts.add("低优先级");
                if (p.project != null) parts.add("@" + p.project);
                if (p.repeatType != null) parts.add("循环");
                for (int i = 0; i < p.tags.length(); i++) parts.add("#" + p.tags.optString(i));
                parts.add("标题：" + (p.title.isEmpty() ? "（待填写）" : p.title));
                preview.setText(android.text.TextUtils.join(" · ", parts));
            }

            @Override
            public void afterTextChanged(Editable s) {}
        });

        inboxBtn.setOnClickListener(v -> {
            String content = input.getText().toString().trim();
            if (content.isEmpty()) {
                toast("先写点内容");
                return;
            }
            d.dismiss();
            addInboxItem(content);
        });
        addBtn.setOnClickListener(v -> {
            String raw = input.getText().toString().trim();
            if (raw.isEmpty()) {
                toast("先写点内容");
                return;
            }
            EtNativeQuickAdd.Parsed p = EtNativeQuickAdd.parse(raw, baseDate, EtNative.arr(boot, "projects"));
            if (p.title.isEmpty()) {
                toast("请填写任务标题");
                return;
            }
            if (baseDate.compareTo(today) > 0 && (p.date == null || p.date.isEmpty())) p.date = baseDate;
            JSONObject body = EtNativeQuickAdd.toTaskBody(p, baseDate, EtNative.arr(boot, "projects"));
            d.dismiss();
            createTaskFromBody(body);
        });
    }

    private void createTaskFromBody(JSONObject body) {
        final long tempTaskId = newTempId();
        final long tempInstId = newTempId();
        final String startDate = body.optString("startDate", today);
        final String title = body.optString("title", "");
        final JSONObject tempTask = new JSONObject();
        final JSONObject tempInst = new JSONObject();
        try {
            // 幂等键：网络超时后离线队列重试时，服务端返回已创建的任务而不重复创建
            if (!body.has("clientKey")) body.put("clientKey", "android-" + Math.abs(tempTaskId));
            // 本地乐观任务对象
            tempTask.put("id", tempTaskId);
            tempTask.put("title", title);
            tempTask.put("projectId", body.has("projectId") ? body.optInt("projectId") : JSONObject.NULL);
            tempTask.put("notes", "");
            tempTask.put("priority", body.optInt("priority", 1));
            tempTask.put("tags", body.optJSONArray("tags") == null ? new JSONArray() : body.optJSONArray("tags"));
            tempTask.put("checklist", new JSONArray());
            tempTask.put("kind", body.optString("kind", "once"));
            tempTask.put("startDate", startDate);
            tempTask.put("dueDate", JSONObject.NULL);
            tempTask.put("dueTime", body.has("dueTime") ? body.optString("dueTime") : JSONObject.NULL);
            tempTask.put("remindAt", "09:00");
            tempTask.put("rrule", body.has("rrule") ? body.opt("rrule") : JSONObject.NULL);
            tempTask.put("remindOffsets", new JSONArray().put(0));
            tempTask.put("remindMax", 3);
            tempTask.put("estimateMinutes", body.has("estimateMinutes") ? body.optInt("estimateMinutes") : JSONObject.NULL);
            tempTask.put("pauseUntil", JSONObject.NULL);
            tempTask.put("subtasks", new JSONArray());
            tempTask.put("status", "active");
            tempTask.put("version", 1);
            tempTask.put("effectiveFrom", startDate);
            tempTask.put("createdAt", EtNative.isoNow());
            tempTask.put("updatedAt", EtNative.isoNow());
            JSONArray tasks = EtNative.arr(boot, "tasks");
            JSONArray nextTasks = new JSONArray();
            nextTasks.put(tempTask);
            for (int i = 0; i < tasks.length(); i++) nextTasks.put(tasks.opt(i));
            boot.put("tasks", nextTasks);

            String time = body.has("dueTime") ? body.optString("dueTime") : "09:00";
            tempInst.put("id", tempInstId);
            tempInst.put("taskId", tempTaskId);
            tempInst.put("dueDate", startDate);
            tempInst.put("dueAt", EtNative.atTimeIso(this, startDate, time));
            tempInst.put("status", "pending");
            tempInst.put("doneAt", JSONObject.NULL);
            tempInst.put("skipReason", JSONObject.NULL);
            tempInst.put("snoozeUntil", JSONObject.NULL);
            tempInst.put("snoozeCount", 0);
            tempInst.put("muteUntil", JSONObject.NULL);
            tempInst.put("fireCount", 0);
            tempInst.put("remindCount", 0);
            tempInst.put("promptedAt", JSONObject.NULL);
            tempInst.put("isOverridden", false);
            tempInst.put("movedFrom", new JSONArray());
            tempInst.put("title", title);
            tempInst.put("projectId", tempTask.opt("projectId"));
            tempInst.put("projectName", projectName(tempTask));
            tempInst.put("projectColor", projectColor(tempTask));
            tempInst.put("repeatLabel", EtNative.repeatLabel(tempTask));
            JSONArray items = instances();
            JSONArray nextItems = new JSONArray();
            nextItems.put(tempInst);
            for (int i = 0; i < items.length(); i++) nextItems.put(items.opt(i));
            saveInstances(nextItems);
        } catch (Exception ignored) {}
        inboxDraft = "";
        saveLocalCache();
        render();
        toast("正在保存…");

        new Thread(() -> {
            boolean created = false;
            try {
                EtApi.post(getApplicationContext(), "/tasks", body.toString());
                created = true;
            } catch (Exception e) {
                Log.w("EtNativeSync", "create task failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject action = EtNativeOutbox.action("task-create");
                        action.put("tempId", tempTaskId);
                        action.put("payload", body);
                        EtNativeOutbox.enqueue(getApplicationContext(), action);
                    } catch (Exception ignored) {}
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    removeTempTaskLocal(tempTaskId, tempInstId);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        saveLocalCache();
                        render();
                        toast(msg);
                    });
                }
            }
            if (!created) return;
            try {
                JSONObject fresh = EtNativeSync.syncNow(getApplicationContext());
                runOnUiThread(() -> {
                    if (destroyed) return;
                    boot = fresh;
                    loadCacheKeepingSelection();
                    render();
                    toast("已添加");
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "post-create refresh failed", e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("已添加，稍后自动同步");
                });
            }
        }, "etoe-native-create").start();
    }

    private void removeTempTaskLocal(long taskId, long instId) {
        try {
            JSONArray tasks = EtNative.arr(boot, "tasks");
            JSONArray nt = new JSONArray();
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject t = tasks.optJSONObject(i);
                if (t != null && t.optLong("id", 0) != taskId) nt.put(t);
            }
            boot.put("tasks", nt);
            JSONArray items = instances();
            JSONArray ni = new JSONArray();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it != null && it.optLong("id", 0) != instId) ni.put(it);
            }
            saveInstances(ni);
        } catch (Exception ignored) {}
    }

    // ---------------- 任务详情 ----------------

    private void showTaskDetail(JSONObject task) {
        if (task == null || task.optLong("id", Long.MIN_VALUE) == Long.MIN_VALUE) return;
        final long taskId = task.optLong("id", 0);
        final int originalVersion = task.optInt("version", 1);
        final String originalStart = EtNative.str(task, "startDate", today);
        final String originalDue = EtNative.str(task, "dueDate", "");
        final String originalTime = EtNative.str(task, "dueTime", "");
        final String originalRepeat = EtNative.str(task, "kind", "once") + "|" + (task.optJSONObject("rrule") == null ? "" : task.optJSONObject("rrule").toString());
        final boolean isRecurring = "recurring".equals(task.optString("kind", "once"));

        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("编辑任务"));

        EditText titleInput = inputField("任务标题", EtNative.str(task, "title", ""));
        titleInput.setSingleLine(true);
        box.addView(fieldLabel("标题"));
        box.addView(titleInput);

        // 项目
        box.addView(fieldLabel("项目"));
        final List<String> projectLabels = new ArrayList<>();
        final List<Integer> projectIds = new ArrayList<>();
        projectLabels.add("收件箱（无项目）");
        projectIds.add(0);
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p == null) continue;
            projectLabels.add(p.optString("name", "项目"));
            projectIds.add(p.optInt("id", 0));
        }
        Spinner projectSpinner = spinner(projectLabels);
        int currentProject = task.optInt("projectId", 0);
        int projectIndex = Math.max(0, projectIds.indexOf(currentProject));
        projectSpinner.setSelection(projectIndex);
        box.addView(projectSpinner);

        // 优先级
        box.addView(fieldLabel("优先级"));
        final List<String> priorityLabels = new ArrayList<>();
        priorityLabels.add("低");
        priorityLabels.add("普通");
        priorityLabels.add("高");
        Spinner prioritySpinner = spinner(priorityLabels);
        prioritySpinner.setSelection(Math.max(0, Math.min(2, task.optInt("priority", 1))));
        box.addView(prioritySpinner);

        // 日期
        final String[] startDate = { originalStart };
        final String[] dueDate = { originalDue };
        final String[] dueTime = { originalTime };
        box.addView(fieldLabel("计划日期 / 截止日期"));
        LinearLayout dateRow = new LinearLayout(this);
        dateRow.setOrientation(LinearLayout.HORIZONTAL);
        TextView startBtn = fieldButton(EtNative.dateLabel(startDate[0], today));
        startBtn.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        dateRow.addView(startBtn);
        TextView dueBtn = fieldButton(dueDate[0].isEmpty() ? "截止日期：不设置" : "截止 " + EtNative.dateShort(dueDate[0], today));
        LinearLayout.LayoutParams dulp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        dulp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        dueBtn.setLayoutParams(dulp);
        dateRow.addView(dueBtn);
        box.addView(dateRow);

        LinearLayout quickDates = new LinearLayout(this);
        quickDates.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams qlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qlp.setMargins(0, EtNative.dp(this, 7), 0, 0);
        quickDates.setLayoutParams(qlp);
        String[] quickLabels = { "今天", "明天", "后天" };
        for (int i = 0; i < quickLabels.length; i++) {
            final String d = EtNative.addDays(today, i);
            TextView chip = chipButton(quickLabels[i], startDate[0].equals(d));
            chip.setOnClickListener(v -> {
                startDate[0] = d;
                startBtn.setText(EtNative.dateLabel(d, today));
                if (!dueDate[0].isEmpty() && dueDate[0].compareTo(d) < 0) {
                    dueDate[0] = d;
                    dueBtn.setText("截止 " + EtNative.dateShort(d, today));
                }
            });
            if (i > 0) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
                chip.setLayoutParams(lp);
            }
            quickDates.addView(chip);
        }
        TextView clearDue = cardAction("清除截止");
        clearDue.setOnClickListener(v -> {
            dueDate[0] = "";
            dueBtn.setText("截止日期：不设置");
        });
        quickDates.addView(clearDue);
        box.addView(quickDates);

        startBtn.setOnClickListener(v -> pickDate("选择计划日期", startDate[0], picked -> {
            startDate[0] = picked;
            startBtn.setText(EtNative.dateLabel(picked, today));
        }));
        dueBtn.setOnClickListener(v -> pickDate("选择截止日期", dueDate[0].isEmpty() ? startDate[0] : dueDate[0], picked -> {
            dueDate[0] = picked;
            dueBtn.setText("截止 " + EtNative.dateShort(picked, today));
        }));

        // 时间
        box.addView(fieldLabel("提醒 / 截止时间"));
        LinearLayout timeRow = new LinearLayout(this);
        timeRow.setOrientation(LinearLayout.HORIZONTAL);
        TextView timeBtn = fieldButton(dueTime[0].isEmpty() ? "全天（按默认时刻提醒）" : dueTime[0]);
        timeBtn.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        timeRow.addView(timeBtn);
        TextView allDay = cardAction("全天");
        allDay.setOnClickListener(v -> {
            dueTime[0] = "";
            timeBtn.setText("全天（按默认时刻提醒）");
        });
        timeRow.addView(allDay);
        box.addView(timeRow);
        timeBtn.setOnClickListener(v -> {
            int hh = 9;
            int mm = 0;
            String cur = dueTime[0];
            if (cur != null && cur.matches("\\d{2}:\\d{2}")) {
                hh = EtNative.parseInt(cur.substring(0, 2), 9);
                mm = EtNative.parseInt(cur.substring(3, 5), 0);
            }
            new TimePickerDialog(this, (view, hourOfDay, minute) -> {
                dueTime[0] = String.format(Locale.US, "%02d:%02d", hourOfDay, minute);
                timeBtn.setText(dueTime[0]);
            }, hh, mm, true).show();
        });

        // 预计时长
        box.addView(fieldLabel("预计时长（分钟）"));
        EditText estimate = inputField("1–1440，留空表示不设置", task.has("estimateMinutes") && !task.isNull("estimateMinutes") ? String.valueOf(task.optInt("estimateMinutes", 0)) : "");
        estimate.setInputType(InputType.TYPE_CLASS_NUMBER);
        estimate.setSingleLine(true);
        box.addView(estimate);

        // 循环
        box.addView(fieldLabel("循环"));
        final List<String> repeatLabels = new ArrayList<>();
        final List<String> repeatValues = new ArrayList<>();
        String currentRepeat = EtNative.repeatLabel(task);
        // 先尝试匹配标准选项
        JSONObject rrule = task.optJSONObject("rrule");
        int currentRepeatIdx = 0;
        boolean matched = false;
        if (!"recurring".equals(task.optString("kind", "once")) || rrule == null) {
            matched = true;
            currentRepeatIdx = 0;
        } else if ("daily".equals(rrule.optString("type")) && rrule.optInt("interval", 1) == 1) {
            matched = true;
            currentRepeatIdx = 1;
        } else if ("daily".equals(rrule.optString("type")) && rrule.optInt("interval", 1) == 2) {
            matched = true;
            currentRepeatIdx = 2;
        } else if ("weekly".equals(rrule.optString("type"))) {
            JSONArray d = rrule.optJSONArray("days");
            if (d != null && d.length() == 5 && d.optInt(0, 0) == 1 && d.optInt(1, 0) == 2 && d.optInt(2, 0) == 3 && d.optInt(3, 0) == 4 && d.optInt(4, 0) == 5) {
                matched = true;
                currentRepeatIdx = 3;
            } else if (d != null && d.length() == 1 && d.optInt(0, 0) == 1) {
                matched = true;
                currentRepeatIdx = 4;
            }
        } else if ("monthly".equals(rrule.optString("type"))) {
            int day = EtNative.parseInt(startDate[0].length() >= 10 ? startDate[0].substring(8, 10) : "1", 1);
            if (rrule.optInt("day", 1) == day) {
                matched = true;
                currentRepeatIdx = 5;
            }
        }
        if (!matched) {
            repeatLabels.add("保持当前循环（" + currentRepeat + "）");
            repeatValues.add("keep");
        }
        int offset = repeatLabels.size();
        repeatLabels.add("不循环");
        repeatValues.add("once");
        repeatLabels.add("每天");
        repeatValues.add("daily1");
        repeatLabels.add("每 2 天");
        repeatValues.add("daily2");
        repeatLabels.add("工作日（周一至周五）");
        repeatValues.add("weekday");
        repeatLabels.add("每周一");
        repeatValues.add("weekly1");
        repeatLabels.add("每月同日");
        repeatValues.add("monthly");
        Spinner repeatSpinner = spinner(repeatLabels);
        final int initialRepeatSelection = matched ? currentRepeatIdx + offset : 0;
        repeatSpinner.setSelection(initialRepeatSelection);
        box.addView(repeatSpinner);

        // 子任务
        box.addView(fieldLabel("子任务"));
        final JSONArray subtasks = new JSONArray();
        JSONArray oldSubs = task.optJSONArray("subtasks");
        if (oldSubs != null) {
            for (int i = 0; i < oldSubs.length(); i++) {
                JSONObject s = oldSubs.optJSONObject(i);
                if (s == null) continue;
                try {
                    JSONObject copy = new JSONObject();
                    copy.put("title", s.optString("title", ""));
                    copy.put("done", s.optBoolean("done", false));
                    subtasks.put(copy);
                } catch (Exception ignored) {}
            }
        }
        LinearLayout subBox = new LinearLayout(this);
        subBox.setOrientation(LinearLayout.VERTICAL);
        box.addView(subBox);
        renderSubtaskRows(subBox, subtasks);
        TextView addSub = cardAction("＋ 添加子任务");
        addSub.setOnClickListener(v -> {
            if (subtasks.length() >= 30) {
                toast("子任务最多 30 项");
                return;
            }
            showTextPrompt("添加子任务", "", 80, text -> {
                try {
                    JSONObject s = new JSONObject();
                    s.put("title", text);
                    s.put("done", false);
                    subtasks.put(s);
                    renderSubtaskRows(subBox, subtasks);
                } catch (Exception ignored) {}
            });
        });
        box.addView(addSub);

        // 备注
        box.addView(fieldLabel("备注"));
        EditText notes = inputField("可选", EtNative.str(task, "notes", ""));
        notes.setMinLines(2);
        notes.setMaxLines(4);
        notes.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        box.addView(notes);

        // 操作按钮
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        if (isRecurring) {
            TextView skipNext = cardAction("跳过下一次");
            skipNext.setOnClickListener(v -> {
                skipNextOccurrence(task);
            });
            actions.addView(skipNext);
        }
        boolean paused = "paused".equals(task.optString("status", "active"));
        TextView pauseBtn = cardAction(paused ? "恢复任务" : "暂停");
        pauseBtn.setOnClickListener(v -> togglePauseTask(task, paused));
        actions.addView(pauseBtn);
        box.addView(actions);

        LinearLayout foot = new LinearLayout(this);
        foot.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        flp.setMargins(0, EtNative.dp(this, 14), 0, 0);
        foot.setLayoutParams(flp);
        TextView cancel = pillButton("取消", false);
        foot.addView(cancel);
        TextView save = pillButton("保存", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        foot.addView(save);
        box.addView(foot);

        Dialog d = showSheet(box, 0.9f);
        cancel.setOnClickListener(v -> d.dismiss());
        save.setOnClickListener(v -> {
            String title = titleInput.getText().toString().trim();
            if (title.isEmpty()) {
                toast("标题不能为空");
                return;
            }
            int estimateVal = 0;
            String estRaw = estimate.getText().toString().trim();
            if (!estRaw.isEmpty()) {
                try {
                    estimateVal = Integer.parseInt(estRaw);
                } catch (Exception e) {
                    toast("预计时长要是 1–1440 的整数");
                    return;
                }
                if (estimateVal < 1 || estimateVal > 1440) {
                    toast("预计时长要在 1–1440 分钟之间");
                    return;
                }
            }
            if (!dueDate[0].isEmpty() && dueDate[0].compareTo(startDate[0]) < 0) {
                toast("截止日期不能早于计划日期");
                return;
            }
            try {
                JSONObject body = new JSONObject();
                body.put("title", title);
                body.put("notes", notes.getText().toString().trim());
                int pid = projectIds.get(Math.max(0, projectSpinner.getSelectedItemPosition()));
                if (pid > 0) body.put("projectId", pid);
                else body.put("projectId", JSONObject.NULL);
                body.put("priority", Math.max(0, Math.min(2, prioritySpinner.getSelectedItemPosition())));
                body.put("startDate", startDate[0]);
                if (dueDate[0].isEmpty()) body.put("dueDate", JSONObject.NULL);
                else body.put("dueDate", dueDate[0]);
                if (dueTime[0].isEmpty()) body.put("dueTime", JSONObject.NULL);
                else body.put("dueTime", dueTime[0]);
                if (estimateVal > 0) body.put("estimateMinutes", estimateVal);
                else body.put("estimateMinutes", JSONObject.NULL);
                body.put("subtasks", subtasks);

                int sel = Math.max(0, repeatSpinner.getSelectedItemPosition());
                if (sel != initialRepeatSelection) {
                    String rv = repeatValues.get(sel);
                    if ("once".equals(rv)) {
                        body.put("kind", "once");
                        body.put("rrule", JSONObject.NULL);
                    } else {
                        JSONObject rr = new JSONObject();
                        if ("daily1".equals(rv)) {
                            rr.put("type", "daily");
                            rr.put("interval", 1);
                        } else if ("daily2".equals(rv)) {
                            rr.put("type", "daily");
                            rr.put("interval", 2);
                        } else if ("weekday".equals(rv)) {
                            rr.put("type", "weekly");
                            rr.put("days", new JSONArray().put(1).put(2).put(3).put(4).put(5));
                        } else if ("weekly1".equals(rv)) {
                            rr.put("type", "weekly");
                            rr.put("days", new JSONArray().put(1));
                        } else if ("monthly".equals(rv)) {
                            rr.put("type", "monthly");
                            int day = EtNative.parseInt(startDate[0].length() >= 10 ? startDate[0].substring(8, 10) : "1", 1);
                            rr.put("day", Math.max(1, Math.min(31, day)));
                        }
                        body.put("kind", "recurring");
                        body.put("rrule", rr);
                    }
                }
                String repeatNow = body.has("kind") ? body.optString("kind", "once") + "|" + (body.optJSONObject("rrule") == null ? "" : body.optJSONObject("rrule").toString()) : originalRepeat;
                d.dismiss();
                saveTaskPatch(task, body, originalVersion);
            } catch (Exception e) {
                toast("保存失败：" + EtNative.messageOf(e));
            }
        });
    }

    private EditText inputField(String hint, String value) {
        EditText et = new EditText(this);
        et.setBackgroundResource(R.drawable.native_input);
        et.setHint(hint);
        et.setText(value);
        et.setTextColor(EtNative.INK);
        et.setHintTextColor(Color.parseColor("#A6A197"));
        et.setTextSize(15);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        et.setLayoutParams(lp);
        return et;
    }

    private TextView fieldLabel(String label) {
        TextView tv = EtNative.text(this, label, 12, EtNative.MUTED, false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, EtNative.dp(this, 13), 0, 0);
        tv.setLayoutParams(lp);
        return tv;
    }

    private Spinner spinner(List<String> labels) {
        Spinner sp = new Spinner(this);
        ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, labels);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        sp.setAdapter(adapter);
        sp.setBackgroundResource(R.drawable.native_input);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 46));
        lp.setMargins(0, EtNative.dp(this, 5), 0, 0);
        sp.setLayoutParams(lp);
        return sp;
    }

    private TextView fieldButton(String label) {
        TextView tv = EtNative.text(this, label, 13.5f, EtNative.INK, false);
        tv.setGravity(Gravity.CENTER_VERTICAL);
        tv.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 11), EtNative.dp(this, 10), EtNative.dp(this, 11));
        tv.setBackgroundResource(R.drawable.native_input);
        tv.setClickable(true);
        return tv;
    }

    private TextView chipButton(String label, boolean on) {
        TextView tv = EtNative.text(this, label, 12, on ? EtNative.ACCENT : EtNative.INK, on);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 7), EtNative.dp(this, 12), EtNative.dp(this, 7));
        tv.setBackgroundResource(on ? R.drawable.native_chip_on : R.drawable.native_chip);
        tv.setClickable(true);
        return tv;
    }

    private TextView cardAction(String label) {
        TextView tv = EtNative.text(this, label, 12.5f, EtNative.ACCENT, true);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 9), EtNative.dp(this, 12), EtNative.dp(this, 9));
        tv.setBackgroundResource(R.drawable.native_chip_on);
        tv.setClickable(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
        tv.setLayoutParams(lp);
        return tv;
    }

    private void renderSubtaskRows(LinearLayout box, JSONArray subtasks) {
        box.removeAllViews();
        for (int i = 0; i < subtasks.length(); i++) {
            final int idx = i;
            JSONObject s = subtasks.optJSONObject(i);
            if (s == null) continue;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
            android.widget.CheckBox cb = new android.widget.CheckBox(this);
            cb.setChecked(s.optBoolean("done", false));
            cb.setOnCheckedChangeListener((buttonView, isChecked) -> {
                try {
                    s.put("done", isChecked);
                } catch (Exception ignored) {}
            });
            row.addView(cb);
            TextView title = EtNative.text(this, s.optString("title", ""), 13.5f, EtNative.INK, false);
            title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            row.addView(title);
            TextView del = EtNative.text(this, "×", 18, EtNative.MUTED, false);
            del.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 2), EtNative.dp(this, 4), EtNative.dp(this, 2));
            del.setClickable(true);
            del.setOnClickListener(v -> {
                JSONArray next = new JSONArray();
                for (int j = 0; j < subtasks.length(); j++) {
                    if (j == idx) continue;
                    JSONObject o = subtasks.optJSONObject(j);
                    if (o != null) next.put(o);
                }
                subtasks.remove(0);
                for (int j = 0; j < next.length(); j++) subtasks.put(next.opt(j));
                renderSubtaskRows(box, subtasks);
            });
            row.addView(del);
            box.addView(row);
        }
    }

    private void pickDate(String title, String current, java.util.function.Consumer<String> onPicked) {
        int y = 2026, m = 0, d = 1;
        try {
            String key = current == null || current.length() < 10 ? today : current;
            y = EtNative.parseInt(key.substring(0, 4), 2026);
            m = EtNative.parseInt(key.substring(5, 7), 1) - 1;
            d = EtNative.parseInt(key.substring(8, 10), 1);
        } catch (Exception ignored) {}
        DatePickerDialog dp = new DatePickerDialog(this, (view, year, month, dayOfMonth) -> {
            String picked = String.format(Locale.US, "%04d-%02d-%02d", year, month + 1, dayOfMonth);
            onPicked.accept(picked);
        }, y, m, d);
        dp.setTitle(title);
        dp.show();
    }

    private void showTextPrompt(String title, String initial, int maxLen, java.util.function.Consumer<String> onDone) {
        EditText input = new EditText(this);
        input.setBackgroundResource(R.drawable.native_input);
        input.setText(initial == null ? "" : initial);
        if (maxLen > 0) {
            input.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(maxLen) });
        }
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setPadding(EtNative.dp(this, 20), EtNative.dp(this, 8), EtNative.dp(this, 20), 0);
        wrap.addView(input);
        new AlertDialog.Builder(this)
            .setTitle(title)
            .setView(wrap)
            .setNegativeButton("取消", null)
            .setPositiveButton("确定", (d, w) -> {
                String txt = input.getText().toString().trim();
                if (!txt.isEmpty()) onDone.accept(txt);
            })
            .show();
    }

    private void renderSubtaskRowsPlaceholder() {}

    // ---------------- 任务保存 / 暂停 / 跳过下一次 ----------------

    private void saveTaskPatch(JSONObject task, JSONObject body, int originalVersion) {
        long taskId = task.optLong("id", 0);
        mergeTaskBodyLocal(task, body);
        saveLocalCache();
        render();
        if (taskId < 0) {
            try {
                // 用本地任务重建完整创建 payload
                JSONObject payload = new JSONObject();
                payload.put("title", task.optString("title", ""));
                payload.put("notes", task.optString("notes", ""));
                if (!task.isNull("projectId") && task.optInt("projectId", 0) > 0) payload.put("projectId", task.optInt("projectId", 0));
                payload.put("priority", task.optInt("priority", 1));
                payload.put("tags", task.optJSONArray("tags") == null ? new JSONArray() : task.optJSONArray("tags"));
                payload.put("kind", task.optString("kind", "once"));
                payload.put("startDate", task.optString("startDate", today));
                if (task.has("rrule") && task.optJSONObject("rrule") != null) payload.put("rrule", task.optJSONObject("rrule"));
                if (!task.isNull("dueTime")) payload.put("dueTime", task.optString("dueTime", ""));
                if (!task.isNull("dueDate")) payload.put("dueDate", task.optString("dueDate", ""));
                if (!task.isNull("estimateMinutes")) payload.put("estimateMinutes", task.optInt("estimateMinutes", 0));
                payload.put("subtasks", task.optJSONArray("subtasks") == null ? new JSONArray() : task.optJSONArray("subtasks"));
                EtNativeOutbox.updateTaskCreatePayload(this, taskId, payload);
                toast("已更新本地任务，联网后自动同步");
            } catch (Exception ignored) {}
            return;
        }
        new Thread(() -> {
            try {
                EtApi.patchForString(getApplicationContext(), "/tasks/" + taskId, body.toString(), String.valueOf(originalVersion));
            } catch (Exception e) {
                Log.w("EtNativeSync", "patch task failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action("task-patch");
                        a.put("taskId", taskId);
                        a.put("body", body);
                        EtNativeOutbox.enqueue(getApplicationContext(), a);
                    } catch (Exception ignored) {}
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast(msg);
                        refreshFromServer(false);
                    });
                }
                return;
            }
            syncAfterWriteFromBg("已保存，稍后自动同步");
            runOnUiThread(() -> {
                if (!destroyed) toast("已保存");
            });
        }, "etoe-native-save-task").start();
    }

    private void mergeTaskBodyLocal(JSONObject task, JSONObject body) {
        try {
            if (body.has("title")) task.put("title", body.optString("title", task.optString("title", "")));
            if (body.has("notes")) task.put("notes", body.optString("notes", ""));
            if (body.has("projectId")) {
                if (body.isNull("projectId")) task.put("projectId", JSONObject.NULL);
                else task.put("projectId", body.optInt("projectId", 0));
            }
            if (body.has("priority")) task.put("priority", body.optInt("priority", 1));
            if (body.has("startDate")) task.put("startDate", body.optString("startDate", today));
            if (body.has("dueDate")) task.put("dueDate", body.isNull("dueDate") ? JSONObject.NULL : body.optString("dueDate", ""));
            if (body.has("dueTime")) task.put("dueTime", body.isNull("dueTime") ? JSONObject.NULL : body.optString("dueTime", ""));
            if (body.has("estimateMinutes")) task.put("estimateMinutes", body.isNull("estimateMinutes") ? JSONObject.NULL : body.optInt("estimateMinutes", 0));
            if (body.has("kind")) task.put("kind", body.optString("kind", "once"));
            if (body.has("rrule")) task.put("rrule", body.isNull("rrule") ? JSONObject.NULL : body.optJSONObject("rrule"));
            if (body.has("subtasks")) {
                JSONArray src = body.optJSONArray("subtasks");
                JSONArray out = new JSONArray();
                if (src != null) {
                    for (int i = 0; i < src.length(); i++) {
                        JSONObject s = src.optJSONObject(i);
                        if (s == null) continue;
                        JSONObject copy = new JSONObject();
                        copy.put("title", s.optString("title", ""));
                        copy.put("done", s.optBoolean("done", false));
                        out.put(copy);
                    }
                }
                task.put("subtasks", out);
            }
            task.put("version", task.optInt("version", 1) + 1);
            task.put("updatedAt", EtNative.isoNow());
            long tid = task.optLong("id", 0);
            if (tid > 0) {
                JSONArray items = instances();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it != null && it.optLong("taskId", 0) == tid && "pending".equals(it.optString("status", ""))) {
                        if (body.has("title")) it.put("title", body.optString("title", ""));
                    }
                }
                saveInstances(items);
            }
        } catch (Exception ignored) {}
    }

    private void togglePauseTask(JSONObject task, boolean paused) {
        long taskId = task.optLong("id", 0);
        if (taskId < 0) {
            toast("待同步任务联网后再暂停/恢复");
            return;
        }
        try {
            if (paused) {
                task.put("status", "active");
                task.put("pauseUntil", JSONObject.NULL);
                task.put("effectiveFrom", today);
            } else {
                task.put("status", "paused");
                task.put("pauseUntil", JSONObject.NULL);
            }
        } catch (Exception ignored) {}
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                if (paused) EtApi.post(getApplicationContext(), "/tasks/" + taskId + "/resume", "{}");
                else EtApi.post(getApplicationContext(), "/tasks/" + taskId + "/pause", "{}");
            } catch (Exception e) {
                Log.w("EtNativeSync", "pause task failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action(paused ? "task-resume" : "task-pause");
                        a.put("taskId", taskId);
                        EtNativeOutbox.enqueue(getApplicationContext(), a);
                    } catch (Exception ignored) {}
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast(msg);
                        refreshFromServer(false);
                    });
                }
                return;
            }
            syncAfterWriteFromBg(null);
            runOnUiThread(() -> {
                if (!destroyed) toast(paused ? "已恢复任务" : "已暂停任务");
            });
        }, "etoe-native-pause").start();
    }

    private void skipNextOccurrence(JSONObject task) {
        long taskId = task.optLong("id", 0);
        List<JSONObject> pending = new ArrayList<>();
        for (JSONObject it : taskInstances(taskId)) {
            if ("pending".equals(it.optString("status", "pending"))) pending.add(it);
        }
        Collections.sort(pending, (a, b) -> EtNative.str(a, "dueDate", "").compareTo(EtNative.str(b, "dueDate", "")));
        if (pending.isEmpty()) {
            toast("暂无待办可跳过");
            return;
        }
        skipInstance(pending.get(0), task);
    }

    // ---------------- 专注 ----------------

    private void startFocusForTask(JSONObject task) {
        if (focusRunning) {
            toast("正在专注中，先结束当前专注");
            return;
        }
        focusTaskId = task.optLong("id", 0);
        focusTitle = EtNative.str(task, "title", "专注");
        startFocus("pomodoro", 25, focusTaskId, focusTitle);
    }

    private void startFocus(String mode, int targetMinutes, long taskId, String title) {
        stopFocusTicker();
        focusRunning = true;
        focusStartMs = System.currentTimeMillis();
        focusMode = mode;
        focusTargetMinutes = targetMinutes;
        focusTaskId = taskId;
        focusTitle = title;
        try {
            JSONObject o = new JSONObject();
            o.put("start", focusStartMs);
            o.put("mode", mode);
            o.put("targetMinutes", targetMinutes);
            o.put("taskId", taskId);
            o.put("title", title);
            EtStore.saveFocusRun(this, o.toString());
        } catch (Exception ignored) {}
        focusBar.setVisibility(View.VISIBLE);
        startFocusTicker();
        updateFocusBar();
        toast("专注开始");
    }

    private void restoreFocusRun() {
        if (focusRunning) return;
        try {
            String raw = EtStore.focusRun(this);
            if (raw == null || raw.isEmpty()) return;
            JSONObject o = new JSONObject(raw);
            long start = o.optLong("start", 0);
            if (start <= 0) return;
            focusRunning = true;
            focusStartMs = start;
            focusMode = o.optString("mode", "stopwatch");
            focusTargetMinutes = o.optInt("targetMinutes", 0);
            focusTaskId = o.optLong("taskId", 0);
            focusTitle = o.optString("title", "专注");
            focusBar.setVisibility(View.VISIBLE);
            startFocusTicker();
            updateFocusBar();
        } catch (Exception ignored) {}
    }

    private void startFocusTicker() {
        stopFocusTicker();
        focusTicker = new Runnable() {
            @Override
            public void run() {
                if (!focusRunning || destroyed) return;
                updateFocusBar();
                long elapsed = (System.currentTimeMillis() - focusStartMs) / 1000L;
                if (focusTargetMinutes > 0 && elapsed >= focusTargetMinutes * 60L) {
                    stopFocus(true, "番茄钟完成，已记录专注");
                    return;
                }
                handler.postDelayed(this, 1000);
            }
        };
        handler.post(focusTicker);
    }

    private void stopFocusTicker() {
        if (focusTicker != null) {
            handler.removeCallbacks(focusTicker);
            focusTicker = null;
        }
    }

    private void updateFocusBar() {
        if (!focusRunning) {
            focusBar.setVisibility(View.GONE);
            return;
        }
        focusBar.setVisibility(View.VISIBLE);
        long elapsed = Math.max(0, (System.currentTimeMillis() - focusStartMs) / 1000L);
        String time = String.format(Locale.US, "%02d:%02d", elapsed / 60, elapsed % 60);
        String label = (focusTargetMinutes > 0 ? "番茄 " : "专注 ") + time + (focusTitle.isEmpty() ? "" : " · " + focusTitle);
        focusText.setText(label);
    }

    private void stopFocus(boolean save, String toastMsg) {
        if (!focusRunning && !save) {
            focusBar.setVisibility(View.GONE);
            return;
        }
        long start = focusStartMs;
        String mode = focusMode;
        int target = focusTargetMinutes;
        long taskId = focusTaskId;
        String title = focusTitle;
        boolean wasRunning = focusRunning;
        focusRunning = false;
        stopFocusTicker();
        focusBar.setVisibility(View.GONE);
        try {
            EtStore.saveFocusRun(this, "");
        } catch (Exception ignored) {}
        if (!save || !wasRunning) return;
        long seconds = Math.max(1, (System.currentTimeMillis() - start) / 1000L);
        try {
            JSONObject body = new JSONObject();
            body.put("mode", mode);
            if (target > 0) body.put("targetMinutes", target);
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            body.put("startedAt", f.format(new Date(start)));
            body.put("endedAt", f.format(new Date()));
            body.put("durationSeconds", seconds);
            if (taskId > 0) body.put("taskId", taskId);
            else body.put("title", title == null || title.isEmpty() ? "自由专注" : title);
            new Thread(() -> {
                try {
                    EtApi.post(getApplicationContext(), "/focus/sessions", body.toString());
                } catch (Exception e) {
                    try {
                        JSONObject a = EtNativeOutbox.action("focus-session");
                        a.put("body", body);
                        EtNativeOutbox.enqueue(getApplicationContext(), a);
                    } catch (Exception ignored) {}
                }
            }, "etoe-native-focus-save").start();
            long mins = Math.max(1, Math.round(seconds / 60.0));
            toast(toastMsg == null || toastMsg.isEmpty() ? "已记录专注 " + mins + " 分钟" : toastMsg);
        } catch (Exception ignored) {}
    }

    private void showFocusDialog() {
        if (focusRunning) {
            toast("正在专注中，先结束当前专注");
            return;
        }
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("开始专注"));

        final List<String> modes = new ArrayList<>();
        modes.add("番茄钟 25 分钟");
        modes.add("番茄钟 45 分钟");
        modes.add("正计时");
        Spinner modeSpinner = spinner(modes);
        box.addView(fieldLabel("模式"));
        box.addView(modeSpinner);

        final List<String> taskLabels = new ArrayList<>();
        final List<Long> taskIds = new ArrayList<>();
        taskLabels.add("自由专注");
        taskIds.add(0L);
        JSONArray tasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null || !"active".equals(t.optString("status", "active"))) continue;
            if (taskLabels.size() >= 40) break;
            taskLabels.add(t.optString("title", "任务"));
            taskIds.add(t.optLong("id", 0));
        }
        Spinner taskSpinner = spinner(taskLabels);
        box.addView(fieldLabel("关联任务"));
        box.addView(taskSpinner);

        TextView start = pillButton("开始专注", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.setMargins(0, EtNative.dp(this, 16), 0, 0);
        start.setLayoutParams(slp);
        box.addView(start);
        Dialog d = showSheet(box, 0.0f);
        start.setOnClickListener(v -> {
            int mi = modeSpinner.getSelectedItemPosition();
            String mode = mi == 2 ? "stopwatch" : "pomodoro";
            int target = mi == 1 ? 45 : mi == 0 ? 25 : 0;
            int ti = taskSpinner.getSelectedItemPosition();
            long tid = taskIds.get(Math.max(0, Math.min(taskIds.size() - 1, ti)));
            String title = taskLabels.get(Math.max(0, Math.min(taskLabels.size() - 1, ti)));
            d.dismiss();
            startFocus(mode, target, tid, title);
        });
    }

    // ---------------- 底部弹层工具 ----------------

    private LinearLayout sheetColumn() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackgroundResource(R.drawable.native_sheet);
        int pad = EtNative.dp(this, 20);
        box.setPadding(pad, EtNative.dp(this, 12), pad, EtNative.dp(this, 22));
        return box;
    }

    private TextView sheetHeader(String title) {
        LinearLayout row = new LinearLayout(this);
        // 标题直接在 box 内左对齐展示；关闭依赖点击空白/返回键
        TextView tv = EtNative.text(this, title, 17, EtNative.INK, true);
        tv.setPadding(0, EtNative.dp(this, 6), 0, EtNative.dp(this, 4));
        return tv;
    }

    private Dialog showSheet(View content, float heightFraction) {
        Dialog d = new Dialog(this);
        d.requestWindowFeature(Window.FEATURE_NO_TITLE);
        ScrollView sv = new ScrollView(this);
        sv.setFillViewport(true);
        sv.addView(content, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        d.setContentView(sv);
        Window w = d.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setGravity(Gravity.BOTTOM);
            w.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.dimAmount = 0.35f;
            if (heightFraction > 0f) {
                int screenH = getResources().getDisplayMetrics().heightPixels;
                w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, (int) (screenH * heightFraction));
            }
            w.setAttributes(lp);
            w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        d.show();
        return d;
    }

    // ---------------- 网页长尾 ----------------

    private void openWeb(String route) {
        Intent i = new Intent(this, MainActivity.class);
        i.putExtra("native_route", route == null ? "" : route);
        startActivity(i);
    }
}
