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
import ai.onnxruntime.TensorInfo;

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

    /** A request: frames x 80 features, made by js/asr.js. The sound comes after rows from..to of what the run `of` kept in mind; from = to: after nothing. */
    static final class Job {
        final int id, frames, of, from, to;
        final FloatBuffer feats;
        final Reply reply;

        Job(int id, FloatBuffer feats, int frames, int of, int from, int to, Reply reply) {
            this.id = id; this.feats = feats; this.frames = frames; this.of = of; this.from = from; this.to = to; this.reply = reply;
        }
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

    void submit(Job job) {
        Job old;
        synchronized (this) {
            if (closed) return; // the page is going away as well
            old = waiting;
            waiting = job;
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
                    out = model.run(job);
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

    /** The loaded model; belongs to the thread that made it. Of its last run it keeps what the layers worked out about every row (`new_state`),
     *  so that the next run only has to be given the newest sound. */
    static final class Model implements AutoCloseable {
        private final OrtEnvironment env = OrtEnvironment.getEnvironment();
        private final OrtSession session;
        final boolean light;
        private final OnnxTensor nothing; // one row that is never used, for a run that comes after nothing
        private OrtSession.Result last;
        private int lastId, lastRows, runs;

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
            int size = (int) ((TensorInfo) session.getInputInfo().get("state").getInfo()).getShape()[2]; // numbers the model keeps in mind of each row
            nothing = OnnxTensor.createTensor(env, FloatBuffer.allocate(size), new long[]{1, 1, size});
            float all = run(quiet(-4, 600, 0, 0)).ms; // 6 s: the first run is slow (memory)
            long took = (System.nanoTime() - t0) / 1_000_000;
            run(quiet(-3, 160, 8, 118)); // from then on as during a recitation: 1.6 s of sound after 4.4 s that are known
            Log.i(TAG, (light ? "light" : "full") + " model loaded in " + took + " ms, " + threads + " threads; " + Math.round(all) + " ms for the first 6 s of sound, then "
                    + Math.round(Math.min(run(quiet(-2, 160, 8, 118)).ms, run(quiet(-1, 160, 8, 118)).ms)) + " ms for the newest 1.6 s");
        }

        /** silence, to warm up; the page's runs have ids from 1 on */
        private static Job quiet(int id, int frames, int from, int to) { return new Job(id, FloatBuffer.allocate(frames * BINS), frames, id - 1, from, to, null); }

        private static OnnxTensor number(OrtEnvironment env, long v) throws Exception { return OnnxTensor.createTensor(env, LongBuffer.wrap(new long[]{v}), new long[]{1}); }

        Out run(Job job) throws Exception {
            long t0 = System.nanoTime();
            boolean after = job.to > job.from;
            if (after && (last == null || job.of != lastId || job.to > lastRows)) throw new IllegalStateException("these rows were not kept");
            Map<String, OnnxTensor> in = new HashMap<>();
            try (OnnxTensor x = OnnxTensor.createTensor(env, job.feats, new long[]{1, job.frames, BINS}); OnnxTensor from = number(env, job.from); OnnxTensor to = number(env, job.to)) {
                in.put("x", x);
                in.put("state", after ? tensor(last, "new_state") : nothing);
                in.put("from", from);
                in.put("to", to);
                OrtSession.Result r = session.run(in);
                if (last != null) last.close();
                last = r;
                lastId = job.id;
                lastRows = (int) tensor(r, "new_state").getInfo().getShape()[1];
                OnnxTensor a = tensor(r, "log_probs"), b = tensor(r, "phonemes");
                long[] s = a.getInfo().getShape();
                Out out = new Out((int) s[1], (int) s[2], (int) b.getInfo().getShape()[2], (System.nanoTime() - t0) / 1e6f, a.getFloatBuffer(), b.getFloatBuffer()); // copies: they outlive r
                if (++runs % 25 == 0) Log.i(TAG, Math.round(out.ms) + " ms for " + job.frames / 100f + " s of sound after " + (job.to - job.from) * 0.04f + " s");
                return out;
            }
        }

        private static OnnxTensor tensor(OrtSession.Result r, String name) { return (OnnxTensor) r.get(name).get(); }

        @Override
        public void close() {
            try {
                if (last != null) last.close();
                nothing.close();
                session.close();
            } catch (Exception e) {
                Log.e(TAG, "close", e);
            }
        }
    }
}
