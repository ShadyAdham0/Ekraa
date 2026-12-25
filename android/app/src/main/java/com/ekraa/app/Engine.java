package com.ekraa.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.os.Process;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Map;
import java.util.Scanner;
import java.util.concurrent.CompletableFuture;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

/** The speech model run by Android's native ONNX Runtime, far faster on a phone than WebAssembly in the web view. Every run
 *  gives both outputs: the letters for the live follower (log_probs) and every sound for the spelling judge (phonemes).
 *  The model loads as soon as the app starts, on the one thread that also does every run. */
final class Engine {
    static final int BINS = 80, MOST_FRAMES = 3000; // features per 10 ms frame; the longest request, 30 s
    private static final String TAG = "EkraaEngine";
    private static final String FULL = "models/ekraa.int8.onnx", LIGHT = "models/ekraa-light.int8.onnx"; // packed by build.gradle; light: half the size, for slow phones

    /** One answer: `rows` rows of 40 ms; letters (rows x cols), then sounds (rows x sounds), as log-probabilities. */
    static final class Out {
        final int rows, cols, sounds;
        final float ms;
        final FloatBuffer letters, phonemes;

        Out(int rows, int cols, int sounds, float ms, FloatBuffer letters, FloatBuffer phonemes) {
            this.rows = rows; this.cols = cols; this.sounds = sounds; this.ms = ms; this.letters = letters; this.phonemes = phonemes;
        }
    }

    /** Called once per request, on any thread. Neither an answer nor an error: skipped, a newer request took its place. */
    interface Reply { void done(Out out, String error); }

    private static final class Job {
        final FloatBuffer feats;
        final int frames;
        final Reply reply;

        Job(FloatBuffer feats, int frames, Reply reply) { this.feats = feats; this.frames = frames; this.reply = reply; }
    }

    final CompletableFuture<Model> loaded = new CompletableFuture<>();
    private final SharedPreferences kept;
    private Job waiting; // only the newest sound matters, so there is one place
    private boolean closed;
    private volatile boolean light; // which model the page wants

    Engine(Context ctx) {
        Context app = ctx.getApplicationContext();
        kept = app.getSharedPreferences("engine", Context.MODE_PRIVATE);
        light = kept.getBoolean("light", false);
        new Thread(() -> work(app), "engine").start();
    }

    /** The half-size model or the full one, from the next run on and at the next start. */
    void use(boolean light) {
        if (this.light == light) return;
        this.light = light;
        kept.edit().putBoolean("light", light).apply();
    }

    /** feats: frames x 80 features, made by js/asr.js */
    void submit(FloatBuffer feats, int frames, Reply reply) {
        Job old;
        synchronized (this) {
            if (closed) return; // the page is going away as well
            old = waiting;
            waiting = new Job(feats, frames, reply);
            notify();
        }
        if (old != null) old.reply.done(null, null);
    }

    /** Frees the model once the run in progress is over. */
    synchronized void close() {
        closed = true;
        waiting = null;
        notify();
    }

    private synchronized Job next() throws InterruptedException {
        while (!closed && waiting == null) wait();
        Job job = closed ? null : waiting;
        waiting = null;
        return job;
    }

    private void work(Context app) {
        Model model = null;
        try {
            model = new Model(app, light, threads());
            loaded.complete(model);
        } catch (Throwable e) { // also no memory, or no engine for this processor
            Log.e(TAG, "the model did not load", e);
            loaded.completeExceptionally(e);
        }
        try {
            for (Job job; (job = next()) != null; ) {
                Out out = null;
                String error = null;
                try {
                    if (model == null) throw new IllegalStateException("the model did not load");
                    if (model.light != light) model = swap(app, model);
                    out = model.run(job.feats, job.frames);
                } catch (Throwable e) {
                    Log.e(TAG, "run failed", e);
                    error = message(e);
                }
                job.reply.done(out, error);
            }
        } catch (InterruptedException ignored) { // nobody interrupts this thread
        }
        if (model != null) model.close();
    }

    /** the other model in place of this one; if it does not load, this one goes on */
    private Model swap(Context app, Model old) {
        try {
            Model other = new Model(app, !old.light, threads());
            old.close();
            return other;
        } catch (Throwable e) {
            Log.e(TAG, "the other model did not load", e);
            use(old.light);
            return old;
        }
    }

