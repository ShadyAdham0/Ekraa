package com.ekraa.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import java.util.HashMap;
import java.util.Map;

/** Ekraa on Android: the web app runs from the APK's own files (served under a private https address), with the
 *  microphone and everything else on the phone. Nothing is sent anywhere. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int MIC = 1;
    private WebView web;
    private Engine engine;
    private PermissionRequest waiting;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        engine = new Engine(this); // first, so the model loads while the page starts
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);

        final WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .setDomain(HOST)
                .addPathHandler("/assets/", new Isolated(new WebViewAssetLoader.AssetsPathHandler(this)))
                .build();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                return assets.shouldInterceptRequest(req.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (HOST.equals(req.getUrl().getHost())) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl())); // outside links open in the browser
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest req) {
                for (String r : req.getResources()) {
                    if (!PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) { req.deny(); return; } // the microphone only
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    req.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    waiting = req;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC);
                }
            }
        });
        Bridge.attach(web, engine, "https://" + HOST);
        if (state == null) web.loadUrl("https://" + HOST + "/assets/index.html");
        else web.restoreState(state);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code != MIC || waiting == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) waiting.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        else waiting.deny();
        waiting = null;
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        engine.close();
        web.destroy(); // the page would go on asking the closed engine, with the microphone still open
        super.onDestroy();
    }

    /** Serves the app's files with the right types and the two headers that let the models use shared memory. */
    private static final class Isolated implements WebViewAssetLoader.PathHandler {
        private final WebViewAssetLoader.PathHandler inner;

        Isolated(WebViewAssetLoader.PathHandler inner) { this.inner = inner; }

        @Override
        public WebResourceResponse handle(String path) {
            WebResourceResponse r = inner.handle(path);
            if (r == null) return null;
            String p = path.toLowerCase();
            String mime = p.endsWith(".js") || p.endsWith(".mjs") ? "text/javascript"
                    : p.endsWith(".wasm") ? "application/wasm"
                    : p.endsWith(".json") || p.endsWith(".webmanifest") ? "application/json"
                    : p.endsWith(".html") ? "text/html"
                    : p.endsWith(".css") ? "text/css"
                    : p.endsWith(".svg") ? "image/svg+xml"
                    : p.endsWith(".png") ? "image/png"
                    : p.endsWith(".woff2") ? "font/woff2"
                    : "application/octet-stream";
            Map<String, String> h = new HashMap<>();
            h.put("Cross-Origin-Opener-Policy", "same-origin");
            h.put("Cross-Origin-Embedder-Policy", "credentialless");
            h.put("Cache-Control", "no-cache");
            return new WebResourceResponse(mime, mime.startsWith("text/") || mime.endsWith("json") ? "utf-8" : null, 200, "OK", h, r.getData());
        }
    }
}
