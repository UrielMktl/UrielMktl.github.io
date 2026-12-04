package com.luces.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.webkit.WebViewAssetLoader;

/**
 * App independiente: usa una WebView propia (no Chrome) y carga la web
 * empaquetada cuando no hay internet. El Bluetooth de la tira va por el
 * puente nativo BleBridge.
 */
public class MainActivity extends AppCompatActivity {
  private static final String LIVE_URL = "https://urielmktl.github.io/";
  // La web empaquetada dentro del APK se accede por el AssetLoader con path handler "/assets/"
  private static final String LOCAL_URL = "file:///android_asset/assets/www/index.html";
  private static final int REQ_AUDIO = 41;

  private WebView web;
  private BleBridge ble;
  private WebViewAssetLoader assets;
  private boolean localMode = false;
  private PermissionRequest pendingAudioRequest = null;

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(@Nullable Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);

    if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);

    assets = new WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
        .build();

    web = new WebView(this);
    web.setBackgroundColor(Color.parseColor("#04050A"));
    web.setOverScrollMode(View.OVER_SCROLL_NEVER);
    setContentView(web);

    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setDatabaseEnabled(true);
    settings.setMediaPlaybackRequiresUserGesture(false);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(false);
    settings.setSupportZoom(false);
    settings.setBuiltInZoomControls(false);
    settings.setDisplayZoomControls(false);
    settings.setCacheMode(WebSettings.LOAD_DEFAULT);
    settings.setTextZoom(100);
    settings.setUserAgentString(settings.getUserAgentString() + " LucesApp/1.1");

    ble = new BleBridge(this, web);
    web.addJavascriptInterface(ble, "LucesNative");

    web.setWebChromeClient(new WebChromeClient() {
      @Override
      public void onPermissionRequest(final PermissionRequest request) {
        runOnUiThread(() -> handleWebPermission(request));
      }
    });

    web.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        return assets.shouldInterceptRequest(request.getUrl());
      }

      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String scheme = uri.getScheme() == null ? "" : uri.getScheme();
        if ("http".equals(scheme) || "https".equals(scheme)) return false;
        try {
          startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
        }
        return true;
      }

      @Override
      public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame() && !localMode) loadLocal();
      }

      @Override
      public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (request.isForMainFrame() && !localMode && response.getStatusCode() >= 400) loadLocal();
      }
    });

    // El micrófono se pide al inicio para que el modo "Micrófono" funcione al instante.
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
        != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(this, new String[]{ Manifest.permission.RECORD_AUDIO }, REQ_AUDIO);
    }

    if (isOnline()) {
      web.loadUrl(LIVE_URL);
    } else {
      loadLocal();
    }
  }

  private void loadLocal() {
    localMode = true;
    web.loadUrl(LOCAL_URL);
  }

  private void handleWebPermission(PermissionRequest request) {
    boolean wantsAudio = false;
    for (String resource : request.getResources()) {
      if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) wantsAudio = true;
    }
    if (!wantsAudio) {
      request.deny();
      return;
    }

    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
        == PackageManager.PERMISSION_GRANTED) {
      request.grant(request.getResources());
      return;
    }

    pendingAudioRequest = request;
    ActivityCompat.requestPermissions(this, new String[]{ Manifest.permission.RECORD_AUDIO }, REQ_AUDIO);
  }

  private boolean isOnline() {
    try {
      ConnectivityManager manager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
      if (manager == null) return false;
      NetworkCapabilities capabilities = manager.getNetworkCapabilities(manager.getActiveNetwork());
      return capabilities != null
          && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    } catch (Exception ignored) {
      return false;
    }
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults);

    if (requestCode == REQ_AUDIO) {
      boolean granted = grantResults.length > 0
          && grantResults[0] == PackageManager.PERMISSION_GRANTED;
      if (pendingAudioRequest != null) {
        if (granted) pendingAudioRequest.grant(pendingAudioRequest.getResources());
        else pendingAudioRequest.deny();
        pendingAudioRequest = null;
      }
      return;
    }

    ble.onRequestPermissionsResult(requestCode, grantResults);
  }

  @Override
  public void onBackPressed() {
    if (web != null && web.canGoBack()) {
      web.goBack();
      return;
    }
    super.onBackPressed();
  }

  @Override
  protected void onDestroy() {
    try {
      web.removeJavascriptInterface("LucesNative");
    } catch (Exception ignored) {
    }
    if (ble != null) ble.destroy();
    if (web != null) {
      web.loadUrl("about:blank");
      web.destroy();
    }
    super.onDestroy();
  }
}