    static String message(Throwable e) { return e.getMessage() != null ? e.getMessage() : e.toString(); }

    /** As many threads as the phone has fast cores, 2 to 4: each step waits for its slowest thread, so slow cores do not
     *  help. A phone with equal cores (the Galaxy A14: eight slow ones) gives half of them, 4 at most; the page and the microphone keep the rest. */
    private static int threads() {
        int n = Runtime.getRuntime().availableProcessors(), fast = 0;
        long[] hz = new long[n];
        long slowest = Long.MAX_VALUE;
        for (int i = 0; i < n; i++) {
            try (Scanner s = new Scanner(new File("/sys/devices/system/cpu/cpu" + i + "/cpufreq/cpuinfo_max_freq"))) {
                slowest = Math.min(slowest, hz[i] = s.nextLong());
            } catch (Exception e) { // not readable: take the cores as equal
                slowest = Long.MAX_VALUE;
                break;
            }
        }
        for (long h : hz) if (h > slowest) fast++;
        return fast > 0 ? Math.max(2, Math.min(4, fast)) : Math.max(1, Math.min(4, n / 2));
    }

    /** The loaded model; belongs to the thread that made it. */
    static final class Model implements AutoCloseable {
        private final OrtEnvironment env = OrtEnvironment.getEnvironment();
        private final OrtSession session;
        final boolean light;
        final float pace; // ms for 4 s of sound on this phone, measured when it was loaded: the page knows from the start what to expect
        private int runs;

        Model(Context ctx, boolean light, int threads) throws Exception {
            this.light = light;
            // a little below the page and the microphone; the runtime's own threads inherit it
            Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT + Process.THREAD_PRIORITY_LESS_FAVORABLE);
            long t0 = System.nanoTime();
            // read straight from the APK, where it lies uncompressed: mapped, not copied
            try (AssetFileDescriptor fd = ctx.getAssets().openFd(light ? LIGHT : FULL);
                 FileInputStream in = new FileInputStream(fd.getFileDescriptor());
                 OrtSession.SessionOptions o = new OrtSession.SessionOptions()) {
                o.setIntraOpNumThreads(threads);
                o.addConfigEntry("session.force_spinning_stop", "1"); // between runs the threads sleep: the cores are for the page and the microphone
                session = env.createSession(in.getChannel().map(FileChannel.MapMode.READ_ONLY, fd.getStartOffset(), fd.getLength()), o);
            }
            run(FloatBuffer.allocate(400 * BINS), 400); // 4 s: the first run is slow (memory)
            long took = (System.nanoTime() - t0) / 1_000_000;
            pace = Math.min(run(FloatBuffer.allocate(400 * BINS), 400).ms, run(FloatBuffer.allocate(400 * BINS), 400).ms);
            Log.i(TAG, (light ? "light" : "full") + " model loaded in " + took + " ms, " + threads + " threads; " + Math.round(pace) + " ms for 4 s of sound");
        }

        Out run(FloatBuffer feats, int frames) throws Exception {
            long t0 = System.nanoTime();
            Map<String, OnnxTensor> in = new HashMap<>();
            try (OnnxTensor x = OnnxTensor.createTensor(env, feats, new long[]{1, frames, BINS});
                 OnnxTensor lens = OnnxTensor.createTensor(env, LongBuffer.wrap(new long[]{frames}), new long[]{1})) {
                in.put("x", x);
                in.put("x_lens", lens);
                try (OrtSession.Result r = session.run(in)) {
                    OnnxTensor a = (OnnxTensor) r.get("log_probs").get(), b = (OnnxTensor) r.get("phonemes").get();
                    long[] s = a.getInfo().getShape();
                    Out out = new Out((int) s[1], (int) s[2], (int) b.getInfo().getShape()[2], (System.nanoTime() - t0) / 1e6f, a.getFloatBuffer(), b.getFloatBuffer()); // copies: they outlive r
                    if (++runs % 25 == 2) Log.i(TAG, Math.round(out.ms) + " ms for " + frames / 100f + " s of sound");
                    return out;
                }
            }
        }

        @Override
        public void close() {
            try {
                session.close();
            } catch (Exception e) {
                Log.e(TAG, "close", e);
            }
        }
    }
}
