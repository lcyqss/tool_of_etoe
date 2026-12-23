package eu.pidexe.etoe;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.Dialog;
import android.app.TimePickerDialog;
import android.content.ClipData;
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
import android.text.SpannableString;
import android.text.Spanned;
import android.text.TextWatcher;
import android.text.style.ForegroundColorSpan;
import android.util.Log;
import android.view.DragEvent;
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
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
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
 * Android 原生主界面：今日 / 日程 / 收集箱 / 我的。
 * 任务、日程、规划、专注、复盘、模板与外部日历等主流程都在原生层完成。
 */
public class NativeHomeActivity extends AppCompatActivity {
    private static final int REQ_NOTIFY = 9101;
    private static final int REQ_EXPORT_JSON = 9201;
    private static final int REQ_EXPORT_ICS = 9202;
    private static final int REQ_IMPORT_JSON = 9203;
    private String pendingExportContent = "";
    private String pendingExportName = "";
    private volatile boolean updateDownloadCancel = false;
    private String pendingInstallPath = "";
    private static final String DEFAULT_SERVER = "https://etoe.pidexe.eu.org";
    private static final String[] BUILTIN_TAB_KEYS = { "today", "calendar", "inbox", "goals", "history", "trash" };
    private static final String[] DEFAULT_MOBILE_TABS = { "today", "calendar", "inbox" };
    private static final String[] CAL_COLORS = { "#7c5cd6", "#3b6fd4", "#1f8a6d", "#d97706", "#c2410c", "#0e7490" };
    private static final String[] PROJECT_COLORS = { "#3b6fd4", "#7c5cd6", "#1f8a6d", "#d97706", "#c2410c", "#0e7490", "#a16207", "#64748b" };

    private static class NavTab {
        final String key;
        final String label;
        final long viewId;

        NavTab(String key, String label, long viewId) {
            this.key = key;
            this.label = label;
            this.viewId = viewId;
        }
    }

    private static class MonthDragPayload {
        final String kind;
        final long id;
        final String fromDate;

        MonthDragPayload(String kind, long id, String fromDate) {
            this.kind = kind;
            this.id = id;
            this.fromDate = fromDate;
        }
    }

    private JSONObject boot = new JSONObject();
    private JSONObject blocksRoot = new JSONObject();
    private String today = "";
    private String selectedDate = "";
    private String activeTabKey = "today";
    private final List<NavTab> navTabs = new ArrayList<>();
    private final List<TextView> navTabViews = new ArrayList<>();
    private String navSignature = "";
    private View onboardingView;
    private boolean onboardingShowing = false;
    private boolean syncing = false;
    private boolean loginBusy = false;
    private boolean destroyed = false;
    private String inboxDraft = "";
    private long tempSeq = 0;
    private boolean scheduleMonthMode = false;
    private String monthKey = "";
    private JSONObject monthData = new JSONObject();
    private boolean monthLoading = false;
    private boolean calendarBusy = false;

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

    private EditText loginServer;
    private EditText loginUsername;
    private EditText loginPassword;
    private EditText loginTotp;
    private View loginTotpBox;
    private View loginServerBox;
    private TextView loginServerToggle;
    private TextView loginPasskey;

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
        EtNative.applyTheme(this);
        setContentView(R.layout.activity_native_home);
        applyInsets();
        bindViews();
        if (savedInstanceState != null) {
            // 切换深浅色会重建 Activity：保留当前页、选中日期与月历状态
            String savedKey = savedInstanceState.getString("native_active_tab", "today");
            if (savedKey != null && !savedKey.isEmpty()) activeTabKey = savedKey;
            String sd = savedInstanceState.getString("native_selected_date", "");
            if (sd != null && !sd.isEmpty()) selectedDate = sd;
            scheduleMonthMode = savedInstanceState.getBoolean("native_month_mode", false);
            String mk = savedInstanceState.getString("native_month_key", "");
            if (mk != null && !mk.isEmpty()) monthKey = mk;
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (onboardingShowing) {
                    markOnboardingDone();
                    dismissOnboarding();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
        registerNetworkRetry();
        if (EtStore.token(this).isEmpty()) {
            if (onboardingDone()) showLogin();
            else showOnboarding(false);
        } else {
            showShell();
            loadCache();
            render();
            refreshFromServer(true);
        }
        handlePasskeyIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handlePasskeyIntent(intent);
    }

    private void openPasskeyLogin() {
        if (loginBusy) return;
        String server = loginServer.getText().toString().trim();
        if (!server.startsWith("http://") && !server.startsWith("https://")) {
            showLoginError("服务器地址要以 http:// 或 https:// 开头");
            return;
        }
        String normalized = server.replaceAll("/+$", "").replaceAll("/api/v1$", "").replaceAll("/api$", "");
        byte[] rnd = new byte[18];
        new java.security.SecureRandom().nextBytes(rnd);
        String state = android.util.Base64.encodeToString(
            rnd,
            android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING
        );
        EtStore.prefs(this).edit().putString("passkey_state", state).putString("passkey_server", normalized).apply();
        String redirect = android.net.Uri.encode("etoe://auth/callback?state=" + state);
        String url = normalized + "/?passkey=1&redirect=" + redirect;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)));
        } catch (Exception e) {
            showLoginError("无法打开浏览器：" + e.getMessage());
        }
    }

    private void handlePasskeyIntent(Intent intent) {
        if (intent == null) return;
        android.net.Uri data = intent.getData();
        if (
            data == null ||
            !"etoe".equals(data.getScheme()) ||
            !"auth".equals(data.getHost()) ||
            !"/callback".equals(data.getPath())
        ) return;
        String code = data.getQueryParameter("code");
        String state = data.getQueryParameter("state");
        if (code == null || code.isEmpty()) return;
        String savedState = EtStore.prefs(this).getString("passkey_state", "");
        String savedServer = EtStore.prefs(this).getString("passkey_server", "");
        EtStore.prefs(this).edit().remove("passkey_state").remove("passkey_server").apply();
        if (savedState.isEmpty() || state == null || !savedState.equals(state)) {
            if (loginView != null) loginView.setVisibility(View.VISIBLE);
            showLoginError("通行密钥登录回调无效，请重新尝试");
            return;
        }
        String server = savedServer.isEmpty()
            ? (EtStore.server(this).isEmpty() ? DEFAULT_SERVER : EtStore.server(this))
            : savedServer;
        loginBusy = true;
        if (loginPasskey != null) loginPasskey.setText("正在完成通行密钥登录…");
        if (loginView != null) {
            loginView.setVisibility(View.VISIBLE);
            shellView.setVisibility(View.GONE);
            loginError.setVisibility(View.GONE);
        }
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("code", code);
                JSONObject dev = new JSONObject();
                dev.put("name", "Android 手机");
                dev.put("platform", "android");
                body.put("device", dev);
                String raw = EtApi.postAbsolute(server, "/auth/passkey/exchange", body.toString());
                JSONObject root = new JSONObject(raw);
                JSONObject device = root.optJSONObject("device");
                JSONObject user = root.optJSONObject("user");
                String token = device == null ? "" : device.optString("token", "");
                if (token.isEmpty()) throw new IllegalStateException("服务器没有返回设备令牌");
                String username = user == null ? "" : user.optString("username", "");
                EtStore.saveCredentials(getApplicationContext(), server, token);
                EtStore.saveDeviceId(getApplicationContext(), device.optLong("id", 0));
                if (!username.isEmpty()) EtStore.saveUsername(getApplicationContext(), username);
                EtStore.savePlan(getApplicationContext(), "");
                try {
                    EtNotify.ensureChannel(getApplicationContext());
                    EtRealtimeService.start(getApplicationContext());
                    EtSyncWorker.schedule(getApplicationContext(), EtStore.syncMinutes(getApplicationContext()));
                } catch (Exception ignored) {}
                runOnUiThread(() -> {
                    if (destroyed) return;
                    loginBusy = false;
                    if (loginPasskey != null) loginPasskey.setText("使用通行密钥登录");
                    if (onboardingShowing) {
                        markOnboardingDone();
                        dismissOnboarding();
                    }
                    requestNotificationPermission();
                    showShell();
                    loadCache();
                    render();
                    requestBatteryExemptionOnce();
                    refreshFromServer(true);
                    toast("已通过通行密钥登录");
                });
            } catch (Exception e) {
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    loginBusy = false;
                    if (loginPasskey != null) loginPasskey.setText("使用通行密钥登录");
                    showLoginError(msg);
                });
            }
        }, "etoe-passkey-exchange").start();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString("native_active_tab", activeTabKey);
        outState.putString("native_selected_date", selectedDate);
        outState.putBoolean("native_month_mode", scheduleMonthMode);
        outState.putString("native_month_key", monthKey);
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
        getWindow().setStatusBarColor(EtNative.BG);
        getWindow().setNavigationBarColor(EtNative.CARD);
        View root = findViewById(R.id.native_root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        WindowInsetsControllerCompat ctl = ViewCompat.getWindowInsetsController(root);
        if (ctl != null) {
            ctl.setAppearanceLightStatusBars(!EtNative.DARK);
            ctl.setAppearanceLightNavigationBars(!EtNative.DARK);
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
        loginServerBox = findViewById(R.id.login_server_box);
        loginServerToggle = findViewById(R.id.login_server_toggle);
        loginPasskey = findViewById(R.id.login_passkey);
        loginPasskey.setOnClickListener(v -> openPasskeyLogin());

        loginServerToggle.setOnClickListener(v -> {
            boolean show = loginServerBox.getVisibility() != View.VISIBLE;
            if (show) {
                loginServerBox.setVisibility(View.VISIBLE);
                loginServerToggle.setText("收起并使用默认服务器");
                loginServer.requestFocus();
            } else {
                loginServerBox.setVisibility(View.GONE);
                loginServer.setText(DEFAULT_SERVER);
                loginServerToggle.setText("使用其他服务器");
                hideKeyboard();
            }
        });
        findViewById(R.id.native_search_btn).setOnClickListener(v -> showGlobalSearch());
        findViewById(R.id.native_add_btn).setOnClickListener(v -> showQuickAdd("calendar".equalsIgnoreCase(currentNavTab().key) && !selectedDate.isEmpty() ? selectedDate : today));
        loginBtn.setOnClickListener(v -> attemptLogin());
        findViewById(R.id.native_focus_stop).setOnClickListener(v -> stopFocus(true, "已结束专注"));
    }

    private void showLogin() {
        loginView.setVisibility(View.VISIBLE);
        shellView.setVisibility(View.GONE);
        focusBar.setVisibility(View.GONE);
        String server = EtStore.server(this);
        String effectiveServer = server.isEmpty() ? DEFAULT_SERVER : server;
        loginServer.setText(effectiveServer);
        boolean customServer = !effectiveServer.equals(DEFAULT_SERVER);
        loginServerBox.setVisibility(customServer ? View.VISIBLE : View.GONE);
        loginServerToggle.setText(customServer ? "收起并使用默认服务器" : "使用其他服务器");
        loginUsername.setText(EtStore.username(this));
        loginPassword.setText("");
        loginTotp.setText("");
        loginError.setVisibility(View.GONE);
        loginTotpBox.setVisibility(View.GONE);
        loginBtn.setText("登录");
        loginPasskey.setText("使用通行密钥登录");
        loginPasskey.setVisibility(View.VISIBLE);
        loginBusy = false;
    }

    private boolean onboardingDone() {
        return EtStore.prefs(this).getBoolean("onboarding_done", false);
    }

    private void markOnboardingDone() {
        EtStore.prefs(this).edit().putBoolean("onboarding_done", true).apply();
    }

    private void dismissOnboarding() {
        if (onboardingView != null) {
            ViewGroup parent = (ViewGroup) onboardingView.getParent();
            if (parent != null) parent.removeView(onboardingView);
        }
        onboardingView = null;
        onboardingShowing = false;
        if (EtStore.token(this).isEmpty()) {
            showLogin();
        } else {
            shellView.setVisibility(View.VISIBLE);
            render();
        }
    }

    /** 首次启动引导页：介绍自托管、今日重点、日程与离线能力；也可从「关于」重新查看 */
    private void showOnboarding(boolean fromSettings) {
        if (onboardingShowing) return;
        onboardingShowing = true;
        boolean loggedIn = !EtStore.token(this).isEmpty();
        if (!loggedIn) loginView.setVisibility(View.INVISIBLE);
        else shellView.setVisibility(View.INVISIBLE);
        ScrollView sv = new ScrollView(this);
        sv.setFillViewport(true);
        sv.setBackgroundColor(EtNative.BG);
        sv.setClickable(true);
        sv.setFocusable(true);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(EtNative.dp(this, 24), EtNative.dp(this, 24), EtNative.dp(this, 24), EtNative.dp(this, 28));
        col.setLayoutParams(new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout topRow = new LinearLayout(this);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        topRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView brand = EtNative.text(this, "eToe", 18, EtNative.ACCENT, true);
        brand.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        topRow.addView(brand);
        TextView skip = chipButton("跳过", false);
        skip.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 7), EtNative.dp(this, 16), EtNative.dp(this, 7));
        skip.setOnClickListener(v -> {
            markOnboardingDone();
            dismissOnboarding();
        });
        topRow.addView(skip);
        col.addView(topRow);

        TextView heroTitle = EtNative.text(this, "把今天过明白", 30, EtNative.INK, true);
        heroTitle.setPadding(0, EtNative.dp(this, 30), 0, 0);
        col.addView(heroTitle);
        TextView heroSub = EtNative.text(this, "自托管个人执行与时间管理", 14.5f, EtNative.MUTED, false);
        heroSub.setPadding(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 22));
        col.addView(heroSub);

        String[][] features = {
            { "🔒", "只属于你的服务器", "任务、日程、复盘与账号数据都保存在你自己的 eToe 服务器，不经过第三方云端。" },
            { "✓", "先做今天最重要的事", "今日任务、每日规划与日终收尾，帮你从待办里挑出重点并专注完成。" },
            { "▦", "日程、时间块与提醒", "把任务排进日程时间块，到点提醒；也支持外部日历订阅只读展示。" },
            { "⇅", "离线也能记一条", "断网时照常完成任务、快速记一条，联网后自动补交同步。" }
        };
        for (String[] f : features) {
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.HORIZONTAL);
            card.setBackgroundResource(R.drawable.native_card);
            card.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 13), EtNative.dp(this, 14), EtNative.dp(this, 13));
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.setMargins(0, 0, 0, EtNative.dp(this, 10));
            card.setLayoutParams(clp);
            TextView icon = EtNative.text(this, f[0], 18, EtNative.ACCENT, true);
            icon.setGravity(Gravity.CENTER);
            icon.setBackground(EtNative.rounded(EtNative.ACCENT_WEAK, Color.TRANSPARENT, EtNative.dp(this, 12)));
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(EtNative.dp(this, 40), EtNative.dp(this, 40));
            icon.setLayoutParams(ilp);
            card.addView(icon);
            LinearLayout texts = new LinearLayout(this);
            texts.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            tlp.setMargins(EtNative.dp(this, 12), 0, 0, 0);
            texts.setLayoutParams(tlp);
            texts.addView(EtNative.text(this, f[1], 14.5f, EtNative.INK, true));
            TextView desc = EtNative.text(this, f[2], 12, EtNative.MUTED, false);
            desc.setLineSpacing(EtNative.dp(this, 2), 1f);
            desc.setPadding(0, EtNative.dp(this, 4), 0, 0);
            texts.addView(desc);
            card.addView(texts);
            col.addView(card);
        }

        TextView privacy = EtNative.text(this, "数据保存在你连接的服务器；可随时在设置中导出备份、查看隐私政策或自助注销账号。", 11.5f, EtNative.MUTED, false);
        privacy.setLineSpacing(EtNative.dp(this, 2), 1f);
        privacy.setPadding(0, EtNative.dp(this, 6), 0, EtNative.dp(this, 18));
        col.addView(privacy);

        TextView start = pillButton(loggedIn ? "继续使用" : "开始使用", true);
        start.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 48)));
        start.setOnClickListener(v -> {
            markOnboardingDone();
            dismissOnboarding();
        });
        col.addView(start);
        if (!fromSettings) {
            TextView foot = EtNative.text(this, "登录页默认使用内置服务器，也可切换到其他自托管地址", 11, EtNative.MUTED, false);
            foot.setGravity(Gravity.CENTER);
            foot.setPadding(0, EtNative.dp(this, 12), 0, 0);
            col.addView(foot);
        }

        sv.addView(col);
        onboardingView = sv;
        FrameLayout root = findViewById(R.id.native_root);
        root.addView(sv, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void showShell() {
        loginView.setVisibility(View.GONE);
        shellView.setVisibility(View.VISIBLE);
        restoreFocusRun();
        try {
            EtRealtimeService.start(getApplicationContext());
            EtSyncWorker.schedule(getApplicationContext(), EtStore.syncMinutes(getApplicationContext()));
        } catch (Exception ignored) {}
        checkAppUpdate(false);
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
                body.put("timezone", java.util.TimeZone.getDefault().getID());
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
                EtStore.saveDeviceId(getApplicationContext(), device.optLong("id", 0));
                EtStore.saveUsername(getApplicationContext(), username);
                EtStore.savePlan(getApplicationContext(), "");
                try {
                    EtNotify.ensureChannel(getApplicationContext());
                    EtRealtimeService.start(getApplicationContext());
                    EtSyncWorker.schedule(getApplicationContext(), EtStore.syncMinutes(getApplicationContext()));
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
        if (!pendingInstallPath.isEmpty()) {
            boolean canInstall = Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
            if (canInstall) {
                String path = pendingInstallPath;
                pendingInstallPath = "";
                File apk = new File(path);
                if (apk.exists()) installDownloadedApk(apk);
            }
        }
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
        if (monthKey.isEmpty()) monthKey = today.substring(0, Math.min(7, today.length()));
        String storedMonthKey = EtStore.monthKey(this);
        if (monthKey.equals(storedMonthKey)) {
            try {
                String rawMonth = EtStore.monthData(this);
                if (!rawMonth.isEmpty()) monthData = new JSONObject(rawMonth);
            } catch (Exception ignored) {}
        }
    }

    private void saveLocalCache() {
        try {
            EtStore.saveBootstrap(this, boot.toString());
            JSONObject instances = boot.optJSONObject("instances");
            if (instances != null) EtStore.saveToday(this, instances.toString());
            if (monthData.length() > 0 && !monthKey.isEmpty()) {
                EtStore.saveMonth(this, monthKey, monthData.toString());
            }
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
            if (monthData.length() > 0 && !monthKey.isEmpty()) {
                EtStore.saveMonth(this, monthKey, monthData.toString());
            }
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

    private static String builtinTabLabel(String key) {
        if ("today".equals(key)) return "今日";
        if ("calendar".equals(key)) return "日程";
        if ("inbox".equals(key)) return "收集箱";
        if ("goals".equals(key)) return "目标";
        if ("history".equals(key)) return "回顾";
        if ("trash".equals(key)) return "回收站";
        return "";
    }

    private static boolean isBuiltinTabKey(String key) {
        for (String k : BUILTIN_TAB_KEYS) if (k.equals(key)) return true;
        return false;
    }

    private static long savedViewIdFromKey(String key) {
        if (key == null || !key.startsWith("view:")) return 0;
        try {
            long id = Long.parseLong(key.substring(5));
            return id > 0 ? id : 0;
        } catch (Exception e) {
            return 0;
        }
    }

    private JSONObject findSavedViewById(long id) {
        if (id <= 0) return null;
        JSONArray arr = EtNative.arr(boot, "savedViews");
        for (int i = 0; i < arr.length(); i++) {
            JSONObject v = arr.optJSONObject(i);
            if (v != null && v.optLong("id", 0) == id) return v;
        }
        return null;
    }

    /** 与服务器 settings.mobileTabs 同步（1–4 个内置页或保存的视图）；「我的」在安卓端固定追加。 */
    private List<String> configuredMobileTabKeys() {
        List<String> keys = new ArrayList<>();
        JSONObject settings = boot.optJSONObject("settings");
        JSONArray arr = settings == null ? null : settings.optJSONArray("mobileTabs");
        if (arr != null) {
            for (int i = 0; i < arr.length() && keys.size() < 4; i++) {
                String key = arr.optString(i, "").trim();
                if (key.isEmpty() || keys.contains(key)) continue;
                if (isBuiltinTabKey(key)) keys.add(key);
                else if (savedViewIdFromKey(key) > 0 && findSavedViewById(savedViewIdFromKey(key)) != null) keys.add(key);
            }
        }
        if (keys.isEmpty()) {
            for (String k : DEFAULT_MOBILE_TABS) keys.add(k);
        }
        return keys;
    }

    private NavTab currentNavTab() {
        for (NavTab t : navTabs) if (t.key.equals(activeTabKey)) return t;
        if (!navTabs.isEmpty()) {
            activeTabKey = navTabs.get(0).key;
            return navTabs.get(0);
        }
        return new NavTab("today", "今日", 0);
    }

    private void rebuildNavTabs() {
        List<NavTab> next = new ArrayList<>();
        StringBuilder sig = new StringBuilder();
        JSONObject settings = boot.optJSONObject("settings");
        JSONArray arr = settings == null ? null : settings.optJSONArray("mobileTabs");
        sig.append(arr == null ? "" : arr.toString()).append("|");
        for (String key : configuredMobileTabKeys()) {
            if (isBuiltinTabKey(key)) {
                String label = builtinTabLabel(key);
                next.add(new NavTab(key, label, 0));
                sig.append(key).append(':').append(label).append('|');
            } else {
                long id = savedViewIdFromKey(key);
                JSONObject view = findSavedViewById(id);
                if (view == null) continue;
                String icon = EtNative.str(view, "icon", "");
                String name = EtNative.str(view, "name", "视图");
                String label = icon.isEmpty() ? name : icon + " " + name;
                next.add(new NavTab(key, label, id));
                sig.append(key).append(':').append(label).append('|');
            }
        }
        // 安卓端始终保留「我的」作为账号、设置与更多入口（对应网页端的「更多」）
        next.add(new NavTab("mine", "我的", 0));
        sig.append("mine:我的");
        if (sig.toString().equals(navSignature) && next.size() == navTabs.size() && navTabViews.size() == next.size()) return;
        navSignature = sig.toString();
        navTabs.clear();
        navTabs.addAll(next);
        if (findNavTabKey(activeTabKey) == null) activeTabKey = navTabs.isEmpty() ? "today" : navTabs.get(0).key;
        renderBottomNavViews();
    }

    private NavTab findNavTabKey(String key) {
        for (NavTab t : navTabs) if (t.key.equals(key)) return t;
        return null;
    }

    private void renderBottomNavViews() {
        if (bottomNav == null) return;
        bottomNav.removeAllViews();
        navTabViews.clear();
        for (NavTab nt : navTabs) {
            TextView tv = EtNative.text(this, nt.label, navTabs.size() >= 5 ? 12.5f : 13f, EtNative.MUTED, false);
            tv.setGravity(Gravity.CENTER);
            tv.setSingleLine(true);
            tv.setEllipsize(android.text.TextUtils.TruncateAt.END);
            tv.setClickable(true);
            tv.setFocusable(true);
            tv.setPadding(EtNative.dp(this, 2), 0, EtNative.dp(this, 2), 0);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, EtNative.dp(this, 40), 1f);
            lp.setMargins(EtNative.dp(this, 2), EtNative.dp(this, 10), EtNative.dp(this, 2), EtNative.dp(this, 10));
            tv.setLayoutParams(lp);
            tv.setOnClickListener(v -> {
                if (nt.key.equals(activeTabKey)) return;
                activeTabKey = nt.key;
                if ("calendar".equals(nt.key) && selectedDate.isEmpty()) selectedDate = today;
                render();
            });
            navTabViews.add(tv);
            bottomNav.addView(tv);
        }
    }

    private void updateHeader() {
        if (titleView == null) return;
        NavTab cur = currentNavTab();
        titleView.setText(cur.label);
        String sync;
        if (syncing) sync = "同步中…";
        else if (!EtStore.lastError(this).isEmpty()) sync = "离线 · 显示缓存";
        else if (EtStore.lastSync(this) > 0) {
            sync = "已同步 " + new SimpleDateFormat("HH:mm", Locale.US).format(new Date(EtStore.lastSync(this)));
        } else sync = "尚未同步";
        int pending = EtNativeOutbox.count(this) + EtPendingActions.count(this);
        if (pending > 0) sync += " · " + pending + " 项待同步";
        String left;
        if ("today".equals(cur.key)) left = EtNative.dateLabel(today, "");
        else if ("calendar".equals(cur.key)) left = "计划与安排";
        else if ("inbox".equals(cur.key)) left = "随手记下的想法";
        else if ("goals".equals(cur.key)) left = "数值目标与进度";
        else if ("history".equals(cur.key)) left = "最近完成与跳过记录";
        else if ("trash".equals(cur.key)) left = "已删除内容可恢复或彻底删除";
        else if ("mine".equals(cur.key)) left = "账号、数据与设置";
        else {
            JSONObject sv = findSavedViewById(savedViewIdFromKey(cur.key));
            JSONObject f = sv == null ? null : sv.optJSONObject("filters");
            left = "保存的视图 · " + savedViewSummary(f == null ? new JSONObject() : f);
        }
        subtitleView.setText(left + " · " + sync);
        for (int i = 0; i < navTabViews.size() && i < navTabs.size(); i++) {
            TextView tv = navTabViews.get(i);
            if (tv == null) continue;
            boolean on = navTabs.get(i).key.equals(activeTabKey);
            tv.setTextColor(on ? EtNative.ACCENT : EtNative.MUTED);
            tv.setTypeface(on ? android.graphics.Typeface.DEFAULT_BOLD : android.graphics.Typeface.DEFAULT);
            tv.setBackgroundResource(on ? R.drawable.native_nav_item_on : 0);
        }
    }

    private void render() {
        if (shellView.getVisibility() != View.VISIBLE) return;
        rebuildNavTabs();
        updateHeader();
        contentView.removeAllViews();
        NavTab cur = currentNavTab();
        if ("today".equals(cur.key)) renderToday();
        else if ("calendar".equals(cur.key)) renderSchedule();
        else if ("inbox".equals(cur.key)) renderInbox();
        else if ("goals".equals(cur.key)) renderGoalsPage();
        else if ("history".equals(cur.key)) renderHistoryPage();
        else if ("trash".equals(cur.key)) renderTrashPage();
        else if ("mine".equals(cur.key)) renderMine();
        else {
            JSONObject view = findSavedViewById(savedViewIdFromKey(cur.key));
            if (view != null) renderSavedViewPage(view);
            else renderToday();
        }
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

    private void addGroupDivider(LinearLayout parent) {
        if (parent == null || parent.getChildCount() == 0) return;
        View divider = new View(this);
        divider.setBackgroundColor(EtNative.LINE);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, EtNative.dp(this, 1)));
        dlp.setMargins(EtNative.dp(this, 58), 0, EtNative.dp(this, 6), 0);
        divider.setLayoutParams(dlp);
        parent.addView(divider);
    }

    private TextView segmentButton(String label, boolean on, View.OnClickListener click) {
        TextView tv = EtNative.text(this, label, 13, on ? EtNative.INK : EtNative.MUTED, on);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 8));
        if (on) {
            tv.setBackground(EtNative.rounded(EtNative.CARD, Color.TRANSPARENT, EtNative.dp(this, 10)));
            tv.setElevation(EtNative.dp(this, 1));
        } else {
            tv.setBackgroundColor(Color.TRANSPARENT);
        }
        tv.setClickable(true);
        tv.setFocusable(true);
        tv.setOnClickListener(click);
        return tv;
    }

    private LinearLayout addRowGroup(LinearLayout parent) {
        LinearLayout group = new LinearLayout(this);
        group.setOrientation(LinearLayout.VERTICAL);
        group.setBackgroundResource(R.drawable.native_card);
        group.setPadding(EtNative.dp(this, 4), EtNative.dp(this, 4), EtNative.dp(this, 4), EtNative.dp(this, 4));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        group.setLayoutParams(lp);
        if (parent != null) parent.addView(group);
        return group;
    }

    private void addSectionHeader(LinearLayout parent, String title, int count, int color) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(EtNative.dp(this, 6), EtNative.dp(this, 16), EtNative.dp(this, 6), EtNative.dp(this, 6));
        row.setLayoutParams(lp);
        TextView label = EtNative.text(this, title, 12.5f, color, true);
        row.addView(label);
        if (count > 0) {
            TextView num = EtNative.text(this, String.valueOf(count), 12, EtNative.MUTED, false);
            LinearLayout.LayoutParams numLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            numLp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
            num.setLayoutParams(numLp);
            row.addView(num);
        }
        parent.addView(row);
    }

    private void addEmptyCard(LinearLayout parent, String text) {
        TextView tv = EtNative.text(this, text, 13.5f, EtNative.MUTED, false);
        tv.setGravity(Gravity.CENTER);
        tv.setLineSpacing(EtNative.dp(this, 2), 1f);
        tv.setPadding(EtNative.dp(this, 18), EtNative.dp(this, 26), EtNative.dp(this, 18), EtNative.dp(this, 26));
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

        // 日期标题 + 一行摘要 + 细进度条（无卡片包裹，先把视觉焦点留给待办）
        TextView date = EtNative.text(this, EtNative.dateLabel(today, ""), 25, EtNative.INK, true);
        date.setPadding(EtNative.dp(this, 4), EtNative.dp(this, 4), 0, 0);
        col.addView(date);
        int totalToday = pending.size() + overdue.size() + done.size();
        TextView stats = EtNative.text(
            this,
            "今天 " + pending.size() + " 件 · 逾期 " + overdue.size() + " 件 · 已完成 " + done.size() + " 件",
            12.5f,
            EtNative.MUTED,
            false
        );
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        slp.setMargins(EtNative.dp(this, 4), EtNative.dp(this, 7), 0, 0);
        stats.setLayoutParams(slp);
        col.addView(stats);
        android.widget.ProgressBar dayProgress = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        dayProgress.setMax(100);
        dayProgress.setProgress(totalToday > 0 ? Math.min(100, Math.round(done.size() * 100f / totalToday)) : 0);
        dayProgress.setProgressTintList(android.content.res.ColorStateList.valueOf(EtNative.ACCENT));
        dayProgress.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(EtNative.TRACK));
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(EtNative.dp(this, 220), EtNative.dp(this, 6));
        plp.setMargins(EtNative.dp(this, 4), EtNative.dp(this, 12), 0, EtNative.dp(this, 16));
        dayProgress.setLayoutParams(plp);
        col.addView(dayProgress);

        // 两个主操作：快速记一条（唯一实心按钮）+ 开始专注（次级）
        LinearLayout quickRow = new LinearLayout(this);
        quickRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams qlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qlp.setMargins(0, 0, 0, EtNative.dp(this, 10));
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
        col.addView(quickRow);

        // 次要工具收为轻量胶囊，不再抢主操作
        JSONObject todayPlan = findDailyPlan(today);
        boolean ritualClosed = todayPlan != null && !todayPlan.isNull("shutdownAt");
        boolean ritualPlanned = todayPlan != null && (!todayPlan.isNull("plannedAt") || !EtNative.str(todayPlan, "planNote", "").isEmpty() || EtNative.arr(todayPlan, "focusTaskIds").length() > 0);
        String ritualLabel = ritualClosed ? "今日已收尾" : ritualPlanned ? "今日已规划" : "每日规划";
        LinearLayout toolsRow = new LinearLayout(this);
        toolsRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.setMargins(0, 0, 0, EtNative.dp(this, 2));
        toolsRow.setLayoutParams(trlp);
        TextView ritualLink = EtNative.text(this, ritualLabel, 12, ritualPlanned || ritualClosed ? EtNative.ACCENT : EtNative.INK_SOFT, ritualPlanned || ritualClosed);
        ritualLink.setGravity(Gravity.CENTER);
        ritualLink.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 8), EtNative.dp(this, 10), EtNative.dp(this, 8));
        ritualLink.setBackgroundResource(ritualPlanned || ritualClosed ? R.drawable.native_chip_on : R.drawable.native_chip);
        ritualLink.setClickable(true);
        ritualLink.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        ritualLink.setOnClickListener(v -> showDailyRitual(ritualClosed ? "shutdown" : "plan"));
        toolsRow.addView(ritualLink);
        TextView statsLink = EtNative.text(this, "统计与复盘", 12, EtNative.INK_SOFT, false);
        statsLink.setGravity(Gravity.CENTER);
        statsLink.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 8), EtNative.dp(this, 10), EtNative.dp(this, 8));
        statsLink.setBackgroundResource(R.drawable.native_chip);
        statsLink.setClickable(true);
        LinearLayout.LayoutParams stlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        stlp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
        statsLink.setLayoutParams(stlp);
        statsLink.setOnClickListener(v -> showReviewStats("stats", 30));
        toolsRow.addView(statsLink);
        col.addView(toolsRow);

        if (boot.length() == 0) {
            addEmptyCard(col, "还没有同步数据。请确认网络后到「我的 → 立即同步」重试。");
        }

        if (!overdue.isEmpty()) {
            addSectionHeader(col, "逾期", overdue.size(), EtNative.WARN);
            LinearLayout group = addRowGroup(col);
            for (JSONObject it : overdue) addTaskRow(group, it, null, true);
        }
        addSectionHeader(col, "今天", pending.size(), EtNative.MUTED);
        if (pending.isEmpty()) {
            addEmptyCard(col, overdue.isEmpty() ? "今天空着。点右上角 ＋ 记一条。" : "今天没有待办了。");
        } else {
            LinearLayout group = addRowGroup(col);
            for (JSONObject it : pending) addTaskRow(group, it, null, true);
        }
        if (!done.isEmpty()) {
            addSectionHeader(col, "已完成 / 跳过", done.size(), EtNative.MUTED);
            LinearLayout group = addRowGroup(col);
            for (JSONObject it : done) addTaskRow(group, it, null, true);
        }
        sv.addView(col);
        contentView.addView(sv);
    }

    private boolean sameLocalDay(String iso, String dateKey) {
        String local = EtNative.isoToLocalTime(iso, "yyyy-MM-dd");
        return dateKey.equals(local);
    }

    private TextView pillButton(String text, boolean primary) {
        TextView tv = EtNative.text(this, text, 14, primary ? Color.WHITE : EtNative.INK, primary);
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
        addTaskRow(parent, inst, null);
    }

    private void addTaskRow(LinearLayout parent, JSONObject inst, String dragFromDate) {
        addTaskRow(parent, inst, dragFromDate, false);
    }

    private void addTaskRow(LinearLayout parent, JSONObject inst, String dragFromDate, boolean grouped) {
        long taskId = inst.optLong("taskId", 0);
        JSONObject foundTask = findTask(taskId);
        final JSONObject task = foundTask == null ? new JSONObject() : foundTask;
        long instId = inst.optLong("id", 0);
        String status = inst.optString("status", "pending");
        boolean done = "done".equals(status);
        boolean skipped = "skipped".equals(status);
        boolean overdue = "pending".equals(status) && EtNative.str(inst, "dueDate", "").compareTo(today) < 0;

        if (grouped) addGroupDivider(parent);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        if (grouped) {
            row.setBackgroundColor(Color.TRANSPARENT);
            row.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 4), EtNative.dp(this, 12));
            row.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else {
            row.setBackgroundResource(R.drawable.native_card);
            row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 11), EtNative.dp(this, 8), EtNative.dp(this, 11));
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.setMargins(0, 0, 0, EtNative.dp(this, 8));
            row.setLayoutParams(rlp);
        }
        row.setClickable(true);
        row.setOnClickListener(v -> showTaskDetail(task));
        if (dragFromDate != null && instId > 0 && "pending".equals(status)) {
            row.setOnLongClickListener(v -> {
                startMonthDrag(v, "task", instId, dragFromDate);
                return true;
            });
        }

        TextView check = EtNative.text(this, done ? "✓" : skipped ? "–" : "", 13.5f, done ? Color.WHITE : EtNative.MUTED, true);
        check.setGravity(Gravity.CENTER);
        check.setBackgroundResource(done ? R.drawable.native_circle_on : skipped ? R.drawable.native_circle_skip : R.drawable.native_circle);
        LinearLayout.LayoutParams chlp = new LinearLayout.LayoutParams(EtNative.dp(this, 26), EtNative.dp(this, 26));
        check.setLayoutParams(chlp);
        check.setClickable(true);
        check.setContentDescription(done ? "撤销完成" : "标记完成");
        check.setOnClickListener(v -> toggleInstance(inst, task));
        row.addView(check);

        LinearLayout main = new LinearLayout(this);
        main.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        mlp.setMargins(EtNative.dp(this, 12), 0, EtNative.dp(this, 6), 0);
        main.setLayoutParams(mlp);

        String title = EtNative.str(task, "title", EtNative.str(inst, "title", "未命名任务"));
        TextView titleView = EtNative.text(this, title, 15.5f, done || skipped ? EtNative.MUTED : EtNative.INK, false);
        titleView.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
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
        if ("paused".equals(task.optString("status", "active"))) {
            String pauseUntil = EtNative.str(task, "pauseUntil", "");
            if (meta.length() > 0) meta.append(" · ");
            meta.append("已暂停");
            if (!pauseUntil.isEmpty()) meta.append("至 ").append(EtNative.dateShort(pauseUntil, today));
        }
        if (skipped) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("已跳过");
        }
        String metaText = meta.toString();
        TextView metaView = EtNative.text(this, metaText, 12f, overdue ? EtNative.WARN : EtNative.MUTED, false);
        if (!overdue && !done && !skipped && !time.isEmpty()) {
            int ti = metaText.indexOf(time);
            if (ti >= 0) {
                SpannableString span = new SpannableString(metaText);
                span.setSpan(new ForegroundColorSpan(EtNative.ACCENT), ti, ti + time.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                metaView.setText(span);
            }
        }
        LinearLayout.LayoutParams mtlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mtlp.setMargins(0, EtNative.dp(this, 4), 0, 0);
        metaView.setLayoutParams(mtlp);
        metaView.setMaxLines(1);
        metaView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        main.addView(metaView);
        row.addView(main);

        if (dragFromDate != null && instId > 0 && "pending".equals(status)) {
            TextView handle = EtNative.text(this, "⠿", 16, EtNative.MUTED, false);
            handle.setGravity(Gravity.CENTER);
            handle.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 24), EtNative.dp(this, 34)));
            row.addView(handle);
        }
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

        LinearLayout modeRow = new LinearLayout(this);
        modeRow.setOrientation(LinearLayout.HORIZONTAL);
        modeRow.setGravity(Gravity.CENTER_VERTICAL);
        modeRow.setBackground(EtNative.rounded(EtNative.CHIP, Color.TRANSPARENT, EtNative.dp(this, 12)));
        modeRow.setPadding(EtNative.dp(this, 3), EtNative.dp(this, 3), EtNative.dp(this, 3), EtNative.dp(this, 3));
        LinearLayout.LayoutParams modeLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        modeLp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 10));
        modeRow.setLayoutParams(modeLp);
        TextView listTab = segmentButton("列表", !scheduleMonthMode, v -> {
            scheduleMonthMode = false;
            render();
        });
        listTab.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        modeRow.addView(listTab);
        TextView monthTab = segmentButton("月历", scheduleMonthMode, v -> {
            scheduleMonthMode = true;
            if (selectedDate == null || selectedDate.isEmpty()) selectedDate = today;
            monthKey = selectedDate.substring(0, Math.min(7, selectedDate.length()));
            loadMonth(monthKey, false);
            render();
        });
        LinearLayout.LayoutParams mtlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        mtlp.setMargins(EtNative.dp(this, 3), 0, 0, 0);
        monthTab.setLayoutParams(mtlp);
        modeRow.addView(monthTab);
        TextView manageTab = EtNative.text(this, "管理", 12.5f, EtNative.MUTED, false);
        manageTab.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 8), EtNative.dp(this, 4), EtNative.dp(this, 8));
        manageTab.setClickable(true);
        manageTab.setOnClickListener(v -> showCalendarManager());
        LinearLayout.LayoutParams mglp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mglp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        manageTab.setLayoutParams(mglp);
        modeRow.addView(manageTab);
        col.addView(modeRow);

        if (scheduleMonthMode) {
            renderMonthContent(col);
            sv.addView(col);
            contentView.addView(sv);
            return;
        }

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

        // 选中日期标题 + 新建时间块
        LinearLayout dayHead = new LinearLayout(this);
        dayHead.setOrientation(LinearLayout.HORIZONTAL);
        dayHead.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams dhlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dhlp.setMargins(0, EtNative.dp(this, 14), 0, 0);
        dayHead.setLayoutParams(dhlp);
        TextView dayTitle = EtNative.text(this, EtNative.dateLabel(selectedDate, today), 20, EtNative.INK, true);
        dayTitle.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        dayHead.addView(dayTitle);
        TextView addBlockBtn = cardAction("＋ 时间块");
        addBlockBtn.setOnClickListener(v -> {
            try {
                JSONObject draft = new JSONObject();
                draft.put("id", 0);
                draft.put("title", "");
                draft.put("date", selectedDate);
                int startMin = 9 * 60;
                String nowHour = EtNative.isoToLocalTime(EtNative.isoNow(), "HH");
                if (selectedDate.equals(today)) {
                    int h = EtNative.parseInt(nowHour, 9);
                    startMin = Math.min(22 * 60, (h + 1) * 60);
                }
                draft.put("startTime", minutesToTime(startMin));
                draft.put("endTime", minutesToTime(Math.min(23 * 60 + 59, startMin + 60)));
                draft.put("notes", "");
                draft.put("taskId", JSONObject.NULL);
                draft.put("projectId", JSONObject.NULL);
                showBlockDialog(draft, null);
            } catch (Exception ignored) {}
        });
        dayHead.addView(addBlockBtn);
        col.addView(dayHead);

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
            addEmptyCard(col, "这一天还没有时间块。点上方「＋ 时间块」或给待安排任务点「安排」。");
        } else {
            LinearLayout group = addRowGroup(col);
            for (JSONObject b : dayBlocks) addBlockRow(group, b, null);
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
            LinearLayout group = addRowGroup(col);
            for (JSONObject it : dayInsts) addTaskRow(group, it, null, true);
        }

        // 待安排任务：未关联任何时间块的活跃任务，点「安排」选时间创建关联时间块
        List<JSONObject> unscheduled = unscheduledTasks();
        addSectionHeader(col, "待安排任务", unscheduled.size(), EtNative.MUTED);
        if (unscheduled.isEmpty()) {
            addEmptyCard(col, "任务都已排进日程，或暂无进行中的任务。");
        } else {
            LinearLayout group = addRowGroup(col);
            for (JSONObject task : unscheduled) {
                if (task.optLong("id", 0) <= 0) continue;
                addUnscheduledTaskRow(group, task);
            }
        }

        sv.addView(col);
        contentView.addView(sv);
    }

    // ---------------- 原生日历月视图与外部事件 ----------------

    private int parseColorSafe(String color, int fallback) {
        try {
            return Color.parseColor(color);
        } catch (Exception e) {
            return fallback;
        }
    }

    private void loadMonth(String ym, boolean force) {
        if (ym == null || ym.length() < 7) ym = today.substring(0, Math.min(7, today.length()));
        if (!ym.equals(monthKey)) {
            monthKey = ym;
            monthData = new JSONObject();
            if (ym.equals(EtStore.monthKey(this))) {
                try {
                    String cached = EtStore.monthData(this);
                    if (!cached.isEmpty()) monthData = new JSONObject(cached);
                } catch (Exception ignored) {}
            }
        } else if (monthData.length() == 0 && ym.equals(EtStore.monthKey(this))) {
            try {
                String cached = EtStore.monthData(this);
                if (!cached.isEmpty()) monthData = new JSONObject(cached);
            } catch (Exception ignored) {}
        }
        final String target = ym;
        monthLoading = true;
        new Thread(() -> {
            try {
                String raw = EtApi.get(
                    getApplicationContext(),
                    "/calendar?from=" + EtNative.monthStart(target) + "&to=" + EtNative.monthEnd(target)
                );
                JSONObject fresh = new JSONObject(raw);
                EtStore.saveMonth(getApplicationContext(), target, raw);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    if (target.equals(monthKey)) {
                        monthData = fresh;
                        monthLoading = false;
                        render();
                    }
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load month failed", e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    if (target.equals(monthKey)) {
                        monthLoading = false;
                        if (monthData.length() == 0) toast("月历加载失败，请检查网络");
                        render();
                    }
                });
            }
        }, "etoe-native-month").start();
    }

    private void renderMonthContent(LinearLayout col) {
        if (monthKey == null || monthKey.length() < 7) monthKey = today.substring(0, Math.min(7, today.length()));
        if (selectedDate == null || !selectedDate.startsWith(monthKey)) {
            selectedDate = monthKey.equals(today.substring(0, Math.min(7, today.length()))) ? today : monthKey + "-01";
        }

        // 月份切换
        LinearLayout nav = new LinearLayout(this);
        nav.setOrientation(LinearLayout.HORIZONTAL);
        nav.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams navLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        navLp.setMargins(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 8));
        nav.setLayoutParams(navLp);
        TextView prev = EtNative.text(this, "‹", 26, EtNative.ACCENT, true);
        prev.setGravity(Gravity.CENTER);
        prev.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 40), EtNative.dp(this, 40)));
        prev.setClickable(true);
        nav.addView(prev);
        TextView monthTitle = EtNative.text(this, EtNative.monthLabel(monthKey), 20, EtNative.INK, true);
        monthTitle.setGravity(Gravity.CENTER);
        monthTitle.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        nav.addView(monthTitle);
        if (!monthKey.equals(today.substring(0, Math.min(7, today.length())))) {
            TextView todayChip = EtNative.text(this, "今天", 12, EtNative.ACCENT, true);
            todayChip.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 6), EtNative.dp(this, 10), EtNative.dp(this, 6));
            todayChip.setBackgroundResource(R.drawable.native_chip_on);
            todayChip.setClickable(true);
            todayChip.setOnClickListener(v -> {
                monthKey = today.substring(0, Math.min(7, today.length()));
                selectedDate = today;
                loadMonth(monthKey, true);
                render();
            });
            nav.addView(todayChip);
        }
        TextView next = EtNative.text(this, "›", 26, EtNative.ACCENT, true);
        next.setGravity(Gravity.CENTER);
        next.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 40), EtNative.dp(this, 40)));
        next.setClickable(true);
        nav.addView(next);
        col.addView(nav);
        prev.setOnClickListener(v -> {
            String target = EtNative.shiftMonth(monthKey, -1);
            monthKey = target;
            selectedDate = target.equals(today.substring(0, Math.min(7, today.length()))) ? today : target + "-01";
            loadMonth(target, true);
            render();
        });
        next.setOnClickListener(v -> {
            String target = EtNative.shiftMonth(monthKey, 1);
            monthKey = target;
            selectedDate = target.equals(today.substring(0, Math.min(7, today.length()))) ? today : target + "-01";
            loadMonth(target, true);
            render();
        });

        // 周标题（与网格一起放进分组白卡）
        String[] weekNames = { "一", "二", "三", "四", "五", "六", "日" };
        LinearLayout weekHead = new LinearLayout(this);
        weekHead.setOrientation(LinearLayout.HORIZONTAL);
        weekHead.setPadding(EtNative.dp(this, 4), EtNative.dp(this, 2), EtNative.dp(this, 4), EtNative.dp(this, 2));
        for (String w : weekNames) {
            TextView tv = EtNative.text(this, w, 11.5f, EtNative.MUTED, false);
            tv.setGravity(Gravity.CENTER);
            tv.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            weekHead.addView(tv);
        }

        // 统计每天任务/时间块/外部事件数量
        Map<String, Integer> taskCounts = new HashMap<>();
        Map<String, Integer> blockCounts = new HashMap<>();
        Map<String, Integer> extCounts = new HashMap<>();
        Map<String, Integer> extColors = new HashMap<>();
        JSONArray monthItems = monthData.optJSONArray("items");
        if (monthItems != null) {
            for (int i = 0; i < monthItems.length(); i++) {
                JSONObject it = monthItems.optJSONObject(i);
                if (it == null || "skipped".equals(it.optString("status", ""))) continue;
                String d = EtNative.str(it, "dueDate", "");
                if (d.startsWith(monthKey)) taskCounts.put(d, (taskCounts.get(d) == null ? 0 : taskCounts.get(d)) + 1);
            }
        }
        JSONArray monthBlocks = monthData.optJSONArray("blocks");
        if (monthBlocks != null) {
            for (int i = 0; i < monthBlocks.length(); i++) {
                JSONObject b = monthBlocks.optJSONObject(i);
                if (b == null) continue;
                String d = EtNative.str(b, "date", "");
                if (d.startsWith(monthKey)) blockCounts.put(d, (blockCounts.get(d) == null ? 0 : blockCounts.get(d)) + 1);
            }
        }
        JSONArray extEvents = monthData.optJSONArray("externalEvents");
        if (extEvents != null) {
            for (int i = 0; i < extEvents.length(); i++) {
                JSONObject ev = extEvents.optJSONObject(i);
                if (ev == null) continue;
                String d = EtNative.str(ev, "date", "");
                if (!d.startsWith(monthKey)) continue;
                extCounts.put(d, (extCounts.get(d) == null ? 0 : extCounts.get(d)) + 1);
                if (!extColors.containsKey(d)) extColors.put(d, parseColorSafe(EtNative.str(ev, "color", "#7c5cd6"), Color.parseColor("#7c5cd6")));
            }
        }

        // 月历网格（圆角白卡 + 无边框日期格）
        LinearLayout grid = new LinearLayout(this);
        grid.setOrientation(LinearLayout.VERTICAL);
        grid.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        int days = EtNative.daysInMonth(monthKey);
        int offset = EtNative.isoWeekday(monthKey + "-01") - 1;
        int totalCells = offset + days;
        int rows = (totalCells + 6) / 7;
        for (int r = 0; r < rows; r++) {
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            for (int c = 0; c < 7; c++) {
                int idx = r * 7 + c;
                int day = idx - offset + 1;
                if (day < 1 || day > days) {
                    View blank = new View(this);
                    LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(0, EtNative.dp(this, 58), 1f);
                    blp.setMargins(EtNative.dp(this, 2), EtNative.dp(this, 2), EtNative.dp(this, 2), EtNative.dp(this, 2));
                    blank.setLayoutParams(blp);
                    row.addView(blank);
                    continue;
                }
                final String date = String.format(Locale.US, "%s-%02d", monthKey, day);
                boolean selected = date.equals(selectedDate);
                boolean isToday = date.equals(today);
                LinearLayout cell = new LinearLayout(this);
                cell.setOrientation(LinearLayout.VERTICAL);
                cell.setGravity(Gravity.CENTER_HORIZONTAL);
                cell.setPadding(EtNative.dp(this, 2), EtNative.dp(this, 6), EtNative.dp(this, 2), EtNative.dp(this, 3));
                if (selected) cell.setBackground(EtNative.rounded(EtNative.ACCENT_WEAK, EtNative.ACCENT, EtNative.dp(this, 14)));
                else if (isToday) cell.setBackground(EtNative.rounded(EtNative.ACCENT_WEAK, Color.TRANSPARENT, EtNative.dp(this, 14)));
                else cell.setBackgroundColor(Color.TRANSPARENT);
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, EtNative.dp(this, 58), 1f);
                clp.setMargins(EtNative.dp(this, 2), EtNative.dp(this, 2), EtNative.dp(this, 2), EtNative.dp(this, 2));
                cell.setLayoutParams(clp);
                cell.setClickable(true);
                cell.setOnClickListener(v -> {
                    selectedDate = date;
                    render();
                });
                TextView dayNum = EtNative.text(this, String.valueOf(day), 14, isToday || selected ? EtNative.ACCENT : EtNative.INK, isToday || selected);
                if (!isToday && !selected) dayNum.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
                dayNum.setGravity(Gravity.CENTER);
                cell.addView(dayNum);
                LinearLayout dots = new LinearLayout(this);
                dots.setOrientation(LinearLayout.HORIZONTAL);
                dots.setGravity(Gravity.CENTER);
                LinearLayout.LayoutParams dotsLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                dotsLp.setMargins(0, EtNative.dp(this, 4), 0, 0);
                dots.setLayoutParams(dotsLp);
                Integer tc = taskCounts.get(date);
                Integer bc = blockCounts.get(date);
                Integer ec = extCounts.get(date);
                if (tc != null && tc > 0) dots.addView(calendarDot(EtNative.ACCENT));
                if (bc != null && bc > 0) dots.addView(calendarDot(Color.parseColor("#3B6FD4")));
                if (ec != null && ec > 0) dots.addView(calendarDot(extColors.containsKey(date) ? extColors.get(date) : Color.parseColor("#7C5CD6")));
                cell.addView(dots);
                cell.setOnDragListener((v, event) -> handleMonthCellDrag(v, event, date));
                row.addView(cell);
            }
            grid.addView(row);
        }
        LinearLayout gridCard = new LinearLayout(this);
        gridCard.setOrientation(LinearLayout.VERTICAL);
        gridCard.setBackgroundResource(R.drawable.native_card);
        gridCard.setPadding(EtNative.dp(this, 4), EtNative.dp(this, 8), EtNative.dp(this, 4), EtNative.dp(this, 8));
        LinearLayout.LayoutParams gclp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gclp.setMargins(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 4));
        gridCard.setLayoutParams(gclp);
        gridCard.addView(weekHead);
        gridCard.addView(grid);
        col.addView(gridCard);
        TextView dragHint = EtNative.text(this, "长按任务或时间块，拖到其他日期即可改期 / 跨日移动", 11, EtNative.MUTED, false);
        dragHint.setGravity(Gravity.CENTER);
        dragHint.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 6));
        col.addView(dragHint);
        if (monthLoading) {
            TextView loading = EtNative.text(this, "正在加载月历…", 11, EtNative.MUTED, false);
            loading.setGravity(Gravity.CENTER);
            loading.setPadding(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 4));
            col.addView(loading);
        }

        // 选中日期详情
        LinearLayout selHead = new LinearLayout(this);
        selHead.setOrientation(LinearLayout.HORIZONTAL);
        selHead.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams shlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        shlp.setMargins(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 2));
        selHead.setLayoutParams(shlp);
        TextView selTitle = EtNative.text(this, EtNative.dateLabel(selectedDate, today), 20, EtNative.INK, true);
        selTitle.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        selHead.addView(selTitle);
        TextView addBlockBtn = cardAction("＋ 时间块");
        addBlockBtn.setOnClickListener(v -> {
            try {
                JSONObject draft = new JSONObject();
                draft.put("id", 0);
                draft.put("title", "");
                draft.put("date", selectedDate);
                draft.put("startTime", "09:00");
                draft.put("endTime", "10:00");
                draft.put("notes", "");
                draft.put("taskId", JSONObject.NULL);
                draft.put("projectId", JSONObject.NULL);
                showBlockDialog(draft, null);
            } catch (Exception ignored) {}
        });
        selHead.addView(addBlockBtn);
        col.addView(selHead);

        // 时间块
        List<JSONObject> dayBlocks = new ArrayList<>();
        if (monthBlocks != null) {
            for (int i = 0; i < monthBlocks.length(); i++) {
                JSONObject b = monthBlocks.optJSONObject(i);
                if (b != null && selectedDate.equals(EtNative.str(b, "date", ""))) dayBlocks.add(b);
            }
        }
        Collections.sort(dayBlocks, (a, b) -> EtNative.str(a, "startTime", "").compareTo(EtNative.str(b, "startTime", "")));
        addSectionHeader(col, "时间块", dayBlocks.size(), EtNative.MUTED);
        if (dayBlocks.isEmpty()) {
            addEmptyCard(col, "这一天还没有时间块。");
        } else {
            LinearLayout group = addRowGroup(col);
            for (JSONObject b : dayBlocks) addBlockRow(group, b, selectedDate);
        }

        // 任务
        List<JSONObject> dayInsts = new ArrayList<>();
        if (monthItems != null) {
            for (int i = 0; i < monthItems.length(); i++) {
                JSONObject it = monthItems.optJSONObject(i);
                if (it != null && selectedDate.equals(EtNative.str(it, "dueDate", ""))) dayInsts.add(it);
            }
        }
        Collections.sort(dayInsts, (a, b) -> EtNative.str(a, "dueAt", "").compareTo(EtNative.str(b, "dueAt", "")));
        addSectionHeader(col, "任务", dayInsts.size(), EtNative.INK);
        if (dayInsts.isEmpty()) {
            addEmptyCard(col, monthLoading && monthData.length() == 0 ? "正在加载月历数据…" : "这一天没有安排任务。");
        } else {
            LinearLayout group = addRowGroup(col);
            for (JSONObject it : dayInsts) addTaskRow(group, it, selectedDate, true);
        }

        // 外部日历事件
        List<JSONObject> dayExternal = new ArrayList<>();
        if (extEvents != null) {
            for (int i = 0; i < extEvents.length(); i++) {
                JSONObject ev = extEvents.optJSONObject(i);
                if (ev != null && selectedDate.equals(EtNative.str(ev, "date", ""))) dayExternal.add(ev);
            }
        }
        JSONArray extCals = monthData.optJSONArray("externalCalendars");
        if (!dayExternal.isEmpty() || (extCals != null && extCals.length() > 0)) {
            Collections.sort(dayExternal, (a, b) -> {
                boolean aa = a.optBoolean("allDay", false);
                boolean ba = b.optBoolean("allDay", false);
                if (aa != ba) return aa ? -1 : 1;
                return EtNative.str(a, "startTime", "").compareTo(EtNative.str(b, "startTime", ""));
            });
            addSectionHeader(col, "外部日历", dayExternal.size(), EtNative.MUTED);
            if (dayExternal.isEmpty()) {
                addEmptyCard(col, "这一天没有外部日历事件。");
            } else {
                LinearLayout group = addRowGroup(col);
                for (JSONObject ev : dayExternal) {
                    final JSONObject evRef = ev;
                    addGroupDivider(group);
                    LinearLayout row = new LinearLayout(this);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER_VERTICAL);
                    row.setBackgroundColor(Color.TRANSPARENT);
                    row.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 4), EtNative.dp(this, 12));
                    row.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                    row.setClickable(true);
                    row.setOnClickListener(v -> showExternalEventDialog(evRef));
                    int color = parseColorSafe(EtNative.str(ev, "color", "#7c5cd6"), Color.parseColor("#7C5CD6"));
                    TextView dot = EtNative.text(this, "●", 12, color, true);
                    dot.setPadding(0, 0, EtNative.dp(this, 6), 0);
                    row.addView(dot);
                    boolean allDay = ev.optBoolean("allDay", false);
                    String timeText = allDay ? "全天" : EtNative.str(ev, "startTime", "") + (EtNative.str(ev, "endTime", "").isEmpty() ? "" : "–" + EtNative.str(ev, "endTime", ""));
                    TextView time = EtNative.text(this, timeText, 11.5f, color, true);
                    time.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 74), ViewGroup.LayoutParams.WRAP_CONTENT));
                    row.addView(time);
                    LinearLayout texts = new LinearLayout(this);
                    texts.setOrientation(LinearLayout.VERTICAL);
                    texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                    TextView extTitle = EtNative.text(this, EtNative.str(ev, "title", "外部日程"), 15.5f, EtNative.INK, false);
                    extTitle.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
                    texts.addView(extTitle);
                    String calName = EtNative.str(ev, "calendarName", "外部日历");
                    String loc = EtNative.str(ev, "location", "");
                    TextView meta = EtNative.text(this, loc.isEmpty() ? calName : calName + " · " + loc, 12, EtNative.MUTED, false);
                    meta.setPadding(0, EtNative.dp(this, 3), 0, 0);
                    meta.setMaxLines(1);
                    meta.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    texts.addView(meta);
                    row.addView(texts);
                    row.addView(EtNative.text(this, "›", 20, EtNative.MUTED, false));
                    group.addView(row);
                }
            }
        }

    }

    private void startMonthDrag(View source, String kind, long id, String fromDate) {
        if (source == null || id <= 0 || fromDate == null || fromDate.isEmpty()) return;
        try {
            ClipData data = ClipData.newPlainText("etoe-month-drag", kind + ":" + id + ":" + fromDate);
            MonthDragPayload payload = new MonthDragPayload(kind, id, fromDate);
            source.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS);
            source.startDragAndDrop(data, new View.DragShadowBuilder(source), payload, 0);
        } catch (Exception e) {
            Log.w("EtNativeSync", "start month drag failed", e);
        }
    }

    private boolean handleMonthCellDrag(View cell, DragEvent event, String targetDate) {
        Object local = event.getLocalState();
        if (!(local instanceof MonthDragPayload)) return false;
        MonthDragPayload payload = (MonthDragPayload) local;
        switch (event.getAction()) {
            case DragEvent.ACTION_DRAG_STARTED:
                return true;
            case DragEvent.ACTION_DRAG_ENTERED:
                cell.setAlpha(0.55f);
                return true;
            case DragEvent.ACTION_DRAG_EXITED:
                cell.setAlpha(1f);
                return true;
            case DragEvent.ACTION_DRAG_ENDED:
                cell.setAlpha(1f);
                return true;
            case DragEvent.ACTION_DROP:
                cell.setAlpha(1f);
                if (targetDate != null && !targetDate.equals(payload.fromDate)) {
                    moveMonthItemToDate(payload, targetDate);
                }
                return true;
            default:
                return true;
        }
    }

    private void moveMonthItemToDate(final MonthDragPayload payload, final String targetDate) {
        if ("block".equals(payload.kind)) {
            boolean changed = false;
            JSONArray mb = monthData.optJSONArray("blocks");
            if (mb != null) {
                for (int i = 0; i < mb.length(); i++) {
                    JSONObject b = mb.optJSONObject(i);
                    if (b != null && b.optLong("id", 0) == payload.id) {
                        try { b.put("date", targetDate); changed = true; } catch (Exception ignored) {}
                    }
                }
            }
            JSONArray rb = blocksRoot.optJSONArray("blocks");
            if (rb != null) {
                for (int i = 0; i < rb.length(); i++) {
                    JSONObject b = rb.optJSONObject(i);
                    if (b != null && b.optLong("id", 0) == payload.id) {
                        try { b.put("date", targetDate); } catch (Exception ignored) {}
                    }
                }
            }
            if (!changed) {
                toast("时间块已更新，请刷新月历后重试");
                return;
            }
            selectedDate = targetDate;
            saveLocalCache();
            saveBlocks();
            try { if (!monthKey.isEmpty() && monthData.length() > 0) EtStore.saveMonth(getApplicationContext(), monthKey, monthData.toString()); } catch (Exception ignored) {}
            render();
            toast("已移动时间块到 " + EtNative.dateShort(targetDate, today));
            new Thread(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("date", targetDate);
                    EtApi.patch(getApplicationContext(), "/blocks/" + payload.id, body.toString());
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "move block failed", e);
                    if (isNetworkFailure(e)) {
                        try {
                            JSONObject a = EtNativeOutbox.action("block-patch");
                            a.put("blockId", payload.id);
                            JSONObject body = new JSONObject();
                            body.put("date", targetDate);
                            a.put("body", body);
                            EtNativeOutbox.enqueue(getApplicationContext(), a);
                            runOnUiThread(() -> {
                                if (destroyed) return;
                                toast("已离线保存移动，联网后自动同步");
                                updateHeader();
                            });
                        } catch (Exception ignored) {}
                    } else {
                        final String msg = EtNative.messageOf(e);
                        runOnUiThread(() -> {
                            if (destroyed) return;
                            toast("移动失败：" + msg);
                            refreshAfterRemote();
                            loadMonth(monthKey, true);
                        });
                    }
                }
            }, "etoe-native-month-block-move").start();
        } else if ("task".equals(payload.kind)) {
            boolean changed = false;
            JSONArray mi = monthData.optJSONArray("items");
            if (mi != null) {
                for (int i = 0; i < mi.length(); i++) {
                    JSONObject it = mi.optJSONObject(i);
                    if (it != null && it.optLong("id", 0) == payload.id) {
                        try { it.put("dueDate", targetDate); changed = true; } catch (Exception ignored) {}
                    }
                }
            }
            JSONObject instRoot = boot.optJSONObject("instances");
            JSONArray bi = instRoot == null ? null : instRoot.optJSONArray("items");
            if (bi != null) {
                for (int i = 0; i < bi.length(); i++) {
                    JSONObject it = bi.optJSONObject(i);
                    if (it != null && it.optLong("id", 0) == payload.id) {
                        try { it.put("dueDate", targetDate); } catch (Exception ignored) {}
                    }
                }
            }
            if (!changed) {
                toast("任务记录已更新，请刷新月历后重试");
                return;
            }
            selectedDate = targetDate;
            saveLocalCache();
            try { if (!monthKey.isEmpty() && monthData.length() > 0) EtStore.saveMonth(getApplicationContext(), monthKey, monthData.toString()); } catch (Exception ignored) {}
            render();
            toast("已改期到 " + EtNative.dateShort(targetDate, today));
            new Thread(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("dueDate", targetDate);
                    EtApi.patch(getApplicationContext(), "/instances/" + payload.id, body.toString());
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "move instance failed", e);
                    if (isNetworkFailure(e)) {
                        try {
                            JSONObject a = EtNativeOutbox.action("instance-postpone");
                            a.put("instanceId", payload.id);
                            a.put("dueDate", targetDate);
                            EtNativeOutbox.enqueue(getApplicationContext(), a);
                            runOnUiThread(() -> {
                                if (destroyed) return;
                                toast("已离线改期，联网后自动同步");
                                updateHeader();
                            });
                        } catch (Exception ignored) {}
                    } else {
                        final String msg = EtNative.messageOf(e);
                        runOnUiThread(() -> {
                            if (destroyed) return;
                            toast("改期失败：" + msg);
                            refreshAfterRemote();
                            loadMonth(monthKey, true);
                        });
                    }
                }
            }, "etoe-native-month-task-move").start();
        }
    }

    private TextView calendarDot(int color) {
        TextView dot = EtNative.text(this, "●", 7, color, false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(EtNative.dp(this, 1), 0, EtNative.dp(this, 1), 0);
        dot.setLayoutParams(lp);
        dot.setIncludeFontPadding(false);
        return dot;
    }

    private void showExternalEventDialog(JSONObject ev) {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(EtNative.str(ev, "title", "外部日程")));
        boolean allDay = ev.optBoolean("allDay", false);
        String timeText = EtNative.dateLabel(EtNative.str(ev, "date", today), today) + " · " +
            (allDay ? "全天" : EtNative.str(ev, "startTime", "") + (EtNative.str(ev, "endTime", "").isEmpty() ? "" : "–" + EtNative.str(ev, "endTime", "")));
        TextView meta = EtNative.text(this, EtNative.str(ev, "calendarName", "外部日历") + " · " + timeText, 12, EtNative.MUTED, false);
        meta.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
        box.addView(meta);
        String location = EtNative.str(ev, "location", "");
        if (!location.isEmpty()) {
            TextView loc = EtNative.text(this, "地点：" + location, 12.5f, EtNative.INK, false);
            loc.setPadding(0, EtNative.dp(this, 4), 0, 0);
            box.addView(loc);
        }
        String description = EtNative.str(ev, "description", "");
        if (!description.isEmpty()) {
            TextView desc = EtNative.text(this, description, 12.5f, EtNative.INK, false);
            desc.setLineSpacing(EtNative.dp(this, 2), 1f);
            desc.setPadding(0, EtNative.dp(this, 6), 0, 0);
            box.addView(desc);
        }
        LinearLayout foot = new LinearLayout(this);
        foot.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        flp.setMargins(0, EtNative.dp(this, 14), 0, 0);
        foot.setLayoutParams(flp);
        TextView newTask = pillButton("新建任务", false);
        foot.addView(newTask);
        TextView newBlock = pillButton("新建时间块", true);
        LinearLayout.LayoutParams nblp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        nblp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        newBlock.setLayoutParams(nblp);
        foot.addView(newBlock);
        box.addView(foot);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog d = showSheet(box, 0.0f);
        close.setOnClickListener(v -> d.dismiss());
        newTask.setOnClickListener(v -> {
            d.dismiss();
            try {
                JSONObject body = new JSONObject();
                String t = EtNative.str(ev, "title", "外部日程");
                body.put("title", t.length() > 80 ? t.substring(0, 80) : t);
                body.put("startDate", EtNative.str(ev, "date", today));
                if (!allDay && !EtNative.str(ev, "startTime", "").isEmpty()) body.put("dueTime", EtNative.str(ev, "startTime", ""));
                StringBuilder notes = new StringBuilder();
                if (!location.isEmpty()) notes.append("地点：").append(location);
                if (!description.isEmpty()) {
                    if (notes.length() > 0) notes.append("\n");
                    notes.append(description);
                }
                if (notes.length() > 0) body.put("notes", notes.toString());
                createTaskFromBody(body, "已从外部日历新建任务");
            } catch (Exception ignored) {}
        });
        newBlock.setOnClickListener(v -> {
            d.dismiss();
            try {
                JSONObject draft = new JSONObject();
                draft.put("id", 0);
                String t = EtNative.str(ev, "title", "外部日程");
                if (t.length() > 60) t = t.substring(0, 60);
                draft.put("title", t);
                draft.put("date", EtNative.str(ev, "date", selectedDate));
                String st = allDay ? "09:00" : EtNative.str(ev, "startTime", "09:00");
                if (!st.matches("\\d{2}:\\d{2}")) st = "09:00";
                String et = allDay ? "10:00" : EtNative.str(ev, "endTime", "");
                if (!et.matches("\\d{2}:\\d{2}")) et = addMinutesToTime(st, 60);
                if (et.equals(st)) et = addMinutesToTime(st, 60);
                draft.put("startTime", st);
                draft.put("endTime", et);
                String notes = (location.isEmpty() ? "" : "地点：" + location) + (description.isEmpty() ? "" : (location.isEmpty() ? "" : "\n") + description);
                draft.put("notes", notes);
                draft.put("taskId", JSONObject.NULL);
                draft.put("projectId", JSONObject.NULL);
                showBlockDialog(draft, null);
            } catch (Exception ignored) {}
        });
    }

    private String minutesToTime(int minutes) {
        int m = ((minutes % 1440) + 1440) % 1440;
        return String.format(Locale.US, "%02d:%02d", m / 60, m % 60);
    }

    private int timeToMinutes(String hhmm) {
        if (hhmm == null || !hhmm.matches("\\d{2}:\\d{2}")) return 9 * 60;
        return EtNative.parseInt(hhmm.substring(0, 2), 0) * 60 + EtNative.parseInt(hhmm.substring(3, 5), 0);
    }

    private String addMinutesToTime(String hhmm, int delta) {
        return minutesToTime(timeToMinutes(hhmm) + delta);
    }

    private JSONArray blocksArray() {
        JSONArray arr = blocksRoot.optJSONArray("blocks");
        if (arr == null) {
            arr = new JSONArray();
            try {
                blocksRoot.put("blocks", arr);
            } catch (Exception ignored) {}
        }
        return arr;
    }

    private JSONObject findBlockById(long id) {
        JSONArray arr = blocksArray();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject b = arr.optJSONObject(i);
            if (b != null && b.optLong("id", 0) == id) return b;
        }
        return null;
    }

    private JSONArray monthBlocksArray() {
        JSONArray arr = monthData.optJSONArray("blocks");
        if (arr == null) {
            arr = new JSONArray();
            try {
                monthData.put("blocks", arr);
            } catch (Exception ignored) {}
        }
        return arr;
    }

    private void addBlockToMonthCache(JSONObject block) {
        try {
            if (monthData.length() == 0 || monthKey.isEmpty()) return;
            if (!EtNative.str(block, "date", "").startsWith(monthKey)) return;
            JSONArray arr = monthBlocksArray();
            long id = block.optLong("id", 0);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject b = arr.optJSONObject(i);
                if (b != null && b.optLong("id", 0) == id) {
                    arr.put(i, block);
                    return;
                }
            }
            arr.put(block);
        } catch (Exception ignored) {}
    }

    private void removeBlockLocal(long id) {
        try {
            JSONArray arr = blocksArray();
            JSONArray next = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject b = arr.optJSONObject(i);
                if (b != null && b.optLong("id", 0) != id) next.put(b);
            }
            blocksRoot.put("blocks", next);
            JSONArray mArr = monthData.optJSONArray("blocks");
            if (mArr != null) {
                JSONArray mNext = new JSONArray();
                for (int i = 0; i < mArr.length(); i++) {
                    JSONObject b = mArr.optJSONObject(i);
                    if (b != null && b.optLong("id", 0) != id) mNext.put(b);
                }
                monthData.put("blocks", mNext);
            }
        } catch (Exception ignored) {}
    }

    private void replaceBlockLocal(long oldId, JSONObject nextBlock) {
        try {
            JSONArray arr = blocksArray();
            boolean replaced = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject b = arr.optJSONObject(i);
                if (b != null && b.optLong("id", 0) == oldId) {
                    arr.put(i, nextBlock);
                    replaced = true;
                    break;
                }
            }
            if (!replaced) arr.put(nextBlock);
            JSONArray mArr = monthData.optJSONArray("blocks");
            if (mArr != null) {
                boolean mReplaced = false;
                for (int i = 0; i < mArr.length(); i++) {
                    JSONObject b = mArr.optJSONObject(i);
                    if (b != null && b.optLong("id", 0) == oldId) {
                        mArr.put(i, nextBlock);
                        mReplaced = true;
                        break;
                    }
                }
                if (!mReplaced && EtNative.str(nextBlock, "date", "").startsWith(monthKey)) mArr.put(nextBlock);
            } else if (monthData.length() > 0) {
                addBlockToMonthCache(nextBlock);
            }
        } catch (Exception ignored) {}
    }

    private void applyBlockFields(JSONObject target, JSONObject body) {
        try {
            long taskId = body.has("taskId") && !body.isNull("taskId") ? body.optLong("taskId", 0) : 0;
            long projectId = taskId > 0 ? taskProjectId(taskId) : (body.has("projectId") && !body.isNull("projectId") ? body.optLong("projectId", 0) : 0);
            target.put("title", body.optString("title", target.optString("title", "")));
            target.put("date", body.optString("date", target.optString("date", today)));
            target.put("startTime", body.optString("startTime", target.optString("startTime", "09:00")));
            target.put("endTime", body.optString("endTime", target.optString("endTime", "10:00")));
            target.put("notes", body.optString("notes", target.optString("notes", "")));
            target.put("taskId", taskId > 0 ? taskId : JSONObject.NULL);
            target.put("projectId", projectId > 0 ? projectId : JSONObject.NULL);
            target.put("updatedAt", EtNative.isoNow());
        } catch (Exception ignored) {}
    }

    private void syncBlockObjectAcrossCaches(JSONObject source) {
        long id = source.optLong("id", 0);
        if (id == 0) return;
        JSONObject rootBlock = findBlockById(id);
        if (rootBlock != null && rootBlock != source) applyBlockFields(rootBlock, source);
        JSONArray mArr = monthData.optJSONArray("blocks");
        if (mArr != null) {
            for (int i = 0; i < mArr.length(); i++) {
                JSONObject b = mArr.optJSONObject(i);
                if (b != null && b.optLong("id", 0) == id && b != source) applyBlockFields(b, source);
            }
        } else if (monthData.length() > 0) {
            addBlockToMonthCache(source);
        }
    }

    private List<JSONObject> unscheduledTasks() {
        java.util.Set<Long> linked = new java.util.HashSet<>();
        JSONArray arr = blocksArray();
        for (int i = 0; i < arr.length(); i++) {
            JSONObject b = arr.optJSONObject(i);
            if (b != null && b.optLong("taskId", 0) > 0) linked.add(b.optLong("taskId", 0));
        }
        List<JSONObject> out = new ArrayList<>();
        JSONArray tasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null) continue;
            if (!"active".equals(t.optString("status", "active"))) continue;
            long id = t.optLong("id", 0);
            if (id <= 0 || linked.contains(id)) continue;
            out.add(t);
        }
        Collections.sort(out, (a, b) -> {
            int pa = a.optInt("priority", 1);
            int pb = b.optInt("priority", 1);
            if (pa != pb) return pb - pa;
            int da = Math.abs(EtNative.diffDays(today, EtNative.str(a, "startDate", today)));
            int db = Math.abs(EtNative.diffDays(today, EtNative.str(b, "startDate", today)));
            return Integer.compare(da, db);
        });
        return out;
    }

    private void addBlockRow(LinearLayout parent, JSONObject b, String dragDate) {
        addGroupDivider(parent);
        final JSONObject blockRef = b;
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackgroundColor(Color.TRANSPARENT);
        row.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 4), EtNative.dp(this, 12));
        row.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        row.setClickable(true);
        row.setOnClickListener(v -> showBlockDialog(blockRef, null));
        final long blockId = b.optLong("id", 0);
        if (dragDate != null && blockId > 0) {
            row.setOnLongClickListener(v -> {
                startMonthDrag(v, "block", blockId, dragDate);
                return true;
            });
            TextView handle = EtNative.text(this, "⠿", 16, EtNative.MUTED, false);
            handle.setGravity(Gravity.CENTER);
            handle.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 22), EtNative.dp(this, 34)));
            row.addView(handle);
        }
        TextView time = EtNative.text(
            this,
            EtNative.str(b, "startTime", "") + "–" + EtNative.str(b, "endTime", ""),
            12.5f,
            EtNative.ACCENT,
            true
        );
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(EtNative.dp(this, dragDate != null ? 88 : 92), ViewGroup.LayoutParams.WRAP_CONTENT);
        time.setLayoutParams(tlp);
        row.addView(time);
        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView title = EtNative.text(this, EtNative.str(b, "title", "时间块"), 15.5f, EtNative.INK, false);
        title.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
        texts.addView(title);
        long linkedTaskId = b.optLong("taskId", 0);
        if (linkedTaskId > 0) {
            JSONObject linked = findTask(linkedTaskId);
            String ln = linked == null ? "关联任务" : "关联：" + EtNative.str(linked, "title", "任务");
            TextView sub = EtNative.text(this, ln, 12, EtNative.MUTED, false);
            sub.setPadding(0, EtNative.dp(this, 3), 0, 0);
            sub.setMaxLines(1);
            sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
            texts.addView(sub);
        }
        row.addView(texts);
        row.addView(EtNative.text(this, "›", 20, EtNative.MUTED, false));
        parent.addView(row);
    }

    private void addUnscheduledTaskRow(LinearLayout parent, JSONObject task) {
        addGroupDivider(parent);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackgroundColor(Color.TRANSPARENT);
        row.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 4), EtNative.dp(this, 12));
        row.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tlp.setMargins(0, 0, EtNative.dp(this, 10), 0);
        texts.setLayoutParams(tlp);
        TextView title = EtNative.text(this, EtNative.str(task, "title", "任务"), 15.5f, EtNative.INK, false);
        title.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
        texts.addView(title);
        StringBuilder meta = new StringBuilder();
        String pname = projectName(task);
        if (!pname.isEmpty()) meta.append(pname);
        int est = task.optInt("estimateMinutes", 0);
        if (est > 0) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("预计 ").append(EtNative.durationLabel(est));
        }
        if (task.optInt("priority", 1) == 2) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("高优先级");
        }
        String due = EtNative.str(task, "dueDate", "");
        if (!due.isEmpty()) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("截止 ").append(EtNative.dateShort(due, today));
        }
        if (meta.length() > 0) {
            TextView sub = EtNative.text(this, meta.toString(), 12f, EtNative.MUTED, false);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.setMargins(0, EtNative.dp(this, 3), 0, 0);
            sub.setMaxLines(1);
            sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
            sub.setLayoutParams(slp);
            texts.addView(sub);
        }
        row.addView(texts);
        TextView arrange = EtNative.text(this, "安排", 12.5f, EtNative.ACCENT, true);
        arrange.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 8), EtNative.dp(this, 14), EtNative.dp(this, 8));
        arrange.setBackgroundResource(R.drawable.native_chip_on);
        arrange.setClickable(true);
        arrange.setOnClickListener(v -> openScheduleTaskDialog(task));
        row.addView(arrange);
        parent.addView(row);
    }

    private void openScheduleTaskDialog(JSONObject task) {
        try {
            JSONObject draft = new JSONObject();
            draft.put("id", 0);
            String taskTitle = EtNative.str(task, "title", "任务");
            if (taskTitle.length() > 60) taskTitle = taskTitle.substring(0, 60);
            draft.put("title", taskTitle);
            draft.put("date", selectedDate == null || selectedDate.isEmpty() ? today : selectedDate);
            String start = task.optString("dueTime", "");
            if (!start.matches("\\d{2}:\\d{2}")) start = "09:00";
            draft.put("startTime", start);
            int est = task.optInt("estimateMinutes", 0);
            if (est <= 0) est = 60;
            est = Math.max(15, Math.min(1439, est));
            draft.put("endTime", addMinutesToTime(start, est));
            draft.put("notes", "");
            draft.put("taskId", task.optLong("id", 0));
            if (task.has("projectId") && !task.isNull("projectId")) draft.put("projectId", task.optLong("projectId", 0));
            else draft.put("projectId", JSONObject.NULL);
            showBlockDialog(draft, null);
        } catch (Exception e) {
            toast("无法安排：" + EtNative.messageOf(e));
        }
    }

    private void pickTime(String title, String current, java.util.function.Consumer<String> onPicked) {
        int minutes = timeToMinutes(current);
        new TimePickerDialog(this, (view, hourOfDay, minute) -> {
            onPicked.accept(String.format(Locale.US, "%02d:%02d", hourOfDay, minute));
        }, minutes / 60, minutes % 60, true).show();
    }

    private void showBlockDialog(JSONObject block, String ignored) {
        final boolean isNew = block == null || block.optLong("id", 0) <= 0;
        final JSONObject blockRef = block == null ? new JSONObject() : block;
        final String[] title = { EtNative.str(blockRef, "title", "") };
        final String[] date = { EtNative.str(blockRef, "date", selectedDate == null || selectedDate.isEmpty() ? today : selectedDate) };
        final String[] start = { EtNative.str(blockRef, "startTime", "09:00") };
        final String[] end = { EtNative.str(blockRef, "endTime", "10:00") };

        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(isNew ? "新建时间块" : "编辑时间块"));
        box.addView(fieldLabel("标题"));
        EditText titleInput = inputField("时间块标题", title[0]);
        titleInput.setSingleLine(true);
        titleInput.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(60) });
        box.addView(titleInput);

        box.addView(fieldLabel("日期"));
        final TextView[] dateBtn = new TextView[1];
        dateBtn[0] = fieldButton(EtNative.dateLabel(date[0], today));
        dateBtn[0].setOnClickListener(v -> pickDate("选择日期", date[0], picked -> {
            date[0] = picked;
            dateBtn[0].setText(EtNative.dateLabel(picked, today));
        }));
        box.addView(dateBtn[0]);

        box.addView(fieldLabel("起止时间"));
        LinearLayout timeRow = new LinearLayout(this);
        timeRow.setOrientation(LinearLayout.HORIZONTAL);
        final TextView[] startBtn = new TextView[1];
        final TextView[] endBtn = new TextView[1];
        startBtn[0] = fieldButton(start[0]);
        startBtn[0].setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        timeRow.addView(startBtn[0]);
        TextView dash = EtNative.text(this, "–", 15, EtNative.MUTED, false);
        dash.setPadding(EtNative.dp(this, 6), 0, EtNative.dp(this, 6), 0);
        timeRow.addView(dash);
        endBtn[0] = fieldButton(end[0]);
        endBtn[0].setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        timeRow.addView(endBtn[0]);
        box.addView(timeRow);
        startBtn[0].setOnClickListener(v -> pickTime("开始时间", start[0], picked -> {
            start[0] = picked;
            startBtn[0].setText(picked);
        }));
        endBtn[0].setOnClickListener(v -> pickTime("结束时间", end[0], picked -> {
            end[0] = picked;
            endBtn[0].setText(picked);
        }));
        LinearLayout quickDur = new LinearLayout(this);
        quickDur.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams qlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qlp.setMargins(0, EtNative.dp(this, 7), 0, 0);
        quickDur.setLayoutParams(qlp);
        int[] durations = { 30, 60, 120 };
        String[] durLabels = { "30 分钟", "1 小时", "2 小时" };
        for (int i = 0; i < durations.length; i++) {
            final int delta = durations[i];
            TextView chip = chipButton(durLabels[i], false);
            chip.setOnClickListener(v -> {
                end[0] = addMinutesToTime(start[0], delta);
                endBtn[0].setText(end[0]);
            });
            if (i > 0) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
                chip.setLayoutParams(lp);
            }
            quickDur.addView(chip);
        }
        box.addView(quickDur);
        TextView timeHint = EtNative.text(this, "结束时间早于开始时间表示跨到次日；时间块不会发送提醒。", 11, EtNative.MUTED, false);
        timeHint.setPadding(0, EtNative.dp(this, 5), 0, 0);
        box.addView(timeHint);

        // 关联任务
        final List<String> taskLabels = new ArrayList<>();
        final List<Long> taskIds = new ArrayList<>();
        taskLabels.add("不关联任务");
        taskIds.add(0L);
        JSONArray tasks = EtNative.arr(boot, "tasks");
        long linkedTaskId = blockRef.optLong("taskId", 0);
        int linkedIndex = 0;
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null || t.optLong("id", 0) <= 0) continue;
            if ("archived".equals(t.optString("status", "active"))) continue;
            if (taskLabels.size() >= 60 && t.optLong("id", 0) != linkedTaskId) continue;
            if (t.optLong("id", 0) == linkedTaskId) linkedIndex = taskLabels.size();
            taskLabels.add(EtNative.str(t, "title", "任务"));
            taskIds.add(t.optLong("id", 0));
        }
        box.addView(fieldLabel("关联任务（可选）"));
        Spinner taskSpinner = spinner(taskLabels);
        taskSpinner.setSelection(Math.max(0, linkedIndex));
        box.addView(taskSpinner);

        // 项目（未关联任务时可选；关联任务时跟随任务项目）
        final List<String> projectLabels = new ArrayList<>();
        final List<Long> projectIds = new ArrayList<>();
        projectLabels.add("无项目");
        projectIds.add(0L);
        JSONArray projects = EtNative.arr(boot, "projects");
        long currentProject = blockRef.optLong("projectId", 0);
        int projectIndex = 0;
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p == null) continue;
            if (p.optLong("id", 0) == currentProject) projectIndex = projectLabels.size();
            projectLabels.add(p.optString("name", "项目"));
            projectIds.add(p.optLong("id", 0));
        }
        LinearLayout projectWrap = new LinearLayout(this);
        projectWrap.setOrientation(LinearLayout.VERTICAL);
        projectWrap.addView(fieldLabel("项目（可选）"));
        Spinner projectSpinner = spinner(projectLabels);
        projectSpinner.setSelection(Math.max(0, projectIndex));
        projectWrap.addView(projectSpinner);
        box.addView(projectWrap);
        final boolean[] initialLinked = { linkedIndex > 0 };
        projectWrap.setVisibility(initialLinked[0] ? View.GONE : View.VISIBLE);
        taskSpinner.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                initialLinked[0] = position > 0;
                projectWrap.setVisibility(position > 0 ? View.GONE : View.VISIBLE);
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {}
        });

        box.addView(fieldLabel("备注"));
        EditText notes = inputField("可选", EtNative.str(blockRef, "notes", ""));
        notes.setMinLines(2);
        notes.setMaxLines(4);
        notes.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        box.addView(notes);

        final Dialog[] holder = new Dialog[1];
        if (!isNew) {
            TextView delBtn = cardAction("删除时间块");
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dlp.setMargins(0, EtNative.dp(this, 12), 0, 0);
            delBtn.setLayoutParams(dlp);
            final boolean[] armed = { false };
            delBtn.setOnClickListener(v -> {
                if (!armed[0]) {
                    armed[0] = true;
                    delBtn.setText("再次点击确认删除");
                    return;
                }
                if (holder[0] != null) holder[0].dismiss();
                deleteBlock(blockRef);
            });
            box.addView(delBtn);
        }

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

        holder[0] = showSheet(box, 0.88f);
        cancel.setOnClickListener(v -> holder[0].dismiss());
        save.setOnClickListener(v -> {
            String t = titleInput.getText().toString().trim();
            if (t.isEmpty()) {
                toast("时间块标题不能为空");
                return;
            }
            if (start[0].equals(end[0])) {
                toast("开始和结束时间不能相同");
                return;
            }
            int ti = Math.max(0, Math.min(taskIds.size() - 1, taskSpinner.getSelectedItemPosition()));
            long taskId = taskIds.get(ti);
            int pi = Math.max(0, Math.min(projectIds.size() - 1, projectSpinner.getSelectedItemPosition()));
            long projectId = projectIds.get(pi);
            try {
                JSONObject body = new JSONObject();
                body.put("title", t);
                body.put("date", date[0]);
                body.put("startTime", start[0]);
                body.put("endTime", end[0]);
                body.put("notes", notes.getText().toString().trim());
                if (taskId > 0) {
                    body.put("taskId", taskId);
                } else {
                    body.put("taskId", JSONObject.NULL);
                    if (projectId > 0) body.put("projectId", projectId);
                    else body.put("projectId", JSONObject.NULL);
                }
                holder[0].dismiss();
                if (isNew) createBlockFromBody(body);
                else updateBlockFromBody(blockRef, body);
            } catch (Exception e) {
                toast("保存失败：" + EtNative.messageOf(e));
            }
        });
    }

    private long taskProjectId(long taskId) {
        JSONObject t = findTask(taskId);
        if (t != null && t.has("projectId") && !t.isNull("projectId")) return t.optLong("projectId", 0);
        return 0;
    }

    private void createBlockFromBody(JSONObject body) {
        final long tempId = newTempId();
        JSONObject local = null;
        try {
            local = new JSONObject(body.toString());
            local.put("id", tempId);
            long taskId = body.optLong("taskId", 0);
            long projectId = taskId > 0 ? taskProjectId(taskId) : body.optLong("projectId", 0);
            if (projectId > 0) local.put("projectId", projectId);
            else local.put("projectId", JSONObject.NULL);
            local.put("taskId", taskId > 0 ? taskId : JSONObject.NULL);
            local.put("createdAt", EtNative.isoNow());
            local.put("updatedAt", EtNative.isoNow());
            blocksArray().put(local);
            addBlockToMonthCache(local);
        } catch (Exception ignored) {}
        saveBlocks();
        render();
        toast("正在保存…");
        final JSONObject pendingRef = local;
        new Thread(() -> {
            try {
                String raw = EtApi.postForString(getApplicationContext(), "/blocks", body.toString());
                JSONObject created = new JSONObject(raw);
                final long realId = created.optLong("id", 0);
                if (realId > 0) {
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        replaceBlockLocal(tempId, created);
                        saveBlocks();
                        render();
                    });
                } else if (pendingRef != null) {
                    removeBlockLocal(tempId);
                }
            } catch (Exception e) {
                Log.w("EtNativeSync", "create block failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action("block-create");
                        a.put("tempId", tempId);
                        a.put("payload", body);
                        EtNativeOutbox.enqueue(getApplicationContext(), a);
                    } catch (Exception ignored) {}
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已离线保存，联网后自动同步");
                    });
                } else {
                    removeBlockLocal(tempId);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        saveBlocks();
                        render();
                        toast(msg);
                    });
                }
                return;
            }
            syncAfterWriteFromBg("时间块已保存，稍后自动同步");
            runOnUiThread(() -> {
                if (!destroyed) toast("时间块已保存");
            });
        }, "etoe-native-block-create").start();
    }

    private void updateBlockFromBody(JSONObject block, JSONObject body) {
        final long blockId = block.optLong("id", 0);
        applyBlockFields(block, body);
        syncBlockObjectAcrossCaches(block);
        saveBlocks();
        render();
        new Thread(() -> {
            try {
                EtApi.patchForString(getApplicationContext(), "/blocks/" + blockId, body.toString(), null);
            } catch (Exception e) {
                Log.w("EtNativeSync", "update block failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action("block-patch");
                        a.put("blockId", blockId);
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
            syncAfterWriteFromBg("时间块已保存，稍后自动同步");
            runOnUiThread(() -> {
                if (!destroyed) toast("时间块已保存");
            });
        }, "etoe-native-block-update").start();
    }

    private void deleteBlock(JSONObject block) {
        final long blockId = block.optLong("id", 0);
        removeBlockLocal(blockId);
        saveBlocks();
        render();
        if (blockId < 0) {
            EtNativeOutbox.removeTempAction(this, "block-create", blockId);
            return;
        }
        new Thread(() -> {
            try {
                EtApi.delete(getApplicationContext(), "/blocks/" + blockId);
            } catch (Exception e) {
                Log.w("EtNativeSync", "delete block failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action("block-delete");
                        a.put("blockId", blockId);
                        EtNativeOutbox.enqueue(getApplicationContext(), a);
                    } catch (Exception ignored) {}
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已删除，联网后自动同步");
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
            syncAfterWriteFromBg("时间块已删除，稍后自动同步");
            runOnUiThread(() -> {
                if (!destroyed) toast("已删除时间块");
            });
        }, "etoe-native-block-delete").start();
    }

    // ---------------- 收集箱 ----------------

    // ---------------- 底部标签页：目标 / 回顾 / 回收站 / 保存的视图 ----------------

    private void renderGoalsPage() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();
        TextView desc = EtNative.text(this, "数值型目标手动记录进度；完成后可重新开始，删除会进入回收站。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 8));
        col.addView(desc);
        TextView addBtn = pillButton("＋ 新建目标", true);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        addBtn.setLayoutParams(alp);
        col.addView(addBtn);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        col.addView(body);
        addBtn.setOnClickListener(v -> showGoalEditor(null, () -> loadGoalsList(body)));
        loadGoalsList(body);
        sv.addView(col);
        contentView.addView(sv);
    }

    private void renderHistoryPage() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();
        final int[] days = { 7 };
        LinearLayout topRow = new LinearLayout(this);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        topRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.setMargins(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 6));
        topRow.setLayoutParams(trlp);
        final TextView[] chips = new TextView[2];
        final int[] presets = { 7, 30 };
        for (int i = 0; i < presets.length; i++) {
            final int d = presets[i];
            TextView chip = chipButton("最近 " + d + " 天", days[0] == d);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (i > 0) lp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
            chip.setLayoutParams(lp);
            chips[i] = chip;
            topRow.addView(chip);
        }
        col.addView(topRow);
        final TextView summary = EtNative.text(this, "加载中…", 12, EtNative.MUTED, false);
        summary.setPadding(0, 0, 0, EtNative.dp(this, 4));
        col.addView(summary);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        col.addView(body);
        for (int i = 0; i < presets.length; i++) {
            final int idx = i;
            chips[i].setOnClickListener(v -> {
                days[0] = presets[idx];
                for (int k = 0; k < presets.length; k++) {
                    boolean on = k == idx;
                    TextView c = chips[k];
                    c.setTextColor(on ? EtNative.ACCENT : EtNative.INK);
                    c.setTypeface(on ? android.graphics.Typeface.DEFAULT_BOLD : android.graphics.Typeface.DEFAULT);
                    c.setBackgroundResource(on ? R.drawable.native_chip_on : R.drawable.native_chip);
                }
                loadHistoryList(days[0], body, summary);
            });
        }
        loadHistoryList(7, body, summary);
        sv.addView(col);
        contentView.addView(sv);
    }

    private void renderTrashPage() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();
        TextView desc = EtNative.text(this, "删除的任务、项目、目标、时间块与速记会先放在这里，可恢复或彻底删除。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 8));
        col.addView(desc);
        final int[] currentTotal = { 0 };
        final Dialog[] holder = new Dialog[1];
        final TextView clearBtn = pillButton("清空回收站", false);
        clearBtn.setTextColor(EtNative.DANGER);
        LinearLayout topRow = new LinearLayout(this);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        topRow.setLayoutParams(trlp);
        topRow.addView(clearBtn);
        TextView refreshBtn = pillButton("刷新", true);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        rlp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        refreshBtn.setLayoutParams(rlp);
        topRow.addView(refreshBtn);
        col.addView(topRow);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        col.addView(body);
        clearBtn.setOnClickListener(v -> {
            if (currentTotal[0] <= 0) return;
            showTypedConfirmSheet(
                "清空回收站",
                "此操作会彻底删除回收站里的所有任务、项目、目标、时间块与速记，且无法恢复。",
                "清空回收站",
                "彻底清空",
                () -> emptyTrash(holder, currentTotal, false)
            );
        });
        refreshBtn.setOnClickListener(v -> loadTrashList(body, clearBtn, currentTotal));
        loadTrashList(body, clearBtn, currentTotal);
        sv.addView(col);
        contentView.addView(sv);
    }

    private void renderSavedViewPage(JSONObject view) {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();
        JSONObject filters = view.optJSONObject("filters");
        if (filters == null) filters = new JSONObject();
        final JSONObject viewRef = view;
        List<JSONObject> matched = filterTasksForSavedView(filters, EtNative.arr(boot, "tasks"));

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView title = EtNative.text(this, savedViewTitle(view), 18, EtNative.INK, true);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        title.setMaxLines(1);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        head.addView(title);
        TextView edit = cardAction("编辑");
        edit.setOnClickListener(v -> showSavedViewEditor(viewRef, () -> {
            saveLocalCache();
            render();
        }));
        head.addView(edit);
        TextView manage = cardAction("管理");
        manage.setOnClickListener(v -> showSavedViews());
        head.addView(manage);
        col.addView(head);

        TextView summary = EtNative.text(this, savedViewSummary(filters) + " · " + matched.size() + " 个任务", 11.5f, EtNative.MUTED, false);
        summary.setLineSpacing(EtNative.dp(this, 2), 1f);
        summary.setPadding(0, EtNative.dp(this, 6), 0, EtNative.dp(this, 10));
        col.addView(summary);
        if (matched.isEmpty()) {
            addEmptyCard(col, "没有匹配当前筛选条件的任务。点击上方「编辑」调整筛选，或到任务页新建任务。");
        } else {
            for (JSONObject t : matched) addViewTaskCard(col, t);
        }
        sv.addView(col);
        contentView.addView(sv);
    }

    private void renderInbox() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();

        LinearLayout capture = new LinearLayout(this);
        capture.setOrientation(LinearLayout.VERTICAL);
        capture.setBackgroundResource(R.drawable.native_card);
        capture.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 14), EtNative.dp(this, 14), EtNative.dp(this, 12));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 6));
        capture.setLayoutParams(clp);

        EditText input = new EditText(this);
        input.setBackgroundColor(Color.TRANSPARENT);
        input.setHint("记下想法、待办或安排…");
        input.setTextColor(EtNative.INK);
        input.setHintTextColor(EtNative.HINT);
        input.setTextSize(16);
        input.setMinLines(3);
        input.setMaxLines(6);
        input.setPadding(0, 0, 0, EtNative.dp(this, 6));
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
        capture.addView(input, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout captureFoot = new LinearLayout(this);
        captureFoot.setOrientation(LinearLayout.HORIZONTAL);
        captureFoot.setGravity(Gravity.CENTER_VERTICAL);
        TextView captureTip = EtNative.text(this, "转为任务时自动识别日期、项目与标签", 11.5f, EtNative.MUTED, false);
        captureTip.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        captureFoot.addView(captureTip);
        TextView saveBtn = EtNative.text(this, "记下", 13, Color.WHITE, true);
        saveBtn.setGravity(Gravity.CENTER);
        saveBtn.setPadding(EtNative.dp(this, 18), EtNative.dp(this, 9), EtNative.dp(this, 18), EtNative.dp(this, 9));
        saveBtn.setBackgroundResource(R.drawable.native_btn_primary);
        saveBtn.setClickable(true);
        saveBtn.setFocusable(true);
        captureFoot.addView(saveBtn);
        capture.addView(captureFoot);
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
            LinearLayout group = addRowGroup(col);
            for (int i = 0; i < inbox.length(); i++) {
                JSONObject item = inbox.optJSONObject(i);
                if (item != null) addInboxRow(group, item);
            }
        }

        sv.addView(col);
        contentView.addView(sv);
    }

    private void addInboxRow(LinearLayout parent, JSONObject item) {
        addGroupDivider(parent);
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundColor(Color.TRANSPARENT);
        card.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 4), EtNative.dp(this, 12));
        card.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        String content = item.optString("content", "");
        long id = item.optLong("id", 0);
        TextView tv = EtNative.text(this, content, 15.5f, EtNative.INK, false);
        tv.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
        tv.setLineSpacing(EtNative.dp(this, 2), 1f);
        card.addView(tv);

        TextView meta = EtNative.text(
            this,
            (id < 0 ? "待同步 · " : "") + EtNative.isoToLocalTime(item.optString("createdAt", ""), "M月d日 HH:mm"),
            12,
            EtNative.MUTED,
            false
        );
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mlp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 5));
        meta.setLayoutParams(mlp);
        card.addView(meta);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView convert = EtNative.text(this, "转为任务", 12.5f, EtNative.ACCENT, true);
        convert.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 7), EtNative.dp(this, 12), EtNative.dp(this, 7));
        convert.setBackgroundResource(R.drawable.native_chip_on);
        convert.setClickable(true);
        convert.setOnClickListener(v -> convertInbox(item));
        row.addView(convert);
        TextView del = EtNative.text(this, "删除", 12.5f, EtNative.DANGER, false);
        del.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 7), EtNative.dp(this, 10), EtNative.dp(this, 7));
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

    // ---------------- 我的 ----------------

    private String appVersionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    private void renderMine() {
        ScrollView sv = newScroll();
        LinearLayout col = newColumn();

        JSONObject user = boot.optJSONObject("user");
        String username = user != null ? EtNative.str(user, "username", "") : "";
        if (username.isEmpty()) username = EtStore.username(this);
        String version = appVersionName();

        LinearLayout profile = new LinearLayout(this);
        profile.setOrientation(LinearLayout.HORIZONTAL);
        profile.setGravity(Gravity.CENTER_VERTICAL);
        profile.setBackgroundResource(R.drawable.native_card);
        profile.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 14), EtNative.dp(this, 16), EtNative.dp(this, 14));
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        plp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 2));
        profile.setLayoutParams(plp);

        TextView avatar = EtNative.text(this, username.isEmpty() ? "e" : username.substring(0, 1).toUpperCase(Locale.US), 18, EtNative.ACCENT, true);
        avatar.setGravity(Gravity.CENTER);
        avatar.setBackground(EtNative.rounded(EtNative.ACCENT_WEAK, Color.TRANSPARENT, EtNative.dp(this, 22)));
        avatar.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 44), EtNative.dp(this, 44)));
        profile.addView(avatar);

        LinearLayout info = new LinearLayout(this);
        info.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        ilp.setMargins(EtNative.dp(this, 12), 0, 0, 0);
        info.setLayoutParams(ilp);
        info.addView(EtNative.text(this, username.isEmpty() ? "已登录" : username, 19, EtNative.INK, true));
        String serverText = EtStore.server(this).replaceFirst("^https?://", "");
        if (!version.isEmpty()) serverText = serverText.isEmpty() ? "v" + version : "v" + version + " · " + serverText;
        if (!serverText.isEmpty()) {
            TextView serverView = EtNative.text(this, serverText, 12, EtNative.MUTED, false);
            serverView.setPadding(0, EtNative.dp(this, 3), 0, 0);
            info.addView(serverView);
        }
        int pending = EtNativeOutbox.count(this) + EtPendingActions.count(this);
        String syncText = EtStore.lastSync(this) > 0
            ? "上次同步 " + new SimpleDateFormat("M月d日 HH:mm", Locale.US).format(new Date(EtStore.lastSync(this)))
            : "尚未同步";
        if (!EtStore.lastError(this).isEmpty()) syncText = "离线 · 显示缓存";
        if (pending > 0) syncText += " · " + pending + " 项待同步";
        TextView syncView = EtNative.text(this, syncText, 12, EtNative.MUTED, false);
        syncView.setPadding(0, EtNative.dp(this, 3), 0, 0);
        info.addView(syncView);
        profile.addView(info);
        col.addView(profile);

        addSectionHeader(col, "效率与回顾", 0, EtNative.MUTED);
        LinearLayout groupEfficiency = addRowGroup(col);
        addFlatMoreItem(groupEfficiency, "统计与复盘", "数据统计、专注趋势与周期复盘", false, v -> showReviewStats("stats", 30));
        addFlatMoreItem(groupEfficiency, "每日规划与日终收尾", "今日重点、容量与收尾记录", false, v -> showDailyRitual("plan"));
        addFlatMoreItem(groupEfficiency, "专注计时", "番茄钟 / 正计时，结束后自动记录", false, v -> showFocusDialog());
        addFlatMoreItem(groupEfficiency, "模板管理", "使用、编辑或覆盖任务模板", false, v -> showTemplatePicker());

        addSectionHeader(col, "组织与检索", 0, EtNative.MUTED);
        LinearLayout groupOrg = addRowGroup(col);
        addFlatMoreItem(groupOrg, "目标", "追踪数值目标、进度与截止日期", false, v -> showGoals());
        addFlatMoreItem(groupOrg, "项目与标签", "管理项目、标签重命名与删除", false, v -> showProjectsTags());
        addFlatMoreItem(groupOrg, "历史记录", "最近 7 / 30 天完成与跳过记录", false, v -> showHistory());
        addFlatMoreItem(groupOrg, "保存的视图", "按筛选条件组合保存常用任务列表", false, v -> showSavedViews());

        addSectionHeader(col, "日程与同步", 0, EtNative.MUTED);
        LinearLayout groupSync = addRowGroup(col);
        addFlatMoreItem(groupSync, "外部日历", "管理 ICS 订阅、刷新与启停", false, v -> showCalendarManager());
        addFlatMoreItem(groupSync, "立即同步", "刷新任务、收件箱、日程并补交队列", false, v -> refreshFromServer(true));
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            addFlatMoreItem(groupSync, "允许通知", "开启后才能收到到点提醒", false, v -> requestNotificationPermission());
        }
        if (Build.VERSION.SDK_INT >= 31) {
            android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
            if (am != null && !am.canScheduleExactAlarms()) {
                addFlatMoreItem(groupSync, "开启精确闹钟", "避免提醒被系统延迟", false, v -> {
                    try {
                        Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName()));
                        startActivity(i);
                    } catch (Exception e) {
                        toast("请在系统设置中允许精确闹钟");
                    }
                });
            }
        }

        addSectionHeader(col, "账号与数据", 0, EtNative.MUTED);
        LinearLayout groupAccount = addRowGroup(col);
        int trashCount = boot.optInt("trashCount", 0);
        addFlatMoreItem(groupAccount, "回收站", trashCount > 0 ? trashCount + " 项已删除内容，可恢复或彻底删除" : "恢复或彻底删除已删除内容", false, v -> showTrash());
        addFlatMoreItem(groupAccount, "外观", "跟随系统 / 浅色 / 深色", false, v -> showAppearanceSettings());
        addFlatMoreItem(groupAccount, "设置", "提醒、设备、账号安全与数据备份", false, v -> showSettings());
        addFlatMoreItem(groupAccount, "退出登录", "清除本机登录状态和缓存", true, v -> confirmLogout());

        TextView foot = EtNative.text(
            this,
            (version.isEmpty() ? "eToe" : "eToe v" + version) + " · 自托管个人执行与时间管理",
            11.5f,
            EtNative.MUTED,
            false
        );
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(0, EtNative.dp(this, 12), 0, 0);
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

    private void addFlatMoreItem(LinearLayout group, String title, String subtitle, boolean danger, View.OnClickListener onClick) {
        addGroupDivider(group);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackgroundColor(Color.TRANSPARENT);
        row.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 13), EtNative.dp(this, 4), EtNative.dp(this, 13));
        row.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        row.setClickable(true);
        row.setOnClickListener(onClick);

        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView titleView = EtNative.text(this, title, 15f, danger ? EtNative.DANGER : EtNative.INK, false);
        titleView.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
        texts.addView(titleView);
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView sub = EtNative.text(this, subtitle, 12f, EtNative.MUTED, false);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.setMargins(0, EtNative.dp(this, 3), 0, 0);
            sub.setLayoutParams(slp);
            sub.setMaxLines(1);
            sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
            texts.addView(sub);
        }
        row.addView(texts);
        TextView arrow = EtNative.text(this, "›", 18, hazardColor(danger), false);
        arrow.setPadding(EtNative.dp(this, 8), 0, 0, 0);
        row.addView(arrow);
        group.addView(row);
    }

    private static int hazardColor(boolean danger) {
        return danger ? EtNative.DANGER : EtNative.MUTED;
    }

    // ---------------- 原生外部日历订阅管理 ----------------

    private void refreshMonthAfterCalendarChange() {
        if (monthKey == null || monthKey.isEmpty()) {
            monthKey = today.substring(0, Math.min(7, today.length()));
        }
        loadMonth(monthKey, true);
    }

    private String calendarFetchedText(JSONObject cal) {
        String iso = EtNative.str(cal, "lastFetchedAt", "");
        if (iso.isEmpty()) return "";
        return EtNative.isoToLocalTime(iso, "M月d日 HH:mm");
    }

    private TextView statusBadge(String text, boolean ok) {
        TextView tv = EtNative.text(this, text, 10.5f, ok ? EtNative.ACCENT : EtNative.MUTED, ok);
        tv.setPadding(EtNative.dp(this, 7), EtNative.dp(this, 2), EtNative.dp(this, 7), EtNative.dp(this, 2));
        tv.setBackgroundResource(ok ? R.drawable.native_chip_on : R.drawable.native_chip);
        return tv;
    }

    private TextView miniAction(String label) {
        TextView tv = EtNative.text(this, label, 12, EtNative.INK, false);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(EtNative.dp(this, 4), EtNative.dp(this, 8), EtNative.dp(this, 4), EtNative.dp(this, 8));
        tv.setBackgroundResource(R.drawable.native_chip);
        tv.setClickable(true);
        return tv;
    }

    private void showCalendarManager() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("日历订阅"));
        TextView desc = EtNative.text(
            this,
            "添加公开或带令牌的 ICS 订阅地址，事件会只读显示在月历中。出于安全考虑会拦截本机/内网地址。",
            12,
            EtNative.MUTED,
            false
        );
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        desc.setLayoutParams(dlp);
        box.addView(desc);

        LinearLayout topRow = new LinearLayout(this);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        topRow.setLayoutParams(trlp);
        TextView addBtn = pillButton("＋ 添加外部日历", true);
        topRow.addView(addBtn);
        TextView refreshAllBtn = pillButton("全部刷新", false);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        rlp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        refreshAllBtn.setLayoutParams(rlp);
        topRow.addView(refreshAllBtn);
        box.addView(topRow);

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        addBtn.setOnClickListener(v -> showCalendarForm(null, () -> loadCalendarManagerList(body)));
        refreshAllBtn.setOnClickListener(v -> refreshAllExternalCalendars(body));
        loadCalendarManagerList(body);
    }

    private void loadCalendarManagerList(LinearLayout body) {
        calendarBusy = true;
        body.removeAllViews();
        TextView loading = EtNative.text(this, "加载中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 22), 0, EtNative.dp(this, 22));
        body.addView(loading);
        new Thread(() -> {
            try {
                String raw = EtApi.get(getApplicationContext(), "/external-calendars");
                JSONArray items = new JSONObject(raw).optJSONArray("items");
                final JSONArray list = items == null ? new JSONArray() : items;
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    renderCalendarManagerList(body, list);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load external calendars failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "加载失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 18), 0, EtNative.dp(this, 10));
                    body.addView(err);
                    TextView retry = pillButton("重试", false);
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    retry.setLayoutParams(rlp);
                    retry.setOnClickListener(v -> loadCalendarManagerList(body));
                    body.addView(retry);
                });
            }
        }, "etoe-native-cal-list").start();
    }

    private void renderCalendarManagerList(LinearLayout body, JSONArray items) {
        body.removeAllViews();
        if (items.length() == 0) {
            TextView empty = EtNative.text(this, "还没有外部日历。添加后可在这里刷新、启停或删除。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 22), EtNative.dp(this, 14), EtNative.dp(this, 22));
            empty.setBackgroundResource(R.drawable.native_card);
            body.addView(empty);
            return;
        }
        for (int i = 0; i < items.length(); i++) {
            final JSONObject cal = items.optJSONObject(i);
            if (cal == null) continue;
            boolean enabled = cal.optBoolean("enabled", true);
            String name = EtNative.str(cal, "name", "外部日历");
            String url = EtNative.str(cal, "url", "");
            String error = EtNative.str(cal, "lastError", "");

            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setBackgroundResource(R.drawable.native_card);
            card.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 14), EtNative.dp(this, 12));
            LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cardLp.setMargins(0, 0, 0, EtNative.dp(this, 8));
            card.setLayoutParams(cardLp);
            if (!enabled) card.setAlpha(0.72f);

            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            TextView dot = EtNative.text(this, "●", 11, parseColorSafe(EtNative.str(cal, "color", CAL_COLORS[0]), Color.parseColor(CAL_COLORS[0])), false);
            dot.setPadding(0, 0, EtNative.dp(this, 5), 0);
            top.addView(dot);
            TextView nameView = EtNative.text(this, name, 14, EtNative.INK, true);
            nameView.setSingleLine(true);
            nameView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            nameView.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            top.addView(nameView);
            TextView badge = statusBadge(enabled ? "已启用" : "已停用", enabled);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            blp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
            badge.setLayoutParams(blp);
            top.addView(badge);
            if (!error.isEmpty()) {
                TextView errBadge = statusBadge("刷新失败", false);
                errBadge.setTextColor(EtNative.DANGER);
                LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                elp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                errBadge.setLayoutParams(elp);
                top.addView(errBadge);
            }
            card.addView(top);

            if (!url.isEmpty()) {
                TextView urlView = EtNative.text(this, url, 11, EtNative.MUTED, false);
                urlView.setSingleLine(true);
                urlView.setEllipsize(android.text.TextUtils.TruncateAt.END);
                urlView.setPadding(0, EtNative.dp(this, 5), 0, 0);
                card.addView(urlView);
            }

            StringBuilder meta = new StringBuilder();
            meta.append(cal.optInt("eventCount", 0)).append(" 个事件");
            String fetched = calendarFetchedText(cal);
            if (!fetched.isEmpty()) meta.append(" · 上次刷新 ").append(fetched);
            if (!error.isEmpty()) meta.append(" · ").append(error);
            TextView metaView = EtNative.text(this, meta.toString(), 11.5f, error.isEmpty() ? EtNative.MUTED : EtNative.DANGER, false);
            metaView.setPadding(0, EtNative.dp(this, 4), 0, 0);
            metaView.setMaxLines(2);
            metaView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            card.addView(metaView);

            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            alp.setMargins(0, EtNative.dp(this, 9), 0, 0);
            actions.setLayoutParams(alp);
            String[] actionLabels = { "刷新", "编辑", enabled ? "停用" : "启用", "删除" };
            for (int a = 0; a < actionLabels.length; a++) {
                final int idx = a;
                TextView btn = miniAction(actionLabels[a]);
                if (a == 3) btn.setTextColor(EtNative.DANGER);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (a > 0) lp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                btn.setLayoutParams(lp);
                btn.setOnClickListener(v -> {
                    if (idx == 0) refreshExternalCalendar(cal, body);
                    else if (idx == 1) showCalendarForm(cal, () -> loadCalendarManagerList(body));
                    else if (idx == 2) toggleExternalCalendar(cal, body);
                    else confirmDeleteExternalCalendar(cal, body);
                });
                actions.addView(btn);
            }
            card.addView(actions);
            body.addView(card);
        }
    }

    private void toggleExternalCalendar(JSONObject cal, LinearLayout body) {
        if (calendarBusy) return;
        calendarBusy = true;
        final long id = cal.optLong("id", 0);
        final boolean next = !cal.optBoolean("enabled", true);
        final String name = EtNative.str(cal, "name", "外部日历");
        new Thread(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("enabled", next);
                EtApi.patch(getApplicationContext(), "/external-calendars/" + id, payload.toString());
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast(next ? "已启用「" + name + "」" : "已停用「" + name + "」");
                    loadCalendarManagerList(body);
                    refreshMonthAfterCalendarChange();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "toggle external calendar failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast("操作失败：" + msg);
                });
            }
        }, "etoe-native-cal-toggle").start();
    }

    private void refreshExternalCalendar(JSONObject cal, LinearLayout body) {
        if (calendarBusy) return;
        calendarBusy = true;
        toast("正在刷新…");
        final long id = cal.optLong("id", 0);
        final String name = EtNative.str(cal, "name", "外部日历");
        new Thread(() -> {
            try {
                String raw = EtApi.postForString(getApplicationContext(), "/external-calendars/" + id + "/refresh", "{}");
                JSONObject updated = new JSONObject(raw);
                final String error = EtNative.str(updated, "lastError", "");
                final String msg = error.isEmpty()
                    ? "已刷新「" + name + "」，共 " + updated.optInt("eventCount", 0) + " 个日程"
                    : "刷新失败：" + error;
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast(msg);
                    loadCalendarManagerList(body);
                    refreshMonthAfterCalendarChange();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "refresh external calendar failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast("刷新失败：" + msg);
                });
            }
        }, "etoe-native-cal-refresh").start();
    }

    private void refreshAllExternalCalendars(LinearLayout body) {
        if (calendarBusy) return;
        calendarBusy = true;
        toast("正在刷新全部…");
        new Thread(() -> {
            try {
                String raw = EtApi.postForString(getApplicationContext(), "/external-calendars/refresh-all", "{}");
                JSONObject result = new JSONObject(raw);
                final int refreshed = result.optInt("refreshed", 0);
                final int failed = result.optInt("failed", 0);
                final String msg = failed > 0
                    ? "已刷新 " + refreshed + " 个，" + failed + " 个失败"
                    : "已刷新全部 " + refreshed + " 个外部日历";
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast(msg);
                    loadCalendarManagerList(body);
                    refreshMonthAfterCalendarChange();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "refresh all external calendars failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast("刷新失败：" + msg);
                });
            }
        }, "etoe-native-cal-refresh-all").start();
    }

    private void confirmDeleteExternalCalendar(JSONObject cal, LinearLayout body) {
        if (calendarBusy) return;
        final long id = cal.optLong("id", 0);
        final String name = EtNative.str(cal, "name", "外部日历");
        new AlertDialog.Builder(this)
            .setTitle("删除外部日历")
            .setMessage("删除「" + name + "」？它的事件会从日历中移除，原 ICS 订阅不受影响。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dlg, which) -> deleteExternalCalendar(id, name, body))
            .show();
    }

    private void deleteExternalCalendar(long id, String name, LinearLayout body) {
        if (calendarBusy) return;
        calendarBusy = true;
        new Thread(() -> {
            try {
                EtApi.delete(getApplicationContext(), "/external-calendars/" + id);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast("已删除「" + name + "」");
                    loadCalendarManagerList(body);
                    refreshMonthAfterCalendarChange();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "delete external calendar failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    calendarBusy = false;
                    toast("删除失败：" + msg);
                });
            }
        }, "etoe-native-cal-delete").start();
    }

    private void renderCalendarColorSwatches(LinearLayout row, List<String> colors, String[] selected) {
        row.removeAllViews();
        for (String c : colors) {
            final String color = c;
            boolean on = color.equalsIgnoreCase(selected[0]);
            TextView sw = EtNative.text(this, on ? "✓" : "", 13, Color.WHITE, true);
            sw.setGravity(Gravity.CENTER);
            sw.setBackground(EtNative.rounded(parseColorSafe(color, Color.parseColor(CAL_COLORS[0])), on ? EtNative.INK : Color.TRANSPARENT, EtNative.dp(this, 16)));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(EtNative.dp(this, 34), EtNative.dp(this, 34));
            lp.setMargins(0, 0, EtNative.dp(this, 9), 0);
            sw.setLayoutParams(lp);
            sw.setClickable(true);
            sw.setOnClickListener(v -> {
                selected[0] = color;
                renderCalendarColorSwatches(row, colors, selected);
            });
            row.addView(sw);
        }
    }

    private void showCalendarForm(JSONObject cal, Runnable onSaved) {
        final boolean isNew = cal == null;
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(isNew ? "添加外部日历" : "编辑外部日历"));

        box.addView(fieldLabel("名称"));
        final EditText nameInput = inputField("例如：工作日历", isNew ? "" : EtNative.str(cal, "name", ""));
        nameInput.setSingleLine(true);
        box.addView(nameInput);

        box.addView(fieldLabel("ICS 订阅地址"));
        final EditText urlInput = inputField("https://…/calendar.ics", isNew ? "" : EtNative.str(cal, "url", ""));
        urlInput.setSingleLine(true);
        urlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        box.addView(urlInput);

        TextView hint = EtNative.text(this, "支持公开或带令牌的 ICS 订阅地址；单个文件上限 2MB，超时 8 秒。", 11, EtNative.MUTED, false);
        hint.setPadding(0, EtNative.dp(this, 6), 0, 0);
        box.addView(hint);

        box.addView(fieldLabel("日历颜色"));
        final String initialColor = isNew ? CAL_COLORS[0] : EtNative.str(cal, "color", CAL_COLORS[0]);
        final String[] selectedColor = { initialColor.matches("^#[0-9a-fA-F]{6}$") ? initialColor : CAL_COLORS[0] };
        final List<String> colors = new ArrayList<>();
        for (String c : CAL_COLORS) colors.add(c);
        boolean hasInitial = false;
        for (String c : colors) if (c.equalsIgnoreCase(selectedColor[0])) hasInitial = true;
        if (!hasInitial) colors.add(selectedColor[0].toLowerCase(Locale.US));
        LinearLayout swatchRow = new LinearLayout(this);
        swatchRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams swlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        swlp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        swatchRow.setLayoutParams(swlp);
        renderCalendarColorSwatches(swatchRow, colors, selectedColor);
        box.addView(swatchRow);

        TextView formError = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        formError.setPadding(0, EtNative.dp(this, 8), 0, 0);
        formError.setVisibility(View.GONE);
        box.addView(formError);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 14), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancelBtn = pillButton("取消", false);
        actions.addView(cancelBtn);
        final TextView saveBtn = pillButton(isNew ? "添加外部日历" : "保存修改", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        saveBtn.setLayoutParams(slp);
        actions.addView(saveBtn);
        box.addView(actions);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.88f);
        cancelBtn.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        saveBtn.setOnClickListener(v -> {
            if (busy[0]) return;
            String name = nameInput.getText().toString().trim();
            String url = urlInput.getText().toString().trim();
            if (name.isEmpty()) {
                formError.setText("请填写名称");
                formError.setVisibility(View.VISIBLE);
                return;
            }
            if (!url.startsWith("http://") && !url.startsWith("https://")) {
                formError.setText("订阅地址要以 http:// 或 https:// 开头");
                formError.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            saveBtn.setText(isNew ? "抓取中…" : "保存中…");
            formError.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("name", name);
                    payload.put("url", url);
                    payload.put("color", selectedColor[0]);
                    final JSONObject result;
                    if (isNew) {
                        result = new JSONObject(EtApi.postForString(getApplicationContext(), "/external-calendars", payload.toString()));
                    } else {
                        result = new JSONObject(EtApi.patchForString(getApplicationContext(), "/external-calendars/" + cal.optLong("id", 0), payload.toString(), null));
                    }
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        if (holder[0] != null) holder[0].dismiss();
                        String addedName = EtNative.str(result, "name", name);
                        String toastMsg = isNew
                            ? "已添加「" + addedName + "」，共 " + result.optInt("eventCount", 0) + " 个日程"
                            : "已保存「" + addedName + "」";
                        toast(toastMsg);
                        if (onSaved != null) onSaved.run();
                        refreshMonthAfterCalendarChange();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save external calendar failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        saveBtn.setText(isNew ? "添加外部日历" : "保存修改");
                        formError.setText(msg);
                        formError.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-cal-save").start();
        });
    }

    // ---------------- 原生统计与复盘 ----------------

    private void showReviewStats(String initialTab, int initialDays) {
        final String tab = "review".equals(initialTab) ? "review" : "stats";
        final int days = Math.max(7, Math.min(365, initialDays <= 0 ? (tab.equals("review") ? 7 : 30) : initialDays));
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("统计与复盘"));

        LinearLayout tabRow = new LinearLayout(this);
        tabRow.setOrientation(LinearLayout.HORIZONTAL);
        tabRow.setBackground(EtNative.rounded(EtNative.CHIP, Color.TRANSPARENT, EtNative.dp(this, 12)));
        tabRow.setPadding(EtNative.dp(this, 3), EtNative.dp(this, 3), EtNative.dp(this, 3), EtNative.dp(this, 3));
        LinearLayout.LayoutParams tabLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tabLp.setMargins(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 8));
        tabRow.setLayoutParams(tabLp);
        TextView statsTab = segmentButton("数据统计", tab.equals("stats"), v -> {});
        statsTab.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        tabRow.addView(statsTab);
        TextView reviewTab = segmentButton("复盘报告", tab.equals("review"), v -> {});
        LinearLayout.LayoutParams rtlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        rtlp.setMargins(EtNative.dp(this, 3), 0, 0, 0);
        reviewTab.setLayoutParams(rtlp);
        tabRow.addView(reviewTab);
        box.addView(tabRow);

        final Dialog[] holder = new Dialog[1];
        LinearLayout rangeRow = new LinearLayout(this);
        rangeRow.setOrientation(LinearLayout.HORIZONTAL);
        rangeRow.setBackground(EtNative.rounded(EtNative.CHIP, Color.TRANSPARENT, EtNative.dp(this, 11)));
        rangeRow.setPadding(EtNative.dp(this, 3), EtNative.dp(this, 3), EtNative.dp(this, 3), EtNative.dp(this, 3));
        LinearLayout.LayoutParams rangeLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rangeLp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        rangeRow.setLayoutParams(rangeLp);
        int[] ranges = { 7, 14, 30, 90 };
        for (int i = 0; i < ranges.length; i++) {
            final int d = ranges[i];
            TextView chip = segmentButton(d + " 天", days == d, v -> {
                if (d == days) return;
                if (holder[0] != null) holder[0].dismiss();
                showReviewStats(tab, d);
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (i > 0) lp.setMargins(EtNative.dp(this, 2), 0, 0, 0);
            chip.setLayoutParams(lp);
            rangeRow.addView(chip);
        }
        box.addView(rangeRow);

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);

        TextView loading = EtNative.text(this, "加载中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 26), 0, EtNative.dp(this, 26));
        body.addView(loading);

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);

        holder[0] = showSheet(box, 0.94f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        statsTab.setOnClickListener(v -> {
            if (tab.equals("stats")) return;
            if (holder[0] != null) holder[0].dismiss();
            showReviewStats("stats", 30);
        });
        reviewTab.setOnClickListener(v -> {
            if (tab.equals("review")) return;
            if (holder[0] != null) holder[0].dismiss();
            showReviewStats("review", 7);
        });

        new Thread(() -> {
            try {
                if (tab.equals("stats")) {
                    String raw = EtApi.get(getApplicationContext(), "/stats?days=" + days);
                    JSONObject data = new JSONObject(raw);
                    runOnUiThread(() -> {
                        if (destroyed || holder[0] == null || !holder[0].isShowing()) return;
                        body.removeAllViews();
                        renderStatsContent(body, data, days);
                    });
                } else {
                    String from = EtNative.addDays(today, -(days - 1));
                    String raw = EtApi.get(getApplicationContext(), "/review?from=" + from + "&to=" + today);
                    JSONObject data = new JSONObject(raw);
                    runOnUiThread(() -> {
                        if (destroyed || holder[0] == null || !holder[0].isShowing()) return;
                        body.removeAllViews();
                        renderReviewContent(body, data, days, from);
                    });
                }
            } catch (Exception e) {
                Log.w("EtNativeSync", "load review/stats failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed || holder[0] == null || !holder[0].isShowing()) return;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "加载失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 14));
                    body.addView(err);
                    TextView retry = pillButton("重试", false);
                    retry.setOnClickListener(v -> {
                        holder[0].dismiss();
                        showReviewStats(tab, days);
                    });
                    body.addView(retry);
                });
            }
        }, "etoe-native-stats").start();
    }

    private String formatGoalNumber(double v) {
        if (Math.abs(v - Math.rint(v)) < 0.005) return String.valueOf((long) Math.rint(v));
        return String.format(Locale.US, "%.1f", v);
    }

    private void addStatGrid(LinearLayout parent, List<String[]> cards) {
        int idx = 0;
        while (idx < cards.size()) {
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.setMargins(0, 0, 0, EtNative.dp(this, 7));
            row.setLayoutParams(rlp);
            for (int c = 0; c < 2; c++) {
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackgroundResource(R.drawable.native_card);
                card.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 12), EtNative.dp(this, 12));
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (c == 1) clp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
                card.setLayoutParams(clp);
                if (idx < cards.size()) {
                    String[] item = cards.get(idx);
                    card.addView(EtNative.text(this, item[0], 11.5f, EtNative.MUTED, false));
                    TextView value = EtNative.text(this, item[1], 21, EtNative.INK, true);
                    LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    vlp.setMargins(0, EtNative.dp(this, 4), 0, 0);
                    value.setLayoutParams(vlp);
                    value.setSingleLine(true);
                    value.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    card.addView(value);
                    if (item.length > 2 && item[2] != null && !item[2].isEmpty()) {
                        TextView sub = EtNative.text(this, item[2], 11.5f, EtNative.MUTED, false);
                        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                        slp.setMargins(0, EtNative.dp(this, 4), 0, 0);
                        sub.setLayoutParams(slp);
                        sub.setMaxLines(2);
                        sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
                        card.addView(sub);
                    }
                } else {
                    card.setVisibility(View.INVISIBLE);
                }
                row.addView(card);
                idx++;
            }
            parent.addView(row);
        }
    }

    private void renderStatsContent(LinearLayout body, JSONObject data, int days) {
        int streak = data.optInt("streak", 0);
        int doneTotal = data.optInt("doneTotal", 0);
        int onTime = data.optInt("onTime", 0);
        int onTimeRate = data.optInt("onTimeRate", 0);
        int focusSeconds = data.optInt("focusSeconds", 0);
        int focusSessions = data.optInt("focusSessions", 0);
        int activeTasks = data.optInt("activeTasks", 0);
        int archived = data.optInt("archived", 0);
        JSONObject planStats = data.optJSONObject("planStats");
        if (planStats == null) planStats = new JSONObject();
        int focusPlanRate = planStats.optInt("focusPlanRate", 0);
        int focusPlanDone = planStats.optInt("focusPlanDone", 0);
        int focusPlanTotal = planStats.optInt("focusPlanTotal", 0);
        int plannedDays = planStats.optInt("plannedDays", 0);
        int shutdownDays = planStats.optInt("shutdownDays", 0);
        int shutdownStreak = planStats.optInt("shutdownStreak", 0);

        JSONArray daily = data.optJSONArray("daily");
        if (daily == null) daily = new JSONArray();
        int n = daily.length();
        float[] doneVals = new float[n];
        float[] totalVals = new float[n];
        int last7 = 0;
        int prev7 = 0;
        int totalDone = 0;
        int peakDone = 0;
        for (int i = 0; i < n; i++) {
            JSONObject d = daily.optJSONObject(i);
            if (d == null) continue;
            int total = d.optInt("total", 0);
            int done = d.optInt("done", 0);
            doneVals[i] = done;
            totalVals[i] = total;
            totalDone += done;
            if (done > peakDone) peakDone = done;
            if (i >= n - 7) last7 += done;
            else if (i >= n - 14 && i < n - 7) prev7 += done;
        }
        int diff = last7 - prev7;

        List<String[]> cards = new ArrayList<>();
        cards.add(new String[] { "连续完成", streak + " 天", "今天有完成就算连着" });
        cards.add(new String[] { "累计完成", String.valueOf(doneTotal), "近 " + days + " 天" });
        cards.add(new String[] { "按时率", onTimeRate + "%", onTime + "/" + doneTotal + " 件在到期前完成" });
        cards.add(new String[] { "本周对比上周", (diff >= 0 ? "+" : "") + diff, "本周 " + last7 + " · 上周 " + prev7 });
        cards.add(new String[] { "专注时长", formatFocusSeconds(focusSeconds), "近 " + days + " 天 · " + focusSessions + " 次专注" });
        cards.add(new String[] { "重点任务完成率", focusPlanRate + "%", focusPlanDone + "/" + focusPlanTotal + " 件每日重点完成" });
        cards.add(new String[] { "连续日终收尾", shutdownStreak + " 天", "近 " + days + " 天规划 " + plannedDays + " 天 · 收尾 " + shutdownDays + " 天" });
        cards.add(new String[] { "当前任务", activeTasks + " 进行中", "归档 " + archived + " 件" });
        addStatGrid(body, cards);

        // 每天完成情况
        TextView chartTitle = EtNative.text(this, "每天完成情况", 13, EtNative.INK, true);
        chartTitle.setPadding(0, EtNative.dp(this, 8), 0, EtNative.dp(this, 2));
        body.addView(chartTitle);
        TextView chartHint = EtNative.text(this, "峰值 " + peakDone + " 件/天 · 共完成 " + totalDone + " 件", 11.5f, EtNative.MUTED, false);
        body.addView(chartHint);
        EtBarChartView chart = new EtBarChartView(
            this,
            doneVals,
            totalVals,
            EtNative.ACCENT,
            EtNative.TRACK
        );
        LinearLayout.LayoutParams chartLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 126));
        chartLp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        chart.setLayoutParams(chartLp);
        body.addView(chart);
        TextView chartLegend = EtNative.text(this, "深色：完成   浅色：应做（共 " + days + " 天）", 10.5f, EtNative.MUTED, false);
        chartLegend.setPadding(0, EtNative.dp(this, 4), 0, 0);
        body.addView(chartLegend);

        // 专注趋势
        JSONArray focusDaily = data.optJSONArray("focusDaily");
        if (focusDaily != null && focusDaily.length() > 0) {
            float[] focusVals = new float[focusDaily.length()];
            int peakMinutes = 0;
            boolean anyFocus = false;
            for (int i = 0; i < focusDaily.length(); i++) {
                JSONObject f = focusDaily.optJSONObject(i);
                if (f == null) continue;
                int sec = f.optInt("seconds", 0);
                int mins = Math.round(sec / 60f);
                focusVals[i] = mins;
                if (mins > peakMinutes) peakMinutes = mins;
                if (sec > 0) anyFocus = true;
            }
            if (anyFocus) {
                TextView ft = EtNative.text(this, "专注趋势", 13, EtNative.INK, true);
                ft.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 2));
                body.addView(ft);
                TextView fh = EtNative.text(this, "峰值 " + peakMinutes + " 分钟/天 · 共 " + focusSessions + " 次专注", 11.5f, EtNative.MUTED, false);
                body.addView(fh);
                EtBarChartView fchart = new EtBarChartView(
                    this,
                    focusVals,
                    null,
                    Color.parseColor("#3B6FD4"),
                    Color.parseColor("#3B6FD4")
                );
                LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 108));
                flp.setMargins(0, EtNative.dp(this, 6), 0, 0);
                fchart.setLayoutParams(flp);
                body.addView(fchart);
            }
        }

        // 项目分布
        JSONArray byProject = data.optJSONArray("byProject");
        if (byProject != null && byProject.length() > 0) {
            TextView pt = EtNative.text(this, "项目分布", 13, EtNative.INK, true);
            pt.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 4));
            body.addView(pt);
            int maxDone = 1;
            for (int i = 0; i < byProject.length(); i++) {
                JSONObject p = byProject.optJSONObject(i);
                if (p != null) maxDone = Math.max(maxDone, p.optInt("done", 0));
            }
            for (int i = 0; i < byProject.length(); i++) {
                JSONObject p = byProject.optJSONObject(i);
                if (p == null) continue;
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(0, EtNative.dp(this, 5), 0, EtNative.dp(this, 5));
                int color = parseColorSafe(p.optString("color", "#94a3b8"), Color.parseColor("#94a3b8"));
                TextView dot = EtNative.text(this, "●", 10, color, false);
                dot.setPadding(0, 0, EtNative.dp(this, 4), 0);
                row.addView(dot);
                TextView name = EtNative.text(this, p.optString("name", "收件箱"), 12.5f, EtNative.INK, false);
                name.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 92), ViewGroup.LayoutParams.WRAP_CONTENT));
                name.setMaxLines(1);
                name.setEllipsize(android.text.TextUtils.TruncateAt.END);
                row.addView(name);
                android.widget.ProgressBar bar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
                bar.setMax(maxDone);
                bar.setProgress(Math.min(maxDone, p.optInt("done", 0)));
                bar.setProgressTintList(android.content.res.ColorStateList.valueOf(color));
                bar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(EtNative.TRACK));
                LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(0, EtNative.dp(this, 8), 1f);
                blp.setMargins(0, 0, EtNative.dp(this, 8), 0);
                bar.setLayoutParams(blp);
                row.addView(bar);
                TextView cnt = EtNative.text(this, String.valueOf(p.optInt("done", 0)), 12, EtNative.MUTED, false);
                cnt.setGravity(Gravity.END);
                cnt.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 32), ViewGroup.LayoutParams.WRAP_CONTENT));
                row.addView(cnt);
                body.addView(row);
            }
        }

        // 完成时段
        JSONArray byHour = data.optJSONArray("byHour");
        if (byHour != null && byHour.length() > 0) {
            TextView ht = EtNative.text(this, "完成时段", 13, EtNative.INK, true);
            ht.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 4));
            body.addView(ht);
            StringBuilder hours = new StringBuilder();
            for (int i = 0; i < byHour.length(); i++) {
                JSONObject h = byHour.optJSONObject(i);
                if (h == null) continue;
                if (hours.length() > 0) hours.append(" · ");
                hours.append(h.optString("hour", "00")).append(" 时 ").append(h.optInt("n", 0)).append(" 件");
            }
            TextView hourTv = EtNative.text(this, hours.toString(), 12, EtNative.MUTED, false);
            hourTv.setLineSpacing(EtNative.dp(this, 2), 1f);
            body.addView(hourTv);
        }
    }

    private void renderReviewContent(LinearLayout body, JSONObject data, int days, String from) {
        JSONObject summary = data.optJSONObject("summary");
        if (summary == null) summary = new JSONObject();
        JSONObject focus = data.optJSONObject("focus");
        if (focus == null) focus = new JSONObject();
        JSONObject planning = data.optJSONObject("planning");
        if (planning == null) planning = new JSONObject();
        int done = summary.optInt("done", 0);
        int pending = summary.optInt("pending", 0);
        int onTimeRate = summary.optInt("onTimeRate", 0);
        int activeDays = summary.optInt("activeDays", 0);
        int focusSeconds = focus.optInt("totalSeconds", 0);
        int focusSessions = focus.optInt("sessions", 0);
        int focusDone = planning.optInt("focusDone", 0);
        int focusTotal = planning.optInt("focusTotal", 0);
        int focusRate = planning.optInt("focusRate", 0);
        int plannedDays = planning.optInt("plannedDays", 0);
        int shutdownDays = planning.optInt("shutdownDays", 0);

        String label = days <= 7 ? "周报" : days <= 14 ? "双周报" : days <= 31 ? "月报" : days <= 92 ? "季度报" : "阶段报告";
        TextView rangeTitle = EtNative.text(this, label + " · " + from + " ~ " + today, 13, EtNative.INK, true);
        rangeTitle.setPadding(0, 0, 0, EtNative.dp(this, 6));
        body.addView(rangeTitle);

        List<String[]> cards = new ArrayList<>();
        cards.add(new String[] { "完成", String.valueOf(done), "安排 " + summary.optInt("total", 0) + " 件" });
        cards.add(new String[] { "未完成", String.valueOf(pending), "跳过 " + summary.optInt("skipped", 0) + " 件" });
        cards.add(new String[] { "按时率", onTimeRate + "%", summary.optInt("onTime", 0) + "/" + done + " 件" });
        cards.add(new String[] { "有记录天数", activeDays + "/" + days, "连续完成 " + summary.optInt("streak", 0) + " 天" });
        cards.add(new String[] { "专注投入", formatFocusSeconds(focusSeconds), focusSessions + " 次专注" });
        cards.add(new String[] { "重点任务完成", focusDone + "/" + focusTotal, focusTotal > 0 ? focusRate + "%" : "本区间未设重点" });
        cards.add(new String[] { "规划 / 收尾", plannedDays + " / " + shutdownDays + " 天", "每日规划与日终收尾" });
        cards.add(new String[] { "专注次数", focusSessions + " 次", "按开始时间计入区间" });
        addStatGrid(body, cards);

        // 每日完成趋势
        JSONArray daily = data.optJSONArray("daily");
        if (daily != null && daily.length() > 0) {
            int n = daily.length();
            float[] doneVals = new float[n];
            float[] totalVals = new float[n];
            int peak = 0;
            for (int i = 0; i < n; i++) {
                JSONObject d = daily.optJSONObject(i);
                if (d == null) continue;
                doneVals[i] = d.optInt("done", 0);
                totalVals[i] = d.optInt("total", 0);
                if (doneVals[i] > peak) peak = (int) doneVals[i];
            }
            TextView trendTitle = EtNative.text(this, "每日完成趋势", 13, EtNative.INK, true);
            trendTitle.setPadding(0, EtNative.dp(this, 6), 0, EtNative.dp(this, 2));
            body.addView(trendTitle);
            TextView trendHint = EtNative.text(this, "峰值 " + peak + " 件/天 · 共完成 " + done + " 件", 11.5f, EtNative.MUTED, false);
            body.addView(trendHint);
            EtBarChartView chart = new EtBarChartView(this, doneVals, totalVals, EtNative.ACCENT, EtNative.TRACK);
            LinearLayout.LayoutParams chartLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 104));
            chartLp.setMargins(0, EtNative.dp(this, 6), 0, 0);
            chart.setLayoutParams(chartLp);
            body.addView(chart);
        }

        // 专注投入（按项目）
        JSONArray focusProjects = focus.optJSONArray("byProject");
        if (focusProjects != null && focusProjects.length() > 0) {
            TextView ft = EtNative.text(this, "专注投入", 13, EtNative.INK, true);
            ft.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 4));
            body.addView(ft);
            for (int i = 0; i < focusProjects.length(); i++) {
                JSONObject p = focusProjects.optJSONObject(i);
                if (p == null) continue;
                String name = p.optString("name", "专注");
                int color = parseColorSafe(p.optString("color", "#3B6FD4"), Color.parseColor("#3B6FD4"));
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(0, EtNative.dp(this, 5), 0, EtNative.dp(this, 5));
                TextView dot = EtNative.text(this, "●", 10, color, false);
                dot.setPadding(0, 0, EtNative.dp(this, 4), 0);
                row.addView(dot);
                TextView nm = EtNative.text(this, name, 12.5f, EtNative.INK, false);
                nm.setMaxLines(1);
                nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
                nm.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                row.addView(nm);
                TextView val = EtNative.text(this, formatFocusSeconds(p.optInt("seconds", 0)) + " · " + p.optInt("sessions", 0) + " 次", 12, EtNative.MUTED, false);
                row.addView(val);
                body.addView(row);
            }
        }

        // 习惯 / 循环任务
        JSONArray habits = data.optJSONArray("habits");
        if (habits != null && habits.length() > 0) {
            TextView ht = EtNative.text(this, "习惯 / 循环任务", 13, EtNative.INK, true);
            ht.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 4));
            body.addView(ht);
            int limit = Math.min(habits.length(), 8);
            for (int i = 0; i < limit; i++) {
                JSONObject h = habits.optJSONObject(i);
                if (h == null) continue;
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.VERTICAL);
                row.setBackgroundResource(R.drawable.native_card);
                row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 8));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.setMargins(0, 0, 0, EtNative.dp(this, 6));
                row.setLayoutParams(rlp);
                LinearLayout top = new LinearLayout(this);
                top.setOrientation(LinearLayout.HORIZONTAL);
                top.setGravity(Gravity.CENTER_VERTICAL);
                TextView title = EtNative.text(this, h.optString("title", "任务"), 13, EtNative.INK, true);
                title.setMaxLines(1);
                title.setEllipsize(android.text.TextUtils.TruncateAt.END);
                title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                top.addView(title);
                TextView rate = EtNative.text(this, h.optInt("rate", 0) + "%", 12.5f, EtNative.ACCENT, true);
                top.addView(rate);
                row.addView(top);
                TextView meta = EtNative.text(this,
                    "完成 " + h.optInt("done", 0) + "/" + h.optInt("total", 0) +
                    " · 当前连续 " + h.optInt("currentStreak", 0) + " · 最长连续 " + h.optInt("bestStreak", 0),
                    11.5f, EtNative.MUTED, false);
                meta.setPadding(0, EtNative.dp(this, 3), 0, 0);
                row.addView(meta);
                body.addView(row);
            }
        }

        // 目标进展
        JSONArray goals = data.optJSONArray("goals");
        if (goals != null && goals.length() > 0) {
            TextView gt = EtNative.text(this, "目标进展", 13, EtNative.INK, true);
            gt.setPadding(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 4));
            body.addView(gt);
            int limit = Math.min(goals.length(), 8);
            for (int i = 0; i < limit; i++) {
                JSONObject g = goals.optJSONObject(i);
                if (g == null) continue;
                boolean doneGoal = "done".equals(g.optString("status", ""));
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.VERTICAL);
                row.setBackgroundResource(R.drawable.native_card);
                row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 8), EtNative.dp(this, 12), EtNative.dp(this, 8));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.setMargins(0, 0, 0, EtNative.dp(this, 6));
                row.setLayoutParams(rlp);
                TextView title = EtNative.text(this, (doneGoal ? "✓ " : "") + g.optString("title", "目标"), 13, doneGoal ? EtNative.ACCENT : EtNative.INK, true);
                title.setMaxLines(1);
                title.setEllipsize(android.text.TextUtils.TruncateAt.END);
                row.addView(title);
                String cur = formatGoalNumber(g.optDouble("currentValue", 0));
                String target = formatGoalNumber(g.optDouble("targetValue", 0));
                String unit = EtNative.str(g, "unit", "");
                String dueDate = EtNative.str(g, "dueDate", "");
                String dueText = doneGoal ? "已完成" : (dueDate.isEmpty() ? "未设截止日期" : "截止 " + dueDate);
                String proj = EtNative.str(g, "projectName", "");
                TextView meta = EtNative.text(this,
                    cur + " / " + target + (unit.isEmpty() ? "" : " " + unit) + " · " + dueText + (proj.isEmpty() ? "" : " · " + proj),
                    11.5f, EtNative.MUTED, false);
                meta.setPadding(0, EtNative.dp(this, 3), 0, 0);
                row.addView(meta);
                body.addView(row);
            }
        }

        // 最近完成
        JSONArray completions = data.optJSONArray("completions");
        if (completions != null && completions.length() > 0) {
            TextView ct = EtNative.text(this, "最近完成", 13, EtNative.INK, true);
            ct.setPadding(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 4));
            body.addView(ct);
            int limit = Math.min(completions.length(), 10);
            for (int i = 0; i < limit; i++) {
                JSONObject c = completions.optJSONObject(i);
                if (c == null) continue;
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
                TextView date = EtNative.text(this, EtNative.dateShort(c.optString("dueDate", ""), today), 11.5f, EtNative.MUTED, false);
                date.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 58), ViewGroup.LayoutParams.WRAP_CONTENT));
                row.addView(date);
                TextView title = EtNative.text(this, c.optString("title", "任务"), 12.5f, EtNative.INK, false);
                title.setMaxLines(1);
                title.setEllipsize(android.text.TextUtils.TruncateAt.END);
                title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                row.addView(title);
                String proj = EtNative.str(c, "projectName", "");
                if (!proj.isEmpty()) {
                    TextView pv = EtNative.text(this, proj, 11, EtNative.MUTED, false);
                    pv.setMaxLines(1);
                    pv.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    pv.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 72), ViewGroup.LayoutParams.WRAP_CONTENT));
                    pv.setGravity(Gravity.END);
                    row.addView(pv);
                }
                body.addView(row);
            }
        }

        String markdown = data.optString("markdown", "");
        TextView md = EtNative.text(this, markdown, 11.5f, EtNative.INK, false);
        md.setTypeface(android.graphics.Typeface.MONOSPACE);
        md.setLineSpacing(EtNative.dp(this, 2), 1f);
        md.setTextIsSelectable(true);
        md.setBackgroundResource(R.drawable.native_card);
        md.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 12), EtNative.dp(this, 12), EtNative.dp(this, 12));
        LinearLayout.LayoutParams mdlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mdlp.setMargins(0, EtNative.dp(this, 4), 0, 0);
        md.setLayoutParams(mdlp);
        body.addView(md);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        actions.setLayoutParams(alp);
        TextView copy = pillButton("复制 Markdown", false);
        actions.addView(copy);
        TextView share = pillButton("分享 Markdown", true);
        LinearLayout.LayoutParams shlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        shlp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        share.setLayoutParams(shlp);
        actions.addView(share);
        body.addView(actions);

        copy.setOnClickListener(v -> {
            try {
                android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(android.content.ClipData.newPlainText("eToe 复盘报告", markdown));
                    toast("已复制 Markdown");
                }
            } catch (Exception e) {
                toast("复制失败，请手动选择文本复制");
            }
        });
        share.setOnClickListener(v -> {
            try {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, "eToe " + label + "（" + from + " ~ " + today + "）");
                send.putExtra(Intent.EXTRA_TEXT, markdown);
                startActivity(Intent.createChooser(send, "分享复盘报告"));
            } catch (Exception e) {
                toast("分享失败");
            }
        });
    }

    // ---------------- 每日规划与日终收尾 ----------------

    private String clip(String s, int max) {
        if (s == null) return "";
        return s.length() > max ? s.substring(0, max) : s;
    }

    private JSONObject findDailyPlan(String date) {
        JSONArray plans = EtNative.arr(boot, "dailyPlans");
        for (int i = 0; i < plans.length(); i++) {
            JSONObject p = plans.optJSONObject(i);
            if (p != null && date.equals(p.optString("date", ""))) return p;
        }
        return null;
    }

    private void replaceDailyPlanLocal(JSONObject saved) {
        try {
            JSONArray plans = EtNative.arr(boot, "dailyPlans");
            JSONArray next = new JSONArray();
            next.put(saved);
            for (int i = 0; i < plans.length(); i++) {
                JSONObject p = plans.optJSONObject(i);
                if (p != null && !saved.optString("date", "").equals(p.optString("date", ""))) next.put(p);
            }
            boot.put("dailyPlans", next);
        } catch (Exception ignored) {}
    }

    private JSONObject applyDailyPlanLocal(String date, JSONObject patch) {
        try {
            JSONObject current = findDailyPlan(date);
            boolean isNew = current == null;
            if (isNew) {
                current = new JSONObject();
                current.put("date", date);
                current.put("focusTaskIds", new JSONArray());
                current.put("planNote", "");
                current.put("plannedAt", JSONObject.NULL);
                current.put("shutdownAt", JSONObject.NULL);
                current.put("shutdownNote", "");
            }
            boolean touchesPlan = false;
            if (patch.has("focusTaskIds")) {
                JSONArray ids = patch.optJSONArray("focusTaskIds");
                JSONArray copy = new JSONArray();
                if (ids != null) for (int i = 0; i < ids.length(); i++) copy.put(ids.opt(i));
                current.put("focusTaskIds", copy);
                touchesPlan = true;
            }
            if (patch.has("planNote")) {
                current.put("planNote", clip(patch.optString("planNote", ""), 500));
                touchesPlan = true;
            }
            if (patch.has("shutdownNote")) current.put("shutdownNote", clip(patch.optString("shutdownNote", ""), 1000));
            if (patch.has("closed")) {
                boolean closed = patch.optBoolean("closed", false);
                if (closed) {
                    if (current.isNull("shutdownAt")) current.put("shutdownAt", EtNative.isoNow());
                } else {
                    current.put("shutdownAt", JSONObject.NULL);
                }
            }
            if (touchesPlan && current.isNull("plannedAt")) current.put("plannedAt", EtNative.isoNow());
            current.put("updatedAt", EtNative.isoNow());
            replaceDailyPlanLocal(current);
            return current;
        } catch (Exception e) {
            return null;
        }
    }

    private void saveDailyPlan(String date, JSONObject patch, String successMsg) {
        if (applyDailyPlanLocal(date, patch) == null) {
            toast("保存失败");
            return;
        }
        saveLocalCache();
        render();
        final String errorLabel = successMsg;
        new Thread(() -> {
            try {
                String raw = EtApi.request(getApplicationContext(), "PUT", "/daily-plans/" + date, patch.toString(), null);
                JSONObject saved = new JSONObject(raw);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    replaceDailyPlanLocal(saved);
                    saveLocalCache();
                    render();
                });
                syncAfterWriteFromBg(errorLabel + "，稍后自动同步");
                runOnUiThread(() -> {
                    if (!destroyed) toast(successMsg);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "save daily plan failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action("daily-plan");
                        a.put("date", date);
                        a.put("patch", patch);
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
            }
        }, "etoe-native-daily-plan").start();
    }

    private String formatFocusSeconds(int seconds) {
        if (seconds <= 0) return "0 分钟";
        int mins = Math.max(1, Math.round(seconds / 60f));
        if (mins < 60) return mins + " 分钟";
        int h = mins / 60;
        int m = mins % 60;
        return m == 0 ? h + " 小时" : h + " 小时 " + m + " 分钟";
    }

    private List<JSONObject> ritualPendingRows() {
        List<JSONObject> out = new ArrayList<>();
        JSONArray items = instances();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            if (!"pending".equals(it.optString("status", "pending"))) continue;
            if (EtNative.str(it, "dueDate", "").compareTo(today) > 0) continue;
            out.add(it);
        }
        Collections.sort(out, (a, b) -> {
            int d = EtNative.str(a, "dueDate", "").compareTo(EtNative.str(b, "dueDate", ""));
            if (d != 0) return d;
            return EtNative.str(a, "dueAt", "").compareTo(EtNative.str(b, "dueAt", ""));
        });
        return out;
    }

    private List<JSONObject> buildRitualCandidates(List<Long> focusIds, List<JSONObject> pendingRows) {
        List<JSONObject> out = new ArrayList<>();
        java.util.Set<Long> seen = new java.util.HashSet<>();
        for (JSONObject inst : pendingRows) {
            long tid = inst.optLong("taskId", 0);
            if (tid <= 0 || seen.contains(tid)) continue;
            JSONObject task = findTask(tid);
            if (task == null || "archived".equals(task.optString("status", "active"))) continue;
            seen.add(tid);
            out.add(task);
        }
        for (Long id : focusIds) {
            if (id == null || seen.contains(id)) continue;
            JSONObject task = findTask(id);
            if (task == null || "archived".equals(task.optString("status", "active"))) continue;
            seen.add(id);
            out.add(task);
        }
        return out;
    }

    private void renderRitualCandidates(LinearLayout box, List<Long> focusIds, List<JSONObject> candidates, TextView countLabel, TextView capFocusLine) {
        box.removeAllViews();
        if (countLabel != null) countLabel.setText("最多 3 件 · 已选 " + focusIds.size());
        if (capFocusLine != null) {
            int total = 0;
            for (Long id : focusIds) {
                JSONObject t = findTask(id);
                if (t != null) total += Math.max(0, t.optInt("estimateMinutes", 0));
            }
            capFocusLine.setText("其中重点 " + (focusIds.isEmpty() ? "未选择" : EtNative.durationLabel(total)));
        }
        if (candidates.isEmpty()) {
            TextView empty = EtNative.text(this, "今天没有待办，可以先享受空白或去「快记」加一条。", 12.5f, EtNative.MUTED, false);
            empty.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 8), EtNative.dp(this, 8), EtNative.dp(this, 8));
            box.addView(empty);
            return;
        }
        int shown = 0;
        for (JSONObject task : candidates) {
            if (shown >= 20) break;
            final long tid = task.optLong("id", 0);
            if (tid <= 0) continue;
            final int rank = focusIds.indexOf(tid) + 1;
            boolean selected = rank > 0;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setBackgroundResource(selected ? R.drawable.native_card_soft : R.drawable.native_card);
            row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 9), EtNative.dp(this, 12), EtNative.dp(this, 9));
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.setMargins(0, 0, 0, EtNative.dp(this, 6));
            row.setLayoutParams(rlp);
            row.setClickable(true);
            row.setOnClickListener(v -> {
                if (focusIds.contains(tid)) {
                    focusIds.remove(Long.valueOf(tid));
                } else {
                    if (focusIds.size() >= 3) {
                        toast("今日重点最多 3 件");
                        return;
                    }
                    focusIds.add(tid);
                }
                renderRitualCandidates(box, focusIds, candidates, countLabel, capFocusLine);
            });

            TextView rankView = EtNative.text(this, selected ? String.valueOf(rank) : "+", 13, selected ? Color.WHITE : EtNative.ACCENT, true);
            rankView.setGravity(Gravity.CENTER);
            rankView.setBackgroundResource(selected ? R.drawable.native_circle_on : R.drawable.native_circle);
            rankView.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 28), EtNative.dp(this, 28)));
            row.addView(rankView);

            LinearLayout texts = new LinearLayout(this);
            texts.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            tlp.setMargins(EtNative.dp(this, 10), 0, 0, 0);
            texts.setLayoutParams(tlp);
            texts.addView(EtNative.text(this, EtNative.str(task, "title", "任务"), 14, EtNative.INK, false));
            StringBuilder meta = new StringBuilder();
            String pname = projectName(task);
            if (!pname.isEmpty()) meta.append(pname).append(" · ");
            int est = task.optInt("estimateMinutes", 0);
            meta.append(est > 0 ? "预计 " + EtNative.durationLabel(est) : "未设预计时长");
            if (task.optInt("priority", 1) == 2) meta.append(" · 高优先级");
            String due = EtNative.str(task, "dueDate", "");
            if (!due.isEmpty()) meta.append(" · 截止 ").append(EtNative.dateShort(due, today));
            TextView metaTv = EtNative.text(this, meta.toString(), 11, EtNative.MUTED, false);
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            mlp.setMargins(0, EtNative.dp(this, 3), 0, 0);
            metaTv.setLayoutParams(mlp);
            texts.addView(metaTv);
            row.addView(texts);
            box.addView(row);
            shown++;
        }
    }

    private void postponeManyToTomorrow(List<JSONObject> rows) {
        if (rows.isEmpty()) return;
        String tomorrow = EtNative.addDays(today, 1);
        List<Long> serverIds = new ArrayList<>();
        for (JSONObject inst : rows) {
            long instId = inst.optLong("id", 0);
            long taskId = inst.optLong("taskId", 0);
            if (taskId <= 0) continue;
            try {
                JSONObject task = findTask(taskId);
                String time = task == null ? "09:00" : EtNative.str(task, "dueTime", "");
                if (time.isEmpty()) time = task == null ? "09:00" : EtNative.str(task, "remindAt", "09:00");
                if (time.isEmpty()) time = "09:00";
                inst.put("dueDate", tomorrow);
                inst.put("isOverridden", true);
                inst.put("dueAt", EtNative.atTimeIso(this, tomorrow, time));
                if (instId > 0) serverIds.add(instId);
            } catch (Exception ignored) {}
        }
        saveLocalCache();
        render();
        final int count = rows.size();
        new Thread(() -> {
            for (Long id : serverIds) {
                try {
                    JSONObject body = new JSONObject();
                    body.put("dueDate", tomorrow);
                    EtApi.patch(getApplicationContext(), "/instances/" + id, body.toString());
                } catch (Exception e) {
                    if (isNetworkFailure(e)) {
                        try {
                            JSONObject a = EtNativeOutbox.action("instance-postpone");
                            a.put("instanceId", id);
                            a.put("dueDate", tomorrow);
                            EtNativeOutbox.enqueue(getApplicationContext(), a);
                        } catch (Exception ignored) {}
                    } else {
                        Log.w("EtNativeSync", "bulk postpone failed", e);
                    }
                }
            }
            syncAfterWriteFromBg("待办已移到明天，稍后自动同步");
            runOnUiThread(() -> {
                if (!destroyed) toast("已把 " + count + " 件待办移到明天");
            });
        }, "etoe-native-postpone-many").start();
    }

    private void showDailyRitual(String initialTab) {
        final String tab = "shutdown".equals(initialTab) ? "shutdown" : "plan";
        JSONObject plan = findDailyPlan(today);
        final boolean closed = plan != null && !plan.isNull("shutdownAt");
        final boolean planned = plan != null && (!plan.isNull("plannedAt") || !EtNative.str(plan, "planNote", "").isEmpty() || EtNative.arr(plan, "focusTaskIds").length() > 0);
        final String planNoteValue = plan == null ? "" : EtNative.str(plan, "planNote", "");
        final String shutdownNoteValue = plan == null ? "" : EtNative.str(plan, "shutdownNote", "");
        final String shutdownTime = plan == null || plan.isNull("shutdownAt") ? "" : EtNative.isoToLocalTime(plan.optString("shutdownAt", ""), "HH:mm");

        final List<Long> focusIds = new ArrayList<>();
        if (plan != null) {
            JSONArray ids = plan.optJSONArray("focusTaskIds");
            if (ids != null) {
                for (int i = 0; i < ids.length() && focusIds.size() < 3; i++) {
                    long id = ids.optLong(i, 0);
                    JSONObject t = findTask(id);
                    if (id > 0 && t != null && !"archived".equals(t.optString("status", "active")) && !focusIds.contains(id)) {
                        focusIds.add(id);
                    }
                }
            }
        }
        final List<JSONObject> pendingRows = ritualPendingRows();
        final List<JSONObject> candidates = buildRitualCandidates(focusIds, pendingRows);
        int doneCount = 0;
        JSONArray items = instances();
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it != null && "done".equals(it.optString("status", "")) && today.equals(it.optString("dueDate", ""))) doneCount++;
        }

        // 容量计算
        int blockMinutes = 0;
        java.util.Set<Long> linkedTasks = new java.util.HashSet<>();
        JSONArray blocks = blocksArray();
        for (int i = 0; i < blocks.length(); i++) {
            JSONObject b = blocks.optJSONObject(i);
            if (b == null || !today.equals(b.optString("date", ""))) continue;
            int s = timeToMinutes(b.optString("startTime", "09:00"));
            int e = timeToMinutes(b.optString("endTime", "10:00"));
            blockMinutes += (e > s ? e - s : 1440 - s + e);
            long tid = b.optLong("taskId", 0);
            if (tid > 0) linkedTasks.add(tid);
        }
        int unlinkedEstimate = 0;
        java.util.Set<Long> pendingTaskSeen = new java.util.HashSet<>();
        for (JSONObject inst : pendingRows) {
            long tid = inst.optLong("taskId", 0);
            if (tid <= 0 || pendingTaskSeen.contains(tid)) continue;
            pendingTaskSeen.add(tid);
            if (linkedTasks.contains(tid)) continue;
            JSONObject t = findTask(tid);
            if (t != null) unlinkedEstimate += Math.max(0, t.optInt("estimateMinutes", 0));
        }
        JSONObject settings = boot.optJSONObject("settings");
        int capacityMinutes = settings == null ? 480 : settings.optInt("dailyCapacityMinutes", 480);
        if (capacityMinutes <= 0) capacityMinutes = 480;
        final int capacity = capacityMinutes;
        final int capacityLoad = blockMinutes + unlinkedEstimate;
        int capacityPct = Math.min(100, Math.round((capacityLoad * 100f) / capacity));
        boolean capacityOver = capacityLoad > capacity;

        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("每日规划与日终收尾"));
        TextView status = EtNative.text(
            this,
            EtNative.dateLabel(today, "") + " · " + (closed ? "今日已收尾" + (shutdownTime.isEmpty() ? "" : " · " + shutdownTime) : planned ? "今日已规划" : "还没开始规划"),
            12,
            EtNative.MUTED,
            false
        );
        status.setPadding(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 8));
        box.addView(status);

        final Dialog[] holder = new Dialog[1];
        LinearLayout tabRow = new LinearLayout(this);
        tabRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams tabLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tabLp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        tabRow.setLayoutParams(tabLp);
        TextView planTab = chipButton("早间规划", "plan".equals(tab));
        planTab.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        tabRow.addView(planTab);
        TextView shutTab = chipButton("日终收尾" + (closed ? " ✓" : ""), "shutdown".equals(tab));
        LinearLayout.LayoutParams stlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        stlp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
        shutTab.setLayoutParams(stlp);
        tabRow.addView(shutTab);
        box.addView(tabRow);

        // 概览统计
        LinearLayout statsRow = new LinearLayout(this);
        statsRow.setOrientation(LinearLayout.HORIZONTAL);
        statsRow.setBackgroundResource(R.drawable.native_card);
        statsRow.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 9), EtNative.dp(this, 8), EtNative.dp(this, 9));
        LinearLayout.LayoutParams srlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        srlp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        statsRow.setLayoutParams(srlp);
        final TextView focusStat = ritualStat(statsRow, "今日专注", "—");
        ritualStat(statsRow, "待办", String.valueOf(pendingRows.size()));
        ritualStat(statsRow, "今日重点", focusIds.size() + "/3");
        ritualStat(statsRow, "已完成", String.valueOf(doneCount));
        box.addView(statsRow);

        if ("plan".equals(tab)) {
            // 容量卡
            LinearLayout cap = new LinearLayout(this);
            cap.setOrientation(LinearLayout.VERTICAL);
            cap.setBackgroundResource(capacityOver ? R.drawable.native_card : R.drawable.native_card_soft);
            cap.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 11), EtNative.dp(this, 14), EtNative.dp(this, 11));
            LinearLayout.LayoutParams caplp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            caplp.setMargins(0, 0, 0, EtNative.dp(this, 8));
            cap.setLayoutParams(caplp);
            LinearLayout capHead = new LinearLayout(this);
            capHead.setOrientation(LinearLayout.HORIZONTAL);
            TextView capTitle = EtNative.text(this, "今日容量", 13, EtNative.INK, true);
            capTitle.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            capHead.addView(capTitle);
            capHead.addView(EtNative.text(this, "可用 " + EtNative.durationLabel(capacity), 11.5f, EtNative.MUTED, false));
            cap.addView(capHead);
            TextView capRow = EtNative.text(
                this,
                "时间块已排 " + EtNative.durationLabel(blockMinutes) + " · 待办预计 " + EtNative.durationLabel(unlinkedEstimate),
                12,
                EtNative.INK,
                false
            );
            LinearLayout.LayoutParams crlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            crlp.setMargins(0, EtNative.dp(this, 6), 0, 0);
            capRow.setLayoutParams(crlp);
            cap.addView(capRow);
            int focusInitialEstimate = 0;
            for (Long id : focusIds) {
                JSONObject t = findTask(id);
                if (t != null) focusInitialEstimate += Math.max(0, t.optInt("estimateMinutes", 0));
            }
            TextView capFocusLine = EtNative.text(
                this,
                "其中重点 " + (focusIds.isEmpty() ? "未选择" : EtNative.durationLabel(focusInitialEstimate)),
                12,
                EtNative.INK,
                false
            );
            LinearLayout.LayoutParams cflp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cflp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 6));
            capFocusLine.setLayoutParams(cflp);
            cap.addView(capFocusLine);
            android.widget.ProgressBar bar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
            bar.setMax(100);
            bar.setProgress(capacityPct);
            bar.setProgressTintList(android.content.res.ColorStateList.valueOf(capacityOver ? EtNative.WARN : EtNative.ACCENT));
        bar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(EtNative.TRACK));
            cap.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 8)));
            String capHint = capacityOver
                ? "预计占用 " + EtNative.durationLabel(capacityLoad) + "，已超过可用时长约 " + EtNative.durationLabel(capacityLoad - capacity) + "；可以考虑顺延、精简重点或调整时间块。"
                : "预计占用 " + EtNative.durationLabel(capacityLoad) + "，还剩 " + EtNative.durationLabel(capacity - capacityLoad) + " 弹性时间。";
            TextView capHintTv = EtNative.text(this, capHint, 11.5f, capacityOver ? EtNative.WARN : EtNative.MUTED, false);
            capHintTv.setLineSpacing(EtNative.dp(this, 2), 1f);
            LinearLayout.LayoutParams chlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            chlp.setMargins(0, EtNative.dp(this, 6), 0, 0);
            capHintTv.setLayoutParams(chlp);
            cap.addView(capHintTv);
            box.addView(cap);

            // 今日重点
            LinearLayout focusHead = new LinearLayout(this);
            focusHead.setOrientation(LinearLayout.HORIZONTAL);
            focusHead.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams fhlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            fhlp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
            focusHead.setLayoutParams(fhlp);
            focusHead.addView(EtNative.text(this, "今日重点", 13, EtNative.INK, true));
            TextView focusCount = EtNative.text(this, "最多 3 件 · 已选 " + focusIds.size(), 11.5f, EtNative.MUTED, false);
            LinearLayout.LayoutParams fclp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            fclp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
            focusCount.setLayoutParams(fclp);
            focusHead.addView(focusCount);
            box.addView(focusHead);
            LinearLayout candidatesBox = new LinearLayout(this);
            candidatesBox.setOrientation(LinearLayout.VERTICAL);
            box.addView(candidatesBox);
            renderRitualCandidates(candidatesBox, focusIds, candidates, focusCount, capFocusLine);

            box.addView(fieldLabel("今日意图 / 规划备注"));
            EditText note = inputField("今天最重要的一件事…", clip(planNoteValue, 500));
            note.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(500) });
            note.setMinLines(2);
            note.setMaxLines(4);
            note.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            box.addView(note);

            TextView save = pillButton("保存今日规划", true);
            LinearLayout.LayoutParams salp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            salp.setMargins(0, EtNative.dp(this, 12), 0, 0);
            save.setLayoutParams(salp);
            box.addView(save);
            save.setOnClickListener(v -> {
                try {
                    JSONObject patch = new JSONObject();
                    JSONArray ids = new JSONArray();
                    for (Long id : focusIds) ids.put(id);
                    patch.put("focusTaskIds", ids);
                    patch.put("planNote", note.getText().toString().trim());
                    saveDailyPlan(today, patch, "已保存今日规划");
                } catch (Exception ignored) {}
            });
        } else {
            // 日终收尾：未完成待办
            TextView pendHead = EtNative.text(this, "未完成待办 · " + pendingRows.size() + " 件", 13, EtNative.INK, true);
            pendHead.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
            box.addView(pendHead);
            if (pendingRows.isEmpty()) {
                TextView empty = EtNative.text(this, "今天没有未完成待办，可以安心收尾。", 12.5f, EtNative.MUTED, false);
                empty.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 8));
                box.addView(empty);
            } else {
                final String tomorrow = EtNative.addDays(today, 1);
                for (JSONObject inst : pendingRows) {
                    final JSONObject instRef = inst;
                    JSONObject task = findTask(inst.optLong("taskId", 0));
                    if (task == null) continue;
                    LinearLayout row = new LinearLayout(this);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER_VERTICAL);
                    row.setBackgroundResource(R.drawable.native_card);
                    row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 8), EtNative.dp(this, 8), EtNative.dp(this, 8));
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    rlp.setMargins(0, 0, 0, EtNative.dp(this, 5));
                    row.setLayoutParams(rlp);
                    TextView title = EtNative.text(this, EtNative.str(task, "title", "任务"), 13, EtNative.INK, false);
                    title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                    title.setMaxLines(1);
                    title.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    row.addView(title);
                    TextView mv = EtNative.text(this, "移到明天", 11.5f, EtNative.ACCENT, true);
                    mv.setPadding(EtNative.dp(this, 9), EtNative.dp(this, 6), EtNative.dp(this, 9), EtNative.dp(this, 6));
                    mv.setBackgroundResource(R.drawable.native_chip_on);
                    mv.setClickable(true);
                    mv.setOnClickListener(v -> {
                        if (holder[0] != null) holder[0].dismiss();
                        postponeInstance(instRef, task, tomorrow);
                        handler.postDelayed(() -> {
                            if (!destroyed) showDailyRitual("shutdown");
                        }, 260);
                    });
                    row.addView(mv);
                    TextView sk = EtNative.text(this, "跳过", 11.5f, EtNative.DANGER, false);
                    sk.setPadding(EtNative.dp(this, 9), EtNative.dp(this, 6), EtNative.dp(this, 5), EtNative.dp(this, 6));
                    sk.setClickable(true);
                    sk.setOnClickListener(v -> {
                        if (holder[0] != null) holder[0].dismiss();
                        skipInstance(instRef, task);
                        handler.postDelayed(() -> {
                            if (!destroyed) showDailyRitual("shutdown");
                        }, 260);
                    });
                    row.addView(sk);
                    box.addView(row);
                }
                TextView moveAll = pillButton("全部移到明天", false);
                LinearLayout.LayoutParams malp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                malp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 8));
                moveAll.setLayoutParams(malp);
                moveAll.setOnClickListener(v -> {
                    if (holder[0] != null) holder[0].dismiss();
                    postponeManyToTomorrow(pendingRows);
                    handler.postDelayed(() -> {
                        if (!destroyed) showDailyRitual("shutdown");
                    }, 420);
                });
                box.addView(moveAll);
            }

            // 未完成重点延续到明日
            List<JSONObject> unfinishedFocus = new ArrayList<>();
            for (Long id : focusIds) {
                boolean hasPending = false;
                JSONArray allInstances = instances();
                for (int i = 0; i < allInstances.length(); i++) {
                    JSONObject inst = allInstances.optJSONObject(i);
                    if (inst != null && inst.optLong("taskId", 0) == id && "pending".equals(inst.optString("status", ""))) {
                        hasPending = true;
                        break;
                    }
                }
                if (!hasPending) continue;
                JSONObject t = findTask(id);
                if (t != null && !"archived".equals(t.optString("status", "active"))) unfinishedFocus.add(t);
            }
            if (!unfinishedFocus.isEmpty()) {
                TextView carry = pillButton("把 " + unfinishedFocus.size() + " 件未完成重点延续到明日", false);
                LinearLayout.LayoutParams calp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                calp.setMargins(0, 0, 0, EtNative.dp(this, 8));
                carry.setLayoutParams(calp);
                carry.setOnClickListener(v -> {
                    try {
                        String tomorrow = EtNative.addDays(today, 1);
                        JSONObject tomorrowPlan = findDailyPlan(tomorrow);
                        List<Long> merged = new ArrayList<>();
                        if (tomorrowPlan != null) {
                            JSONArray ids = tomorrowPlan.optJSONArray("focusTaskIds");
                            if (ids != null) {
                                for (int i = 0; i < ids.length(); i++) {
                                    long id = ids.optLong(i, 0);
                                    if (id > 0 && !merged.contains(id)) merged.add(id);
                                }
                            }
                        }
                        JSONArray newIds = new JSONArray();
                        for (Long id : merged) {
                            if (newIds.length() >= 3) break;
                            newIds.put(id);
                        }
                        for (JSONObject t : unfinishedFocus) {
                            long id = t.optLong("id", 0);
                            if (id <= 0) continue;
                            boolean exists = false;
                            for (int i = 0; i < newIds.length(); i++) if (newIds.optLong(i, 0) == id) exists = true;
                            if (!exists && newIds.length() < 3) newIds.put(id);
                        }
                        String existingNote = tomorrowPlan == null ? "" : EtNative.str(tomorrowPlan, "planNote", "");
                        StringBuilder titles = new StringBuilder();
                        for (int i = 0; i < unfinishedFocus.size(); i++) {
                            if (i > 0) titles.append("、");
                            titles.append(EtNative.str(unfinishedFocus.get(i), "title", "任务"));
                        }
                        String nextNote = clip(existingNote.isEmpty() ? ("明天先完成：" + titles) : existingNote, 500);
                        JSONObject patch = new JSONObject();
                        patch.put("focusTaskIds", newIds);
                        patch.put("planNote", nextNote);
                        saveDailyPlan(tomorrow, patch, "已把 " + unfinishedFocus.size() + " 件未完成重点延续到明天");
                    } catch (Exception ignored) {}
                });
                box.addView(carry);
            }

            // 收尾备注与关闭状态
            box.addView(fieldLabel("日终收尾记录"));
            EditText note = inputField("今天做得怎么样？有什么要调整的…", clip(shutdownNoteValue, 1000));
            note.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(1000) });
            note.setMinLines(2);
            note.setMaxLines(4);
            note.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            box.addView(note);

            LinearLayout foot = new LinearLayout(this);
            foot.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.setMargins(0, EtNative.dp(this, 12), 0, 0);
            foot.setLayoutParams(flp);
            TextView saveNote = pillButton("保存备注", false);
            foot.addView(saveNote);
            TextView toggleClose = pillButton(closed ? "重新打开今日" : "完成今日收尾", true);
            LinearLayout.LayoutParams tclp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            tclp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
            toggleClose.setLayoutParams(tclp);
            foot.addView(toggleClose);
            box.addView(foot);
            saveNote.setOnClickListener(v -> {
                try {
                    JSONObject patch = new JSONObject();
                    patch.put("shutdownNote", note.getText().toString().trim());
                    saveDailyPlan(today, patch, "已保存收尾备注");
                } catch (Exception ignored) {}
            });
            toggleClose.setOnClickListener(v -> {
                try {
                    JSONObject patch = new JSONObject();
                    patch.put("shutdownNote", note.getText().toString().trim());
                    patch.put("closed", !closed);
                    if (holder[0] != null) holder[0].dismiss();
                    saveDailyPlan(today, patch, closed ? "已重新打开今日" : "已完成今日收尾");
                    handler.postDelayed(() -> {
                        if (!destroyed) showDailyRitual("shutdown");
                    }, 280);
                } catch (Exception ignored) {}
            });
        }

        // 最近收尾记录
        List<JSONObject> recent = new ArrayList<>();
        JSONArray plans = EtNative.arr(boot, "dailyPlans");
        for (int i = 0; i < plans.length(); i++) {
            JSONObject p = plans.optJSONObject(i);
            if (p == null) continue;
            String d = p.optString("date", "");
            if (d.compareTo(today) >= 0) continue;
            if (p.isNull("shutdownAt") && EtNative.str(p, "shutdownNote", "").isEmpty() && EtNative.str(p, "planNote", "").isEmpty()) continue;
            recent.add(p);
        }
        Collections.sort(recent, (a, b) -> EtNative.str(b, "date", "").compareTo(EtNative.str(a, "date", "")));
        if (!recent.isEmpty()) {
            TextView histHead = EtNative.text(this, "最近收尾记录", 12, EtNative.MUTED, true);
            histHead.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 4));
            box.addView(histHead);
            for (int i = 0; i < recent.size() && i < 5; i++) {
                JSONObject p = recent.get(i);
                StringBuilder line = new StringBuilder(EtNative.dateLabel(EtNative.str(p, "date", ""), today));
                if (!p.isNull("shutdownAt")) line.append(" · 已收尾");
                String sn = EtNative.str(p, "shutdownNote", "");
                String pn = EtNative.str(p, "planNote", "");
                if (!sn.isEmpty()) line.append(" · ").append(sn);
                else if (!pn.isEmpty()) line.append(" · 规划：").append(pn);
                TextView row = EtNative.text(this, line.toString(), 11.5f, EtNative.MUTED, false);
                row.setMaxLines(2);
                row.setEllipsize(android.text.TextUtils.TruncateAt.END);
                row.setPadding(0, EtNative.dp(this, 3), 0, EtNative.dp(this, 3));
                box.addView(row);
            }
        }

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);

        holder[0] = showSheet(box, 0.93f);
        planTab.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
            showDailyRitual("plan");
        });
        shutTab.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
            showDailyRitual("shutdown");
        });
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });

        new Thread(() -> {
            try {
                JSONObject fs = new JSONObject(EtApi.get(getApplicationContext(), "/focus/sessions?from=" + today + "&to=" + today));
                int seconds = fs.optInt("totalSeconds", 0);
                String label = formatFocusSeconds(seconds) + " / " + fs.optInt("totalSessions", 0) + " 次";
                runOnUiThread(() -> {
                    if (!destroyed && holder[0] != null && holder[0].isShowing()) focusStat.setText(label);
                });
            } catch (Exception ignored) {}
        }, "etoe-native-focus-stat").start();
    }

    private TextView ritualStat(LinearLayout parent, String label, String value) {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView valueTv = EtNative.text(this, value, 14, EtNative.INK, true);
        valueTv.setGravity(Gravity.CENTER);
        valueTv.setSingleLine(true);
        valueTv.setTextSize(13);
        col.addView(valueTv);
        TextView labelTv = EtNative.text(this, label, 10, EtNative.MUTED, false);
        labelTv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, EtNative.dp(this, 3), 0, 0);
        labelTv.setLayoutParams(lp);
        col.addView(labelTv);
        parent.addView(col);
        return valueTv;
    }

    // ---------------- 原生模板 ----------------

    private void showTemplatePicker() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("模板中心"));
        TextView intro = EtNative.text(this, "模板会按今天创建一条新任务；也可以在这里编辑默认内容、用已有任务覆盖或删除。离线时可继续使用模板创建任务。", 12, EtNative.MUTED, false);
        intro.setLineSpacing(EtNative.dp(this, 2), 1f);
        intro.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
        box.addView(intro);
        EditText search = inputField("搜索模板名称 / 任务标题 / 标签 / 子任务…", "");
        search.setSingleLine(true);
        box.addView(search);

        LinearLayout listBox = new LinearLayout(this);
        listBox.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        llp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        listBox.setLayoutParams(llp);
        box.addView(listBox);

        final Dialog[] holder = new Dialog[1];
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);

        holder[0] = showSheet(box, 0.88f);
        renderNativeTemplateList(listBox, "", holder[0]);
        search.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                renderNativeTemplateList(listBox, s.toString(), holder[0]);
            }

            @Override
            public void afterTextChanged(Editable s) {}
        });
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private String templateProjectName(JSONObject data) {
        if (data == null) return "";
        int pid = data.optInt("projectId", 0);
        if (pid <= 0) return "";
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p != null && p.optInt("id", 0) == pid) return p.optString("name", "");
        }
        return "";
    }

    private void renderNativeTemplateList(LinearLayout listBox, String query, Dialog dialog) {
        listBox.removeAllViews();
        JSONArray templates = EtNative.arr(boot, "taskTemplates");
        String q = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        int shown = 0;
        for (int i = 0; i < templates.length(); i++) {
            JSONObject tpl = templates.optJSONObject(i);
            if (tpl == null) continue;
            JSONObject data = tpl.optJSONObject("data");
            if (data == null) data = new JSONObject();
            String name = tpl.optString("name", "");
            String title = data.optString("title", "");
            JSONArray tags = data.optJSONArray("tags");
            JSONArray subs = data.optJSONArray("subtasks");
            boolean match = q.isEmpty() || name.toLowerCase(Locale.ROOT).contains(q) || title.toLowerCase(Locale.ROOT).contains(q);
            if (!match && tags != null) {
                for (int k = 0; k < tags.length(); k++) {
                    if (tags.optString(k, "").toLowerCase(Locale.ROOT).contains(q)) {
                        match = true;
                        break;
                    }
                }
            }
            if (!match && subs != null) {
                for (int k = 0; k < subs.length(); k++) {
                    String s = subs.optString(k, "");
                    if (s.toLowerCase(Locale.ROOT).contains(q)) {
                        match = true;
                        break;
                    }
                }
            }
            if (!match) continue;
            shown++;

            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setBackgroundResource(R.drawable.native_card);
            row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 10), EtNative.dp(this, 12), EtNative.dp(this, 10));
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.setMargins(0, 0, 0, EtNative.dp(this, 7));
            row.setLayoutParams(rlp);

            LinearLayout texts = new LinearLayout(this);
            texts.setOrientation(LinearLayout.VERTICAL);
            texts.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            texts.addView(EtNative.text(this, name, 14, EtNative.INK, true));
            TextView titleTv = EtNative.text(this, title, 12.5f, EtNative.INK, false);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tlp.setMargins(0, EtNative.dp(this, 3), 0, 0);
            titleTv.setLayoutParams(tlp);
            texts.addView(titleTv);

            StringBuilder meta = new StringBuilder();
            String projectName = templateProjectName(data);
            if (!projectName.isEmpty()) meta.append(projectName).append(" · ");
            String repeat = EtNative.repeatLabel(data);
            meta.append(repeat.isEmpty() ? "不循环" : repeat);
            int est = data.optInt("estimateMinutes", 0);
            if (est > 0) meta.append(" · 预计 ").append(EtNative.durationLabel(est));
            String dueTime = EtNative.str(data, "dueTime", "");
            if (!dueTime.isEmpty()) meta.append(" · ").append(dueTime);
            int subCount = subs == null ? 0 : subs.length();
            if (subCount > 0) meta.append(" · 子任务 ").append(subCount);
            if (tags != null) {
                for (int k = 0; k < tags.length() && k < 2; k++) meta.append(" · #").append(tags.optString(k, ""));
            }
            TextView metaTv = EtNative.text(this, meta.toString(), 11, EtNative.MUTED, false);
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            mlp.setMargins(0, EtNative.dp(this, 4), 0, 0);
            metaTv.setLayoutParams(mlp);
            metaTv.setMaxLines(2);
            metaTv.setEllipsize(android.text.TextUtils.TruncateAt.END);
            texts.addView(metaTv);
            row.addView(texts);

            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            alp.setMargins(0, EtNative.dp(this, 8), 0, 0);
            actions.setLayoutParams(alp);
            final JSONObject tplRef = tpl;
            final String curQuery = query == null ? "" : query;
            TextView use = miniAction("使用模板");
            use.setTextColor(EtNative.ACCENT);
            use.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            use.setBackgroundResource(R.drawable.native_chip_on);
            LinearLayout.LayoutParams ulp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f);
            use.setLayoutParams(ulp);
            use.setOnClickListener(v -> useNativeTemplate(tplRef, dialog));
            actions.addView(use);
            TextView edit = miniAction("编辑");
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            elp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
            edit.setLayoutParams(elp);
            edit.setOnClickListener(v -> showTemplateEditor(tplRef, () -> renderNativeTemplateList(listBox, curQuery, dialog)));
            actions.addView(edit);
            TextView del = miniAction("删除");
            del.setTextColor(EtNative.DANGER);
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f);
            dlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
            del.setLayoutParams(dlp);
            del.setOnClickListener(v -> confirmDeleteTemplate(tplRef, listBox, curQuery, dialog));
            actions.addView(del);
            row.addView(actions);
            listBox.addView(row);
        }
        if (templates.length() == 0) {
            TextView empty = EtNative.text(this, "还没有模板。打开任意任务详情，点「存为模板」即可保存当前任务属性。", 12.5f, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 22), EtNative.dp(this, 10), EtNative.dp(this, 22));
            listBox.addView(empty);
        } else if (shown == 0) {
            TextView empty = EtNative.text(this, "没有匹配的模板。", 12.5f, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 18), EtNative.dp(this, 10), EtNative.dp(this, 18));
            listBox.addView(empty);
        }
    }

    private void useNativeTemplate(JSONObject tpl, Dialog dialog) {
        try {
            JSONObject data = tpl.optJSONObject("data");
            if (data == null) data = new JSONObject();
            String title = data.optString("title", "").trim();
            if (title.isEmpty()) {
                toast("模板缺少任务标题");
                return;
            }
            JSONObject body = new JSONObject();
            body.put("title", title);
            body.put("startDate", today);
            int pid = data.optInt("projectId", 0);
            boolean projectAlive = false;
            if (pid > 0) {
                JSONArray projects = EtNative.arr(boot, "projects");
                for (int i = 0; i < projects.length(); i++) {
                    JSONObject p = projects.optJSONObject(i);
                    if (p != null && p.optInt("id", 0) == pid) {
                        projectAlive = true;
                        break;
                    }
                }
            }
            if (projectAlive) body.put("projectId", pid);
            body.put("notes", EtNative.str(data, "notes", ""));
            body.put("priority", data.optInt("priority", 1));
            JSONArray tags = data.optJSONArray("tags");
            body.put("tags", tags == null ? new JSONArray() : tags);
            JSONArray clIn = data.optJSONArray("checklist");
            JSONArray checklist = new JSONArray();
            if (clIn != null) {
                for (int i = 0; i < clIn.length(); i++) {
                    JSONObject c = clIn.optJSONObject(i);
                    if (c == null) continue;
                    JSONObject copy = new JSONObject();
                    copy.put("text", c.optString("text", ""));
                    copy.put("done", false);
                    if (!copy.optString("text", "").isEmpty()) checklist.put(copy);
                }
            }
            body.put("checklist", checklist);
            JSONArray subIn = data.optJSONArray("subtasks");
            JSONArray subs = new JSONArray();
            if (subIn != null) {
                for (int i = 0; i < subIn.length(); i++) {
                    Object raw = subIn.opt(i);
                    String st = raw instanceof String ? (String) raw : raw instanceof JSONObject ? ((JSONObject) raw).optString("title", "") : "";
                    if (st != null && !st.trim().isEmpty()) {
                        JSONObject s = new JSONObject();
                        s.put("title", st.trim());
                        s.put("done", false);
                        subs.put(s);
                    }
                }
            }
            body.put("subtasks", subs);
            body.put("kind", "recurring".equals(data.optString("kind", "once")) ? "recurring" : "once");
            JSONObject rr = data.optJSONObject("rrule");
            if ("recurring".equals(body.optString("kind")) && rr != null) body.put("rrule", rr);
            String dueTime = EtNative.str(data, "dueTime", "");
            if (!dueTime.isEmpty()) body.put("dueTime", dueTime);
            String remindAt = EtNative.str(data, "remindAt", "");
            if (!remindAt.isEmpty()) body.put("remindAt", remindAt);
            JSONArray offsets = data.optJSONArray("remindOffsets");
            if (offsets != null) body.put("remindOffsets", offsets);
            if (data.has("remindMax")) body.put("remindMax", data.optInt("remindMax", 3));
            if (data.has("estimateMinutes") && !data.isNull("estimateMinutes")) {
                body.put("estimateMinutes", data.optInt("estimateMinutes", 0));
            }
            if (dialog != null) dialog.dismiss();
            createTaskFromBody(body, "已从模板创建");
        } catch (Exception e) {
            toast("使用模板失败：" + EtNative.messageOf(e));
        }
    }

    private void saveTaskAsTemplate(JSONObject task) {
        final long taskId = task.optLong("id", 0);
        if (taskId <= 0) {
            toast("待同步任务联网后再存为模板");
            return;
        }
        String title = EtNative.str(task, "title", "模板任务");
        String defaultName = title.length() > 40 ? title.substring(0, 40) : title;
        showTextPrompt("存为模板", defaultName, 40, name -> {
            new Thread(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("name", name);
                    EtApi.post(getApplicationContext(), "/tasks/" + taskId + "/template", body.toString());
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save template failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast(isNetworkFailure(e) ? "存为模板需要联网，请联网后重试" : msg);
                    });
                    return;
                }
                syncAfterWriteFromBg("模板已保存，稍后自动同步");
                runOnUiThread(() -> {
                    if (!destroyed) toast("已存为模板");
                });
            }, "etoe-native-save-template").start();
        });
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
        activeTabKey = "today";
        navSignature = "";
        navTabs.clear();
        navTabViews.clear();
        showLogin();
    }

    // ---------------- 快记 / 新任务 ----------------

    private void showQuickAdd(String defaultDate) {
        final String baseDate = defaultDate == null || defaultDate.isEmpty() ? today : defaultDate;
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("快速记一条"));
        EditText input = new EditText(this);
        input.setBackgroundResource(R.drawable.native_input);
        input.setHint("明天 9点 交周报 #工作 @项目 90分钟");
        input.setTextColor(EtNative.INK);
        input.setHintTextColor(EtNative.HINT);
        input.setTextSize(17);
        input.setSingleLine(false);
        input.setMinLines(2);
        input.setMaxLines(4);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 14), EtNative.dp(this, 12));
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ilp.setMargins(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 10));
        input.setLayoutParams(ilp);
        box.addView(input);

        TextView preview = EtNative.text(this, "支持：日期/时间 · #标签 · @项目 · 预计时长 · 循环 · !高", 12, EtNative.MUTED, false);
        preview.setLineSpacing(EtNative.dp(this, 2), 1f);
        preview.setBackgroundResource(R.drawable.native_card_soft);
        preview.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 9), EtNative.dp(this, 12), EtNative.dp(this, 9));
        preview.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        box.addView(preview);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.setMargins(0, EtNative.dp(this, 14), 0, 0);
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
        createTaskFromBody(body, "已添加");
    }

    private void createTaskFromBody(JSONObject body, final String successMsg) {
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
            tempTask.put("projectId", body.has("projectId") && !body.isNull("projectId") ? body.optInt("projectId") : JSONObject.NULL);
            tempTask.put("notes", body.optString("notes", ""));
            tempTask.put("priority", body.optInt("priority", 1));
            tempTask.put("tags", body.optJSONArray("tags") == null ? new JSONArray() : body.optJSONArray("tags"));
            JSONArray checklistIn = body.optJSONArray("checklist");
            JSONArray checklist = new JSONArray();
            if (checklistIn != null) {
                for (int i = 0; i < checklistIn.length(); i++) {
                    JSONObject c = checklistIn.optJSONObject(i);
                    if (c == null) continue;
                    JSONObject copy = new JSONObject();
                    copy.put("text", c.optString("text", ""));
                    copy.put("done", false);
                    if (!copy.optString("text", "").isEmpty()) checklist.put(copy);
                }
            }
            tempTask.put("checklist", checklist);
            tempTask.put("kind", body.optString("kind", "once"));
            tempTask.put("startDate", startDate);
            tempTask.put("dueDate", body.has("dueDate") && !body.isNull("dueDate") ? body.optString("dueDate") : JSONObject.NULL);
            boolean hasTime = body.has("dueTime") && !body.isNull("dueTime") && !body.optString("dueTime", "").isEmpty();
            tempTask.put("dueTime", hasTime ? body.optString("dueTime") : JSONObject.NULL);
            tempTask.put("remindAt", body.has("remindAt") && !body.isNull("remindAt") ? body.optString("remindAt", "09:00") : "09:00");
            tempTask.put("rrule", body.has("rrule") && !body.isNull("rrule") ? body.opt("rrule") : JSONObject.NULL);
            tempTask.put("remindOffsets", body.optJSONArray("remindOffsets") == null ? new JSONArray().put(0) : body.optJSONArray("remindOffsets"));
            tempTask.put("remindMax", body.optInt("remindMax", 3));
            tempTask.put("estimateMinutes", body.has("estimateMinutes") && !body.isNull("estimateMinutes") ? body.optInt("estimateMinutes", 0) : JSONObject.NULL);
            tempTask.put("pauseUntil", JSONObject.NULL);
            JSONArray subtasksIn = body.optJSONArray("subtasks");
            JSONArray subtasks = new JSONArray();
            if (subtasksIn != null) {
                for (int i = 0; i < subtasksIn.length(); i++) {
                    Object raw = subtasksIn.opt(i);
                    String st = null;
                    if (raw instanceof String) st = (String) raw;
                    else if (raw instanceof JSONObject) st = ((JSONObject) raw).optString("title", "");
                    if (st != null && !st.trim().isEmpty()) {
                        JSONObject s = new JSONObject();
                        s.put("title", st.trim());
                        s.put("done", false);
                        subtasks.put(s);
                    }
                }
            }
            tempTask.put("subtasks", subtasks);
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

            String time = hasTime ? body.optString("dueTime") : "09:00";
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
                    toast(successMsg);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "post-create refresh failed", e);
                runOnUiThread(() -> {
                    if (!destroyed) toast(successMsg + "，稍后自动同步");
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

        // 标签
        box.addView(fieldLabel("标签（逗号分隔，最多 5 个，每个最多 12 字）"));
        StringBuilder taskTagsSb = new StringBuilder();
        JSONArray oldTaskTags = task.optJSONArray("tags");
        if (oldTaskTags != null) {
            for (int i = 0; i < oldTaskTags.length(); i++) {
                if (taskTagsSb.length() > 0) taskTagsSb.append(", ");
                taskTagsSb.append(oldTaskTags.optString(i, ""));
            }
        }
        final EditText tagsInput = inputField("例如：工作, 汇报", taskTagsSb.toString());
        tagsInput.setSingleLine(true);
        box.addView(tagsInput);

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

        // 提醒提前量
        box.addView(fieldLabel("提醒提前量（最多 5 档，不占每日次数）"));
        final List<Integer> offsets = new ArrayList<>();
        JSONArray oldOffsets = task.optJSONArray("remindOffsets");
        if (oldOffsets != null) {
            for (int i = 0; i < oldOffsets.length() && offsets.size() < 5; i++) {
                int m = oldOffsets.optInt(i, -1);
                if (m >= 0 && m <= 1440 && !offsets.contains(m)) offsets.add(m);
            }
        } else {
            offsets.add(0);
        }
        final List<Integer> offsetPresets = new ArrayList<>(java.util.Arrays.asList(0, 5, 10, 30, 60, 120));
        for (int m : offsets) if (!offsetPresets.contains(m)) offsetPresets.add(m);
        Collections.sort(offsetPresets);
        LinearLayout offsetRow = new LinearLayout(this);
        offsetRow.setOrientation(LinearLayout.HORIZONTAL);
        HorizontalScrollView offsetScroll = new HorizontalScrollView(this);
        offsetScroll.setHorizontalScrollBarEnabled(false);
        offsetScroll.addView(offsetRow);
        box.addView(offsetScroll);
        final Runnable[] renderOffsets = new Runnable[1];
        renderOffsets[0] = () -> {
            offsetRow.removeAllViews();
            TextView none = chipButton("不提醒", offsets.isEmpty());
            none.setOnClickListener(v -> {
                offsets.clear();
                renderOffsets[0].run();
            });
            offsetRow.addView(none);
            for (int i = 0; i < offsetPresets.size(); i++) {
                final int m = offsetPresets.get(i);
                boolean on = offsets.contains(m);
                TextView chip = chipButton(offsetLabel(m), on);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    if (offsets.contains(m)) {
                        offsets.remove(Integer.valueOf(m));
                    } else {
                        if (offsets.size() >= 5) {
                            toast("最多 5 档提醒");
                            return;
                        }
                        offsets.add(m);
                        Collections.sort(offsets);
                    }
                    renderOffsets[0].run();
                });
                offsetRow.addView(chip);
            }
        };
        renderOffsets[0].run();
        LinearLayout customOffsetRow = new LinearLayout(this);
        customOffsetRow.setOrientation(LinearLayout.HORIZONTAL);
        customOffsetRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams corlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        corlp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        customOffsetRow.setLayoutParams(corlp);
        final EditText customOffsetInput = inputField("自定义提前分钟（1–1440）", "");
        customOffsetInput.setSingleLine(true);
        customOffsetInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        customOffsetInput.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        customOffsetRow.addView(customOffsetInput);
        TextView addOffsetBtn = cardAction("添加");
        addOffsetBtn.setOnClickListener(v -> {
            int m;
            try {
                m = Integer.parseInt(customOffsetInput.getText().toString().trim());
            } catch (Exception e) {
                toast("请输入 1–1440 的提前分钟数");
                return;
            }
            if (m < 1 || m > 1440) {
                toast("提前分钟数要在 1–1440 之间");
                return;
            }
            if (offsets.contains(m)) {
                toast("这一档已经在提醒里了");
                return;
            }
            if (offsets.size() >= 5) {
                toast("最多 5 档提醒");
                return;
            }
            offsets.add(m);
            Collections.sort(offsets);
            if (!offsetPresets.contains(m)) {
                offsetPresets.add(m);
                Collections.sort(offsetPresets);
            }
            customOffsetInput.setText("");
            hideKeyboard();
            renderOffsets[0].run();
        });
        customOffsetRow.addView(addOffsetBtn);
        box.addView(customOffsetRow);
        final int[] remindMax = { Math.max(1, Math.min(5, task.optInt("remindMax", 3))) };
        LinearLayout remindMaxRow = new LinearLayout(this);
        remindMaxRow.setOrientation(LinearLayout.HORIZONTAL);
        remindMaxRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView remindMaxLabel = EtNative.text(this, "每天最多响", 12.5f, EtNative.MUTED, false);
        remindMaxLabel.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        remindMaxRow.addView(remindMaxLabel);
        TextView minusMax = miniAction("−");
        TextView maxValue = EtNative.text(this, String.valueOf(remindMax[0]), 13, EtNative.INK, true);
        maxValue.setPadding(EtNative.dp(this, 12), 0, EtNative.dp(this, 12), 0);
        TextView plusMax = miniAction("+");
        minusMax.setOnClickListener(v -> {
            if (remindMax[0] > 1) {
                remindMax[0]--;
                maxValue.setText(String.valueOf(remindMax[0]));
            }
        });
        plusMax.setOnClickListener(v -> {
            if (remindMax[0] < 5) {
                remindMax[0]++;
                maxValue.setText(String.valueOf(remindMax[0]));
            }
        });
        remindMaxRow.addView(minusMax);
        remindMaxRow.addView(maxValue);
        remindMaxRow.addView(plusMax);
        LinearLayout.LayoutParams rmlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rmlp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        remindMaxRow.setLayoutParams(rmlp);
        box.addView(remindMaxRow);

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
        final JSONObject[] customRepeatObj = { null };
        final TextView customRepeatLabel = EtNative.text(this, "", 11.5f, EtNative.ACCENT, false);
        customRepeatLabel.setPadding(0, EtNative.dp(this, 5), 0, 0);
        customRepeatLabel.setVisibility(View.GONE);
        TextView customRepeatBtn = cardAction("自定义循环…");
        customRepeatBtn.setOnClickListener(v -> showRepeatRuleDialog(
            customRepeatObj[0] != null ? customRepeatObj[0] : task.optJSONObject("rrule"),
            startDate[0],
            rr -> {
                customRepeatObj[0] = rr;
                customRepeatLabel.setText("保存后使用自定义循环：" + repeatRuleLabel(rr));
                customRepeatLabel.setVisibility(View.VISIBLE);
            }
        ));
        LinearLayout customRepeatRow = new LinearLayout(this);
        customRepeatRow.setOrientation(LinearLayout.HORIZONTAL);
        customRepeatRow.addView(customRepeatBtn);
        box.addView(customRepeatRow);
        box.addView(customRepeatLabel);
        final int[] lastRepeatSelection = { initialRepeatSelection };
        repeatSpinner.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                if (position != lastRepeatSelection[0]) {
                    lastRepeatSelection[0] = position;
                    customRepeatObj[0] = null;
                    customRepeatLabel.setVisibility(View.GONE);
                }
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {}
        });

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

        // 检查清单
        box.addView(fieldLabel("检查清单"));
        final JSONArray checklist = new JSONArray();
        JSONArray oldChecklist = task.optJSONArray("checklist");
        if (oldChecklist != null) {
            for (int i = 0; i < oldChecklist.length() && i < 20; i++) {
                JSONObject c = oldChecklist.optJSONObject(i);
                if (c == null) continue;
                try {
                    JSONObject copy = new JSONObject();
                    copy.put("text", c.optString("text", ""));
                    copy.put("done", c.optBoolean("done", false));
                    if (!copy.optString("text", "").trim().isEmpty()) checklist.put(copy);
                } catch (Exception ignored) {}
            }
        }
        LinearLayout checklistBox = new LinearLayout(this);
        checklistBox.setOrientation(LinearLayout.VERTICAL);
        box.addView(checklistBox);
        renderChecklistRows(checklistBox, checklist);
        TextView addChecklist = cardAction("＋ 添加清单项");
        addChecklist.setOnClickListener(v -> {
            if (checklist.length() >= 20) {
                toast("检查清单最多 20 项");
                return;
            }
            showTextPrompt("添加清单项", "", 60, text -> {
                try {
                    JSONObject c = new JSONObject();
                    c.put("text", text);
                    c.put("done", false);
                    checklist.put(c);
                    renderChecklistRows(checklistBox, checklist);
                } catch (Exception ignored) {}
            });
        });
        box.addView(addChecklist);

        // 备注
        box.addView(fieldLabel("备注"));
        EditText notes = inputField("可选", EtNative.str(task, "notes", ""));
        notes.setMinLines(2);
        notes.setMaxLines(4);
        notes.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        box.addView(notes);

        final Dialog[] detailDialog = new Dialog[1];
        boolean pausedNow = "paused".equals(task.optString("status", "active"));
        final String[] pauseUntilDate = { pausedNow ? EtNative.str(task, "pauseUntil", "") : "" };
        if (!pauseUntilDate[0].isEmpty() && !pauseUntilDate[0].matches("\\d{4}-\\d{2}-\\d{2}")) pauseUntilDate[0] = "";
        box.addView(fieldLabel("暂停到指定日期（可选，晚于今天）"));
        LinearLayout pauseRow = new LinearLayout(this);
        pauseRow.setOrientation(LinearLayout.HORIZONTAL);
        pauseRow.setGravity(Gravity.CENTER_VERTICAL);
        final TextView pauseDateBtn = fieldButton(pauseUntilDate[0].isEmpty() ? "选择日期" : "暂停至 " + EtNative.dateShort(pauseUntilDate[0], today));
        pauseDateBtn.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        pauseDateBtn.setOnClickListener(v -> pickDate(
            "暂停结束日期",
            pauseUntilDate[0].isEmpty() ? EtNative.addDays(today, 1) : pauseUntilDate[0],
            picked -> {
                pauseUntilDate[0] = picked;
                pauseDateBtn.setText("暂停至 " + EtNative.dateShort(picked, today));
            }
        ));
        pauseRow.addView(pauseDateBtn);
        TextView pauseUntilBtn = cardAction("暂停到该日");
        pauseUntilBtn.setOnClickListener(v -> {
            if (pauseUntilDate[0].isEmpty()) {
                toast("先选择暂停结束日期");
                return;
            }
            if (pauseUntilDate[0].compareTo(today) <= 0) {
                toast("暂停结束日期要晚于今天");
                return;
            }
            if (detailDialog[0] != null) detailDialog[0].dismiss();
            pauseTaskUntil(task, pauseUntilDate[0]);
        });
        pauseRow.addView(pauseUntilBtn);
        box.addView(pauseRow);
        if (pausedNow && !pauseUntilDate[0].isEmpty()) {
            TextView pauseHint = EtNative.text(this, "当前已暂停至 " + EtNative.dateLabel(pauseUntilDate[0], today) + "，到期会自动恢复并重新生成待办；点「恢复任务」可提前恢复。", 11.5f, EtNative.ACCENT, false);
            pauseHint.setPadding(0, EtNative.dp(this, 4), 0, 0);
            box.addView(pauseHint);
        }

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
        if (taskId > 0 && !"archived".equals(task.optString("status", "active"))) {
            TextView tplBtn = cardAction("存为模板");
            tplBtn.setOnClickListener(v -> saveTaskAsTemplate(task));
            actions.addView(tplBtn);
        }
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
        detailDialog[0] = d;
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
                JSONArray parsedTags = splitTags(tagsInput.getText().toString());
                for (int i = 0; i < parsedTags.length(); i++) {
                    if (parsedTags.optString(i, "").length() > 12) {
                        toast("每个标签最多 12 个字");
                        return;
                    }
                }
                body.put("tags", parsedTags);
                body.put("checklist", checklist);
                JSONArray offsetArr = new JSONArray();
                for (int m : offsets) offsetArr.put(m);
                body.put("remindOffsets", offsetArr);
                body.put("remindMax", remindMax[0]);

                if (customRepeatObj[0] != null) {
                    body.put("kind", "recurring");
                    body.put("rrule", customRepeatObj[0]);
                } else {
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
        et.setHintTextColor(EtNative.HINT);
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
        ArrayAdapter<String> adapter = new ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, labels) {
            @Override
            public View getView(int position, View convertView, ViewGroup parent) {
                TextView v = (TextView) super.getView(position, convertView, parent);
                v.setTextColor(EtNative.INK);
                return v;
            }

            @Override
            public View getDropDownView(int position, View convertView, ViewGroup parent) {
                TextView v = (TextView) super.getDropDownView(position, convertView, parent);
                v.setTextColor(EtNative.INK);
                v.setBackgroundColor(EtNative.CARD);
                return v;
            }
        };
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
        tv.setSingleLine(true);
        tv.setEllipsize(android.text.TextUtils.TruncateAt.END);
        tv.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 7), EtNative.dp(this, 8), EtNative.dp(this, 7));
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
                payload.put("checklist", task.optJSONArray("checklist") == null ? new JSONArray() : task.optJSONArray("checklist"));
                payload.put("remindOffsets", task.optJSONArray("remindOffsets") == null ? new JSONArray().put(0) : task.optJSONArray("remindOffsets"));
                payload.put("remindMax", task.optInt("remindMax", 3));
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
            if (body.has("tags")) {
                JSONArray src = body.optJSONArray("tags");
                task.put("tags", src == null ? new JSONArray() : src);
            }
            if (body.has("checklist")) {
                JSONArray src = body.optJSONArray("checklist");
                JSONArray out = new JSONArray();
                if (src != null) {
                    for (int i = 0; i < src.length(); i++) {
                        JSONObject c = src.optJSONObject(i);
                        if (c == null) continue;
                        JSONObject copy = new JSONObject();
                        copy.put("text", c.optString("text", ""));
                        copy.put("done", c.optBoolean("done", false));
                        out.put(copy);
                    }
                }
                task.put("checklist", out);
            }
            if (body.has("remindOffsets")) {
                JSONArray src = body.optJSONArray("remindOffsets");
                task.put("remindOffsets", src == null ? new JSONArray().put(0) : src);
            }
            if (body.has("remindMax")) task.put("remindMax", body.optInt("remindMax", 3));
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

    private void pauseTaskUntil(JSONObject task, String untilDate) {
        long taskId = task.optLong("id", 0);
        if (taskId < 0) {
            toast("待同步任务联网后再暂停");
            return;
        }
        try {
            task.put("status", "paused");
            task.put("pauseUntil", untilDate);
        } catch (Exception ignored) {}
        saveLocalCache();
        render();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("until", untilDate);
                EtApi.post(getApplicationContext(), "/tasks/" + taskId + "/pause", body.toString());
            } catch (Exception e) {
                Log.w("EtNativeSync", "pause until failed", e);
                if (isNetworkFailure(e)) {
                    try {
                        JSONObject a = EtNativeOutbox.action("task-pause");
                        a.put("taskId", taskId);
                        a.put("until", untilDate);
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
                if (!destroyed) toast("已暂停到 " + EtNative.dateLabel(untilDate, today));
            });
        }, "etoe-native-pause-until").start();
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

    // ---------------- 原生设置、回收站与数据 ----------------

    private String todayStamp() {
        return new SimpleDateFormat("yyyyMMdd", Locale.US).format(new Date());
    }

    private long parseIsoMs(String iso) {
        if (iso == null || iso.isEmpty()) return 0L;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = f.parse(iso);
            return d == null ? 0L : d.getTime();
        } catch (Exception e) {
            return 0L;
        }
    }

    private String isoFromMs(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }

    private void settingsSectionTitle(LinearLayout box, String title) {
        TextView tv = EtNative.text(this, title, 13.5f, EtNative.ACCENT, true);
        tv.setPadding(0, EtNative.dp(this, 12), 0, EtNative.dp(this, 2));
        box.addView(tv);
    }

    private LinearLayout settingRow(String title, String hint, View right) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, EtNative.dp(this, 9), 0, EtNative.dp(this, 9));
        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        texts.addView(EtNative.text(this, title, 14, EtNative.INK, false));
        if (hint != null && !hint.isEmpty()) {
            TextView h = EtNative.text(this, hint, 11.5f, EtNative.MUTED, false);
            h.setPadding(0, EtNative.dp(this, 3), 0, 0);
            h.setLineSpacing(EtNative.dp(this, 1), 1f);
            texts.addView(h);
        }
        row.addView(texts);
        if (right != null) {
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.setMargins(EtNative.dp(this, 10), 0, 0, 0);
            right.setLayoutParams(rlp);
            row.addView(right);
        }
        return row;
    }

    private TextView toggleChip(boolean initial, java.util.function.Consumer<Boolean> onChange) {
        final boolean[] state = { initial };
        TextView tv = chipButton(initial ? "已开启" : "已关闭", initial);
        tv.setOnClickListener(v -> {
            state[0] = !state[0];
            tv.setText(state[0] ? "已开启" : "已关闭");
            tv.setTextColor(state[0] ? EtNative.ACCENT : EtNative.INK);
            tv.setTypeface(state[0] ? android.graphics.Typeface.DEFAULT_BOLD : android.graphics.Typeface.DEFAULT);
            tv.setBackgroundResource(state[0] ? R.drawable.native_chip_on : R.drawable.native_chip);
            onChange.accept(state[0]);
        });
        return tv;
    }

    private TextView timeFieldButton(String initial, java.util.function.Consumer<String> onChange) {
        final String[] cur = { initial != null && initial.matches("\\d{2}:\\d{2}") ? initial : "09:00" };
        TextView btn = EtNative.text(this, cur[0], 13.5f, EtNative.INK, true);
        btn.setGravity(Gravity.CENTER);
        btn.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 9), EtNative.dp(this, 8), EtNative.dp(this, 9));
        btn.setBackgroundResource(R.drawable.native_input);
        btn.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 84), ViewGroup.LayoutParams.WRAP_CONTENT));
        btn.setClickable(true);
        btn.setOnClickListener(v -> {
            int hh = 9, mm = 0;
            try {
                hh = Integer.parseInt(cur[0].substring(0, 2));
                mm = Integer.parseInt(cur[0].substring(3, 5));
            } catch (Exception ignored) {}
            new TimePickerDialog(this, (view, h, m) -> {
                cur[0] = String.format(Locale.US, "%02d:%02d", h, m);
                btn.setText(cur[0]);
                onChange.accept(cur[0]);
            }, hh, mm, true).show();
        });
        return btn;
    }

    private void showSettings() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("设置"));
        TextView desc = EtNative.text(this, "账号与提醒策略会同步到你的所有设备。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(desc);

        final Dialog[] holder = new Dialog[1];
        LinearLayout group = addRowGroup(box);
        addFlatMoreItem(group, "提醒与时间", "免打扰、静默、汇总与时间", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showReminderSettings();
        });
        addFlatMoreItem(group, "同步与设备", "本机提醒、权限与已登录设备", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showSyncSettings();
        });
        addFlatMoreItem(group, "账号与安全", "用户名、密码与两步验证", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showAccountSettings();
        });
        addFlatMoreItem(group, "数据与备份", "导出 / 导入备份与清空数据", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showDataSettings();
        });
        addFlatMoreItem(group, "底部标签", "选择 1–4 个固定入口或保存的视图", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showBottomTabsSettings();
        });
        addFlatMoreItem(group, "外观", "跟随系统 / 浅色 / 深色", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showAppearanceSettings();
        });
        addFlatMoreItem(group, "关于", "版本、更新与高级管理", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showAboutSettings();
        });

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        holder[0] = showSheet(box, 0.86f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void showBottomTabsSettings() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("底部标签"));
        TextView desc = EtNative.text(this, "从内置页面与已保存的视图中选 1–4 个固定到底部导航，安卓端末尾始终保留「我的」（对应网页端的「更多」）；改动会同步到账号设置。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 6));
        box.addView(desc);
        final TextView status = EtNative.text(this, "", 12, EtNative.MUTED, false);
        status.setPadding(0, 0, 0, EtNative.dp(this, 6));
        box.addView(status);
        final TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setVisibility(View.GONE);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        box.addView(error);

        final List<String> selected = new ArrayList<>(configuredMobileTabKeys());
        final LinearLayout rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        box.addView(rows);

        final Runnable[] renderRows = new Runnable[1];
        renderRows[0] = () -> {
            rows.removeAllViews();
            status.setText("已选 " + selected.size() + " / 4（至少 1 个）");
            List<String[]> options = new ArrayList<>();
            for (String key : BUILTIN_TAB_KEYS) {
                String sub;
                if ("today".equals(key)) sub = "今天的待办、逾期与已完成";
                else if ("calendar".equals(key)) sub = "列表 / 月历、时间块与外部日历";
                else if ("inbox".equals(key)) sub = "随手记下的想法与速记";
                else if ("goals".equals(key)) sub = "数值目标与进度追踪";
                else if ("history".equals(key)) sub = "最近 7 / 30 天完成与跳过记录";
                else sub = "已删除内容恢复与彻底删除";
                options.add(new String[] { key, builtinTabLabel(key), sub });
            }
            JSONArray views = EtNative.arr(boot, "savedViews");
            for (int i = 0; i < views.length(); i++) {
                JSONObject v = views.optJSONObject(i);
                if (v == null) continue;
                long id = v.optLong("id", 0);
                if (id <= 0) continue;
                JSONObject f = v.optJSONObject("filters");
                options.add(new String[] { "view:" + id, savedViewTitle(v), savedViewSummary(f == null ? new JSONObject() : f) });
            }
            for (String[] opt : options) {
                final String key = opt[0];
                boolean on = selected.contains(key);
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackgroundResource(R.drawable.native_card);
                row.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 11), EtNative.dp(this, 10));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(0, 0, 0, EtNative.dp(this, 7));
                row.setLayoutParams(lp);
                LinearLayout texts = new LinearLayout(this);
                texts.setOrientation(LinearLayout.VERTICAL);
                texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                texts.addView(EtNative.text(this, opt[1], 14, EtNative.INK, on));
                TextView sub = EtNative.text(this, opt[2], 11.5f, EtNative.MUTED, false);
                sub.setPadding(0, EtNative.dp(this, 3), 0, 0);
                sub.setMaxLines(2);
                sub.setEllipsize(android.text.TextUtils.TruncateAt.END);
                texts.addView(sub);
                row.addView(texts);
                TextView chip = chipButton(on ? "已固定" : "添加", on);
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                clp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
                chip.setLayoutParams(clp);
                chip.setOnClickListener(v -> {
                    error.setVisibility(View.GONE);
                    if (selected.contains(key)) {
                        if (selected.size() <= 1) {
                            error.setText("至少保留 1 个底部标签");
                            error.setVisibility(View.VISIBLE);
                            return;
                        }
                        selected.remove(key);
                    } else {
                        if (selected.size() >= 4) {
                            error.setText("最多选 4 个底部标签");
                            error.setVisibility(View.VISIBLE);
                            return;
                        }
                        selected.add(key);
                    }
                    renderRows[0].run();
                });
                row.addView(chip);
                rows.addView(row);
            }
        };
        renderRows[0].run();

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        actions.setLayoutParams(alp);
        TextView reset = pillButton("恢复默认", false);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f);
        reset.setLayoutParams(rlp);
        actions.addView(reset);
        TextView save = pillButton("保存底部标签", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        reset.setOnClickListener(v -> {
            selected.clear();
            for (String k : DEFAULT_MOBILE_TABS) selected.add(k);
            error.setVisibility(View.GONE);
            renderRows[0].run();
        });
        final boolean[] saving = { false };
        save.setOnClickListener(v -> {
            if (saving[0]) return;
            if (selected.isEmpty()) {
                error.setText("至少选 1 个底部标签");
                error.setVisibility(View.VISIBLE);
                return;
            }
            saving[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            final List<String> finalKeys = new ArrayList<>(selected);
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    JSONArray arr = new JSONArray();
                    for (String k : finalKeys) arr.put(k);
                    payload.put("mobileTabs", arr);
                    String raw = EtApi.patchForString(getApplicationContext(), "/settings", payload.toString(), null);
                    JSONObject fresh = new JSONObject(raw);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        try {
                            boot.put("settings", fresh);
                            saveLocalCache();
                        } catch (Exception ignored) {}
                        if (holder[0] != null) holder[0].dismiss();
                        navSignature = "";
                        rebuildNavTabs();
                        render();
                        toast("底部标签已保存");
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save mobile tabs failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        saving[0] = false;
                        save.setText("保存底部标签");
                        error.setText("保存失败：" + msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-mobile-tabs").start();
        });
    }

    private void showAppearanceSettings() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("外观"));
        TextView desc = EtNative.text(this, "深色模式会立即应用并记住本机选择，主界面、底部弹层与系统对话框一起切换；桌面小部件跟随手机系统的深浅色设置。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(desc);

        final Dialog[] holder = new Dialog[1];
        final String current = EtNative.themePref(this);
        String[][] options = {
            { EtNative.THEME_SYSTEM, "跟随系统", "随手机的深色模式自动切换" },
            { EtNative.THEME_LIGHT, "浅色", "始终使用浅色界面" },
            { EtNative.THEME_DARK, "深色", "始终使用深色界面，夜间更护眼" }
        };
        for (String[] opt : options) {
            final String mode = opt[0];
            boolean selected = mode.equals(current);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setBackgroundResource(R.drawable.native_card);
            row.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 12), EtNative.dp(this, 12));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, 0, 0, EtNative.dp(this, 8));
            row.setLayoutParams(lp);
            LinearLayout texts = new LinearLayout(this);
            texts.setOrientation(LinearLayout.VERTICAL);
            texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            texts.addView(EtNative.text(this, opt[1], 14, EtNative.INK, selected));
            TextView sub = EtNative.text(this, opt[2], 11.5f, EtNative.MUTED, false);
            sub.setPadding(0, EtNative.dp(this, 3), 0, 0);
            texts.addView(sub);
            row.addView(texts);
            if (selected) {
                TextView tag = chipButton("当前", true);
                LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                tlp.setMargins(EtNative.dp(this, 10), 0, 0, 0);
                tag.setLayoutParams(tlp);
                row.addView(tag);
            }
            row.setClickable(true);
            row.setFocusable(true);
            row.setOnClickListener(v -> {
                if (holder[0] != null) holder[0].dismiss();
                if (mode.equals(current)) return;
                EtNative.saveThemePref(getApplicationContext(), mode);
                EtNative.applyTheme(getApplicationContext());
                AppCompatDelegate.setDefaultNightMode(EtNative.nightModeFor(mode));
                toast(mode.equals(EtNative.THEME_SYSTEM) ? "已切换为跟随系统" : mode.equals(EtNative.THEME_DARK) ? "已切换为深色模式" : "已切换为浅色模式");
            });
            box.addView(row);
        }

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 4), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        holder[0] = showSheet(box, 0.62f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void showReminderSettings() {
        JSONObject s = boot.optJSONObject("settings");
        if (s == null) s = new JSONObject();
        JSONObject quiet = s.optJSONObject("quietHours");
        JSONObject dm = s.optJSONObject("digestMorning");
        JSONObject de = s.optJSONObject("digestEvening");
        JSONObject nudge = s.optJSONObject("overdueNudge");
        JSONObject user = boot.optJSONObject("user");

        final boolean[] quietEnabled = { quiet == null || quiet.optBoolean("enabled", true) };
        final String[] quietFrom = { quiet == null ? "23:00" : EtNative.str(quiet, "from", "23:00") };
        final String[] quietTo = { quiet == null ? "07:30" : EtNative.str(quiet, "to", "07:30") };
        final boolean[] morningEnabled = { dm == null || dm.optBoolean("enabled", true) };
        final String[] morningTime = { dm == null ? "07:30" : EtNative.str(dm, "time", "07:30") };
        final boolean[] eveningEnabled = { de == null || de.optBoolean("enabled", true) };
        final String[] eveningTime = { de == null ? "21:30" : EtNative.str(de, "time", "21:30") };
        final String[] allDayTime = { EtNative.str(s, "allDayRemindAt", "09:00") };
        final boolean[] nudgeEnabled = { nudge == null || nudge.optBoolean("enabled", true) };
        final int[] overdueDays = { s.optInt("overduePromptDays", 7) };
        final String[] routing = { "primary".equals(EtNative.str(s, "reminderRouting", "all")) ? "primary" : "all" };
        final String[] muteUntil = { EtNative.str(s, "muteUntil", "") };
        final String timezone = user == null ? EtNative.str(boot, "userTimezone", TimeZone.getDefault().getID()) : EtNative.str(user, "timezone", TimeZone.getDefault().getID());

        final List<Integer> snooze = new ArrayList<>();
        JSONArray nudgeArr = nudge == null ? null : nudge.optJSONArray("offsets");
        JSONArray snoozeOpts = s.optJSONArray("snoozeOptions");
        if (snoozeOpts != null) {
            for (int i = 0; i < snoozeOpts.length() && snooze.size() < 3; i++) {
                int m = snoozeOpts.optInt(i, 0);
                if (m >= 1 && m <= 1440 && !snooze.contains(m)) snooze.add(m);
            }
        }
        if (snooze.isEmpty()) {
            snooze.add(10);
            snooze.add(30);
            snooze.add(60);
        }
        Collections.sort(snooze);

        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("提醒与时间"));

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);

        settingsSectionTitle(body, "免打扰与静默");
        body.addView(settingRow("免打扰时段", "开启后此时段内不弹提醒，跨午夜也可识别", toggleChip(quietEnabled[0], on -> quietEnabled[0] = on)));
        body.addView(settingRow("免打扰开始", "", timeFieldButton(quietFrom[0], v -> quietFrom[0] = v)));
        body.addView(settingRow("免打扰结束", "", timeFieldButton(quietTo[0], v -> quietTo[0] = v)));

        final boolean muted = parseIsoMs(muteUntil[0]) > System.currentTimeMillis();
        String muteDesc;
        if (muted) {
            String when = EtNative.isoToLocalTime(muteUntil[0], "M月d日 HH:mm");
            muteDesc = "静默中，至 " + (when.isEmpty() ? muteUntil[0] : when) + "；期间所有设备的提醒与汇总都不响。";
        } else {
            muteDesc = "全局静默一段时间（会议 / 午休），期间所有设备的提醒都不响，结束后发一条汇总。";
        }
        TextView muteHint = EtNative.text(this, muteDesc, 12, muted ? EtNative.ACCENT : EtNative.MUTED, muted);
        muteHint.setLineSpacing(EtNative.dp(this, 2), 1f);
        muteHint.setPadding(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 6));
        body.addView(muteHint);
        LinearLayout muteRow = new LinearLayout(this);
        muteRow.setOrientation(LinearLayout.HORIZONTAL);
        final Dialog[] holder = new Dialog[1];
        final Runnable[] muteRenderer = new Runnable[1];
        muteRenderer[0] = () -> {
            muteRow.removeAllViews();
            if (muted) {
                TextView cancel = chipButton("取消静默", true);
                cancel.setOnClickListener(v -> applyMute(null, holder));
                muteRow.addView(cancel);
            } else {
                String[] labels = { "30 分钟", "1 小时", "到明早" };
                long[] offsets = { 30L, 60L, -1L };
                for (int i = 0; i < labels.length; i++) {
                    final long off = offsets[i];
                    TextView chip = chipButton(labels[i], false);
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                    if (i > 0) lp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
                    chip.setLayoutParams(lp);
                    chip.setOnClickListener(v -> {
                        long until;
                        if (off < 0) {
                            Calendar cal = Calendar.getInstance();
                            cal.set(Calendar.HOUR_OF_DAY, 8);
                            cal.set(Calendar.MINUTE, 0);
                            cal.set(Calendar.SECOND, 0);
                            cal.set(Calendar.MILLISECOND, 0);
                            if (cal.getTimeInMillis() <= System.currentTimeMillis()) cal.add(Calendar.DAY_OF_YEAR, 1);
                            until = cal.getTimeInMillis();
                        } else {
                            until = System.currentTimeMillis() + off * 60_000L;
                        }
                        applyMute(isoFromMs(until), holder);
                    });
                    muteRow.addView(chip);
                }
            }
        };
        muteRenderer[0].run();
        body.addView(muteRow);

        settingsSectionTitle(body, "提醒与汇总");
        body.addView(settingRow("全天任务默认提醒时刻", "新建全天任务、或任务没有单独设置时刻时使用", timeFieldButton(allDayTime[0], v -> allDayTime[0] = v)));
        LinearLayout morningRight = new LinearLayout(this);
        morningRight.setOrientation(LinearLayout.HORIZONTAL);
        morningRight.setGravity(Gravity.CENTER_VERTICAL);
        morningRight.addView(timeFieldButton(morningTime[0], v -> morningTime[0] = v));
        TextView morningToggle = toggleChip(morningEnabled[0], on -> morningEnabled[0] = on);
        LinearLayout.LayoutParams mtlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mtlp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
        morningToggle.setLayoutParams(mtlp);
        morningRight.addView(morningToggle);
        body.addView(settingRow("早间汇总", "今天有几件事、有没有逾期；断网也发", morningRight));
        LinearLayout eveningRight = new LinearLayout(this);
        eveningRight.setOrientation(LinearLayout.HORIZONTAL);
        eveningRight.setGravity(Gravity.CENTER_VERTICAL);
        eveningRight.addView(timeFieldButton(eveningTime[0], v -> eveningTime[0] = v));
        TextView eveningToggle = toggleChip(eveningEnabled[0], on -> eveningEnabled[0] = on);
        LinearLayout.LayoutParams etlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        etlp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
        eveningToggle.setLayoutParams(etlp);
        eveningRight.addView(eveningToggle);
        body.addView(settingRow("晚间复盘", "还有几件没完成；没有未完成事项时当天不打扰", eveningRight));

        settingsSectionTitle(body, "推迟与逾期");
        TextView snoozeHint = EtNative.text(this, "点通知上的「稍后…」可选 1–3 档（按从短到长）", 11.5f, EtNative.MUTED, false);
        body.addView(snoozeHint);
        LinearLayout snoozeRow = new LinearLayout(this);
        snoozeRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams srlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        srlp.setMargins(0, EtNative.dp(this, 6), 0, EtNative.dp(this, 4));
        snoozeRow.setLayoutParams(srlp);
        final int[] snoozeMinutesPreset = { 5, 10, 30, 60, 120 };
        final Runnable[] renderSnooze = new Runnable[1];
        renderSnooze[0] = () -> {
            snoozeRow.removeAllViews();
            for (int i = 0; i < snoozeMinutesPreset.length; i++) {
                final int m = snoozeMinutesPreset[i];
                boolean on = snooze.contains(m);
                TextView chip = chipButton(m + " 分钟", on);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (i > 0) lp.setMargins(EtNative.dp(this, 4), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    if (snooze.contains(m)) {
                        if (snooze.size() > 1) snooze.remove(Integer.valueOf(m));
                    } else if (snooze.size() < 3) {
                        snooze.add(m);
                        Collections.sort(snooze);
                    } else {
                        toast("最多选 3 档推迟时长");
                    }
                    renderSnooze[0].run();
                });
                snoozeRow.addView(chip);
            }
        };
        renderSnooze[0].run();
        body.addView(snoozeRow);

        TextView overdueHint = EtNative.text(this, "逾期超过多少天的待办在今日页顶部提示「顺延到今天 / 放弃」", 11.5f, EtNative.MUTED, false);
        body.addView(overdueHint);
        LinearLayout overdueRow = new LinearLayout(this);
        overdueRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams orlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        orlp.setMargins(0, EtNative.dp(this, 6), 0, EtNative.dp(this, 4));
        overdueRow.setLayoutParams(orlp);
        final int[] overduePresets = { 3, 7, 14, 30 };
        final Runnable[] renderOverdue = new Runnable[1];
        renderOverdue[0] = () -> {
            overdueRow.removeAllViews();
            for (int i = 0; i < overduePresets.length; i++) {
                final int d = overduePresets[i];
                TextView chip = chipButton(d + " 天", overdueDays[0] == d);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (i > 0) lp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    overdueDays[0] = d;
                    renderOverdue[0].run();
                });
                overdueRow.addView(chip);
            }
        };
        renderOverdue[0].run();
        body.addView(overdueRow);
        body.addView(settingRow("逾期催促", "过点未做时再提醒；不占每日次数，23:00 后不催", toggleChip(nudgeEnabled[0], on -> nudgeEnabled[0] = on)));

        settingsSectionTitle(body, "多端与容量");
        LinearLayout routingRow = new LinearLayout(this);
        routingRow.setOrientation(LinearLayout.HORIZONTAL);
        final String[] routingLabels = { "全部设备", "主设备优先" };
        final String[] routingValues = { "all", "primary" };
        final Runnable[] renderRouting = new Runnable[1];
        renderRouting[0] = () -> {
            routingRow.removeAllViews();
            for (int i = 0; i < routingLabels.length; i++) {
                final String val = routingValues[i];
                TextView chip = chipButton(routingLabels[i], val.equals(routing[0]));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (i > 0) lp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    routing[0] = val;
                    renderRouting[0].run();
                });
                routingRow.addView(chip);
            }
        };
        renderRouting[0].run();
        body.addView(settingRow("多端提醒路由", "全部设备：各自提醒并自动去重；主设备优先：主设备离线时其他设备自动补位", routingRow));

        final EditText capacityInput = inputField("480", String.valueOf(s.optInt("dailyCapacityMinutes", 480)));
        capacityInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        capacityInput.setTextSize(14);
        capacityInput.setGravity(Gravity.CENTER);
        capacityInput.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 88), ViewGroup.LayoutParams.WRAP_CONTENT));
        body.addView(settingRow("每日可用时长（分钟）", "用于每日规划容量参考，60–1440 分钟", capacityInput));

        final TextView timezoneLabel = EtNative.text(this, timezone, 12.5f, EtNative.ACCENT, true);
        timezoneLabel.setPadding(EtNative.dp(this, 8), EtNative.dp(this, 7), EtNative.dp(this, 8), EtNative.dp(this, 7));
        timezoneLabel.setBackgroundResource(R.drawable.native_chip_on);
        timezoneLabel.setClickable(true);
        timezoneLabel.setOnClickListener(v -> showTimezoneDialog(timezoneLabel.getText().toString(), newTimezone -> timezoneLabel.setText(newTimezone)));
        body.addView(settingRow("时区", "任务日期与提醒时间按此时区解释；切换后未完成实例会重排", timezoneLabel));

        TextView formError = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        formError.setPadding(0, EtNative.dp(this, 6), 0, 0);
        formError.setVisibility(View.GONE);
        box.addView(formError);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancelBtn = pillButton("取消", false);
        actions.addView(cancelBtn);
        final TextView saveBtn = pillButton("保存设置", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        saveBtn.setLayoutParams(slp);
        actions.addView(saveBtn);
        box.addView(actions);

        holder[0] = showSheet(box, 0.94f);
        cancelBtn.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] saveBusy = { false };
        saveBtn.setOnClickListener(v -> {
            if (saveBusy[0]) return;
            int capacity;
            try {
                capacity = Integer.parseInt(capacityInput.getText().toString().trim());
            } catch (Exception e) {
                formError.setText("每日可用时长要填数字");
                formError.setVisibility(View.VISIBLE);
                return;
            }
            if (capacity < 60 || capacity > 1440) {
                formError.setText("每日可用时长要在 60–1440 分钟之间");
                formError.setVisibility(View.VISIBLE);
                return;
            }
            if (snooze.isEmpty()) {
                formError.setText("至少保留一档推迟时长");
                formError.setVisibility(View.VISIBLE);
                return;
            }
            saveBusy[0] = true;
            saveBtn.setText("保存中…");
            formError.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    JSONObject q = new JSONObject();
                    q.put("enabled", quietEnabled[0]);
                    q.put("from", quietFrom[0]);
                    q.put("to", quietTo[0]);
                    payload.put("quietHours", q);
                    JSONObject dmj = new JSONObject();
                    dmj.put("enabled", morningEnabled[0]);
                    dmj.put("time", morningTime[0]);
                    payload.put("digestMorning", dmj);
                    JSONObject dej = new JSONObject();
                    dej.put("enabled", eveningEnabled[0]);
                    dej.put("time", eveningTime[0]);
                    payload.put("digestEvening", dej);
                    payload.put("allDayRemindAt", allDayTime[0]);
                    JSONArray snoozeArr = new JSONArray();
                    for (int m : snooze) snoozeArr.put(m);
                    payload.put("snoozeOptions", snoozeArr);
                    payload.put("overduePromptDays", overdueDays[0]);
                    JSONObject nj = new JSONObject();
                    nj.put("enabled", nudgeEnabled[0]);
                    if (nudgeArr != null && nudgeArr.length() > 0) {
                        JSONArray copy = new JSONArray();
                        for (int i = 0; i < nudgeArr.length() && i < 3; i++) copy.put(nudgeArr.optInt(i, 30));
                        nj.put("offsets", copy);
                    } else {
                        JSONArray copy = new JSONArray();
                        copy.put(30);
                        copy.put(90);
                        nj.put("offsets", copy);
                    }
                    payload.put("overdueNudge", nj);
                    payload.put("reminderRouting", routing[0]);
                    payload.put("dailyCapacityMinutes", capacity);
                    String raw = EtApi.patchForString(getApplicationContext(), "/settings", payload.toString(), null);
                    JSONObject fresh = new JSONObject(raw);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        try {
                            boot.put("settings", fresh);
                        } catch (Exception ignored) {}
                        saveLocalCache();
                        if (holder[0] != null) holder[0].dismiss();
                        toast("设置已保存");
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save settings failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        saveBusy[0] = false;
                        saveBtn.setText("保存设置");
                        formError.setText(msg);
                        formError.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-save-settings").start();
        });
    }

    private void applyMute(String muteUntilIso, Dialog[] holder) {
        new Thread(() -> {
            try {
                JSONObject payload = new JSONObject();
                if (muteUntilIso == null) payload.put("muteUntil", JSONObject.NULL);
                else payload.put("muteUntil", muteUntilIso);
                String raw = EtApi.patchForString(getApplicationContext(), "/settings", payload.toString(), null);
                JSONObject fresh = new JSONObject(raw);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    try {
                        boot.put("settings", fresh);
                    } catch (Exception ignored) {}
                    saveLocalCache();
                    if (holder[0] != null) holder[0].dismiss();
                    toast(muteUntilIso == null ? "已取消静默" : "已开启静默");
                    showReminderSettings();
                    refreshAfterRemote();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "apply mute failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("保存失败：" + msg);
                });
            }
        }, "etoe-native-mute-setting").start();
    }

    private void showTimezoneDialog(String current, java.util.function.Consumer<String> onChanged) {
        String deviceTz = TimeZone.getDefault().getID();
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(EtNative.dp(this, 20), EtNative.dp(this, 8), EtNative.dp(this, 20), 0);
        TextView note = EtNative.text(this, "使用 IANA 时区名，例如 Asia/Shanghai。切换后未完成实例会按新的本地墙钟时间重排；本机时区：" + deviceTz, 12, EtNative.MUTED, false);
        note.setLineSpacing(EtNative.dp(this, 2), 1f);
        container.addView(note);
        final EditText input = inputField("Asia/Shanghai", current);
        input.setSingleLine(true);
        container.addView(input);
        final TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        container.addView(error);
        TextView useLocal = chipButton("填入本机时区", false);
        LinearLayout.LayoutParams ullp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ullp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        useLocal.setLayoutParams(ullp);
        useLocal.setOnClickListener(v -> input.setText(deviceTz));
        container.addView(useLocal);
        final AlertDialog[] dialogRef = new AlertDialog[1];
        AlertDialog d = new AlertDialog.Builder(this)
            .setTitle("切换时区")
            .setView(container)
            .setNegativeButton("取消", null)
            .setPositiveButton("切换", null)
            .create();
        dialogRef[0] = d;
        d.setOnShowListener(x -> d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String tz = input.getText().toString().trim();
            if (tz.isEmpty()) {
                error.setText("请输入时区");
                error.setVisibility(View.VISIBLE);
                return;
            }
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("timezone", tz);
                    JSONObject result = new JSONObject(EtApi.patchForString(getApplicationContext(), "/auth/timezone", payload.toString(), null));
                    final String newTz = EtNative.str(result, "timezone", tz);
                    final boolean changed = result.optBoolean("changed", false);
                    final int updated = result.optInt("updatedInstances", 0);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        d.dismiss();
                        if (onChanged != null) onChanged.accept(newTz);
                        toast(changed ? "时区已切换" + (updated > 0 ? "，重排 " + updated + " 条待办" : "") : "时区未变化");
                        refreshFromServer(true);
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "change timezone failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-timezone").start();
        }));
        d.show();
    }

    private void sendTestReminder() {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            requestNotificationPermission();
            toast("请先允许通知权限，授权后再点一次测试提醒");
            return;
        }
        try {
            EtNotify.ensureDigestChannel(getApplicationContext());
            EtNotify.showDigest(getApplicationContext(), 2_000_200_001, "eToe 测试提醒", "如果你看到这条通知，说明提醒通道正常。");
            toast("已发送测试提醒");
        } catch (Exception e) {
            toast("发送失败：" + EtNative.messageOf(e));
        }
    }

    private void showSyncSettings() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("同步与设备"));
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);

        settingsSectionTitle(body, "本机提醒");
        body.addView(settingRow("本机弹提醒", "关闭后本机不弹任务提醒与汇总，其他设备不受影响", toggleChip(EtStore.remindEnabled(this), on -> {
            EtStore.saveRemindEnabled(getApplicationContext(), on);
            toast(on ? "本机提醒已开启" : "本机提醒已关闭");
        })));

        boolean notifyOk = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        TextView notifyChip = chipButton(notifyOk ? "已授权" : "去允许", notifyOk);
        notifyChip.setOnClickListener(v -> {
            boolean granted = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
            if (!granted) {
                requestNotificationPermission();
                return;
            }
            notifyChip.setText("已授权");
            notifyChip.setTextColor(EtNative.ACCENT);
            notifyChip.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            notifyChip.setBackgroundResource(R.drawable.native_chip_on);
            toast("通知权限已开启");
        });
        body.addView(settingRow("通知权限", "到点提醒与汇总通知依赖此权限", notifyChip));

        if (Build.VERSION.SDK_INT >= 31) {
            android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
            boolean exactOk = am == null || am.canScheduleExactAlarms();
            TextView exactChip = chipButton(exactOk ? "已授权" : "去开启", exactOk);
            exactChip.setOnClickListener(v -> {
                android.app.AlarmManager nowAm = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
                if (nowAm == null || nowAm.canScheduleExactAlarms()) {
                    exactChip.setText("已授权");
                    exactChip.setTextColor(EtNative.ACCENT);
                    exactChip.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
                    exactChip.setBackgroundResource(R.drawable.native_chip_on);
                    toast("精确闹钟已允许");
                    return;
                }
                try {
                    startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName())));
                } catch (Exception e) {
                    toast("请在系统设置中允许精确闹钟");
                }
            });
            body.addView(settingRow("精确闹钟", "允许 eToe 准时响铃，避免提醒被系统延迟", exactChip));
        }

        LinearLayout quickRow = new LinearLayout(this);
        quickRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams qlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qlp.setMargins(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 6));
        quickRow.setLayoutParams(qlp);
        TextView testBtn = pillButton("发送测试提醒", false);
        testBtn.setOnClickListener(v -> sendTestReminder());
        quickRow.addView(testBtn);
        TextView syncBtn = pillButton("立即同步", true);
        LinearLayout.LayoutParams sblp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        sblp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        syncBtn.setLayoutParams(sblp);
        syncBtn.setOnClickListener(v -> {
            toast("正在同步…");
            refreshFromServer(true);
        });
        quickRow.addView(syncBtn);
        body.addView(quickRow);

        settingsSectionTitle(body, "已登录设备");
        TextView deviceHint = EtNative.text(this, "可以设为主设备，或移除不再使用的设备。", 11.5f, EtNative.MUTED, false);
        body.addView(deviceHint);
        LinearLayout devicesBody = new LinearLayout(this);
        devicesBody.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams dblp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dblp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        devicesBody.setLayoutParams(dblp);
        body.addView(devicesBody);
        loadSyncDevices(devicesBody);

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.92f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void loadSyncDevices(LinearLayout body) {
        body.removeAllViews();
        TextView loading = EtNative.text(this, "读取设备中…", 12.5f, EtNative.MUTED, false);
        loading.setPadding(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 10));
        body.addView(loading);
        new Thread(() -> {
            try {
                String raw = EtApi.get(getApplicationContext(), "/devices");
                final JSONArray devices = new JSONArray(raw);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    renderSyncDevices(body, devices);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load devices failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "设备加载失败：" + msg, 12.5f, EtNative.DANGER, false);
                    body.addView(err);
                    TextView retry = chipButton("重试", false);
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    rlp.setMargins(0, EtNative.dp(this, 8), 0, 0);
                    retry.setLayoutParams(rlp);
                    retry.setOnClickListener(v -> loadSyncDevices(body));
                    body.addView(retry);
                });
            }
        }, "etoe-native-devices").start();
    }

    private void renderSyncDevices(LinearLayout body, JSONArray devices) {
        body.removeAllViews();
        if (devices.length() == 0) {
            TextView empty = EtNative.text(this, "还没有已登录的设备。", 12.5f, EtNative.MUTED, false);
            body.addView(empty);
            return;
        }
        final long myDeviceId = EtStore.deviceId(this);
        for (int i = 0; i < devices.length(); i++) {
            final JSONObject d = devices.optJSONObject(i);
            if (d == null) continue;
            final long id = d.optLong("id", 0);
            boolean primary = d.optBoolean("isPrimary", false);
            boolean isMine = myDeviceId > 0 && id == myDeviceId;
            String name = EtNative.str(d, "name", "设备");
            String platform = "windows".equals(EtNative.str(d, "platform", "")) ? "Windows" : "Android";
            String lastSeenIso = EtNative.str(d, "lastSeenAt", "");
            String lastSeen = lastSeenIso.isEmpty() ? "尚未同步" : "最近活动 " + EtNative.isoToLocalTime(lastSeenIso, "M月d日 HH:mm");

            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setBackgroundResource(R.drawable.native_card);
            card.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 10), EtNative.dp(this, 12), EtNative.dp(this, 10));
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
            card.setLayoutParams(clp);

            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            TextView nameView = EtNative.text(this, name, 13.5f, EtNative.INK, true);
            nameView.setSingleLine(true);
            nameView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            nameView.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            top.addView(nameView);
            if (isMine) {
                TextView mine = statusBadge("本机", true);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                mine.setLayoutParams(lp);
                top.addView(mine);
            }
            if (primary) {
                TextView pri = statusBadge("主设备", true);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                pri.setLayoutParams(lp);
                top.addView(pri);
            }
            card.addView(top);
            String meta = platform + (EtNative.str(d, "appVersion", "").isEmpty() ? "" : " · v" + EtNative.str(d, "appVersion", "")) + " · " + lastSeen;
            TextView metaView = EtNative.text(this, meta, 11.5f, EtNative.MUTED, false);
            metaView.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 6));
            card.addView(metaView);

            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);
            if (!primary) {
                TextView setPrimary = miniAction("设为主设备");
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                setPrimary.setLayoutParams(lp);
                setPrimary.setOnClickListener(v -> setPrimaryDevice(id, body));
                actions.addView(setPrimary);
            }
            TextView remove = miniAction("移除");
            remove.setTextColor(EtNative.DANGER);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (actions.getChildCount() > 0) rlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
            remove.setLayoutParams(rlp);
            remove.setOnClickListener(v -> confirmRemoveDevice(id, name, isMine, body));
            actions.addView(remove);
            card.addView(actions);
            body.addView(card);
        }
    }

    private void setPrimaryDevice(long id, LinearLayout body) {
        new Thread(() -> {
            try {
                EtApi.post(getApplicationContext(), "/devices/" + id + "/primary", "{}");
                runOnUiThread(() -> {
                    if (destroyed) return;
                    toast("已设为主设备");
                    loadSyncDevices(body);
                    refreshAfterRemote();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "set primary device failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("设置失败：" + msg);
                });
            }
        }, "etoe-native-device-primary").start();
    }

    private void confirmRemoveDevice(long id, String name, boolean isMine, LinearLayout body) {
        String message = isMine
            ? "「" + name + "」是当前设备。移除后会立即退出登录，需要重新输入账号密码。"
            : "移除「" + name + "」后，该设备需要重新登录。";
        new AlertDialog.Builder(this)
            .setTitle("移除设备")
            .setMessage(message)
            .setNegativeButton("取消", null)
            .setPositiveButton("移除", (dlg, w) -> new Thread(() -> {
                try {
                    EtApi.delete(getApplicationContext(), "/devices/" + id);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        if (isMine) {
                            if (isFinishing()) return;
                            toast("当前设备已移除，请重新登录");
                            logout();
                        } else {
                            toast("已移除「" + name + "」");
                            loadSyncDevices(body);
                            refreshAfterRemote();
                        }
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "remove device failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("移除失败：" + msg);
                    });
                }
            }, "etoe-native-device-remove").start())
            .show();
    }

    // ---------------- 原生回收站 ----------------

    private String trashKindLabel(String kind) {
        if ("task".equals(kind)) return "任务";
        if ("project".equals(kind)) return "项目";
        if ("goal".equals(kind)) return "目标";
        if ("block".equals(kind)) return "时间块";
        if ("inbox".equals(kind)) return "速记";
        return "内容";
    }

    private String trashItemTitle(String kind, JSONObject item) {
        if ("task".equals(kind)) return EtNative.str(item, "title", "未命名任务");
        if ("project".equals(kind)) return EtNative.str(item, "name", "未命名项目");
        if ("goal".equals(kind)) {
            String title = EtNative.str(item, "title", "未命名目标");
            return title + "（" + formatGoalNumber(item.optDouble("currentValue", 0)) + "/" + formatGoalNumber(item.optDouble("targetValue", 0)) + "）";
        }
        if ("block".equals(kind)) {
            String title = EtNative.str(item, "title", "时间块");
            String when = EtNative.str(item, "date", "") + " " + EtNative.str(item, "startTime", "") + "–" + EtNative.str(item, "endTime", "");
            return title + " · " + when;
        }
        if ("inbox".equals(kind)) {
            String content = EtNative.str(item, "content", "速记").replaceAll("\\s+", " ").trim();
            return content.length() > 60 ? content.substring(0, 60) + "…" : content;
        }
        return "内容";
    }

    private void showTrash() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("回收站"));
        TextView desc = EtNative.text(this, "删除的任务、项目、目标、时间块与速记会先放在这里，可恢复或彻底删除。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(desc);

        final int[] currentTotal = { 0 };
        final Dialog[] holder = new Dialog[1];
        final TextView clearBtn = pillButton("清空回收站", false);
        clearBtn.setTextColor(EtNative.DANGER);
        LinearLayout topRow = new LinearLayout(this);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        topRow.setLayoutParams(trlp);
        topRow.addView(clearBtn);
        TextView refreshBtn = pillButton("刷新", true);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        rlp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        refreshBtn.setLayoutParams(rlp);
        topRow.addView(refreshBtn);
        box.addView(topRow);
        clearBtn.setOnClickListener(v -> {
            if (currentTotal[0] <= 0) return;
            showTypedConfirmSheet(
                "清空回收站",
                "此操作会彻底删除回收站里的所有任务、项目、目标、时间块与速记，且无法恢复。",
                "清空回收站",
                "彻底清空",
                () -> emptyTrash(holder, currentTotal)
            );
        });

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);

        holder[0] = showSheet(box, 0.92f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        refreshBtn.setOnClickListener(v -> loadTrashList(body, clearBtn, currentTotal));
        loadTrashList(body, clearBtn, currentTotal);
    }

    private void loadTrashList(LinearLayout body, TextView clearBtn, int[] currentTotal) {
        body.removeAllViews();
        TextView loading = EtNative.text(this, "加载中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 20));
        body.addView(loading);
        new Thread(() -> {
            try {
                JSONObject root = new JSONObject(EtApi.get(getApplicationContext(), "/trash"));
                final JSONObject items = root.optJSONObject("items");
                final JSONObject counts = root.optJSONObject("counts");
                final int total = counts == null ? 0 : counts.optInt("total", 0);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    currentTotal[0] = total;
                    clearBtn.setEnabled(total > 0);
                    clearBtn.setAlpha(total > 0 ? 1f : 0.4f);
                    renderTrashList(body, items, counts, clearBtn, currentTotal);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load trash failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "加载失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 18), 0, EtNative.dp(this, 10));
                    body.addView(err);
                    TextView retry = pillButton("重试", false);
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    retry.setLayoutParams(rlp);
                    retry.setOnClickListener(v -> loadTrashList(body, clearBtn, currentTotal));
                    body.addView(retry);
                });
            }
        }, "etoe-native-trash").start();
    }

    private void renderTrashList(LinearLayout body, JSONObject items, JSONObject counts, TextView clearBtn, int[] currentTotal) {
        body.removeAllViews();
        if (items == null) items = new JSONObject();
        int total = counts == null ? 0 : counts.optInt("total", 0);
        if (total == 0) {
            TextView empty = EtNative.text(this, "回收站是空的。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 24), EtNative.dp(this, 16), EtNative.dp(this, 24));
            body.addView(empty);
            return;
        }
        String[] kinds = { "task", "project", "goal", "block", "inbox" };
        String[] keys = { "tasks", "projects", "goals", "blocks", "inbox" };
        for (int k = 0; k < kinds.length; k++) {
            JSONArray arr = items.optJSONArray(keys[k]);
            if (arr == null || arr.length() == 0) continue;
            addSectionHeader(body, trashKindLabel(kinds[k]), arr.length(), EtNative.MUTED);
            for (int i = 0; i < arr.length(); i++) {
                final JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                final String kind = kinds[k];
                final long id = item.optLong("id", 0);
                if (id <= 0) continue;
                String title = trashItemTitle(kind, item);
                String when = EtNative.isoToLocalTime(EtNative.str(item, "deletedAt", ""), "M月d日 HH:mm");
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackgroundResource(R.drawable.native_card);
                card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
                card.setLayoutParams(clp);
                TextView titleView = EtNative.text(this, title, 13.5f, EtNative.INK, false);
                titleView.setMaxLines(2);
                titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
                card.addView(titleView);
                TextView meta = EtNative.text(this, trashKindLabel(kind) + (when.isEmpty() ? "" : " · 删除于 " + when), 11.5f, EtNative.MUTED, false);
                meta.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 7));
                card.addView(meta);
                LinearLayout actions = new LinearLayout(this);
                actions.setOrientation(LinearLayout.HORIZONTAL);
                TextView restore = miniAction("恢复");
                restore.setTextColor(EtNative.ACCENT);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                restore.setLayoutParams(lp);
                restore.setOnClickListener(v -> restoreTrashItem(kind, id, body, clearBtn, currentTotal));
                actions.addView(restore);
                TextView del = miniAction("彻底删除");
                del.setTextColor(EtNative.DANGER);
                LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                dlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                del.setLayoutParams(dlp);
                del.setOnClickListener(v -> confirmDeleteTrashItem(kind, id, title, body, clearBtn, currentTotal));
                actions.addView(del);
                card.addView(actions);
                body.addView(card);
            }
        }
    }

    private void restoreTrashItem(String kind, long id, LinearLayout body, TextView clearBtn, int[] currentTotal) {
        new Thread(() -> {
            try {
                EtApi.post(getApplicationContext(), "/trash/" + kind + "/" + id + "/restore", "{}");
                runOnUiThread(() -> {
                    if (destroyed) return;
                    toast("已恢复");
                    loadTrashList(body, clearBtn, currentTotal);
                    refreshAfterRemote();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "restore trash item failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("恢复失败：" + msg);
                });
            }
        }, "etoe-native-trash-restore").start();
    }

    private void confirmDeleteTrashItem(String kind, long id, String title, LinearLayout body, TextView clearBtn, int[] currentTotal) {
        new AlertDialog.Builder(this)
            .setTitle("彻底删除")
            .setMessage("彻底删除「" + title + "」？删除后无法恢复。")
            .setNegativeButton("取消", null)
            .setPositiveButton("彻底删除", (dlg, w) -> new Thread(() -> {
                try {
                    EtApi.delete(getApplicationContext(), "/trash/" + kind + "/" + id);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast("已彻底删除");
                        loadTrashList(body, clearBtn, currentTotal);
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete trash item failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("删除失败：" + msg);
                    });
                }
            }, "etoe-native-trash-delete").start())
            .show();
    }

    private void emptyTrash(Dialog[] trashHolder, int[] currentTotal) {
        emptyTrash(trashHolder, currentTotal, true);
    }

    private void emptyTrash(Dialog[] trashHolder, int[] currentTotal, boolean reopenSheet) {
        currentTotal[0] = 0;
        new Thread(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("confirm", "清空回收站");
                String raw = EtApi.postForString(getApplicationContext(), "/trash/empty", payload.toString());
                JSONObject result = new JSONObject(raw);
                JSONObject removed = result.optJSONObject("removed");
                final int tasks = removed == null ? 0 : removed.optInt("tasks", 0);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    toast("已清空回收站" + (tasks > 0 ? "，删除 " + tasks + " 个任务" : ""));
                    if (trashHolder != null && trashHolder[0] != null) trashHolder[0].dismiss();
                    if (reopenSheet) showTrash();
                    refreshAfterRemote();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "empty trash failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("清空失败：" + msg);
                });
            }
        }, "etoe-native-trash-empty").start();
    }

    private void showTypedConfirmSheet(String title, String message, String expected, String confirmLabel, Runnable onConfirm) {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(title));
        TextView desc = EtNative.text(this, message, 12.5f, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        box.addView(desc);
        box.addView(fieldLabel("请输入「" + expected + "」确认"));
        final EditText input = inputField(expected, "");
        input.setSingleLine(true);
        box.addView(input);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        TextView confirm = pillButton(confirmLabel, true);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        clp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        confirm.setLayoutParams(clp);
        actions.addView(confirm);
        box.addView(actions);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.72f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        confirm.setOnClickListener(v -> {
            String typed = input.getText().toString().trim();
            if (!typed.equals(expected)) {
                error.setText("输入不匹配，请重新输入");
                error.setVisibility(View.VISIBLE);
                return;
            }
            hideKeyboard();
            if (holder[0] != null) holder[0].dismiss();
            onConfirm.run();
        });
    }

    // ---------------- 原生账号与安全 ----------------

    private void showAccountSettings() {
        JSONObject user = boot.optJSONObject("user");
        String username = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
        String timezone = user == null ? "Asia/Shanghai" : EtNative.str(user, "timezone", "Asia/Shanghai");
        String role = user == null ? "member" : EtNative.str(user, "role", "member");
        boolean totpEnabled = user != null && user.optBoolean("totpEnabled", false);

        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("账号与安全"));
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.native_card_soft);
        card.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 14), EtNative.dp(this, 12));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        card.setLayoutParams(clp);
        card.addView(EtNative.text(this, username.isEmpty() ? "已登录" : username, 17, EtNative.INK, true));
        card.addView(EtNative.text(this, timezone + (("admin".equals(role)) ? " · 管理员" : " · 成员"), 12, EtNative.MUTED, false));
        box.addView(card);

        final Dialog[] holder = new Dialog[1];
        addMoreItem(box, "修改用户名", "用户名就是登录名，修改后下次用新名字登录", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showUsernameDialog();
        });
        addMoreItem(box, "修改密码", "修改后其他设备与 API 令牌需要重新登录", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showPasswordDialog();
        });
        addMoreItem(box, "两步验证", totpEnabled ? "已开启 · 登录时需要 6 位动态码" : "未开启 · 建议开启保护账号", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showTotpSettings();
        });
        addMoreItem(box, "注销账号", "永久删除账号与全部数据（需输入用户名和密码）", true, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showDeleteAccountSheet();
        });

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(lp);
        box.addView(close);
        holder[0] = showSheet(box, 0.82f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void showUsernameDialog() {
        JSONObject user = boot.optJSONObject("user");
        String current = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("修改用户名"));
        TextView desc = EtNative.text(this, "用户名用于登录，当前为「" + current + "」。", 12, EtNative.MUTED, false);
        box.addView(desc);
        box.addView(fieldLabel("新用户名"));
        final EditText nameInput = inputField("3–32 个字符", current);
        nameInput.setSingleLine(true);
        box.addView(nameInput);
        box.addView(fieldLabel("当前密码"));
        final EditText passwordInput = inputField("用于确认身份", "");
        passwordInput.setSingleLine(true);
        passwordInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(passwordInput);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton("保存", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.78f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String username = nameInput.getText().toString().trim();
            String password = passwordInput.getText().toString();
            if (username.length() < 3 || username.length() > 32) {
                error.setText("用户名需要在 3–32 个字符之间");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (password.isEmpty()) {
                error.setText("请输入当前密码");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("username", username);
                    payload.put("password", password);
                    JSONObject result = new JSONObject(EtApi.postForString(getApplicationContext(), "/auth/username", payload.toString()));
                    final String newName = EtNative.str(result, "username", username);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        try {
                            JSONObject bootUser = boot.optJSONObject("user");
                            if (bootUser == null) {
                                bootUser = new JSONObject();
                                boot.put("user", bootUser);
                            }
                            bootUser.put("username", newName);
                        } catch (Exception ignored) {}
                        EtStore.saveUsername(getApplicationContext(), newName);
                        saveLocalCache();
                        if (holder[0] != null) holder[0].dismiss();
                        toast("用户名已修改为「" + newName + "」");
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "change username failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText("保存");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-username").start();
        });
    }

    private void showPasswordDialog() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("修改密码"));
        TextView desc = EtNative.text(this, "修改密码后，其他设备与 API 令牌会立即退出登录；当前设备保持登录。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        box.addView(desc);
        box.addView(fieldLabel("当前密码"));
        final EditText currentInput = inputField("当前密码", "");
        currentInput.setSingleLine(true);
        currentInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(currentInput);
        box.addView(fieldLabel("新密码"));
        final EditText nextInput = inputField("至少 8 位", "");
        nextInput.setSingleLine(true);
        nextInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(nextInput);
        box.addView(fieldLabel("确认新密码"));
        final EditText confirmInput = inputField("再输入一次新密码", "");
        confirmInput.setSingleLine(true);
        confirmInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(confirmInput);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton("修改密码", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.86f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String current = currentInput.getText().toString();
            String next = nextInput.getText().toString();
            String confirm = confirmInput.getText().toString();
            if (current.isEmpty()) {
                error.setText("请输入当前密码");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (next.length() < 8 || next.length() > 128) {
                error.setText("新密码需要在 8–128 个字符之间");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (!next.equals(confirm)) {
                error.setText("两次输入的新密码不一致");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            save.setText("修改中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("current", current);
                    payload.put("next", next);
                    EtApi.post(getApplicationContext(), "/auth/password", payload.toString());
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        if (holder[0] != null) holder[0].dismiss();
                        toast("密码已修改，其他设备需要重新登录");
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "change password failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText("修改密码");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-password").start();
        });
    }

    private void showTotpSettings() {
        JSONObject user = boot.optJSONObject("user");
        boolean enabled = user != null && user.optBoolean("totpEnabled", false);
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("两步验证"));
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        if (enabled) renderTotpDisable(body, holder);
        else renderTotpIntro(body, holder);
    }

    private void renderTotpIntro(LinearLayout body, Dialog[] holder) {
        body.removeAllViews();
        TextView desc = EtNative.text(this, "两步验证开启后，所有登录都需要额外输入身份验证器 App 中的 6 位动态码，能明显降低密码泄露的风险。", 12.5f, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 12));
        body.addView(desc);
        final TextView start = pillButton("开始设置", true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        start.setLayoutParams(lp);
        body.addView(start);
        start.setOnClickListener(v -> {
            start.setEnabled(false);
            start.setText("生成密钥中…");
            new Thread(() -> {
                try {
                    JSONObject result = new JSONObject(EtApi.postForString(getApplicationContext(), "/auth/totp/setup", "{}"));
                    final String secret = EtNative.str(result, "secret", "");
                    final String uri = EtNative.str(result, "uri", "");
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        if (secret.isEmpty()) {
                            start.setEnabled(true);
                            start.setText("开始设置");
                            toast("服务器没有返回密钥");
                            return;
                        }
                        renderTotpSetup(body, holder, secret, uri);
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "totp setup failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        start.setEnabled(true);
                        start.setText("开始设置");
                        toast("生成密钥失败：" + msg);
                    });
                }
            }, "etoe-native-totp-setup").start();
        });
    }

    private void renderTotpSetup(LinearLayout body, Dialog[] holder, String secret, String uri) {
        body.removeAllViews();
        TextView step = EtNative.text(this, "在身份验证器 App（如 Google Authenticator、Microsoft Authenticator、1Password 等）中添加账号：可手动输入下方密钥，或复制 otpauth 链接导入。", 12.5f, EtNative.MUTED, false);
        step.setLineSpacing(EtNative.dp(this, 2), 1f);
        body.addView(step);

        TextView secretLabel = EtNative.text(this, "密钥", 12, EtNative.MUTED, false);
        secretLabel.setPadding(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 4));
        body.addView(secretLabel);
        TextView secretView = EtNative.text(this, secret, 16, EtNative.INK, true);
        secretView.setTypeface(android.graphics.Typeface.MONOSPACE);
        secretView.setTextIsSelectable(true);
        secretView.setBackgroundResource(R.drawable.native_card_soft);
        secretView.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 12), EtNative.dp(this, 12), EtNative.dp(this, 12));
        body.addView(secretView);

        if (!uri.isEmpty()) {
            TextView uriLabel = EtNative.text(this, "otpauth 链接", 12, EtNative.MUTED, false);
            uriLabel.setPadding(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 4));
            body.addView(uriLabel);
            TextView uriView = EtNative.text(this, uri, 10.5f, EtNative.MUTED, false);
            uriView.setTypeface(android.graphics.Typeface.MONOSPACE);
            uriView.setTextIsSelectable(true);
            uriView.setBackgroundResource(R.drawable.native_card);
            uriView.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 9), EtNative.dp(this, 10), EtNative.dp(this, 9));
            body.addView(uriView);
        }

        LinearLayout copyRow = new LinearLayout(this);
        copyRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams crlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        crlp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        copyRow.setLayoutParams(crlp);
        TextView copySecret = miniAction("复制密钥");
        LinearLayout.LayoutParams c1 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        copySecret.setLayoutParams(c1);
        copySecret.setOnClickListener(v -> copyToClipboard("eToe 两步验证密钥", secret, "已复制密钥"));
        copyRow.addView(copySecret);
        if (!uri.isEmpty()) {
            TextView copyUri = miniAction("复制链接");
            LinearLayout.LayoutParams c2 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            c2.setMargins(EtNative.dp(this, 6), 0, 0, 0);
            copyUri.setLayoutParams(c2);
            copyUri.setOnClickListener(v -> copyToClipboard("eToe 两步验证链接", uri, "已复制链接"));
            copyRow.addView(copyUri);
        }
        body.addView(copyRow);

        body.addView(fieldLabel("身份验证器中的 6 位验证码"));
        final EditText codeInput = inputField("6 位数字", "");
        codeInput.setSingleLine(true);
        codeInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        codeInput.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(6) });
        body.addView(codeInput);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        body.addView(error);

        final TextView enable = pillButton("开启两步验证", true);
        LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        elp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        enable.setLayoutParams(elp);
        body.addView(enable);
        final boolean[] busy = { false };
        enable.setOnClickListener(v -> {
            if (busy[0]) return;
            String code = codeInput.getText().toString().trim();
            if (!code.matches("\\d{6}")) {
                error.setText("请输入 6 位数字验证码");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            enable.setText("验证中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("secret", secret);
                    payload.put("code", code);
                    JSONObject result = new JSONObject(EtApi.postForString(getApplicationContext(), "/auth/totp/enable", payload.toString()));
                    JSONArray codes = result.optJSONArray("recoveryCodes");
                    if (codes == null) codes = new JSONArray();
                    final JSONArray finalCodes = codes;
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        try {
                            JSONObject user = boot.optJSONObject("user");
                            if (user == null) {
                                user = new JSONObject();
                                boot.put("user", user);
                            }
                            user.put("totpEnabled", true);
                        } catch (Exception ignored) {}
                        saveLocalCache();
                        renderTotpRecovery(body, holder, finalCodes);
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "totp enable failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        enable.setText("开启两步验证");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-totp-enable").start();
        });
    }

    private void renderTotpRecovery(LinearLayout body, Dialog[] holder, JSONArray codes) {
        body.removeAllViews();
        TextView warn = EtNative.text(this, "请立即保存下面 10 个恢复码：它们只显示这一次，每个只能使用一次；手机丢失或无法打开身份验证器时，用恢复码代替 6 位动态码登录。", 13, EtNative.DANGER, true);
        warn.setLineSpacing(EtNative.dp(this, 2), 1f);
        body.addView(warn);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < codes.length(); i++) {
            if (i > 0) sb.append("\n");
            sb.append(codes.optString(i, ""));
        }
        final String all = sb.toString();
        TextView list = EtNative.text(this, all, 15, EtNative.INK, true);
        list.setTypeface(android.graphics.Typeface.MONOSPACE);
        list.setTextIsSelectable(true);
        list.setBackgroundResource(R.drawable.native_card_soft);
        list.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 14), EtNative.dp(this, 14), EtNative.dp(this, 14));
        list.setLineSpacing(EtNative.dp(this, 4), 1f);
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        llp.setMargins(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 10));
        list.setLayoutParams(llp);
        body.addView(list);
        LinearLayout copyRow = new LinearLayout(this);
        copyRow.setOrientation(LinearLayout.HORIZONTAL);
        TextView copy = miniAction("复制全部恢复码");
        LinearLayout.LayoutParams c1 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        copy.setLayoutParams(c1);
        copy.setOnClickListener(v -> copyToClipboard("eToe 恢复码", all, "已复制恢复码"));
        copyRow.addView(copy);
        TextView share = miniAction("分享备份");
        LinearLayout.LayoutParams c2 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        c2.setMargins(EtNative.dp(this, 6), 0, 0, 0);
        share.setLayoutParams(c2);
        share.setOnClickListener(v -> {
            try {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, "eToe 两步验证恢复码");
                send.putExtra(Intent.EXTRA_TEXT, all);
                startActivity(Intent.createChooser(send, "保存恢复码"));
            } catch (Exception e) {
                toast("分享失败，请手动复制");
            }
        });
        copyRow.addView(share);
        body.addView(copyRow);
        final TextView done = pillButton("我已保存，完成", true);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        done.setLayoutParams(dlp);
        done.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
            toast("已开启两步验证");
            refreshAfterRemote();
        });
        body.addView(done);
    }

    private void renderTotpDisable(LinearLayout body, Dialog[] holder) {
        body.removeAllViews();
        TextView desc = EtNative.text(this, "两步验证已开启。关闭需要输入当前密码和身份验证器中的 6 位动态码。若丢失验证器，可由管理员重置密码来兜底恢复。", 12.5f, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        body.addView(desc);
        body.addView(fieldLabel("当前密码"));
        final EditText passwordInput = inputField("当前密码", "");
        passwordInput.setSingleLine(true);
        passwordInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        body.addView(passwordInput);
        body.addView(fieldLabel("6 位动态码"));
        final EditText codeInput = inputField("6 位数字", "");
        codeInput.setSingleLine(true);
        codeInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        codeInput.setFilters(new android.text.InputFilter[] { new android.text.InputFilter.LengthFilter(6) });
        body.addView(codeInput);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        body.addView(error);
        final TextView disable = pillButton("关闭两步验证", false);
        disable.setTextColor(EtNative.DANGER);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        disable.setLayoutParams(dlp);
        body.addView(disable);
        final boolean[] busy = { false };
        disable.setOnClickListener(v -> {
            if (busy[0]) return;
            String password = passwordInput.getText().toString();
            String code = codeInput.getText().toString().trim();
            if (password.isEmpty()) {
                error.setText("请输入当前密码");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (!code.matches("\\d{6}")) {
                error.setText("请输入 6 位数字验证码");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            disable.setText("关闭中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("password", password);
                    payload.put("code", code);
                    EtApi.post(getApplicationContext(), "/auth/totp/disable", payload.toString());
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        try {
                            JSONObject user = boot.optJSONObject("user");
                            if (user != null) user.put("totpEnabled", false);
                        } catch (Exception ignored) {}
                        saveLocalCache();
                        if (holder[0] != null) holder[0].dismiss();
                        toast("已关闭两步验证");
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "totp disable failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        disable.setText("关闭两步验证");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-totp-disable").start();
        });
    }

    private void copyToClipboard(String label, String text, String successToast) {
        try {
            android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(android.content.ClipData.newPlainText(label, text));
                toast(successToast);
            }
        } catch (Exception e) {
            toast("复制失败，请手动选择文本复制");
        }
    }

    // ---------------- 原生数据与备份 ----------------

    private void showDataSettings() {
        JSONObject user = boot.optJSONObject("user");
        String username = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("数据与备份"));

        LinearLayout backupCard = new LinearLayout(this);
        backupCard.setOrientation(LinearLayout.VERTICAL);
        backupCard.setBackgroundResource(R.drawable.native_card_soft);
        backupCard.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 11), EtNative.dp(this, 14), EtNative.dp(this, 11));
        LinearLayout.LayoutParams bclp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bclp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        backupCard.setLayoutParams(bclp);
        TextView backupTitle = EtNative.text(this, "自动备份", 13.5f, EtNative.INK, true);
        backupCard.addView(backupTitle);
        final TextView backupStatus = EtNative.text(this, "正在读取备份状态…", 12, EtNative.MUTED, false);
        backupStatus.setPadding(0, EtNative.dp(this, 4), 0, 0);
        backupCard.addView(backupStatus);
        box.addView(backupCard);
        loadBackupStatus(backupStatus);

        final Dialog[] holder = new Dialog[1];
        addMoreItem(box, "导出 JSON", "完整备份：任务、项目、实例、目标、专注、时间块、模板、规划与设置", false, v -> exportData("json"));
        addMoreItem(box, "导出日历 .ics", "带重复规则的日程，可导入其他日历应用", false, v -> exportData("ics"));
        addMoreItem(box, "导入恢复", "从导出的 JSON 合并或覆盖恢复数据", false, v -> pickImportFile());
        addMoreItem(box, "清空全部任务与项目", "保留账号、提醒设置与设备；需输入用户名确认", true, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showTypedConfirmSheet(
                "清空全部任务与项目",
                "会删除全部任务、实例、项目、模板、保存视图与每日规划，且无法恢复。建议先导出 JSON 备份。",
                username,
                "确认清空",
                () -> clearAllTasks(username)
            );
        });

        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        holder[0] = showSheet(box, 0.82f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void loadBackupStatus(TextView statusView) {
        new Thread(() -> {
            try {
                JSONObject health = new JSONObject(EtApi.get(getApplicationContext(), "/health"));
                JSONObject backup = health.optJSONObject("backup");
                final String text;
                final int color;
                if (backup == null) {
                    text = "服务器未返回备份信息";
                    color = EtNative.MUTED;
                } else {
                    boolean ok = backup.optBoolean("ok", false);
                    int count = backup.optInt("count", 0);
                    String latestAt = backup.optString("latestAt", "");
                    String when = EtNative.isoToLocalTime(latestAt, "M月d日 HH:mm");
                    if (ok && count > 0) {
                        text = "运行正常 · 共 " + count + " 份" + (when.isEmpty() ? "" : " · 最近 " + when);
                        color = EtNative.ACCENT;
                    } else {
                        text = count > 0 ? "备份可能已过期 · 共 " + count + " 份" + (when.isEmpty() ? "" : " · 最近 " + when) : "暂无备份文件";
                        color = EtNative.WARN;
                    }
                }
                runOnUiThread(() -> {
                    if (destroyed) return;
                    statusView.setText(text);
                    statusView.setTextColor(color);
                });
            } catch (Exception e) {
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    statusView.setText("备份状态读取失败：" + msg);
                    statusView.setTextColor(EtNative.MUTED);
                });
            }
        }, "etoe-native-backup-status").start();
    }

    private void exportData(String type) {
        final boolean ics = "ics".equals(type);
        toast(ics ? "正在生成日历文件…" : "正在生成备份文件…");
        new Thread(() -> {
            try {
                String raw = EtApi.get(getApplicationContext(), ics ? "/export.ics" : "/export.json");
                final String content = raw;
                runOnUiThread(() -> {
                    if (destroyed) return;
                    String fileName = (ics ? "etoe-" : "etoe-export-") + todayStamp() + (ics ? ".ics" : ".json");
                    startExportFile(fileName, ics ? "text/calendar" : "application/json", content, ics ? REQ_EXPORT_ICS : REQ_EXPORT_JSON);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "export failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("导出失败：" + msg);
                });
            }
        }, "etoe-native-export").start();
    }

    private void startExportFile(String fileName, String mime, String content, int requestCode) {
        pendingExportContent = content;
        pendingExportName = fileName;
        try {
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType(mime);
            i.putExtra(Intent.EXTRA_TITLE, fileName);
            startActivityForResult(i, requestCode);
        } catch (Exception e) {
            pendingExportContent = "";
            pendingExportName = "";
            toast("无法打开文件保存窗口：" + EtNative.messageOf(e));
        }
    }

    private void pickImportFile() {
        try {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/json", "text/plain" });
            startActivityForResult(i, REQ_IMPORT_JSON);
        } catch (Exception e) {
            toast("无法打开文件选择窗口：" + EtNative.messageOf(e));
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_EXPORT_JSON || requestCode == REQ_EXPORT_ICS) {
            final String content = pendingExportContent;
            final String fileName = pendingExportName;
            pendingExportContent = "";
            pendingExportName = "";
            if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
            final Uri uri = data.getData();
            new Thread(() -> {
                try {
                    OutputStream os = getContentResolver().openOutputStream(uri);
                    if (os == null) throw new IllegalStateException("无法写入文件");
                    os.write(content.getBytes(StandardCharsets.UTF_8));
                    os.close();
                    runOnUiThread(() -> {
                        if (!destroyed) toast("已导出 " + fileName);
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "write export failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("保存失败：" + msg);
                    });
                }
            }, "etoe-native-write-export").start();
            return;
        }
        if (requestCode == REQ_IMPORT_JSON) {
            if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
            final Uri uri = data.getData();
            new Thread(() -> {
                try {
                    InputStream is = getContentResolver().openInputStream(uri);
                    if (is == null) throw new IllegalStateException("无法读取文件");
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
                    is.close();
                    String text = out.toString("UTF-8");
                    JSONObject backup = new JSONObject(text);
                    if (backup.optJSONArray("projects") == null || backup.optJSONArray("tasks") == null || backup.optJSONArray("instances") == null) {
                        throw new IllegalArgumentException("不是有效的 eToe 导出文件（缺少 projects / tasks / instances）");
                    }
                    final JSONObject dataObj = backup;
                    runOnUiThread(() -> {
                        if (!destroyed) showImportChoice(dataObj);
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "read import failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("读取失败：" + msg);
                    });
                }
            }, "etoe-native-read-import").start();
        }
    }

    private void showImportChoice(JSONObject backup) {
        JSONArray projects = backup.optJSONArray("projects");
        JSONArray tasks = backup.optJSONArray("tasks");
        JSONArray instances = backup.optJSONArray("instances");
        int pn = projects == null ? 0 : projects.length();
        int tn = tasks == null ? 0 : tasks.length();
        int in = instances == null ? 0 : instances.length();
        new AlertDialog.Builder(this)
            .setTitle("导入备份")
            .setMessage("备份包含 " + pn + " 个项目、" + tn + " 个任务、" + in + " 条任务记录。\n\n合并：保留当前数据，追加导入内容。\n覆盖：先清空当前任务、项目、模板、规划与设置，再恢复备份；需要输入用户名确认。")
            .setNegativeButton("取消", null)
            .setNeutralButton("合并导入", (dlg, w) -> sendImport(backup, "merge", ""))
            .setPositiveButton("覆盖导入", (dlg, w) -> {
                JSONObject user = boot.optJSONObject("user");
                String username = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
                showTypedConfirmSheet(
                    "覆盖导入",
                    "覆盖导入会先清空当前任务、项目、实例、模板、规划与设置，再恢复备份内容，且无法撤销。建议先导出当前数据。",
                    username,
                    "覆盖导入",
                    () -> sendImport(backup, "replace", username)
                );
            })
            .show();
    }

    private void sendImport(JSONObject backup, String mode, String confirm) {
        toast("正在导入…");
        new Thread(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("mode", mode);
                payload.put("confirm", confirm);
                payload.put("data", backup);
                JSONObject result = new JSONObject(EtApi.postForString(getApplicationContext(), "/import", payload.toString()));
                JSONObject imported = result.optJSONObject("imported");
                int projects = imported == null ? 0 : imported.optInt("projects", 0);
                int tasks = imported == null ? 0 : imported.optInt("tasks", 0);
                int instances = imported == null ? 0 : imported.optInt("instances", 0);
                int inbox = imported == null ? 0 : imported.optInt("inbox", 0);
                int goals = imported == null ? 0 : imported.optInt("goals", 0);
                int blocks = imported == null ? 0 : imported.optInt("timeBlocks", 0);
                String msg = ("replace".equals(mode) ? "已覆盖导入 " : "已合并导入 ") + projects + " 个项目、" + tasks + " 个任务、" + instances + " 条记录"
                    + (inbox > 0 ? "、" + inbox + " 条速记" : "")
                    + (goals > 0 ? "、" + goals + " 个目标" : "")
                    + (blocks > 0 ? "、" + blocks + " 个时间块" : "");
                runOnUiThread(() -> {
                    if (destroyed) return;
                    toast(msg);
                    refreshFromServer(true);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "import failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("导入失败：" + msg);
                });
            }
        }, "etoe-native-import").start();
    }

    private void clearAllTasks(String username) {
        new Thread(() -> {
            try {
                JSONObject payload = new JSONObject();
                payload.put("scope", "tasks");
                payload.put("confirm", username);
                String raw = EtApi.postForString(getApplicationContext(), "/me/clear", payload.toString());
                JSONObject result = new JSONObject(raw);
                JSONObject removed = result.optJSONObject("removed");
                int tasks = removed == null ? 0 : removed.optInt("tasks", 0);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    toast("已清空任务与项目" + (tasks > 0 ? "（" + tasks + " 个任务）" : ""));
                    refreshFromServer(true);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "clear all failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("清空失败：" + msg);
                });
            }
        }, "etoe-native-clear-all").start();
    }

    private void showAboutSettings() {
        String version = appVersionName();
        JSONObject user = boot.optJSONObject("user");
        String username = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
        String role = user == null ? "member" : EtNative.str(user, "role", "member");
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("关于"));
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.native_card_soft);
        card.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 14), EtNative.dp(this, 16), EtNative.dp(this, 14));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        card.setLayoutParams(clp);
        card.addView(EtNative.text(this, "eToe", 20, EtNative.INK, true));
        card.addView(EtNative.text(this, (version.isEmpty() ? "" : "版本 " + version + " · ") + "自托管个人执行与时间管理", 12, EtNative.MUTED, false));
        card.addView(EtNative.text(this, username + " · " + ("admin".equals(role) ? "管理员" : "成员") + " · " + EtStore.server(this), 11.5f, EtNative.MUTED, false));
        box.addView(card);
        final Dialog[] holder = new Dialog[1];
        LinearLayout aboutItems = addRowGroup(box);
        addFlatMoreItem(aboutItems, "检查更新", "当前版本 " + ("v" + version) + " · 检查 Android 新版本", false, v -> checkAppUpdate(true));
        addFlatMoreItem(aboutItems, "隐私政策", "了解数据如何存储、权限用途与删除数据", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showPrivacyPolicy();
        });
        addFlatMoreItem(aboutItems, "开源许可", "使用的开源组件与许可协议", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showOpenSourceLicenses();
        });
        addFlatMoreItem(aboutItems, "问题反馈", "整理问题与诊断信息，复制或分享", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showFeedback();
        });
        addFlatMoreItem(aboutItems, "查看启动引导", "重新查看自托管、今日重点与离线介绍", false, v -> {
            if (holder[0] != null) holder[0].dismiss();
            showOnboarding(true);
        });
        addFlatMoreItem(aboutItems, "在浏览器中打开网页版", "API 令牌、Webhook" + ("admin".equals(role) ? "、管理员后台" : "") + " 等高级功能", false, v -> openExternalBrowser());
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        close.setLayoutParams(lp);
        box.addView(close);
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void openExternalBrowser() {
        try {
            String server = EtStore.server(this);
            if (server == null || server.isEmpty()) server = DEFAULT_SERVER;
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(server));
            startActivity(i);
        } catch (Exception e) {
            toast("无法打开浏览器");
        }
    }

    // ---------------- 原生模板管理 ----------------

    private void putTemplateInBoot(JSONObject tpl) {
        try {
            long id = tpl.optLong("id", 0);
            JSONArray arr = boot.optJSONArray("taskTemplates");
            JSONArray next = new JSONArray();
            boolean replaced = false;
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject t = arr.optJSONObject(i);
                    if (t != null && t.optLong("id", 0) == id) {
                        next.put(tpl);
                        replaced = true;
                    } else if (t != null) {
                        next.put(t);
                    }
                }
            }
            if (!replaced) next.put(tpl);
            boot.put("taskTemplates", next);
            saveLocalCache();
        } catch (Exception ignored) {}
    }

    private void removeTemplateFromBoot(long id) {
        try {
            JSONArray arr = boot.optJSONArray("taskTemplates");
            JSONArray next = new JSONArray();
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject t = arr.optJSONObject(i);
                    if (t != null && t.optLong("id", 0) != id) next.put(t);
                }
            }
            boot.put("taskTemplates", next);
            saveLocalCache();
        } catch (Exception ignored) {}
    }

    private EditText multiLineField(String hint, String value, int lines) {
        EditText et = inputField(hint, value);
        et.setSingleLine(false);
        et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        et.setGravity(Gravity.TOP | Gravity.START);
        et.setMinLines(lines);
        et.setMaxLines(Math.max(lines + 2, 6));
        return et;
    }

    private String joinLines(Iterable<String> values) {
        StringBuilder sb = new StringBuilder();
        for (String v : values) {
            if (sb.length() > 0) sb.append("\n");
            sb.append(v);
        }
        return sb.toString();
    }

    private List<String> splitLines(String text) {
        List<String> out = new ArrayList<>();
        if (text == null) return out;
        for (String line : text.split("\\r?\\n")) {
            String t = line.trim();
            if (!t.isEmpty()) out.add(t);
        }
        return out;
    }

    private JSONArray splitTags(String text) {
        JSONArray out = new JSONArray();
        if (text == null) return out;
        String[] parts = text.split("[,，]");
        for (String p : parts) {
            String tag = p.trim();
            while (tag.startsWith("#")) tag = tag.substring(1).trim();
            boolean exists = false;
            for (int i = 0; i < out.length(); i++) if (tag.equals(out.optString(i, ""))) exists = true;
            if (!tag.isEmpty() && !exists && out.length() < 5) out.put(tag);
        }
        return out;
    }

    private void confirmDeleteTemplate(JSONObject tpl, LinearLayout listBox, String query, Dialog pickerDialog) {
        final long id = tpl.optLong("id", 0);
        String name = EtNative.str(tpl, "name", "模板");
        new AlertDialog.Builder(this)
            .setTitle("删除模板")
            .setMessage("删除模板「" + name + "」？删除后无法恢复，已用模板创建的任务不受影响。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dlg, w) -> new Thread(() -> {
                try {
                    EtApi.delete(getApplicationContext(), "/task-templates/" + id);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        removeTemplateFromBoot(id);
                        toast("已删除模板");
                        renderNativeTemplateList(listBox, query, pickerDialog);
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete template failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("删除失败：" + msg);
                    });
                }
            }, "etoe-native-template-delete").start())
            .show();
    }

    private void showTemplateEditor(JSONObject tpl, Runnable onChanged) {
        final long tplId = tpl.optLong("id", 0);
        JSONObject origData = tpl.optJSONObject("data");
        if (origData == null) origData = new JSONObject();
        final JSONObject originalData = origData;
        String tplName = EtNative.str(tpl, "name", "");
        String title = EtNative.str(originalData, "title", "");
        String dueTime = EtNative.str(originalData, "dueTime", "");
        String notes = EtNative.str(originalData, "notes", "");
        String repeatLabel = EtNative.repeatLabel(originalData);

        StringBuilder tagsSb = new StringBuilder();
        JSONArray tagsArr = originalData.optJSONArray("tags");
        if (tagsArr != null) {
            for (int i = 0; i < tagsArr.length(); i++) {
                if (tagsSb.length() > 0) tagsSb.append(", ");
                tagsSb.append(tagsArr.optString(i, ""));
            }
        }
        List<String> subtaskLines = new ArrayList<>();
        JSONArray subArr = originalData.optJSONArray("subtasks");
        if (subArr != null) {
            for (int i = 0; i < subArr.length(); i++) {
                Object raw = subArr.opt(i);
                String st = raw instanceof String ? (String) raw : raw instanceof JSONObject ? ((JSONObject) raw).optString("title", "") : "";
                if (st != null && !st.trim().isEmpty()) subtaskLines.add(st.trim());
            }
        }
        List<String> checklistLines = new ArrayList<>();
        JSONArray clArr = originalData.optJSONArray("checklist");
        if (clArr != null) {
            for (int i = 0; i < clArr.length(); i++) {
                JSONObject c = clArr.optJSONObject(i);
                if (c != null && !c.optString("text", "").trim().isEmpty()) checklistLines.add(c.optString("text", "").trim());
            }
        }

        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("编辑模板"));
        TextView hint = EtNative.text(this, "修改模板名称与任务默认内容；循环规则默认沿用原模板" + (repeatLabel.isEmpty() ? "" : "（" + repeatLabel + "）") + "，也可以改为不循环或自定义循环。", 12, EtNative.MUTED, false);
        hint.setLineSpacing(EtNative.dp(this, 2), 1f);
        hint.setPadding(0, 0, 0, EtNative.dp(this, 4));
        box.addView(hint);

        box.addView(fieldLabel("模板名称"));
        final EditText nameInput = inputField("模板名称", tplName);
        nameInput.setSingleLine(true);
        box.addView(nameInput);

        box.addView(fieldLabel("任务标题"));
        final EditText titleInput = inputField("任务标题", title);
        titleInput.setSingleLine(true);
        box.addView(titleInput);

        final List<Long> projectIds = new ArrayList<>();
        List<String> projectLabels = new ArrayList<>();
        projectIds.add(0L);
        projectLabels.add("收件箱（无项目）");
        int projectSel = 0;
        int pid = originalData.optInt("projectId", 0);
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p == null) continue;
            long id = p.optLong("id", 0);
            projectIds.add(id);
            projectLabels.add(p.optString("name", "项目"));
            if (id == pid) projectSel = projectIds.size() - 1;
        }
        box.addView(fieldLabel("项目"));
        final Spinner projectSpinner = spinner(projectLabels);
        projectSpinner.setSelection(projectSel);
        box.addView(projectSpinner);

        box.addView(fieldLabel("优先级"));
        final Spinner prioritySpinner = spinner(java.util.Arrays.asList("低", "普通", "高"));
        prioritySpinner.setSelection(Math.max(0, Math.min(2, originalData.optInt("priority", 1))));
        box.addView(prioritySpinner);

        box.addView(fieldLabel("预计时长（分钟，可留空）"));
        final EditText estimateInput = inputField("例如 45", originalData.isNull("estimateMinutes") ? "" : String.valueOf(originalData.optInt("estimateMinutes", 0)));
        estimateInput.setSingleLine(true);
        estimateInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        box.addView(estimateInput);

        box.addView(fieldLabel("提醒时刻（HH:mm，可留空）"));
        final EditText dueTimeInput = inputField("例如 09:00", dueTime);
        dueTimeInput.setSingleLine(true);
        box.addView(dueTimeInput);

        box.addView(fieldLabel("循环规则"));
        final String[] templateRepeatMode = { "keep" };
        final JSONObject[] templateRepeatObj = { null };
        final TextView templateRepeatSummary = EtNative.text(this, "保存后：保持当前循环（" + (repeatLabel.isEmpty() ? "不循环" : repeatLabel) + "）", 12, EtNative.MUTED, false);
        templateRepeatSummary.setPadding(0, EtNative.dp(this, 2), 0, EtNative.dp(this, 4));
        box.addView(templateRepeatSummary);
        LinearLayout templateRepeatRow = new LinearLayout(this);
        templateRepeatRow.setOrientation(LinearLayout.HORIZONTAL);
        TextView customRepeatBtn = cardAction("自定义循环…");
        customRepeatBtn.setOnClickListener(v -> showRepeatRuleDialog(
            templateRepeatObj[0] != null ? templateRepeatObj[0] : originalData.optJSONObject("rrule"),
            today,
            rr -> {
                templateRepeatMode[0] = "custom";
                templateRepeatObj[0] = rr;
                templateRepeatSummary.setText("保存后：循环 " + repeatRuleLabel(rr));
                templateRepeatSummary.setTextColor(EtNative.ACCENT);
            }
        ));
        templateRepeatRow.addView(customRepeatBtn);
        TextView onceRepeatBtn = cardAction("改为不循环");
        onceRepeatBtn.setOnClickListener(v -> {
            templateRepeatMode[0] = "once";
            templateRepeatObj[0] = null;
            templateRepeatSummary.setText("保存后：不循环");
            templateRepeatSummary.setTextColor(EtNative.ACCENT);
        });
        templateRepeatRow.addView(onceRepeatBtn);
        box.addView(templateRepeatRow);

        box.addView(fieldLabel("提醒提前量（最多 5 档，不占每日次数）"));
        final List<Integer> templateOffsets = new ArrayList<>();
        JSONArray oldTemplateOffsets = originalData.optJSONArray("remindOffsets");
        if (oldTemplateOffsets != null) {
            for (int i = 0; i < oldTemplateOffsets.length() && templateOffsets.size() < 5; i++) {
                int m = oldTemplateOffsets.optInt(i, -1);
                if (m >= 0 && m <= 1440 && !templateOffsets.contains(m)) templateOffsets.add(m);
            }
        } else {
            templateOffsets.add(0);
        }
        final List<Integer> templateOffsetPresets = new ArrayList<>(java.util.Arrays.asList(0, 5, 10, 30, 60, 120));
        for (int m : templateOffsets) if (!templateOffsetPresets.contains(m)) templateOffsetPresets.add(m);
        Collections.sort(templateOffsetPresets);
        LinearLayout templateOffsetRow = new LinearLayout(this);
        templateOffsetRow.setOrientation(LinearLayout.HORIZONTAL);
        HorizontalScrollView templateOffsetScroll = new HorizontalScrollView(this);
        templateOffsetScroll.setHorizontalScrollBarEnabled(false);
        templateOffsetScroll.addView(templateOffsetRow);
        box.addView(templateOffsetScroll);
        final Runnable[] renderTemplateOffsets = new Runnable[1];
        renderTemplateOffsets[0] = () -> {
            templateOffsetRow.removeAllViews();
            TextView none = chipButton("不提醒", templateOffsets.isEmpty());
            none.setOnClickListener(v -> {
                templateOffsets.clear();
                renderTemplateOffsets[0].run();
            });
            templateOffsetRow.addView(none);
            for (int i = 0; i < templateOffsetPresets.size(); i++) {
                final int m = templateOffsetPresets.get(i);
                TextView chip = chipButton(offsetLabel(m), templateOffsets.contains(m));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    if (templateOffsets.contains(m)) {
                        templateOffsets.remove(Integer.valueOf(m));
                    } else {
                        if (templateOffsets.size() >= 5) {
                            toast("最多 5 档提醒");
                            return;
                        }
                        templateOffsets.add(m);
                        Collections.sort(templateOffsets);
                    }
                    renderTemplateOffsets[0].run();
                });
                templateOffsetRow.addView(chip);
            }
        };
        renderTemplateOffsets[0].run();
        LinearLayout templateCustomOffsetRow = new LinearLayout(this);
        templateCustomOffsetRow.setOrientation(LinearLayout.HORIZONTAL);
        templateCustomOffsetRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams tcorlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tcorlp.setMargins(0, EtNative.dp(this, 6), 0, 0);
        templateCustomOffsetRow.setLayoutParams(tcorlp);
        final EditText templateCustomOffsetInput = inputField("自定义提前分钟（1–1440）", "");
        templateCustomOffsetInput.setSingleLine(true);
        templateCustomOffsetInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        templateCustomOffsetInput.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        templateCustomOffsetRow.addView(templateCustomOffsetInput);
        TextView templateAddOffsetBtn = cardAction("添加");
        templateAddOffsetBtn.setOnClickListener(v -> {
            int m;
            try {
                m = Integer.parseInt(templateCustomOffsetInput.getText().toString().trim());
            } catch (Exception e) {
                toast("请输入 1–1440 的提前分钟数");
                return;
            }
            if (m < 1 || m > 1440) {
                toast("提前分钟数要在 1–1440 之间");
                return;
            }
            if (templateOffsets.contains(m)) {
                toast("这一档已经在提醒里了");
                return;
            }
            if (templateOffsets.size() >= 5) {
                toast("最多 5 档提醒");
                return;
            }
            templateOffsets.add(m);
            Collections.sort(templateOffsets);
            if (!templateOffsetPresets.contains(m)) {
                templateOffsetPresets.add(m);
                Collections.sort(templateOffsetPresets);
            }
            templateCustomOffsetInput.setText("");
            hideKeyboard();
            renderTemplateOffsets[0].run();
        });
        templateCustomOffsetRow.addView(templateAddOffsetBtn);
        box.addView(templateCustomOffsetRow);
        final int[] templateRemindMax = { Math.max(1, Math.min(5, originalData.optInt("remindMax", 3))) };
        LinearLayout templateMaxRow = new LinearLayout(this);
        templateMaxRow.setOrientation(LinearLayout.HORIZONTAL);
        templateMaxRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView templateMaxLabel = EtNative.text(this, "每天最多响", 12.5f, EtNative.MUTED, false);
        templateMaxLabel.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        templateMaxRow.addView(templateMaxLabel);
        TextView tMinusMax = miniAction("−");
        TextView tMaxValue = EtNative.text(this, String.valueOf(templateRemindMax[0]), 13, EtNative.INK, true);
        tMaxValue.setPadding(EtNative.dp(this, 12), 0, EtNative.dp(this, 12), 0);
        TextView tPlusMax = miniAction("+");
        tMinusMax.setOnClickListener(v -> {
            if (templateRemindMax[0] > 1) {
                templateRemindMax[0]--;
                tMaxValue.setText(String.valueOf(templateRemindMax[0]));
            }
        });
        tPlusMax.setOnClickListener(v -> {
            if (templateRemindMax[0] < 5) {
                templateRemindMax[0]++;
                tMaxValue.setText(String.valueOf(templateRemindMax[0]));
            }
        });
        templateMaxRow.addView(tMinusMax);
        templateMaxRow.addView(tMaxValue);
        templateMaxRow.addView(tPlusMax);
        box.addView(templateMaxRow);

        box.addView(fieldLabel("标签（逗号分隔，最多 5 个）"));
        final EditText tagsInput = inputField("比如：工作, 汇报", tagsSb.toString());
        tagsInput.setSingleLine(true);
        box.addView(tagsInput);

        box.addView(fieldLabel("子任务（每行一个，最多 30 项）"));
        final EditText subtasksInput = multiLineField("每行一个子任务", joinLines(subtaskLines), 3);
        box.addView(subtasksInput);

        box.addView(fieldLabel("检查清单（每行一项，最多 20 项）"));
        final EditText checklistInput = multiLineField("每行一项检查清单", joinLines(checklistLines), 3);
        box.addView(checklistInput);

        box.addView(fieldLabel("备注"));
        final EditText notesInput = multiLineField("备注（可选）", notes, 2);
        box.addView(notesInput);

        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton("保存模板", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);

        settingsSectionTitle(box, "从已有任务覆盖更新");
        TextView owHint = EtNative.text(this, "用某条未归档任务的全部属性、循环和子任务重置当前模板内容（模板名称不变）。", 11.5f, EtNative.MUTED, false);
        owHint.setLineSpacing(EtNative.dp(this, 2), 1f);
        box.addView(owHint);
        final List<Long> taskIds = new ArrayList<>();
        List<String> taskLabels = new ArrayList<>();
        taskIds.add(0L);
        taskLabels.add("选择任务…");
        JSONArray allTasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < allTasks.length(); i++) {
            JSONObject t = allTasks.optJSONObject(i);
            if (t == null) continue;
            if ("archived".equals(t.optString("status", "active"))) continue;
            long id = t.optLong("id", 0);
            if (id <= 0) continue;
            taskIds.add(id);
            String tTitle = t.optString("title", "任务");
            if ("paused".equals(t.optString("status", "active"))) tTitle += "（已暂停）";
            taskLabels.add(tTitle);
        }
        final Spinner taskSpinner = spinner(taskLabels);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tl.setMargins(0, EtNative.dp(this, 8), 0, 0);
        taskSpinner.setLayoutParams(tl);
        box.addView(taskSpinner);
        final TextView overwrite = pillButton("用所选任务覆盖", false);
        LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        olp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        overwrite.setLayoutParams(olp);
        box.addView(overwrite);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.94f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String newName = nameInput.getText().toString().trim();
            String newTitle = titleInput.getText().toString().trim();
            if (newName.isEmpty()) {
                error.setText("模板名称不能为空");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (newTitle.isEmpty()) {
                error.setText("任务标题不能为空");
                error.setVisibility(View.VISIBLE);
                return;
            }
            String estStr = estimateInput.getText().toString().trim();
            int est = 0;
            if (!estStr.isEmpty()) {
                try {
                    est = Integer.parseInt(estStr);
                } catch (Exception e) {
                    est = -1;
                }
                if (est < 1 || est > 1440) {
                    error.setText("预计时长要在 1–1440 分钟之间");
                    error.setVisibility(View.VISIBLE);
                    return;
                }
            }
            String newDueTime = dueTimeInput.getText().toString().trim();
            if (!newDueTime.isEmpty() && !newDueTime.matches("([01]\\d|2[0-3]):[0-5]\\d")) {
                error.setText("提醒时刻格式应为 HH:mm，例如 09:00");
                error.setVisibility(View.VISIBLE);
                return;
            }
            List<String> subLines = splitLines(subtasksInput.getText().toString());
            if (subLines.size() > 30) {
                error.setText("子任务最多 30 项");
                error.setVisibility(View.VISIBLE);
                return;
            }
            for (String s : subLines) {
                if (s.length() > 80) {
                    error.setText("每个子任务最多 80 个字");
                    error.setVisibility(View.VISIBLE);
                    return;
                }
            }
            List<String> clLines = splitLines(checklistInput.getText().toString());
            if (clLines.size() > 20) {
                error.setText("检查清单最多 20 项");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            final int estimateValue = est;
            new Thread(() -> {
                try {
                    JSONObject data = new JSONObject(originalData.toString());
                    data.put("title", newTitle);
                    int pIdx = projectSpinner.getSelectedItemPosition();
                    long selectedProject = projectIds.get(Math.max(0, Math.min(projectIds.size() - 1, pIdx)));
                    data.put("projectId", selectedProject > 0 ? selectedProject : JSONObject.NULL);
                    data.put("priority", prioritySpinner.getSelectedItemPosition());
                    data.put("estimateMinutes", estimateValue > 0 ? estimateValue : JSONObject.NULL);
                    data.put("dueTime", newDueTime.isEmpty() ? JSONObject.NULL : newDueTime);
                    if ("once".equals(templateRepeatMode[0])) {
                        data.put("kind", "once");
                        data.put("rrule", JSONObject.NULL);
                    } else if ("custom".equals(templateRepeatMode[0]) && templateRepeatObj[0] != null) {
                        data.put("kind", "recurring");
                        data.put("rrule", templateRepeatObj[0]);
                    }
                    JSONArray tplOffsetsArr = new JSONArray();
                    for (int m : templateOffsets) tplOffsetsArr.put(m);
                    data.put("remindOffsets", tplOffsetsArr);
                    data.put("remindMax", templateRemindMax[0]);
                    data.put("tags", splitTags(tagsInput.getText().toString()));
                    JSONArray subOut = new JSONArray();
                    for (String s : subLines) subOut.put(s);
                    data.put("subtasks", subOut);
                    JSONArray clOut = new JSONArray();
                    for (String s : clLines) {
                        JSONObject item = new JSONObject();
                        item.put("text", s);
                        item.put("done", false);
                        clOut.put(item);
                    }
                    data.put("checklist", clOut);
                    data.put("notes", notesInput.getText().toString());
                    JSONObject payload = new JSONObject();
                    payload.put("name", newName);
                    payload.put("data", data);
                    JSONObject updated = new JSONObject(EtApi.patchForString(getApplicationContext(), "/task-templates/" + tplId, payload.toString(), null));
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        putTemplateInBoot(updated);
                        if (holder[0] != null) holder[0].dismiss();
                        toast("模板已保存");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "update template failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText("保存模板");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-template-update").start();
        });
        overwrite.setOnClickListener(v -> {
            if (busy[0]) return;
            int idx = taskSpinner.getSelectedItemPosition();
            long taskId = taskIds.get(Math.max(0, Math.min(taskIds.size() - 1, idx)));
            if (taskId <= 0) {
                error.setText("请选择要用来覆盖模板的任务");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            overwrite.setText("覆盖中…");
            error.setVisibility(View.GONE);
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("taskId", taskId);
                    JSONObject updated = new JSONObject(EtApi.request(getApplicationContext(), "PUT", "/task-templates/" + tplId + "/from-task", payload.toString(), null));
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        putTemplateInBoot(updated);
                        if (holder[0] != null) holder[0].dismiss();
                        toast("已用任务覆盖模板");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "overwrite template failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        overwrite.setText("用所选任务覆盖");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-template-overwrite").start();
        });
    }

    // ---------------- 原生目标 ----------------

    private void showGoals() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("目标"));
        TextView desc = EtNative.text(this, "数值型目标手动记录进度；完成后可重新开始，删除会进入回收站。", 12, EtNative.MUTED, false);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(desc);
        TextView addBtn = pillButton("＋ 新建目标", true);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        addBtn.setLayoutParams(alp);
        box.addView(addBtn);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.92f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        addBtn.setOnClickListener(v -> showGoalEditor(null, () -> loadGoalsList(body)));
        loadGoalsList(body);
    }

    private void loadGoalsList(LinearLayout body) {
        body.removeAllViews();
        TextView loading = EtNative.text(this, "加载中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 20));
        body.addView(loading);
        new Thread(() -> {
            try {
                JSONObject root = new JSONObject(EtApi.get(getApplicationContext(), "/goals"));
                final JSONArray goals = root.optJSONArray("items");
                final JSONArray list = goals == null ? new JSONArray() : goals;
                runOnUiThread(() -> {
                    if (destroyed) return;
                    try {
                        boot.put("goals", list);
                        saveLocalCache();
                    } catch (Exception ignored) {}
                    renderGoalsList(body, list);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load goals failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "加载失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 18), 0, EtNative.dp(this, 10));
                    body.addView(err);
                    TextView retry = pillButton("重试", false);
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    retry.setLayoutParams(rlp);
                    retry.setOnClickListener(v -> loadGoalsList(body));
                    body.addView(retry);
                });
            }
        }, "etoe-native-goals").start();
    }

    private String projectNameById(long projectId) {
        if (projectId <= 0) return "";
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p != null && p.optLong("id", 0) == projectId) return p.optString("name", "");
        }
        return "";
    }

    private void renderGoalsList(LinearLayout body, JSONArray goals) {
        body.removeAllViews();
        if (goals.length() == 0) {
            TextView empty = EtNative.text(this, "还没有目标。点「＋ 新建目标」开始追踪一件想完成的事。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 24), EtNative.dp(this, 16), EtNative.dp(this, 24));
            body.addView(empty);
            return;
        }
        List<JSONObject> active = new ArrayList<>();
        List<JSONObject> done = new ArrayList<>();
        for (int i = 0; i < goals.length(); i++) {
            JSONObject g = goals.optJSONObject(i);
            if (g == null) continue;
            if ("done".equals(g.optString("status", "active"))) done.add(g);
            else active.add(g);
        }
        if (!active.isEmpty()) {
            addSectionHeader(body, "进行中", active.size(), EtNative.INK);
            for (JSONObject g : active) addGoalCard(body, g);
        }
        if (!done.isEmpty()) {
            addSectionHeader(body, "已完成", done.size(), EtNative.MUTED);
            for (JSONObject g : done) addGoalCard(body, g);
        }
    }

    private void addGoalCard(LinearLayout body, JSONObject goal) {
        final long id = goal.optLong("id", 0);
        boolean isDone = "done".equals(goal.optString("status", "active"));
        double current = goal.optDouble("currentValue", 0);
        double target = goal.optDouble("targetValue", 1);
        String unit = EtNative.str(goal, "unit", "");
        int pct = isDone ? 100 : (int) Math.max(0, Math.min(100, Math.round((current / Math.max(0.01, target)) * 100)));
        String title = EtNative.str(goal, "title", "目标");
        String notes = EtNative.str(goal, "notes", "");
        String dueDate = EtNative.str(goal, "dueDate", "");
        long projectId = goal.optLong("projectId", 0);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.native_card);
        card.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 12), EtNative.dp(this, 14), EtNative.dp(this, 11));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        card.setLayoutParams(clp);
        if (isDone) card.setAlpha(0.78f);

        LinearLayout top = new LinearLayout(this);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);
        TextView titleView = EtNative.text(this, title, 14.5f, EtNative.INK, true);
        titleView.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        top.addView(titleView);
        if (isDone) {
            TextView badge = statusBadge("已完成", true);
            top.addView(badge);
        }
        card.addView(top);

        String pname = projectNameById(projectId);
        if (!pname.isEmpty()) {
            TextView projView = EtNative.text(this, pname, 11.5f, EtNative.MUTED, false);
            projView.setPadding(0, EtNative.dp(this, 4), 0, 0);
            card.addView(projView);
        }
        if (!notes.isEmpty()) {
            TextView notesView = EtNative.text(this, notes, 12, EtNative.MUTED, false);
            notesView.setMaxLines(2);
            notesView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            notesView.setPadding(0, EtNative.dp(this, 4), 0, 0);
            card.addView(notesView);
        }

        android.widget.ProgressBar bar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setProgress(pct);
        bar.setProgressTintList(android.content.res.ColorStateList.valueOf(isDone ? EtNative.MUTED : EtNative.ACCENT));
        bar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(EtNative.TRACK));
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 8));
        blp.setMargins(0, EtNative.dp(this, 9), 0, 0);
        bar.setLayoutParams(blp);
        card.addView(bar);

        TextView progress = EtNative.text(this,
            formatGoalNumber(current) + " / " + formatGoalNumber(target) + (unit.isEmpty() ? "" : " " + unit) + " · " + pct + "%",
            12, EtNative.INK, false);
        progress.setPadding(0, EtNative.dp(this, 7), 0, 0);
        card.addView(progress);

        if (!dueDate.isEmpty()) {
            boolean overdue = !isDone && dueDate.compareTo(today) < 0;
            int days = overdue ? EtNative.diffDays(dueDate, today) : 0;
            String dueText = "截止 " + EtNative.dateLabel(dueDate, today);
            if (overdue) dueText += " · 已逾期 " + days + " 天";
            TextView dueView = EtNative.text(this, dueText, 11.5f, overdue ? EtNative.WARN : EtNative.MUTED, false);
            dueView.setPadding(0, EtNative.dp(this, 4), 0, 0);
            card.addView(dueView);
        }

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 9), 0, 0);
        actions.setLayoutParams(alp);
        List<String> labels = new ArrayList<>();
        List<Runnable> runs = new ArrayList<>();
        if (isDone) {
            labels.add("重新开始");
            runs.add(() -> patchGoal(id, null, "active", body));
            labels.add("编辑");
            runs.add(() -> showGoalEditor(goal, () -> loadGoalsList(body)));
            labels.add("删除");
            runs.add(() -> confirmDeleteGoal(goal, body));
        } else {
            final double cur = current;
            labels.add("−");
            runs.add(() -> patchGoal(id, Math.max(0, Math.round((cur - 1) * 100) / 100.0), null, body));
            labels.add("+1");
            runs.add(() -> patchGoal(id, Math.round((cur + 1) * 100) / 100.0, null, body));
            labels.add("编辑");
            runs.add(() -> showGoalEditor(goal, () -> loadGoalsList(body)));
            labels.add("完成");
            runs.add(() -> patchGoal(id, null, "done", body));
            labels.add("删除");
            runs.add(() -> confirmDeleteGoal(goal, body));
        }
        for (int i = 0; i < labels.size(); i++) {
            final Runnable run = runs.get(i);
            TextView btn = miniAction(labels.get(i));
            if (i == 1 && !isDone) {
                btn.setTextColor(EtNative.ACCENT);
                btn.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
                btn.setBackgroundResource(R.drawable.native_chip_on);
            }
            if ("删除".equals(labels.get(i))) btn.setTextColor(EtNative.DANGER);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (i > 0) lp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
            btn.setLayoutParams(lp);
            btn.setOnClickListener(v -> run.run());
            actions.addView(btn);
        }
        card.addView(actions);
        body.addView(card);
    }

    private void patchGoal(long id, Double currentValue, String status, LinearLayout body) {
        new Thread(() -> {
            try {
                JSONObject payload = new JSONObject();
                if (currentValue != null) payload.put("currentValue", currentValue);
                if (status != null) payload.put("status", status);
                EtApi.patch(getApplicationContext(), "/goals/" + id, payload.toString());
                runOnUiThread(() -> {
                    if (destroyed) return;
                    if ("done".equals(status)) toast("目标已完成");
                    loadGoalsList(body);
                    refreshAfterRemote();
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "patch goal failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (!destroyed) toast("更新失败：" + msg);
                });
            }
        }, "etoe-native-goal-patch").start();
    }

    private void confirmDeleteGoal(JSONObject goal, LinearLayout body) {
        final long id = goal.optLong("id", 0);
        String title = EtNative.str(goal, "title", "目标");
        new AlertDialog.Builder(this)
            .setTitle("删除目标")
            .setMessage("删除目标「" + title + "」？目标会进入回收站，可在回收站恢复。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dlg, w) -> new Thread(() -> {
                try {
                    EtApi.delete(getApplicationContext(), "/goals/" + id);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        toast("目标已移入回收站");
                        loadGoalsList(body);
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete goal failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("删除失败：" + msg);
                    });
                }
            }, "etoe-native-goal-delete").start())
            .show();
    }

    private void showGoalEditor(JSONObject goal, Runnable onChanged) {
        final boolean isNew = goal == null;
        final long goalId = isNew ? 0 : goal.optLong("id", 0);
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(isNew ? "新建目标" : "编辑目标"));

        box.addView(fieldLabel("目标名称"));
        final EditText titleInput = inputField("例如：读完 12 本书", isNew ? "" : EtNative.str(goal, "title", ""));
        titleInput.setSingleLine(true);
        box.addView(titleInput);

        box.addView(fieldLabel("备注（可选）"));
        final EditText notesInput = multiLineField("为什么要做、怎么衡量…", isNew ? "" : EtNative.str(goal, "notes", ""), 2);
        box.addView(notesInput);

        box.addView(fieldLabel("目标值"));
        final EditText targetInput = inputField("例如 12", isNew ? "1" : formatGoalNumber(goal.optDouble("targetValue", 1)));
        targetInput.setSingleLine(true);
        targetInput.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        box.addView(targetInput);

        box.addView(fieldLabel("当前进度"));
        final EditText currentInput = inputField("例如 0", isNew ? "0" : formatGoalNumber(goal.optDouble("currentValue", 0)));
        currentInput.setSingleLine(true);
        currentInput.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        box.addView(currentInput);

        box.addView(fieldLabel("单位（可选，最多 12 字）"));
        final EditText unitInput = inputField("例如：本、次、公里", isNew ? "" : EtNative.str(goal, "unit", ""));
        unitInput.setSingleLine(true);
        box.addView(unitInput);

        box.addView(fieldLabel("截止日期（YYYY-MM-DD，可留空）"));
        final EditText dueInput = inputField("例如 2026-12-31", isNew ? "" : EtNative.str(goal, "dueDate", ""));
        dueInput.setSingleLine(true);
        box.addView(dueInput);

        final List<Long> projectIds = new ArrayList<>();
        List<String> projectLabels = new ArrayList<>();
        projectIds.add(0L);
        projectLabels.add("无项目");
        int sel = 0;
        long currentPid = isNew ? 0 : goal.optLong("projectId", 0);
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p == null) continue;
            long id = p.optLong("id", 0);
            projectIds.add(id);
            projectLabels.add(p.optString("name", "项目"));
            if (id == currentPid) sel = projectIds.size() - 1;
        }
        box.addView(fieldLabel("关联项目（可选）"));
        final Spinner projectSpinner = spinner(projectLabels);
        projectSpinner.setSelection(sel);
        box.addView(projectSpinner);

        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton(isNew ? "创建目标" : "保存", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.9f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String title = titleInput.getText().toString().trim();
            if (title.isEmpty()) {
                error.setText("给目标起个名字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            double target, current;
            try {
                target = Double.parseDouble(targetInput.getText().toString().trim());
                current = Double.parseDouble(currentInput.getText().toString().trim());
            } catch (Exception e) {
                error.setText("目标值和当前进度要填数字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (!(target > 0)) {
                error.setText("目标值要大于 0");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (current < 0) {
                error.setText("当前进度不能小于 0");
                error.setVisibility(View.VISIBLE);
                return;
            }
            String dueDate = dueInput.getText().toString().trim();
            if (!dueDate.isEmpty() && !dueDate.matches("\\d{4}-\\d{2}-\\d{2}")) {
                error.setText("截止日期格式应为 YYYY-MM-DD");
                error.setVisibility(View.VISIBLE);
                return;
            }
            String unit = unitInput.getText().toString().trim();
            if (unit.length() > 12) {
                error.setText("单位最多 12 个字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("title", title);
                    payload.put("notes", notesInput.getText().toString().trim());
                    payload.put("targetValue", target);
                    payload.put("currentValue", current);
                    payload.put("unit", unit.isEmpty() ? JSONObject.NULL : unit);
                    payload.put("dueDate", dueDate.isEmpty() ? JSONObject.NULL : dueDate);
                    int pIdx = projectSpinner.getSelectedItemPosition();
                    long pid = projectIds.get(Math.max(0, Math.min(projectIds.size() - 1, pIdx)));
                    payload.put("projectId", pid > 0 ? pid : JSONObject.NULL);
                    if (isNew) {
                        EtApi.postForString(getApplicationContext(), "/goals", payload.toString());
                    } else {
                        EtApi.patchForString(getApplicationContext(), "/goals/" + goalId, payload.toString(), null);
                    }
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        if (holder[0] != null) holder[0].dismiss();
                        toast(isNew ? "目标已创建" : "目标已保存");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save goal failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText(isNew ? "创建目标" : "保存");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-goal-save").start();
        });
    }

    // ---------------- 原生项目与标签 ----------------

    private int projectTaskCount(long projectId) {
        int n = 0;
        JSONArray tasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null) continue;
            if (!"archived".equals(t.optString("status", "active")) && t.optLong("projectId", 0) == projectId) n++;
        }
        return n;
    }

    private void removeProjectFromBoot(long id) {
        try {
            JSONArray projects = EtNative.arr(boot, "projects");
            JSONArray next = new JSONArray();
            for (int i = 0; i < projects.length(); i++) {
                JSONObject p = projects.optJSONObject(i);
                if (p != null && p.optLong("id", 0) != id) next.put(p);
            }
            boot.put("projects", next);
            JSONArray tasks = EtNative.arr(boot, "tasks");
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject t = tasks.optJSONObject(i);
                if (t != null && t.optLong("projectId", 0) == id) t.put("projectId", JSONObject.NULL);
            }
            JSONArray goals = EtNative.arr(boot, "goals");
            for (int i = 0; i < goals.length(); i++) {
                JSONObject g = goals.optJSONObject(i);
                if (g != null && g.optLong("projectId", 0) == id) g.put("projectId", JSONObject.NULL);
            }
            saveLocalCache();
        } catch (Exception ignored) {}
    }

    private void showProjectsTags() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("项目与标签"));
        TextView desc = EtNative.text(this, "项目用于归类任务、目标与时间块；删除项目后其中任务会移到收件箱，项目进入回收站。标签来自任务，点标签可查看相关内容。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(desc);
        TextView addBtn = pillButton("＋ 新建项目", true);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        addBtn.setLayoutParams(alp);
        box.addView(addBtn);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.92f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        addBtn.setOnClickListener(v -> showProjectEditor(null, () -> renderProjectsTagsBody(body)));
        renderProjectsTagsBody(body);
    }

    private void renderProjectsTagsBody(LinearLayout body) {
        body.removeAllViews();
        JSONArray projects = EtNative.arr(boot, "projects");
        addSectionHeader(body, "项目", projects.length(), EtNative.INK);
        if (projects.length() == 0) {
            TextView empty = EtNative.text(this, "还没有项目。新建项目后可以在任务、目标和时间块里选择它。", 12.5f, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 18), EtNative.dp(this, 14), EtNative.dp(this, 18));
            body.addView(empty);
        } else {
            for (int i = 0; i < projects.length(); i++) {
                final JSONObject p = projects.optJSONObject(i);
                if (p == null) continue;
                final long id = p.optLong("id", 0);
                String name = EtNative.str(p, "name", "项目");
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackgroundResource(R.drawable.native_card);
                card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
                card.setLayoutParams(clp);
                LinearLayout top = new LinearLayout(this);
                top.setOrientation(LinearLayout.HORIZONTAL);
                top.setGravity(Gravity.CENTER_VERTICAL);
                TextView dot = EtNative.text(this, "●", 11, parseColorSafe(EtNative.str(p, "color", "#64748b"), Color.parseColor("#64748b")), false);
                dot.setPadding(0, 0, EtNative.dp(this, 6), 0);
                top.addView(dot);
                TextView nameView = EtNative.text(this, name, 14, EtNative.INK, true);
                nameView.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                top.addView(nameView);
                TextView count = EtNative.text(this, projectTaskCount(id) + " 个任务", 11.5f, EtNative.MUTED, false);
                top.addView(count);
                card.addView(top);
                LinearLayout actions = new LinearLayout(this);
                actions.setOrientation(LinearLayout.HORIZONTAL);
                LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                alp.setMargins(0, EtNative.dp(this, 8), 0, 0);
                actions.setLayoutParams(alp);
                TextView edit = miniAction("编辑");
                LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                edit.setLayoutParams(elp);
                edit.setOnClickListener(v -> showProjectEditor(p, () -> renderProjectsTagsBody(body)));
                actions.addView(edit);
                TextView del = miniAction("删除");
                del.setTextColor(EtNative.DANGER);
                LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                dlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                del.setLayoutParams(dlp);
                del.setOnClickListener(v -> confirmDeleteProject(id, name, body));
                actions.addView(del);
                card.addView(actions);
                body.addView(card);
            }
        }

        Map<String, Integer> tagCounts = new HashMap<>();
        JSONArray tasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null || "archived".equals(t.optString("status", "active"))) continue;
            JSONArray tags = t.optJSONArray("tags");
            if (tags == null) continue;
            for (int k = 0; k < tags.length(); k++) {
                String tag = tags.optString(k, "").trim();
                if (!tag.isEmpty()) tagCounts.put(tag, (tagCounts.get(tag) == null ? 0 : tagCounts.get(tag)) + 1);
            }
        }
        List<String> tagNames = new ArrayList<>(tagCounts.keySet());
        Collections.sort(tagNames, (a, b) -> {
            int ca = tagCounts.get(a) == null ? 0 : tagCounts.get(a);
            int cb = tagCounts.get(b) == null ? 0 : tagCounts.get(b);
            if (ca != cb) return cb - ca;
            return a.compareToIgnoreCase(b);
        });
        addSectionHeader(body, "标签", tagNames.size(), EtNative.INK);
        if (tagNames.isEmpty()) {
            TextView empty = EtNative.text(this, "还没有标签。在任务里添加 #标签 后即可在这里查看。", 12.5f, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 14), EtNative.dp(this, 18), EtNative.dp(this, 14), EtNative.dp(this, 18));
            body.addView(empty);
        } else {
            for (String tag : tagNames) {
                final String tagRef = tag;
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackgroundResource(R.drawable.native_card);
                card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.setMargins(0, 0, 0, EtNative.dp(this, 7));
                card.setLayoutParams(rlp);
                LinearLayout top = new LinearLayout(this);
                top.setOrientation(LinearLayout.HORIZONTAL);
                top.setGravity(Gravity.CENTER_VERTICAL);
                TextView name = EtNative.text(this, "#" + tag, 14, EtNative.ACCENT, true);
                name.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                top.addView(name);
                int c = tagCounts.get(tag) == null ? 0 : tagCounts.get(tag);
                top.addView(EtNative.text(this, c + " 个任务", 11.5f, EtNative.MUTED, false));
                card.addView(top);
                LinearLayout actions = new LinearLayout(this);
                actions.setOrientation(LinearLayout.HORIZONTAL);
                LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                alp.setMargins(0, EtNative.dp(this, 8), 0, 0);
                actions.setLayoutParams(alp);
                TextView viewBtn = miniAction("查看任务");
                viewBtn.setTextColor(EtNative.ACCENT);
                LinearLayout.LayoutParams vlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f);
                viewBtn.setLayoutParams(vlp);
                viewBtn.setOnClickListener(v -> showTagTasks(tagRef));
                actions.addView(viewBtn);
                TextView renameBtn = miniAction("重命名");
                LinearLayout.LayoutParams rnlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                rnlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                renameBtn.setLayoutParams(rnlp);
                renameBtn.setOnClickListener(v -> showRenameTagDialog(tagRef, () -> renderProjectsTagsBody(body)));
                actions.addView(renameBtn);
                TextView delBtn = miniAction("删除");
                delBtn.setTextColor(EtNative.DANGER);
                LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f);
                dlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
                delBtn.setLayoutParams(dlp);
                delBtn.setOnClickListener(v -> confirmDeleteTag(tagRef, c, () -> renderProjectsTagsBody(body)));
                actions.addView(delBtn);
                card.addView(actions);
                body.addView(card);
            }
        }
    }

    private void showTagTasks(String tag) {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("#" + tag));
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        int shown = 0;
        JSONArray tasks = EtNative.arr(boot, "tasks");
        for (int i = 0; i < tasks.length(); i++) {
            final JSONObject t = tasks.optJSONObject(i);
            if (t == null || "archived".equals(t.optString("status", "active"))) continue;
            JSONArray tags = t.optJSONArray("tags");
            boolean match = false;
            if (tags != null) {
                for (int k = 0; k < tags.length(); k++) {
                    if (tag.equals(tags.optString(k, ""))) {
                        match = true;
                        break;
                    }
                }
            }
            if (!match) continue;
            shown++;
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setBackgroundResource(R.drawable.native_card);
            card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
            card.setLayoutParams(clp);
            card.setClickable(true);
            card.setOnClickListener(v -> showTaskDetail(t));
            card.addView(EtNative.text(this, EtNative.str(t, "title", "未命名任务"), 14, EtNative.INK, true));
            StringBuilder meta = new StringBuilder();
            String pn = projectNameById(t.optLong("projectId", 0));
            if (!pn.isEmpty()) meta.append(pn).append(" · ");
            int pr = t.optInt("priority", 1);
            meta.append(pr == 2 ? "高优先级" : pr == 0 ? "低优先级" : "普通");
            String dueDate = EtNative.str(t, "dueDate", "");
            if (!dueDate.isEmpty()) meta.append(" · 截止 ").append(EtNative.dateShort(dueDate, today));
            if ("paused".equals(t.optString("status", "active"))) meta.append(" · 已暂停");
            String rep = EtNative.repeatLabel(t);
            if (!rep.isEmpty()) meta.append(" · ").append(rep);
            TextView metaView = EtNative.text(this, meta.toString(), 11.5f, EtNative.MUTED, false);
            metaView.setPadding(0, EtNative.dp(this, 4), 0, 0);
            card.addView(metaView);
            body.addView(card);
        }
        if (shown == 0) {
            TextView empty = EtNative.text(this, "这个标签下暂时没有进行中的任务。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 20));
            body.addView(empty);
        }
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.88f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void showProjectEditor(JSONObject project, Runnable onChanged) {
        final boolean isNew = project == null;
        final long projectId = isNew ? 0 : project.optLong("id", 0);
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(isNew ? "新建项目" : "编辑项目"));
        box.addView(fieldLabel("名称（最多 20 字）"));
        final EditText nameInput = inputField("例如：工作、学习", isNew ? "" : EtNative.str(project, "name", ""));
        nameInput.setSingleLine(true);
        box.addView(nameInput);
        box.addView(fieldLabel("颜色"));
        final String initialColor = isNew ? PROJECT_COLORS[0] : EtNative.str(project, "color", PROJECT_COLORS[0]);
        final String[] selectedColor = { initialColor.matches("^#[0-9a-fA-F]{6}$") ? initialColor : PROJECT_COLORS[0] };
        final List<String> colors = new ArrayList<>();
        for (String c : PROJECT_COLORS) colors.add(c);
        boolean hasInitial = false;
        for (String c : colors) if (c.equalsIgnoreCase(selectedColor[0])) hasInitial = true;
        if (!hasInitial) colors.add(selectedColor[0].toLowerCase(Locale.US));
        LinearLayout swatchRow = new LinearLayout(this);
        swatchRow.setOrientation(LinearLayout.HORIZONTAL);
        renderCalendarColorSwatches(swatchRow, colors, selectedColor);
        HorizontalScrollView swScroll = new HorizontalScrollView(this);
        swScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout.LayoutParams swlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        swlp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        swScroll.setLayoutParams(swlp);
        swScroll.addView(swatchRow);
        box.addView(swScroll);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton(isNew ? "创建项目" : "保存", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.78f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) {
                error.setText("给项目起个名字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (name.length() > 20) {
                error.setText("项目名称最多 20 个字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("name", name);
                    payload.put("color", selectedColor[0]);
                    if (isNew) {
                        JSONObject created = new JSONObject(EtApi.postForString(getApplicationContext(), "/projects", payload.toString()));
                        runOnUiThread(() -> {
                            if (destroyed) return;
                            try {
                                JSONArray arr = EtNative.arr(boot, "projects");
                                arr.put(created);
                                boot.put("projects", arr);
                                saveLocalCache();
                            } catch (Exception ignored) {}
                            if (holder[0] != null) holder[0].dismiss();
                            toast("项目已创建");
                            if (onChanged != null) onChanged.run();
                            refreshAfterRemote();
                        });
                    } else {
                        EtApi.patch(getApplicationContext(), "/projects/" + projectId, payload.toString());
                        runOnUiThread(() -> {
                            if (destroyed) return;
                            try {
                                JSONArray arr = EtNative.arr(boot, "projects");
                                for (int i = 0; i < arr.length(); i++) {
                                    JSONObject p = arr.optJSONObject(i);
                                    if (p != null && p.optLong("id", 0) == projectId) {
                                        p.put("name", name);
                                        p.put("color", selectedColor[0]);
                                    }
                                }
                                saveLocalCache();
                            } catch (Exception ignored) {}
                            if (holder[0] != null) holder[0].dismiss();
                            toast("项目已保存");
                            if (onChanged != null) onChanged.run();
                            refreshAfterRemote();
                        });
                    }
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save project failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText(isNew ? "创建项目" : "保存");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-project-save").start();
        });
    }

    private void confirmDeleteProject(long id, String name, LinearLayout body) {
        new AlertDialog.Builder(this)
            .setTitle("删除项目")
            .setMessage("删除项目「" + name + "」？其中的任务会移到收件箱，项目会进入回收站并可恢复。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dlg, w) -> new Thread(() -> {
                try {
                    EtApi.delete(getApplicationContext(), "/projects/" + id);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        removeProjectFromBoot(id);
                        toast("项目已移到回收站，任务已移到收件箱");
                        renderProjectsTagsBody(body);
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete project failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("删除失败：" + msg);
                    });
                }
            }, "etoe-native-project-delete").start())
            .show();
    }

    // ---------------- 原生历史记录 ----------------

    private void showHistory() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("历史记录"));
        final int[] days = { 7 };
        LinearLayout topRow = new LinearLayout(this);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        topRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams trlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trlp.setMargins(0, 0, 0, EtNative.dp(this, 6));
        topRow.setLayoutParams(trlp);
        final TextView[] chips = new TextView[2];
        final int[] presets = { 7, 30 };
        for (int i = 0; i < presets.length; i++) {
            final int d = presets[i];
            TextView chip = chipButton("最近 " + d + " 天", days[0] == d);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            if (i > 0) lp.setMargins(EtNative.dp(this, 7), 0, 0, 0);
            chip.setLayoutParams(lp);
            chips[i] = chip;
            topRow.addView(chip);
        }
        box.addView(topRow);
        final TextView summary = EtNative.text(this, "加载中…", 12, EtNative.MUTED, false);
        summary.setPadding(0, 0, 0, EtNative.dp(this, 4));
        box.addView(summary);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.92f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        for (int i = 0; i < presets.length; i++) {
            final int idx = i;
            chips[i].setOnClickListener(v -> {
                days[0] = presets[idx];
                for (int k = 0; k < presets.length; k++) {
                    boolean on = k == idx;
                    TextView c = chips[k];
                    c.setTextColor(on ? EtNative.ACCENT : EtNative.INK);
                    c.setTypeface(on ? android.graphics.Typeface.DEFAULT_BOLD : android.graphics.Typeface.DEFAULT);
                    c.setBackgroundResource(on ? R.drawable.native_chip_on : R.drawable.native_chip);
                }
                loadHistoryList(days[0], body, summary);
            });
        }
        loadHistoryList(7, body, summary);
    }

    private void loadHistoryList(int days, LinearLayout body, TextView summaryView) {
        body.removeAllViews();
        summaryView.setText("加载中…");
        TextView loading = EtNative.text(this, "加载中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 20));
        body.addView(loading);
        final String from = EtNative.addDays(today, -(days - 1));
        final String to = today;
        new Thread(() -> {
            try {
                JSONObject root = new JSONObject(EtApi.get(getApplicationContext(), "/instances?from=" + from + "&to=" + to));
                final JSONArray items = root.optJSONArray("items");
                runOnUiThread(() -> {
                    if (destroyed) return;
                    renderHistoryList(body, summaryView, items == null ? new JSONArray() : items, days, from, to);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load history failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    summaryView.setText("加载失败");
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "历史记录加载失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 18), 0, EtNative.dp(this, 10));
                    body.addView(err);
                    TextView retry = pillButton("重试", false);
                    LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    retry.setLayoutParams(rlp);
                    retry.setOnClickListener(v -> loadHistoryList(days, body, summaryView));
                    body.addView(retry);
                });
            }
        }, "etoe-native-history").start();
    }

    private void renderHistoryList(LinearLayout body, TextView summaryView, JSONArray items, int days, String from, String to) {
        body.removeAllViews();
        java.util.TreeMap<String, List<JSONObject>> groups = new java.util.TreeMap<>(Collections.reverseOrder());
        int doneTotal = 0;
        int skippedTotal = 0;
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            String d = EtNative.str(it, "dueDate", "");
            if (d.compareTo(from) < 0 || d.compareTo(to) > 0) continue;
            List<JSONObject> list = groups.get(d);
            if (list == null) {
                list = new ArrayList<>();
                groups.put(d, list);
            }
            list.add(it);
            String st = it.optString("status", "pending");
            if ("done".equals(st)) doneTotal++;
            else if ("skipped".equals(st)) skippedTotal++;
        }
        summaryView.setText("最近 " + days + " 天 · 完成 " + doneTotal + " 件" + (skippedTotal > 0 ? " · 跳过 " + skippedTotal + " 件" : ""));
        if (groups.isEmpty()) {
            TextView empty = EtNative.text(this, "这段时间没有任务记录。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 22), EtNative.dp(this, 16), EtNative.dp(this, 22));
            body.addView(empty);
            return;
        }
        for (Map.Entry<String, List<JSONObject>> entry : groups.entrySet()) {
            String date = entry.getKey();
            List<JSONObject> list = entry.getValue();
            int done = 0, skipped = 0, pending = 0;
            for (JSONObject it : list) {
                String st = it.optString("status", "pending");
                if ("done".equals(st)) done++;
                else if ("skipped".equals(st)) skipped++;
                else pending++;
            }
            String title = EtNative.dateLabel(date, today);
            StringBuilder meta = new StringBuilder();
            meta.append(done).append(" 完成");
            if (skipped > 0) meta.append(" · ").append(skipped).append(" 跳过");
            if (pending > 0) meta.append(" · ").append(pending).append(" 未完成");
            LinearLayout head = new LinearLayout(this);
            head.setOrientation(LinearLayout.HORIZONTAL);
            head.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            hlp.setMargins(EtNative.dp(this, 4), EtNative.dp(this, 12), EtNative.dp(this, 4), EtNative.dp(this, 6));
            head.setLayoutParams(hlp);
            TextView titleView = EtNative.text(this, title, 13, EtNative.INK, true);
            titleView.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            head.addView(titleView);
            head.addView(EtNative.text(this, meta.toString(), 11.5f, EtNative.MUTED, false));
            body.addView(head);
            for (JSONObject it : list) {
                addHistoryRow(body, it);
            }
        }
    }

    private void addHistoryRow(LinearLayout body, JSONObject inst) {
        final long taskId = inst.optLong("taskId", 0);
        String status = inst.optString("status", "pending");
        boolean done = "done".equals(status);
        boolean skipped = "skipped".equals(status);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackgroundResource(R.drawable.native_card);
        row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 9), EtNative.dp(this, 12), EtNative.dp(this, 9));
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.setMargins(0, 0, 0, EtNative.dp(this, 6));
        row.setLayoutParams(rlp);
        row.setClickable(true);
        row.setOnClickListener(v -> {
            JSONObject task = findTask(taskId);
            if (task == null) toast("任务已删除或不存在");
            else showTaskDetail(task);
        });
        TextView mark = EtNative.text(this, done ? "✓" : skipped ? "–" : "○", 12, done ? Color.WHITE : EtNative.MUTED, true);
        mark.setGravity(Gravity.CENTER);
        mark.setBackgroundResource(done ? R.drawable.native_circle_on : skipped ? R.drawable.native_circle_skip : R.drawable.native_circle);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(EtNative.dp(this, 26), EtNative.dp(this, 26));
        mark.setLayoutParams(mlp);
        row.addView(mark);
        LinearLayout texts = new LinearLayout(this);
        texts.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tlp.setMargins(EtNative.dp(this, 10), 0, 0, 0);
        texts.setLayoutParams(tlp);
        String title = EtNative.str(inst, "title", "任务");
        JSONObject localTask = findTask(taskId);
        if (localTask != null) title = EtNative.str(localTask, "title", title);
        TextView titleView = EtNative.text(this, title, 13.5f, done || skipped ? EtNative.MUTED : EtNative.INK, false);
        if (done || skipped) titleView.setPaintFlags(titleView.getPaintFlags() | android.graphics.Paint.STRIKE_THRU_TEXT_FLAG);
        titleView.setMaxLines(1);
        titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        texts.addView(titleView);
        StringBuilder meta = new StringBuilder();
        String pn = EtNative.str(inst, "projectName", "");
        if (pn.isEmpty() && localTask != null) pn = projectNameById(localTask.optLong("projectId", 0));
        if (!pn.isEmpty()) meta.append(pn).append(" · ");
        meta.append(done ? "已完成" : skipped ? "已跳过" : "未完成");
        String dueAt = EtNative.str(inst, "dueAt", "");
        String time = EtNative.isoToLocalTime(dueAt, "HH:mm");
        if (time.isEmpty() && localTask != null) time = EtNative.str(localTask, "dueTime", "");
        if (!time.isEmpty()) meta.append(" · ").append(time);
        String doneAt = EtNative.str(inst, "doneAt", "");
        if (done && !doneAt.isEmpty()) {
            String t = EtNative.isoToLocalTime(doneAt, "HH:mm");
            if (!t.isEmpty()) meta.append(" · 完成于 ").append(t);
        }
        TextView metaView = EtNative.text(this, meta.toString(), 11.5f, EtNative.MUTED, false);
        metaView.setPadding(0, EtNative.dp(this, 3), 0, 0);
        texts.addView(metaView);
        row.addView(texts);
        row.addView(EtNative.text(this, "›", 18, EtNative.MUTED, false));
        body.addView(row);
    }

    // ---------------- 原生全局搜索 ----------------

    private void showGlobalSearch() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("搜索"));
        final EditText input = inputField("搜索任务、备注、标签、项目或历史记录…", "");
        input.setSingleLine(true);
        box.addView(input);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        body.setLayoutParams(blp);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final Runnable[] pending = { null };
        final int[] seq = { 0 };
        showSearchHint(body);
        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                if (pending[0] != null) handler.removeCallbacks(pending[0]);
                final String q = s == null ? "" : s.toString().trim();
                seq[0]++;
                if (q.isEmpty()) {
                    showSearchHint(body);
                    return;
                }
                pending[0] = () -> runGlobalSearch(q, body, seq);
                handler.postDelayed(pending[0], 260);
            }

            @Override
            public void afterTextChanged(Editable s) {}
        });
    }

    private void showSearchHint(LinearLayout body) {
        body.removeAllViews();
        TextView hint = EtNative.text(this, "输入关键词即可搜索任务标题、备注、标签、项目名称与历史记录。", 12.5f, EtNative.MUTED, false);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 24), EtNative.dp(this, 16), EtNative.dp(this, 24));
        body.addView(hint);
    }

    private void runGlobalSearch(String query, LinearLayout body, int[] seq) {
        final int my = ++seq[0];
        body.removeAllViews();
        TextView loading = EtNative.text(this, "搜索中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 20));
        body.addView(loading);
        new Thread(() -> {
            try {
                JSONObject root = new JSONObject(EtApi.get(getApplicationContext(), "/search?q=" + Uri.encode(query)));
                final JSONArray tasks = root.optJSONArray("tasks");
                final JSONArray instances = root.optJSONArray("instances");
                runOnUiThread(() -> {
                    if (destroyed || seq[0] != my) return;
                    renderSearchResults(body, query, tasks == null ? new JSONArray() : tasks, instances == null ? new JSONArray() : instances);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "global search failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed || seq[0] != my) return;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "搜索失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 18), 0, EtNative.dp(this, 18));
                    body.addView(err);
                });
            }
        }, "etoe-native-search").start();
    }

    private void renderSearchResults(LinearLayout body, String query, JSONArray tasks, JSONArray instances) {
        body.removeAllViews();
        if (tasks.length() == 0 && instances.length() == 0) {
            TextView empty = EtNative.text(this, "没有找到与「" + query + "」相关的内容。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 24), EtNative.dp(this, 16), EtNative.dp(this, 24));
            body.addView(empty);
            return;
        }
        if (tasks.length() > 0) {
            addSectionHeader(body, "任务", tasks.length(), EtNative.INK);
            for (int i = 0; i < tasks.length(); i++) {
                final JSONObject sr = tasks.optJSONObject(i);
                if (sr == null) continue;
                final long id = sr.optLong("id", 0);
                JSONObject local = findTask(id);
                final JSONObject task = local != null ? local : sr;
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackgroundResource(R.drawable.native_card);
                card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
                card.setLayoutParams(clp);
                card.setClickable(true);
                card.setOnClickListener(v -> showTaskDetail(task));
                card.addView(EtNative.text(this, EtNative.str(task, "title", "未命名任务"), 14, EtNative.INK, true));
                StringBuilder meta = new StringBuilder();
                String pn = projectNameById(task.optLong("projectId", 0));
                if (pn.isEmpty()) pn = EtNative.str(sr, "projectName", "");
                if (!pn.isEmpty()) meta.append(pn).append(" · ");
                String status = task.optString("status", "active");
                if ("archived".equals(status)) meta.append("回收站 · ");
                else if ("paused".equals(status)) meta.append("已暂停 · ");
                int pr = task.optInt("priority", 1);
                meta.append(pr == 2 ? "高优先级" : pr == 0 ? "低优先级" : "普通");
                String dueDate = EtNative.str(task, "dueDate", "");
                if (!dueDate.isEmpty()) meta.append(" · 截止 ").append(EtNative.dateShort(dueDate, today));
                JSONArray tags = task.optJSONArray("tags");
                if (tags != null) {
                    for (int k = 0; k < tags.length() && k < 3; k++) meta.append(" · #").append(tags.optString(k, ""));
                }
                TextView metaView = EtNative.text(this, meta.toString(), 11.5f, EtNative.MUTED, false);
                metaView.setPadding(0, EtNative.dp(this, 4), 0, 0);
                card.addView(metaView);
                body.addView(card);
            }
        }
        if (instances.length() > 0) {
            addSectionHeader(body, "历史记录", instances.length(), EtNative.MUTED);
            for (int i = 0; i < instances.length(); i++) {
                final JSONObject inst = instances.optJSONObject(i);
                if (inst == null) continue;
                final long taskId = inst.optLong("taskId", 0);
                String status = inst.optString("status", "pending");
                String statusLabel = "done".equals(status) ? "完成" : "skipped".equals(status) ? "跳过" : "未完成";
                String title = EtNative.str(inst, "title", "任务");
                final JSONObject localTask = findTask(taskId);
                if (localTask != null) title = EtNative.str(localTask, "title", title);
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackgroundResource(R.drawable.native_card);
                row.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 9), EtNative.dp(this, 12), EtNative.dp(this, 9));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.setMargins(0, 0, 0, EtNative.dp(this, 6));
                row.setLayoutParams(rlp);
                row.setClickable(true);
                row.setOnClickListener(v -> {
                    if (localTask == null) toast("任务已删除或不存在");
                    else showTaskDetail(localTask);
                });
                TextView date = EtNative.text(this, EtNative.dateShort(EtNative.str(inst, "dueDate", ""), today), 11.5f, EtNative.MUTED, false);
                date.setLayoutParams(new LinearLayout.LayoutParams(EtNative.dp(this, 58), ViewGroup.LayoutParams.WRAP_CONTENT));
                row.addView(date);
                LinearLayout texts = new LinearLayout(this);
                texts.setOrientation(LinearLayout.VERTICAL);
                texts.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                TextView titleView = EtNative.text(this, title, 13, EtNative.INK, false);
                titleView.setMaxLines(1);
                titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
                texts.addView(titleView);
                String pn = EtNative.str(inst, "projectName", "");
                TextView metaView = EtNative.text(this, statusLabel + (pn.isEmpty() ? "" : " · " + pn), 11, EtNative.MUTED, false);
                metaView.setPadding(0, EtNative.dp(this, 2), 0, 0);
                texts.addView(metaView);
                row.addView(texts);
                row.addView(EtNative.text(this, "›", 18, EtNative.MUTED, false));
                body.addView(row);
            }
        }
    }

    // ---------------- 更新、隐私、许可、反馈与注销 ----------------

    private void checkAppUpdate(boolean manual) {
        final Context ctx = getApplicationContext();
        long last = EtStore.prefs(ctx).getLong("app_update_check_at", 0L);
        if (!manual && System.currentTimeMillis() - last < EtAppUpdate.CHECK_INTERVAL_MS) return;
        if (manual) toast("正在检查更新…");
        new Thread(() -> {
            try {
                final JSONObject manifest = EtAppUpdate.fetchLatest(ctx);
                EtStore.prefs(ctx).edit()
                    .putLong("app_update_check_at", System.currentTimeMillis())
                    .putString("app_update_latest", manifest.toString())
                    .apply();
                final int latestCode = manifest.optInt("versionCode", 0);
                final String latestName = EtNative.str(manifest, "versionName", "");
                final int current = EtAppUpdate.versionCode(ctx);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    if (latestCode > current) {
                        int skipped = EtStore.prefs(ctx).getInt("app_update_skip_code", 0);
                        if (!manual && skipped == latestCode) return;
                        showUpdateDialog(manifest);
                    } else if (manual) {
                        toast("当前已是最新版本 v" + EtAppUpdate.versionName(this));
                    }
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "check app update failed", e);
                if (manual) {
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("检查更新失败：" + msg);
                    });
                }
            }
        }, "etoe-app-update-check").start();
    }

    private void showUpdateDialog(final JSONObject manifest) {
        final int latestCode = manifest.optInt("versionCode", 0);
        String latestName = EtNative.str(manifest, "versionName", "");
        String notes = EtNative.str(manifest, "notes", "");
        String current = EtAppUpdate.versionName(this);
        String message = (notes.isEmpty() ? "包含最新改进与修复。" : notes) + "\n\n当前版本：v" + current + "\n新版本：v" + latestName;
        new AlertDialog.Builder(this)
            .setTitle("发现新版本 v" + latestName)
            .setMessage(message)
            .setNegativeButton("稍后", null)
            .setNeutralButton("跳过此版本", (d, w) -> EtStore.prefs(getApplicationContext()).edit().putInt("app_update_skip_code", latestCode).apply())
            .setPositiveButton("应用内更新", (d, w) -> startInAppUpdate(manifest))
            .show();
    }

    private String bytesToHex(byte[] data) {
        StringBuilder sb = new StringBuilder(data.length * 2);
        for (byte b : data) sb.append(String.format(Locale.US, "%02x", b & 0xff));
        return sb.toString();
    }

    private void startInAppUpdate(final JSONObject manifest) {
        final int code = manifest.optInt("versionCode", 0);
        final String versionName = EtNative.str(manifest, "versionName", "");
        final String url = EtAppUpdate.resolveApkUrl(this, manifest);
        final String expectedSha = EtNative.str(manifest, "sha256", "").trim().toLowerCase(Locale.ROOT);
        if (url.isEmpty() || code <= 0) {
            toast("更新信息不完整，请稍后重试");
            return;
        }
        final LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(EtNative.dp(this, 22), EtNative.dp(this, 8), EtNative.dp(this, 22), 0);
        final android.widget.ProgressBar progressBar = new android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgress(0);
        progressBar.setProgressTintList(android.content.res.ColorStateList.valueOf(EtNative.ACCENT));
        progressBar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(EtNative.TRACK));
        content.addView(progressBar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, EtNative.dp(this, 8)));
        final TextView statusView = EtNative.text(this, "准备下载…（0%）", 12.5f, EtNative.MUTED, false);
        statusView.setPadding(0, EtNative.dp(this, 8), 0, 0);
        content.addView(statusView);
        updateDownloadCancel = false;
        final AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle("正在下载 v" + versionName)
            .setView(content)
            .setCancelable(false)
            .setNegativeButton("取消", (d, w) -> updateDownloadCancel = true)
            .create();
        dialog.show();
        new Thread(() -> {
            File part = null;
            File target = null;
            HttpURLConnection conn = null;
            InputStream in = null;
            FileOutputStream out = null;
            try {
                File dir = new File(getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("无法创建更新缓存目录");
                final int expectedCode = code;
                target = new File(dir, "etoe-update-" + expectedCode + ".apk");
                part = new File(dir, "etoe-update-" + expectedCode + ".apk.part");
                if (part.exists()) part.delete();
                if (target.exists()) target.delete();
                URL u = new URL(url);
                conn = (HttpURLConnection) u.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("Accept", "application/octet-stream");
                int resp = conn.getResponseCode();
                if (resp >= 400) throw new IllegalStateException("HTTP " + resp);
                long total = conn.getContentLengthLong();
                in = conn.getInputStream();
                out = new FileOutputStream(part);
                MessageDigest digest = expectedSha.isEmpty() ? null : MessageDigest.getInstance("SHA-256");
                byte[] buf = new byte[16384];
                int n;
                long done = 0;
                long lastUi = 0;
                while ((n = in.read(buf)) > 0) {
                    if (updateDownloadCancel) break;
                    out.write(buf, 0, n);
                    if (digest != null) digest.update(buf, 0, n);
                    done += n;
                    long now = System.currentTimeMillis();
                    if (now - lastUi > 150) {
                        lastUi = now;
                        final long fDone = done;
                        final long fTotal = total;
                        final int pct = fTotal > 0 ? (int) Math.min(99L, fDone * 100L / fTotal) : -1;
                        runOnUiThread(() -> {
                            if (destroyed) return;
                            if (pct >= 0) progressBar.setProgress(pct);
                            if (fTotal > 0) {
                                statusView.setText(String.format(Locale.US, "已下载 %d%% · %.2f / %.2f MB", pct, fDone / 1048576.0, fTotal / 1048576.0));
                            } else {
                                statusView.setText(String.format(Locale.US, "已下载 %.2f MB", fDone / 1048576.0));
                            }
                        });
                    }
                }
                out.flush();
                out.close();
                out = null;
                in.close();
                in = null;
                conn.disconnect();
                conn = null;
                if (updateDownloadCancel) {
                    if (part.exists()) part.delete();
                    return;
                }
                if (done == 0) throw new IllegalStateException("下载内容为空");
                if (total > 0 && done != total) throw new IllegalStateException("下载不完整，请重试");
                if (digest != null) {
                    String actualSha = bytesToHex(digest.digest());
                    if (!actualSha.equalsIgnoreCase(expectedSha)) {
                        throw new IllegalStateException("安装包校验失败（SHA-256 不匹配）");
                    }
                }
                if (target.exists()) target.delete();
                if (!part.renameTo(target)) throw new IllegalStateException("保存安装包失败");
                android.content.pm.PackageInfo archive = getPackageManager().getPackageArchiveInfo(target.getAbsolutePath(), 0);
                if (archive == null) throw new IllegalStateException("下载的文件不是有效安装包");
                if (!getPackageName().equals(archive.packageName)) throw new IllegalStateException("安装包包名不匹配");
                if (Build.VERSION.SDK_INT >= 28 && archive.getLongVersionCode() < expectedCode) {
                    throw new IllegalStateException("安装包版本低于更新说明");
                }
                final File ready = target;
                runOnUiThread(() -> {
                    if (destroyed) return;
                    dialog.dismiss();
                    toast("下载完成，正在打开安装程序");
                    installDownloadedApk(ready);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "in-app update download failed", e);
                if (part != null && part.exists()) part.delete();
                final boolean cancelled = updateDownloadCancel;
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    dialog.dismiss();
                    if (cancelled) {
                        toast("已取消下载");
                        return;
                    }
                    new AlertDialog.Builder(this)
                        .setTitle("下载更新失败")
                        .setMessage(msg + "\n\n可以改用系统浏览器下载安装包。")
                        .setNegativeButton("关闭", null)
                        .setPositiveButton("浏览器下载", (d, w) -> {
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                            } catch (Exception ex) {
                                toast("无法打开浏览器，请手动访问 " + url);
                            }
                        })
                        .show();
                });
            } finally {
                try { if (out != null) out.close(); } catch (Exception ignored) {}
                try { if (in != null) in.close(); } catch (Exception ignored) {}
                try { if (conn != null) conn.disconnect(); } catch (Exception ignored) {}
            }
        }, "etoe-app-update-download").start();
    }

    private void installDownloadedApk(File apk) {
        if (apk == null || !apk.exists()) {
            toast("安装包已不存在，请重新检查更新");
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            pendingInstallPath = apk.getAbsolutePath();
            new AlertDialog.Builder(this)
                .setTitle("允许安装更新")
                .setMessage("系统需要允许 eToe 安装应用更新。跳转后打开「允许来自此来源的应用」，返回后会自动继续；系统仍会要求确认覆盖安装。")
                .setNegativeButton("取消", (d, w) -> pendingInstallPath = "")
                .setPositiveButton("去允许", (d, w) -> {
                    try {
                        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) {
                        toast("请在系统设置中允许 eToe 安装未知应用");
                    }
                })
                .show();
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            toast("无法打开安装程序：" + EtNative.messageOf(e));
        }
    }

    private void showDeleteAccountSheet() {
        JSONObject user = boot.optJSONObject("user");
        final String username = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("注销账号"));
        TextView warning = EtNative.text(this, "注销后账号、任务、项目、目标、日程、时间块、每日规划、专注记录、模板与设置都会从服务器永久删除，无法恢复。建议先在「数据与备份」导出 JSON 备份。", 12.5f, EtNative.DANGER, true);
        warning.setLineSpacing(EtNative.dp(this, 2), 1f);
        warning.setBackgroundResource(R.drawable.native_card);
        warning.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 10), EtNative.dp(this, 12), EtNative.dp(this, 10));
        LinearLayout.LayoutParams wlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wlp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        warning.setLayoutParams(wlp);
        box.addView(warning);

        box.addView(fieldLabel("输入用户名「" + username + "」确认"));
        final EditText confirmInput = inputField(username, "");
        confirmInput.setSingleLine(true);
        box.addView(confirmInput);
        box.addView(fieldLabel("当前密码"));
        final EditText passwordInput = inputField("登录密码", "");
        passwordInput.setSingleLine(true);
        passwordInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(passwordInput);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView submit = pillButton("永久注销账号", false);
        submit.setTextColor(EtNative.DANGER);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        submit.setLayoutParams(slp);
        actions.addView(submit);
        box.addView(actions);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.82f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        submit.setOnClickListener(v -> {
            if (busy[0]) return;
            String confirm = confirmInput.getText().toString().trim();
            String password = passwordInput.getText().toString();
            if (!confirm.equals(username)) {
                error.setText("输入的用户名不匹配");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (password.isEmpty()) {
                error.setText("请输入当前密码");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            submit.setText("注销中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("password", password);
                    payload.put("confirm", confirm);
                    EtApi.post(getApplicationContext(), "/auth/account/delete", payload.toString());
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        if (holder[0] != null) holder[0].dismiss();
                        toast("账号已注销，本地数据已清除");
                        logout();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete account failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        submit.setText("永久注销账号");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-delete-account").start();
        });
    }

    private void showDocumentSheet(String title, String content) {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(title));
        TextView body = EtNative.text(this, content, 12.5f, EtNative.INK, false);
        body.setLineSpacing(EtNative.dp(this, 3), 1f);
        body.setTextIsSelectable(true);
        body.setBackgroundResource(R.drawable.native_card);
        body.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 12), EtNative.dp(this, 13), EtNative.dp(this, 12));
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        blp.setMargins(0, 0, 0, EtNative.dp(this, 10));
        body.setLayoutParams(blp);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.92f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void showPrivacyPolicy() {
        String text =
            "eToe 是自托管个人执行与时间管理应用。我们尽量少收集数据，你的数据保存在你自己（或部署管理员）管理的服务器上。\n\n" +
            "一、保存哪些数据\n" +
            "· 账号：用户名、密码哈希、两步验证密钥与恢复码哈希、时区、角色。密码本身不会以明文保存。\n" +
            "· 内容：任务、子任务、检查清单、项目、标签、目标、日程时间块、收集箱速记、模板、每日规划与收尾、专注记录、提醒与界面设置。\n" +
            "· 设备：设备名称、平台、应用版本、最近活动时间、设备令牌哈希。\n" +
            "· 外部日历：你主动添加的 ICS 订阅地址与抓取到的事件。地址可能含私密令牌，请只添加可信来源。\n\n" +
            "二、本机保存的数据\n" +
            "设备令牌、登录用户名、同步缓存、月历缓存、离线操作队列、提醒/静音/免打扰设置与更新检查记录保存在本机应用私有存储。退出登录或注销账号会清除本机令牌与缓存。\n\n" +
            "三、权限用途\n" +
            "· 通知：发送任务到点提醒、早间汇总、晚间复盘与实时同步状态通知。\n" +
            "· 精确闹钟 / 开机启动：保证提醒准点并在重启后恢复排程。\n" +
            "· 电池优化白名单：保持后台同步与提醒不被系统冻结。\n" +
            "eToe 不读取通讯录、短信、相册、位置或麦克风。\n\n" +
            "四、网络与第三方\n" +
            "App 只与你登录的 eToe 服务器通信；外部日历抓取在服务器端完成。App 不包含广告或第三方统计/追踪 SDK，不出售或共享你的数据。打开「网页版」或下载更新时会跳到系统浏览器。\n\n" +
            "五、数据导出与删除\n" +
            "设置 → 数据与备份可导出 JSON / ICS、导入恢复或清空任务。设置 → 账号与安全 → 注销账号会永久删除账号及其全部服务器数据，删除后无法恢复。部署管理员也应在服务器侧保护数据库与备份文件。\n\n" +
            "六、安全建议\n" +
            "请使用 HTTPS 访问服务器，定期更新服务端并保留异地备份；建议开启两步验证并妥善保存恢复码。本政策随应用版本更新，如有疑问请通过「问题反馈」联系部署管理员。";
        showDocumentSheet("隐私政策", text);
    }

    private void showOpenSourceLicenses() {
        String text =
            "eToe 使用了以下开源软件与组件，感谢开源社区：\n\n" +
            "· AndroidX AppCompat / Core / Activity / Fragment / CoordinatorLayout / Core Splashscreen\n" +
            "  许可：Apache License 2.0\n\n" +
            "· AndroidX WorkManager\n" +
            "  许可：Apache License 2.0\n\n" +
            "· Kotlin Standard Library（AndroidX 传递依赖）\n" +
            "  许可：Apache License 2.0\n\n" +
            "· Web 管理端（仅网页版使用，Android App 不内置 WebView）：Node.js、Fastify、React、Vite 等，分别遵循其 MIT / Apache-2.0 等许可。\n\n" +
            "· 系统组件：Android SDK / Google Play services 等由设备系统提供，遵循各自许可。\n\n" +
            "开源许可全文可在各项目官方仓库或其许可证文件中查看。\n\n" +
            "eToe 自身代码以 GNU General Public License v3.0（GPL-3.0-only）开源发布：你可以按 GPLv3 条款使用、修改与分发，但需保留版权与许可声明，并在分发时向接收者提供对应源代码。完整许可文本见项目仓库根目录 LICENSE。";
        showDocumentSheet("开源许可", text);
    }

    private void showFeedback() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("问题反馈"));
        TextView desc = EtNative.text(this, "eToe 为自托管应用，没有中心反馈服务器。请描述问题或建议，再复制或分享给部署管理员；反馈信息不包含密码或设备令牌。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        box.addView(desc);
        final EditText feedbackInput = multiLineField("请描述遇到的问题、复现步骤或改进建议…", "", 4);
        box.addView(feedbackInput);

        StringBuilder diag = new StringBuilder();
        diag.append("App 版本：").append(EtAppUpdate.versionName(this)).append(" (").append(EtAppUpdate.versionCode(this)).append(")\n");
        diag.append("设备：").append(Build.MANUFACTURER).append(" ").append(Build.MODEL).append(" · Android ").append(Build.VERSION.RELEASE).append(" (SDK ").append(Build.VERSION.SDK_INT).append(")\n");
        diag.append("服务器：").append(EtStore.server(this)).append("\n");
        JSONObject user = boot.optJSONObject("user");
        String username = user == null ? EtStore.username(this) : EtNative.str(user, "username", EtStore.username(this));
        diag.append("账号：").append(username).append("\n");
        long lastSync = EtStore.lastSync(this);
        diag.append("上次同步：").append(lastSync > 0 ? new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(new Date(lastSync)) : "从未").append("\n");
        String lastError = EtStore.lastError(this);
        if (!lastError.isEmpty()) diag.append("最近同步错误：").append(lastError.length() > 200 ? lastError.substring(0, 200) : lastError).append("\n");
        int pending = EtNativeOutbox.count(this) + EtPendingActions.count(this);
        diag.append("待同步操作：").append(pending).append("\n");
        diag.append("通知权限：").append(Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED ? "未授权" : "已授权").append("\n");
        diag.append("本机提醒：").append(EtStore.remindEnabled(this) ? "开启" : "关闭");
        TextView diagView = EtNative.text(this, diag.toString(), 11, EtNative.MUTED, false);
        diagView.setLineSpacing(EtNative.dp(this, 2), 1f);
        diagView.setTextIsSelectable(true);
        diagView.setBackgroundResource(R.drawable.native_card);
        diagView.setPadding(EtNative.dp(this, 12), EtNative.dp(this, 10), EtNative.dp(this, 12), EtNative.dp(this, 10));
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dlp.setMargins(0, EtNative.dp(this, 10), 0, EtNative.dp(this, 10));
        diagView.setLayoutParams(dlp);
        box.addView(diagView);

        final String diagnostics = diag.toString();
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        actions.setLayoutParams(alp);
        TextView copy = pillButton("复制反馈信息", false);
        actions.addView(copy);
        TextView share = pillButton("分享给管理员", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        share.setLayoutParams(slp);
        actions.addView(share);
        box.addView(actions);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 8), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.88f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final java.util.function.Supplier<String> compose = () -> {
            String descText = feedbackInput.getText().toString().trim();
            if (descText.isEmpty()) return null;
            return descText + "\n\n--- 诊断信息 ---\n" + diagnostics;
        };
        copy.setOnClickListener(v -> {
            String full = compose.get();
            if (full == null) {
                toast("请先写下问题描述或建议");
                return;
            }
            copyToClipboard("eToe 问题反馈", full, "已复制反馈信息");
        });
        share.setOnClickListener(v -> {
            String full = compose.get();
            if (full == null) {
                toast("请先写下问题描述或建议");
                return;
            }
            try {
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, "eToe 问题反馈（v" + EtAppUpdate.versionName(this) + "）");
                send.putExtra(Intent.EXTRA_TEXT, full);
                startActivity(Intent.createChooser(send, "分享反馈信息"));
            } catch (Exception e) {
                toast("无法打开分享，请先复制反馈信息");
            }
        });
    }

    // ---------------- 标签重命名 / 删除 ----------------

    private void rewriteBootTag(String from, String to) {
        try {
            JSONArray tasks = EtNative.arr(boot, "tasks");
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject t = tasks.optJSONObject(i);
                if (t == null || "archived".equals(t.optString("status", "active"))) continue;
                JSONArray tags = t.optJSONArray("tags");
                if (tags == null) continue;
                JSONArray next = new JSONArray();
                for (int k = 0; k < tags.length(); k++) {
                    String tag = tags.optString(k, "");
                    if (from.equals(tag)) {
                        if (to != null && !to.isEmpty()) tag = to;
                        else continue;
                    }
                    boolean exists = false;
                    for (int j = 0; j < next.length(); j++) if (tag.equals(next.optString(j, ""))) exists = true;
                    if (!tag.isEmpty() && !exists) next.put(tag);
                }
                t.put("tags", next);
            }
            saveLocalCache();
        } catch (Exception ignored) {}
    }

    private void showRenameTagDialog(String tag, Runnable onChanged) {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("重命名标签"));
        box.addView(fieldLabel("原标签"));
        TextView oldView = EtNative.text(this, "#" + tag, 14, EtNative.INK, true);
        oldView.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
        box.addView(oldView);
        box.addView(fieldLabel("新标签（最多 12 个字）"));
        final EditText nameInput = inputField("例如：工作", tag);
        nameInput.setSingleLine(true);
        box.addView(nameInput);
        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton("重命名", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.62f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String nextName = nameInput.getText().toString().trim();
            while (nextName.startsWith("#")) nextName = nextName.substring(1).trim();
            if (nextName.isEmpty()) {
                error.setText("标签不能为空");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (nextName.length() > 12) {
                error.setText("每个标签最多 12 个字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (nextName.equals(tag)) {
                if (holder[0] != null) holder[0].dismiss();
                return;
            }
            busy[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            final String target = nextName;
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("from", tag);
                    payload.put("to", target);
                    JSONObject res = new JSONObject(EtApi.postForString(getApplicationContext(), "/tags/rename", payload.toString()));
                    final int updated = res.optInt("updated", 0);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        rewriteBootTag(tag, target);
                        if (holder[0] != null) holder[0].dismiss();
                        toast("已重命名为 #" + target + "，更新 " + updated + " 个任务");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "rename tag failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText("重命名");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-tag-rename").start();
        });
    }

    private void confirmDeleteTag(String tag, int count, Runnable onChanged) {
        new AlertDialog.Builder(this)
            .setTitle("删除标签")
            .setMessage("删除标签 #" + tag + "？会从 " + count + " 个任务中移除该标签，任务本身不受影响。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dlg, w) -> new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("name", tag);
                    JSONObject res = new JSONObject(EtApi.postForString(getApplicationContext(), "/tags/delete", payload.toString()));
                    final int updated = res.optInt("updated", 0);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        rewriteBootTag(tag, null);
                        toast("已删除标签 #" + tag + "，更新 " + updated + " 个任务");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete tag failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("删除失败：" + msg);
                    });
                }
            }, "etoe-native-tag-delete").start())
            .show();
    }

    // ---------------- 原生保存视图 ----------------

    private String savedViewSortLabel(JSONObject filters) {
        String sort = EtNative.str(filters, "sort", "planned");
        String base = "due".equals(sort) ? "按截止日期" : "priority".equals(sort) ? "按优先级" : "created".equals(sort) ? "按创建时间" : "按计划日期";
        return base + (filters.optBoolean("desc", false) ? " ↓" : " ↑");
    }

    private String savedViewSummary(JSONObject filters) {
        List<String> parts = new ArrayList<>();
        String q = EtNative.str(filters, "q", "").trim();
        if (!q.isEmpty()) parts.add("关键词「" + q + "」");
        Object pid = filters.opt("projectId");
        String pidStr = pid == null || pid == JSONObject.NULL ? "" : String.valueOf(pid);
        if ("none".equals(pidStr)) parts.add("收件箱");
        else if (pid instanceof Number) parts.add("项目：" + (projectNameById(((Number) pid).longValue()).isEmpty() ? "已删除项目" : projectNameById(((Number) pid).longValue())));
        String tag = EtNative.str(filters, "tag", "").trim();
        if (!tag.isEmpty()) parts.add("#" + tag.replaceFirst("^#", ""));
        int minPriority = filters.isNull("minPriority") ? -1 : filters.optInt("minPriority", -1);
        if (minPriority == 2) parts.add("高优先级");
        else if (minPriority == 1) parts.add("普通及以上");
        else if (minPriority == 0) parts.add("低优先级及以上");
        String status = EtNative.str(filters, "status", "active");
        if ("paused".equals(status)) parts.add("已暂停");
        else if ("all".equals(status)) parts.add("全部状态");
        String due = EtNative.str(filters, "due", "any");
        if ("overdue".equals(due)) parts.add("已过截止日期");
        else if ("today".equals(due)) parts.add("今天截止");
        else if ("week".equals(due)) parts.add("7 天内截止");
        else if ("none".equals(due)) parts.add("未设截止日期");
        else if ("has".equals(due)) parts.add("有截止日期");
        if (parts.isEmpty()) parts.add("全部进行中任务");
        parts.add(savedViewSortLabel(filters));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.size(); i++) {
            if (i > 0) sb.append(" · ");
            sb.append(parts.get(i));
        }
        return sb.toString();
    }

    private String savedViewPlannedKey(JSONObject t) {
        String start = EtNative.str(t, "startDate", "");
        String time = EtNative.str(t, "dueTime", "");
        return start + " " + (time.isEmpty() ? "99:99" : time);
    }

    private List<JSONObject> filterTasksForSavedView(JSONObject filters, JSONArray tasks) {
        List<JSONObject> out = new ArrayList<>();
        if (filters == null) filters = new JSONObject();
        String q = EtNative.str(filters, "q", "").trim().toLowerCase(Locale.ROOT);
        String tagNeedle = EtNative.str(filters, "tag", "").trim().replaceFirst("^#", "").toLowerCase(Locale.ROOT);
        Object pidObj = filters.opt("projectId");
        String pidStr = pidObj == null || pidObj == JSONObject.NULL ? "" : String.valueOf(pidObj);
        boolean projectNone = "none".equals(pidStr);
        long pidNum = pidObj instanceof Number ? ((Number) pidObj).longValue() : -1L;
        int minPriority = filters.isNull("minPriority") ? -1 : filters.optInt("minPriority", -1);
        String statusFilter = EtNative.str(filters, "status", "active");
        String dueFilter = EtNative.str(filters, "due", "any");
        String weekEnd = EtNative.addDays(today, 7);
        if (tasks == null) tasks = new JSONArray();
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null) continue;
            String status = t.optString("status", "active");
            if ("archived".equals(status)) continue;
            if ("active".equals(statusFilter) && !"active".equals(status)) continue;
            if ("paused".equals(statusFilter) && !"paused".equals(status)) continue;
            long projectId = t.isNull("projectId") ? 0L : t.optLong("projectId", 0L);
            if (projectNone && projectId != 0L) continue;
            if (pidNum > 0 && projectId != pidNum) continue;
            if (minPriority >= 0 && t.optInt("priority", 1) < minPriority) continue;
            JSONArray tags = t.optJSONArray("tags");
            if (!tagNeedle.isEmpty()) {
                boolean hasTag = false;
                if (tags != null) {
                    for (int k = 0; k < tags.length(); k++) {
                        if (tags.optString(k, "").toLowerCase(Locale.ROOT).equals(tagNeedle)) {
                            hasTag = true;
                            break;
                        }
                    }
                }
                if (!hasTag) continue;
            }
            String dueDate = EtNative.str(t, "dueDate", "");
            if ("overdue".equals(dueFilter)) {
                if (dueDate.isEmpty() || dueDate.compareTo(today) >= 0) continue;
            } else if ("today".equals(dueFilter)) {
                if (!dueDate.equals(today)) continue;
            } else if ("week".equals(dueFilter)) {
                if (dueDate.isEmpty() || dueDate.compareTo(today) < 0 || dueDate.compareTo(weekEnd) > 0) continue;
            } else if ("none".equals(dueFilter)) {
                if (!dueDate.isEmpty()) continue;
            } else if ("has".equals(dueFilter)) {
                if (dueDate.isEmpty()) continue;
            }
            if (!q.isEmpty()) {
                String title = EtNative.str(t, "title", "").toLowerCase(Locale.ROOT);
                String notes = EtNative.str(t, "notes", "").toLowerCase(Locale.ROOT);
                String pn = projectNameById(projectId).toLowerCase(Locale.ROOT);
                boolean hit = title.contains(q) || notes.contains(q) || pn.contains(q);
                if (!hit && tags != null) {
                    for (int k = 0; k < tags.length(); k++) {
                        if (tags.optString(k, "").toLowerCase(Locale.ROOT).contains(q)) {
                            hit = true;
                            break;
                        }
                    }
                }
                if (!hit) continue;
            }
            out.add(t);
        }
        final String sort = EtNative.str(filters, "sort", "planned");
        final boolean desc = filters.optBoolean("desc", false);
        Collections.sort(out, (a, b) -> {
            int cmp = 0;
            if ("due".equals(sort)) {
                String da = EtNative.str(a, "dueDate", "");
                String db = EtNative.str(b, "dueDate", "");
                if (da.isEmpty() && db.isEmpty()) cmp = 0;
                else if (da.isEmpty()) return 1;
                else if (db.isEmpty()) return -1;
                else cmp = da.compareTo(db);
                if (cmp == 0) cmp = savedViewPlannedKey(a).compareTo(savedViewPlannedKey(b));
            } else if ("priority".equals(sort)) {
                cmp = b.optInt("priority", 1) - a.optInt("priority", 1);
                if (cmp == 0) cmp = savedViewPlannedKey(a).compareTo(savedViewPlannedKey(b));
            } else if ("created".equals(sort)) {
                cmp = EtNative.str(a, "createdAt", "").compareTo(EtNative.str(b, "createdAt", ""));
            } else {
                cmp = savedViewPlannedKey(a).compareTo(savedViewPlannedKey(b));
            }
            if (cmp == 0) cmp = Long.compare(a.optLong("id", 0), b.optLong("id", 0));
            return desc ? -cmp : cmp;
        });
        return out;
    }

    private String savedViewTitle(JSONObject view) {
        String icon = EtNative.str(view, "icon", "");
        String name = EtNative.str(view, "name", "视图");
        return icon.isEmpty() ? name : icon + " " + name;
    }

    private void putSavedViewInBoot(JSONObject view) {
        try {
            long id = view.optLong("id", 0);
            JSONArray arr = EtNative.arr(boot, "savedViews");
            JSONArray next = new JSONArray();
            boolean replaced = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject v = arr.optJSONObject(i);
                if (v != null && v.optLong("id", 0) == id) {
                    next.put(view);
                    replaced = true;
                } else if (v != null) next.put(v);
            }
            if (!replaced) next.put(view);
            boot.put("savedViews", next);
            saveLocalCache();
        } catch (Exception ignored) {}
    }

    private void removeSavedViewFromBoot(long id) {
        try {
            JSONArray arr = EtNative.arr(boot, "savedViews");
            JSONArray next = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject v = arr.optJSONObject(i);
                if (v != null && v.optLong("id", 0) != id) next.put(v);
            }
            boot.put("savedViews", next);
            saveLocalCache();
        } catch (Exception ignored) {}
    }

    private void showSavedViews() {
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("保存的视图"));
        TextView desc = EtNative.text(this, "把常用筛选条件保存为视图，一键查看匹配任务；视图随账号同步，也包含在导出备份中。", 12, EtNative.MUTED, false);
        desc.setLineSpacing(EtNative.dp(this, 2), 1f);
        desc.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(desc);
        final Dialog[] holder = new Dialog[1];
        final LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        TextView addBtn = pillButton("＋ 新建视图", true);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, 0, 0, EtNative.dp(this, 8));
        addBtn.setLayoutParams(alp);
        addBtn.setOnClickListener(v -> showSavedViewEditor(null, () -> loadSavedViewsList(body)));
        box.addView(addBtn);
        box.addView(body);
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        loadSavedViewsList(body);
    }

    private void loadSavedViewsList(LinearLayout body) {
        body.removeAllViews();
        TextView loading = EtNative.text(this, "加载中…", 13, EtNative.MUTED, false);
        loading.setGravity(Gravity.CENTER);
        loading.setPadding(0, EtNative.dp(this, 20), 0, EtNative.dp(this, 20));
        body.addView(loading);
        new Thread(() -> {
            try {
                JSONObject root = new JSONObject(EtApi.get(getApplicationContext(), "/saved-views"));
                final JSONArray items = root.optJSONArray("items");
                final JSONArray list = items == null ? new JSONArray() : items;
                runOnUiThread(() -> {
                    if (destroyed) return;
                    try {
                        boot.put("savedViews", list);
                        saveLocalCache();
                    } catch (Exception ignored) {}
                    renderSavedViewsList(body, list);
                });
            } catch (Exception e) {
                Log.w("EtNativeSync", "load saved views failed", e);
                final String msg = EtNative.messageOf(e);
                runOnUiThread(() -> {
                    if (destroyed) return;
                    body.removeAllViews();
                    TextView err = EtNative.text(this, "加载失败：" + msg, 13, EtNative.DANGER, false);
                    err.setGravity(Gravity.CENTER);
                    err.setPadding(0, EtNative.dp(this, 18), 0, EtNative.dp(this, 10));
                    body.addView(err);
                    TextView retry = pillButton("重试", false);
                    retry.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                    retry.setOnClickListener(v -> loadSavedViewsList(body));
                    body.addView(retry);
                });
            }
        }, "etoe-native-views").start();
    }

    private void renderSavedViewsList(LinearLayout body, JSONArray views) {
        body.removeAllViews();
        if (views.length() == 0) {
            TextView empty = EtNative.text(this, "还没有保存的视图。点「＋ 新建视图」组合常用筛选条件。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 22), EtNative.dp(this, 16), EtNative.dp(this, 22));
            body.addView(empty);
            return;
        }
        for (int i = 0; i < views.length(); i++) {
            final JSONObject view = views.optJSONObject(i);
            if (view == null) continue;
            JSONObject filters = view.optJSONObject("filters");
            if (filters == null) filters = new JSONObject();
            List<JSONObject> matched = filterTasksForSavedView(filters, EtNative.arr(boot, "tasks"));
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setBackgroundResource(R.drawable.native_card);
            card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
            card.setLayoutParams(clp);
            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            TextView name = EtNative.text(this, savedViewTitle(view), 14, EtNative.INK, true);
            name.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            top.addView(name);
            top.addView(EtNative.text(this, matched.size() + " 个任务", 11.5f, EtNative.MUTED, false));
            card.addView(top);
            TextView summary = EtNative.text(this, savedViewSummary(filters), 11.5f, EtNative.MUTED, false);
            summary.setPadding(0, EtNative.dp(this, 4), 0, 0);
            summary.setMaxLines(2);
            summary.setEllipsize(android.text.TextUtils.TruncateAt.END);
            card.addView(summary);
            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            alp.setMargins(0, EtNative.dp(this, 8), 0, 0);
            actions.setLayoutParams(alp);
            TextView open = miniAction("查看任务");
            open.setTextColor(EtNative.ACCENT);
            open.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            open.setBackgroundResource(R.drawable.native_chip_on);
            LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f);
            open.setLayoutParams(olp);
            open.setOnClickListener(v -> showSavedViewTasks(view));
            actions.addView(open);
            TextView edit = miniAction("编辑");
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            elp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
            edit.setLayoutParams(elp);
            edit.setOnClickListener(v -> showSavedViewEditor(view, () -> loadSavedViewsList(body)));
            actions.addView(edit);
            TextView del = miniAction("删除");
            del.setTextColor(EtNative.DANGER);
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 0.8f);
            dlp.setMargins(EtNative.dp(this, 5), 0, 0, 0);
            del.setLayoutParams(dlp);
            del.setOnClickListener(v -> confirmDeleteSavedView(view, () -> loadSavedViewsList(body)));
            actions.addView(del);
            card.addView(actions);
            body.addView(card);
        }
    }

    private void showSavedViewTasks(JSONObject view) {
        JSONObject filters = view.optJSONObject("filters");
        if (filters == null) filters = new JSONObject();
        List<JSONObject> matched = filterTasksForSavedView(filters, EtNative.arr(boot, "tasks"));
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(savedViewTitle(view)));
        TextView summary = EtNative.text(this, savedViewSummary(filters) + " · " + matched.size() + " 个任务", 11.5f, EtNative.MUTED, false);
        summary.setPadding(0, 0, 0, EtNative.dp(this, 8));
        box.addView(summary);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        box.addView(body);
        if (matched.isEmpty()) {
            TextView empty = EtNative.text(this, "没有匹配当前筛选条件的任务。", 13, EtNative.MUTED, false);
            empty.setGravity(Gravity.CENTER);
            empty.setBackgroundResource(R.drawable.native_card);
            empty.setPadding(EtNative.dp(this, 16), EtNative.dp(this, 22), EtNative.dp(this, 16), EtNative.dp(this, 22));
            body.addView(empty);
        } else {
            for (JSONObject t : matched) addViewTaskCard(body, t);
        }
        TextView close = pillButton("关闭", false);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, EtNative.dp(this, 10), 0, 0);
        close.setLayoutParams(clp);
        box.addView(close);
        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.9f);
        close.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
    }

    private void addViewTaskCard(LinearLayout body, final JSONObject task) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.native_card);
        card.setPadding(EtNative.dp(this, 13), EtNative.dp(this, 10), EtNative.dp(this, 13), EtNative.dp(this, 10));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.setMargins(0, 0, 0, EtNative.dp(this, 7));
        card.setLayoutParams(clp);
        card.setClickable(true);
        card.setOnClickListener(v -> showTaskDetail(task));
        card.addView(EtNative.text(this, EtNative.str(task, "title", "未命名任务"), 14, EtNative.INK, true));
        StringBuilder meta = new StringBuilder();
        String pn = projectNameById(task.optLong("projectId", 0));
        if (!pn.isEmpty()) meta.append(pn).append(" · ");
        int pr = task.optInt("priority", 1);
        meta.append(pr == 2 ? "高优先级" : pr == 0 ? "低优先级" : "普通");
        String dueDate = EtNative.str(task, "dueDate", "");
        if (!dueDate.isEmpty()) meta.append(" · 截止 ").append(EtNative.dateShort(dueDate, today));
        if ("paused".equals(task.optString("status", "active"))) meta.append(" · 已暂停");
        JSONArray tags = task.optJSONArray("tags");
        if (tags != null) {
            for (int k = 0; k < tags.length() && k < 3; k++) meta.append(" · #").append(tags.optString(k, ""));
        }
        TextView metaView = EtNative.text(this, meta.toString(), 11.5f, EtNative.MUTED, false);
        metaView.setPadding(0, EtNative.dp(this, 4), 0, 0);
        card.addView(metaView);
        body.addView(card);
    }

    private void confirmDeleteSavedView(JSONObject view, Runnable onChanged) {
        final long id = view.optLong("id", 0);
        String name = savedViewTitle(view);
        new AlertDialog.Builder(this)
            .setTitle("删除视图")
            .setMessage("删除视图「" + name + "」？不会删除任何任务。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dlg, w) -> new Thread(() -> {
                try {
                    EtApi.delete(getApplicationContext(), "/saved-views/" + id);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        removeSavedViewFromBoot(id);
                        toast("已删除视图");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "delete saved view failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (!destroyed) toast("删除失败：" + msg);
                    });
                }
            }, "etoe-native-view-delete").start())
            .show();
    }

    private void showSavedViewEditor(JSONObject view, Runnable onChanged) {
        final boolean isNew = view == null;
        final long viewId = isNew ? 0 : view.optLong("id", 0);
        JSONObject f = isNew ? null : view.optJSONObject("filters");
        if (f == null) f = new JSONObject();
        final JSONObject filters = f;
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader(isNew ? "新建视图" : "编辑视图"));

        box.addView(fieldLabel("视图名称（最多 30 字）"));
        final EditText nameInput = inputField("例如：高优先级工作", isNew ? "" : EtNative.str(view, "name", ""));
        nameInput.setSingleLine(true);
        box.addView(nameInput);

        box.addView(fieldLabel("图标"));
        final String[] icons = { "", "📌", "⭐", "🔥", "🎯", "📚", "💼", "🧘" };
        final String[] selectedIcon = { EtNative.str(view, "icon", "") };
        LinearLayout iconRow = new LinearLayout(this);
        iconRow.setOrientation(LinearLayout.HORIZONTAL);
        final Runnable[] renderIcons = new Runnable[1];
        renderIcons[0] = () -> {
            iconRow.removeAllViews();
            for (int i = 0; i < icons.length; i++) {
                final String ic = icons[i];
                TextView chip = chipButton(ic.isEmpty() ? "无" : ic, ic.equals(selectedIcon[0]));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (i > 0) lp.setMargins(EtNative.dp(this, 4), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    selectedIcon[0] = ic;
                    renderIcons[0].run();
                });
                iconRow.addView(chip);
            }
        };
        renderIcons[0].run();
        box.addView(iconRow);

        box.addView(fieldLabel("关键词（标题 / 备注 / 标签 / 项目）"));
        final EditText qInput = inputField("不筛选留空", EtNative.str(filters, "q", ""));
        qInput.setSingleLine(true);
        box.addView(qInput);

        // 项目
        final List<Long> projectIds = new ArrayList<>();
        final List<String> projectNames = new ArrayList<>();
        projectIds.add(-1L);
        projectNames.add("any");
        List<String> projectLabels = new ArrayList<>();
        projectLabels.add("不限项目");
        projectLabels.add("收件箱（无项目）");
        projectIds.add(0L);
        projectNames.add("none");
        int projectSel = 0;
        Object pidObj = filters.opt("projectId");
        if (pidObj instanceof Number) projectSel = -1;
        else if ("none".equals(String.valueOf(pidObj))) projectSel = 1;
        JSONArray projects = EtNative.arr(boot, "projects");
        for (int i = 0; i < projects.length(); i++) {
            JSONObject p = projects.optJSONObject(i);
            if (p == null) continue;
            long id = p.optLong("id", 0);
            projectIds.add(id);
            projectNames.add(String.valueOf(id));
            projectLabels.add(p.optString("name", "项目"));
            if (pidObj instanceof Number && ((Number) pidObj).longValue() == id) projectSel = projectIds.size() - 1;
        }
        if (projectSel < 0) projectSel = 0;
        box.addView(fieldLabel("项目"));
        final Spinner projectSpinner = spinner(projectLabels);
        projectSpinner.setSelection(projectSel);
        box.addView(projectSpinner);

        box.addView(fieldLabel("标签（可选，最多 12 字）"));
        final EditText tagInput = inputField("例如：工作", EtNative.str(filters, "tag", ""));
        tagInput.setSingleLine(true);
        box.addView(tagInput);

        box.addView(fieldLabel("优先级"));
        final Spinner prioritySpinner = spinner(java.util.Arrays.asList("不限优先级", "普通及以上", "仅高优先级"));
        int minPrio = filters.isNull("minPriority") ? -1 : filters.optInt("minPriority", -1);
        prioritySpinner.setSelection(minPrio == 2 ? 2 : minPrio == 1 ? 1 : 0);
        box.addView(prioritySpinner);

        box.addView(fieldLabel("任务状态"));
        List<String> statusLabels = java.util.Arrays.asList("进行中", "已暂停", "全部（不含归档）");
        final Spinner statusSpinner = spinner(statusLabels);
        String curStatus = EtNative.str(filters, "status", "active");
        statusSpinner.setSelection("paused".equals(curStatus) ? 1 : "all".equals(curStatus) ? 2 : 0);
        box.addView(statusSpinner);

        box.addView(fieldLabel("截止日期"));
        final Spinner dueSpinner = spinner(java.util.Arrays.asList("不限截止日期", "有截止日期", "未设截止日期", "已过截止日期", "今天截止", "7 天内截止"));
        final String[] dueValues = { "any", "has", "none", "overdue", "today", "week" };
        String curDue = EtNative.str(filters, "due", "any");
        int dueIdx = 0;
        for (int i = 0; i < dueValues.length; i++) if (dueValues[i].equals(curDue)) dueIdx = i;
        dueSpinner.setSelection(dueIdx);
        box.addView(dueSpinner);

        box.addView(fieldLabel("排序"));
        final Spinner sortSpinner = spinner(java.util.Arrays.asList("按计划日期", "按截止日期", "按优先级", "按创建时间"));
        final String[] sortValues = { "planned", "due", "priority", "created" };
        String curSort = EtNative.str(filters, "sort", "planned");
        int sortIdx = 0;
        for (int i = 0; i < sortValues.length; i++) if (sortValues[i].equals(curSort)) sortIdx = i;
        sortSpinner.setSelection(sortIdx);
        box.addView(sortSpinner);

        box.addView(fieldLabel("排序方向"));
        final Spinner dirSpinner = spinner(java.util.Arrays.asList("正序 ↑", "倒序 ↓"));
        dirSpinner.setSelection(filters.optBoolean("desc", false) ? 1 : 0);
        box.addView(dirSpinner);

        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        final TextView save = pillButton(isNew ? "创建视图" : "保存修改", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.94f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        final boolean[] busy = { false };
        save.setOnClickListener(v -> {
            if (busy[0]) return;
            String name = nameInput.getText().toString().trim();
            if (name.isEmpty()) {
                error.setText("给视图起个名字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            if (name.length() > 30) {
                error.setText("视图名称最多 30 个字");
                error.setVisibility(View.VISIBLE);
                return;
            }
            busy[0] = true;
            save.setText("保存中…");
            error.setVisibility(View.GONE);
            hideKeyboard();
            new Thread(() -> {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("name", name);
                    payload.put("icon", selectedIcon[0].isEmpty() ? JSONObject.NULL : selectedIcon[0]);
                    JSONObject filtersOut = new JSONObject();
                    filtersOut.put("q", qInput.getText().toString().trim());
                    String projKey = projectNames.get(Math.max(0, Math.min(projectNames.size() - 1, projectSpinner.getSelectedItemPosition())));
                    if ("any".equals(projKey)) filtersOut.put("projectId", JSONObject.NULL);
                    else if ("none".equals(projKey)) filtersOut.put("projectId", "none");
                    else filtersOut.put("projectId", Long.parseLong(projKey));
                    String tag = tagInput.getText().toString().trim().replaceFirst("^#", "");
                    filtersOut.put("tag", tag);
                    int prioIdx = prioritySpinner.getSelectedItemPosition();
                    if (prioIdx == 1) filtersOut.put("minPriority", 1);
                    else if (prioIdx == 2) filtersOut.put("minPriority", 2);
                    else filtersOut.put("minPriority", JSONObject.NULL);
                    filtersOut.put("status", statusSpinner.getSelectedItemPosition() == 1 ? "paused" : statusSpinner.getSelectedItemPosition() == 2 ? "all" : "active");
                    filtersOut.put("due", dueValues[Math.max(0, Math.min(dueValues.length - 1, dueSpinner.getSelectedItemPosition()))]);
                    filtersOut.put("sort", sortValues[Math.max(0, Math.min(sortValues.length - 1, sortSpinner.getSelectedItemPosition()))]);
                    filtersOut.put("desc", dirSpinner.getSelectedItemPosition() == 1);
                    payload.put("filters", filtersOut);
                    final JSONObject saved;
                    if (isNew) {
                        saved = new JSONObject(EtApi.postForString(getApplicationContext(), "/saved-views", payload.toString()));
                    } else {
                        saved = new JSONObject(EtApi.patchForString(getApplicationContext(), "/saved-views/" + viewId, payload.toString(), null));
                    }
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        putSavedViewInBoot(saved);
                        if (holder[0] != null) holder[0].dismiss();
                        toast(isNew ? "视图已创建" : "视图已保存");
                        if (onChanged != null) onChanged.run();
                        refreshAfterRemote();
                    });
                } catch (Exception e) {
                    Log.w("EtNativeSync", "save saved view failed", e);
                    final String msg = EtNative.messageOf(e);
                    runOnUiThread(() -> {
                        if (destroyed) return;
                        busy[0] = false;
                        save.setText(isNew ? "创建视图" : "保存修改");
                        error.setText(msg);
                        error.setVisibility(View.VISIBLE);
                    });
                }
            }, "etoe-native-view-save").start();
        });
    }

    // ---------------- 任务高级编辑工具 ----------------

    private void renderChecklistRows(LinearLayout box, JSONArray checklist) {
        box.removeAllViews();
        for (int i = 0; i < checklist.length(); i++) {
            final int idx = i;
            JSONObject c = checklist.optJSONObject(i);
            if (c == null) continue;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 4));
            android.widget.CheckBox cb = new android.widget.CheckBox(this);
            cb.setChecked(c.optBoolean("done", false));
            cb.setOnCheckedChangeListener((buttonView, isChecked) -> {
                try {
                    c.put("done", isChecked);
                } catch (Exception ignored) {}
            });
            row.addView(cb);
            TextView title = EtNative.text(this, c.optString("text", ""), 13.5f, cb.isChecked() ? EtNative.MUTED : EtNative.INK, false);
            title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            row.addView(title);
            TextView del = EtNative.text(this, "×", 18, EtNative.MUTED, false);
            del.setPadding(EtNative.dp(this, 10), EtNative.dp(this, 2), EtNative.dp(this, 4), EtNative.dp(this, 2));
            del.setClickable(true);
            del.setOnClickListener(v -> {
                JSONArray next = new JSONArray();
                for (int j = 0; j < checklist.length(); j++) {
                    if (j == idx) continue;
                    JSONObject o = checklist.optJSONObject(j);
                    if (o != null) next.put(o);
                }
                checklist.remove(0);
                for (int j = 0; j < next.length(); j++) checklist.put(next.opt(j));
                renderChecklistRows(box, checklist);
            });
            row.addView(del);
            box.addView(row);
        }
    }

    private String offsetLabel(int minutes) {
        if (minutes <= 0) return "到点";
        if (minutes == 60) return "提前 1 小时";
        if (minutes == 120) return "提前 2 小时";
        return "提前 " + minutes + " 分钟";
    }

    private String repeatRuleLabel(JSONObject rrule) {
        if (rrule == null) return "不循环";
        try {
            JSONObject tmp = new JSONObject();
            tmp.put("kind", "recurring");
            tmp.put("rrule", rrule);
            String label = EtNative.repeatLabel(tmp);
            return label == null || label.isEmpty() || "循环".equals(label) ? "自定义循环" : label;
        } catch (Exception e) {
            return "自定义循环";
        }
    }

    private boolean isValidDateKey(String value) {
        if (value == null || !value.matches("\\d{4}-\\d{2}-\\d{2}")) return false;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            f.setLenient(false);
            f.parse(value);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void showRepeatRuleDialog(JSONObject existing, String startDate, java.util.function.Consumer<JSONObject> onDone) {
        final String[] type = { existing != null && ("daily".equals(existing.optString("type")) || "weekly".equals(existing.optString("type")) || "monthly".equals(existing.optString("type"))) ? existing.optString("type") : "daily" };
        LinearLayout box = sheetColumn();
        box.addView(sheetHeader("自定义循环"));
        box.addView(fieldLabel("循环类型"));
        final LinearLayout typeRow = new LinearLayout(this);
        typeRow.setOrientation(LinearLayout.HORIZONTAL);
        final String[] typeValues = { "daily", "weekly", "monthly" };
        final String[] typeLabels = { "每天", "每周", "每月" };
        box.addView(typeRow);

        final EditText intervalInput = inputField("例如 1", String.valueOf(Math.max(1, Math.min(30, existing != null && "daily".equals(existing.optString("type")) ? existing.optInt("interval", 1) : 1))));
        intervalInput.setSingleLine(true);
        intervalInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        final LinearLayout dailyRow = new LinearLayout(this);
        dailyRow.setOrientation(LinearLayout.VERTICAL);
        dailyRow.addView(fieldLabel("间隔天数（1–30）"));
        dailyRow.addView(intervalInput);
        box.addView(dailyRow);

        final LinearLayout weeklyRow = new LinearLayout(this);
        weeklyRow.setOrientation(LinearLayout.VERTICAL);
        weeklyRow.addView(fieldLabel("每周重复（至少选一天）"));
        final LinearLayout dayRow = new LinearLayout(this);
        dayRow.setOrientation(LinearLayout.HORIZONTAL);
        weeklyRow.addView(dayRow);
        box.addView(weeklyRow);
        final List<Integer> selectedDays = new ArrayList<>();
        if (existing != null && "weekly".equals(existing.optString("type"))) {
            JSONArray oldDays = existing.optJSONArray("days");
            if (oldDays != null) {
                for (int i = 0; i < oldDays.length(); i++) {
                    int d = oldDays.optInt(i, 0);
                    if (d >= 1 && d <= 7 && !selectedDays.contains(d)) selectedDays.add(d);
                }
            }
        }
        if (selectedDays.isEmpty()) selectedDays.add(1);
        Collections.sort(selectedDays);
        final String[] dayLabels = { "一", "二", "三", "四", "五", "六", "日" };
        final Runnable[] renderDays = new Runnable[1];
        renderDays[0] = () -> {
            dayRow.removeAllViews();
            for (int d = 1; d <= 7; d++) {
                final int dayVal = d;
                TextView chip = chipButton(dayLabels[d - 1], selectedDays.contains(dayVal));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (d > 1) lp.setMargins(EtNative.dp(this, 4), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    if (selectedDays.contains(dayVal)) {
                        if (selectedDays.size() > 1) selectedDays.remove(Integer.valueOf(dayVal));
                    } else {
                        selectedDays.add(dayVal);
                        Collections.sort(selectedDays);
                    }
                    renderDays[0].run();
                });
                dayRow.addView(chip);
            }
        };
        renderDays[0].run();

        int defaultMonthDay = EtNative.parseInt(startDate != null && startDate.length() >= 10 ? startDate.substring(8, 10) : "1", 1);
        final EditText monthDayInput = inputField("例如 15", String.valueOf(existing != null && "monthly".equals(existing.optString("type")) ? Math.max(1, Math.min(31, existing.optInt("day", defaultMonthDay))) : defaultMonthDay));
        monthDayInput.setSingleLine(true);
        monthDayInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        final LinearLayout monthlyRow = new LinearLayout(this);
        monthlyRow.setOrientation(LinearLayout.VERTICAL);
        monthlyRow.addView(fieldLabel("每月几号（1–31）"));
        monthlyRow.addView(monthDayInput);
        box.addView(monthlyRow);

        box.addView(fieldLabel("循环结束日期（YYYY-MM-DD，可留空）"));
        final EditText untilInput = inputField("留空表示一直循环", existing == null ? "" : EtNative.str(existing, "until", ""));
        untilInput.setSingleLine(true);
        box.addView(untilInput);
        LinearLayout untilActions = new LinearLayout(this);
        untilActions.setOrientation(LinearLayout.HORIZONTAL);
        TextView clearUntil = cardAction("不设结束");
        clearUntil.setOnClickListener(v -> untilInput.setText(""));
        untilActions.addView(clearUntil);
        box.addView(untilActions);

        TextView error = EtNative.text(this, "", 12.5f, EtNative.DANGER, false);
        error.setPadding(0, EtNative.dp(this, 6), 0, 0);
        error.setVisibility(View.GONE);
        box.addView(error);

        final Runnable[] applyType = new Runnable[1];
        applyType[0] = () -> {
            typeRow.removeAllViews();
            for (int i = 0; i < typeValues.length; i++) {
                final String val = typeValues[i];
                TextView chip = chipButton(typeLabels[i], val.equals(type[0]));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (i > 0) lp.setMargins(EtNative.dp(this, 6), 0, 0, 0);
                chip.setLayoutParams(lp);
                chip.setOnClickListener(v -> {
                    type[0] = val;
                    applyType[0].run();
                });
                typeRow.addView(chip);
            }
            dailyRow.setVisibility("daily".equals(type[0]) ? View.VISIBLE : View.GONE);
            weeklyRow.setVisibility("weekly".equals(type[0]) ? View.VISIBLE : View.GONE);
            monthlyRow.setVisibility("monthly".equals(type[0]) ? View.VISIBLE : View.GONE);
        };
        applyType[0].run();

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        alp.setMargins(0, EtNative.dp(this, 12), 0, 0);
        actions.setLayoutParams(alp);
        TextView cancel = pillButton("取消", false);
        actions.addView(cancel);
        TextView save = pillButton("使用此循环", true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        slp.setMargins(EtNative.dp(this, 8), 0, 0, 0);
        save.setLayoutParams(slp);
        actions.addView(save);
        box.addView(actions);

        final Dialog[] holder = new Dialog[1];
        holder[0] = showSheet(box, 0.82f);
        cancel.setOnClickListener(v -> {
            if (holder[0] != null) holder[0].dismiss();
        });
        save.setOnClickListener(v -> {
            try {
                JSONObject rr = new JSONObject();
                if ("daily".equals(type[0])) {
                    int n = Integer.parseInt(intervalInput.getText().toString().trim());
                    if (n < 1 || n > 30) {
                        error.setText("间隔天数要在 1–30 之间");
                        error.setVisibility(View.VISIBLE);
                        return;
                    }
                    rr.put("type", "daily");
                    rr.put("interval", n);
                } else if ("weekly".equals(type[0])) {
                    if (selectedDays.isEmpty()) {
                        error.setText("每周循环至少选一天");
                        error.setVisibility(View.VISIBLE);
                        return;
                    }
                    JSONArray days = new JSONArray();
                    for (int d : selectedDays) days.put(d);
                    rr.put("type", "weekly");
                    rr.put("days", days);
                } else {
                    int d = Integer.parseInt(monthDayInput.getText().toString().trim());
                    if (d < 1 || d > 31) {
                        error.setText("每月日期要在 1–31 之间");
                        error.setVisibility(View.VISIBLE);
                        return;
                    }
                    rr.put("type", "monthly");
                    rr.put("day", d);
                }
                String until = untilInput.getText().toString().trim();
                if (!until.isEmpty()) {
                    if (!isValidDateKey(until)) {
                        error.setText("结束日期格式应为 YYYY-MM-DD");
                        error.setVisibility(View.VISIBLE);
                        return;
                    }
                    if (startDate != null && startDate.length() == 10 && until.compareTo(startDate) < 0) {
                        error.setText("结束日期不能早于计划日期");
                        error.setVisibility(View.VISIBLE);
                        return;
                    }
                    rr.put("until", until);
                }
                hideKeyboard();
                if (holder[0] != null) holder[0].dismiss();
                if (onDone != null) onDone.accept(rr);
            } catch (Exception e) {
                error.setText("请检查循环参数");
                error.setVisibility(View.VISIBLE);
            }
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
        TextView tv = EtNative.text(this, title, 19, EtNative.INK, true);
        tv.setPadding(0, EtNative.dp(this, 4), 0, EtNative.dp(this, 8));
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

}
