package com.ekraa.app;

import android.net.Uri;
import android.util.Base64;
import android.webkit.WebView;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** The page's line to the engine: window.EkraaNative, used by js/native.js. Bound to the app's own origin, unlike
 *  addJavascriptInterface, which every frame can call. Messages are binary, little-endian:
 *    page to app:  int32 id, int32 frames, int32 of, int32 from, int32 to, float32 features (frames x 80); the sound comes after
 *                  rows from..to of what the run with the id `of` kept in mind (from = to: after nothing)
 *    app to page:  int32 id, int32 status (0 ok, 1 skipped, 2 error), int32 rows, int32 letters, int32 sounds, float32 ms,
 *                  float32 rows x letters, float32 rows x sounds (or the error's text)
 *  The page first sends the text "hello" and gets JSON back once the model is loaded. The text "light" asks for the
 *  half-size model from the next run on, "full" for the full one; "awake" keeps the screen on, "rest" lets it go dark
 *  again (no answer). A web view that cannot pass binary messages sends and gets the same bytes as base64 text. */
final class Bridge implements WebViewCompat.WebMessageListener {
    private static final int IN = 20, OUT = 24, MOST = IN + Engine.MOST_FRAMES * Engine.BINS * Float.BYTES;
    private final WebView web;
    private final Engine engine;
    private final boolean binary = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER);

    private Bridge(WebView web, Engine engine) { this.web = web; this.engine = engine; }

    /** Before the page loads. A web view too old for this has no window.EkraaNative, and the page uses WebAssembly. */
    static void attach(WebView web, Engine engine, String origin) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
            WebViewCompat.addWebMessageListener(web, "EkraaNative", Collections.singleton(origin), new Bridge(web, engine));
    }

    @Override
    public void onPostMessage(WebView view, WebMessageCompat msg, Uri origin, boolean mainFrame, JavaScriptReplyProxy page) {
        if (!mainFrame) return;
        byte[] raw;
        if (msg.getType() == WebMessageCompat.TYPE_ARRAY_BUFFER) raw = msg.getArrayBuffer();
        else if ("hello".equals(msg.getData())) { hello(page); return; }
        else if ("light".equals(msg.getData()) || "full".equals(msg.getData())) { engine.use("light".equals(msg.getData())); return; }
        else if ("awake".equals(msg.getData()) || "rest".equals(msg.getData())) { web.setKeepScreenOn("awake".equals(msg.getData())); return; }
        else raw = fromBase64(msg.getData());
        if (raw == null || raw.length < IN) return; // not from js/native.js, and nobody to answer
        ByteBuffer in = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
        int id = in.getInt(), frames = in.getInt(), of = in.getInt(), from = in.getInt(), to = in.getInt();
        // the number of frames has to agree with the message's real size; whether there are rows from..to only the engine knows
        if (frames < 8 || frames > Engine.MOST_FRAMES || raw.length != IN + frames * Engine.BINS * Float.BYTES || from < 0 || to < from) answer(page, id, null, "bad request");
        else engine.submit(new Engine.Job(id, in.asFloatBuffer(), frames, of, from, to, (out, error) -> answer(page, id, out, error)));
    }

    private void hello(JavaScriptReplyProxy page) {
        engine.loaded.whenComplete((model, e) -> {
            String json = e == null ? "{\"ok\":true,\"binary\":" + binary + "}" : "{\"ok\":false,\"error\":" + JSONObject.quote(Engine.message(e)) + "}";
            web.post(() -> page.postMessage(json));
        });
    }

    private void answer(JavaScriptReplyProxy page, int id, Engine.Out out, String error) {
        byte[] text = error == null ? new byte[0] : error.getBytes(StandardCharsets.UTF_8);
        int size = out == null ? text.length : (out.letters.remaining() + out.phonemes.remaining()) * Float.BYTES;
        ByteBuffer b = ByteBuffer.allocate(OUT + size).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(id).putInt(out != null ? 0 : error == null ? 1 : 2);
        b.putInt(out == null ? 0 : out.rows).putInt(out == null ? 0 : out.cols).putInt(out == null ? 0 : out.sounds).putFloat(out == null ? 0 : out.ms);
        if (out == null) b.put(text);
        else b.asFloatBuffer().put(out.letters).put(out.phonemes);
        web.post(() -> { // a page that is gone just does not get it
            if (binary) page.postMessage(b.array());
            else page.postMessage(Base64.encodeToString(b.array(), Base64.NO_WRAP));
        });
    }

    private static byte[] fromBase64(String s) {
        if (s == null || s.length() > MOST * 4L / 3 + 4) return null;
        try {
            return Base64.decode(s, Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
