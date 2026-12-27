package com.supermemoplan.mobile;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.*;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Collections;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class PlannerActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private WebView browser;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(0xff103b3d);
        getWindow().setNavigationBarColor(0xff103b3d);
        browser = new WebView(this);
        WebSettings settings = browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptCookie(false);
        browser.setWebChromeClient(new WebChromeClient());
        browser.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                SharedPreferences launch = getSharedPreferences("launch", MODE_PRIVATE);
                if (Build.VERSION.SDK_INT >= 33 && !launch.getBoolean("notificationPrompt", false)) {
                    launch.edit().putBoolean("notificationPrompt", true).apply();
                    if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                        requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 43);
                }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!HOST.equals(uri.getHost()) || !"https".equals(uri.getScheme())) return null;
                String path = uri.getPath();
                if (path != null && path.matches("/(index[.]html|assets/[a-zA-Z0-9_.-]+[.](js|css))")) {
                    String mime = path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : "text/html";
                    String policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
                        "img-src 'self' data:; connect-src https: wss:; base-uri 'none'; form-action 'none'; frame-src 'none'";
                    try {
                        return new WebResourceResponse(mime, "utf-8", 200, "OK",
                            Collections.singletonMap("Content-Security-Policy", policy),
                            getAssets().open(path.substring(1)));
                    } catch (IOException ignored) { }
                }
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not found",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        });
        browser.addJavascriptInterface(new Vault(), "PlanVault");
        browser.addJavascriptInterface(new Alerts(), "PlanAlerts");
        TaskReminders.channel(this, getSharedPreferences("launch", MODE_PRIVATE).getBoolean("zh", true));
        setContentView(browser);
        browser.loadUrl("https://" + HOST + "/index.html");
    }

    @Override public void onBackPressed() {
        browser.evaluateJavascript("(function(){if(!document.querySelector('[role=dialog],#phone-plans'))return false;" +
            "window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return true;})()",
            result -> { if (!"true".equals(result)) moveTaskToBack(true); });
    }

    @Override protected void onResume() {
        super.onResume();
        browser.onResume();
        browser.evaluateJavascript("window.dispatchEvent(new Event('online'))", null);
        refreshAlerts();
    }

    private void refreshAlerts() {
        TaskReminders.advance(getApplicationContext(), true);
        browser.evaluateJavascript("window.dispatchEvent(new Event('alertpermissions'))", null);
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (code == 43) refreshAlerts();
    }

    public final class Alerts {
        @JavascriptInterface public String status() { return TaskReminders.status(PlannerActivity.this); }
        @JavascriptInterface public boolean exact() { return TaskReminders.exact(PlannerActivity.this); }
        @JavascriptInterface public void schedule(String payload, boolean zh) {
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                getSharedPreferences("launch", MODE_PRIVATE).edit().putBoolean("zh", zh).apply();
                TaskReminders.replace(getApplicationContext(), payload);
            });
        }
        @JavascriptInterface public void settings(boolean alarms) {
            runOnUiThread(() -> {
                Uri app = Uri.parse("package:" + getPackageName());
                Intent intent;
                if (alarms && Build.VERSION.SDK_INT >= 31) {
                    intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, app);
                } else if ("muted".equals(status())) {
                    intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                        .putExtra(Settings.EXTRA_CHANNEL_ID, TaskReminders.CHANNEL);
                } else {
                    intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                }
                try { startActivity(intent); }
                catch (android.content.ActivityNotFoundException unsupported) {
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app));
                }
            });
        }
    }

    @Override protected void onPause() {
        browser.onPause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        browser.removeJavascriptInterface("PlanVault");
        browser.removeJavascriptInterface("PlanAlerts");
        browser.destroy();
        super.onDestroy();
    }

    public final class Vault {
        private static final String ALIAS = "supermemo.sync.v1";
        private final SharedPreferences storage = getSharedPreferences("tokens", MODE_PRIVATE);
        private SecretKey key() throws Exception {
            KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
            keys.load(null);
            if (keys.containsAlias(ALIAS)) return (SecretKey) keys.getKey(ALIAS, null);
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            return generator.generateKey();
        }
        @JavascriptInterface public boolean write(String scope, String value) {
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key());
                cipher.updateAAD(scope.getBytes(StandardCharsets.UTF_8));
                String encrypted = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "." +
                    Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
                return storage.edit().putString(scope, encrypted).commit();
            } catch (Exception unavailable) { return false; }
        }
        @JavascriptInterface public String read(String scope) {
            try {
                String data = storage.getString(scope, null);
                if (data == null) return null;
                int dot = data.indexOf('.');
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(),
                    new GCMParameterSpec(128, Base64.decode(data.substring(0, dot), Base64.NO_WRAP)));
                cipher.updateAAD(scope.getBytes(StandardCharsets.UTF_8));
                return new String(cipher.doFinal(Base64.decode(data.substring(dot + 1), Base64.NO_WRAP)), StandardCharsets.UTF_8);
            } catch (Exception unavailable) { return null; }
        }
        @JavascriptInterface public boolean remove(String scope) {
            return storage.edit().remove(scope).commit();
        }
    }
}
