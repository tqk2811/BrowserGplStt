import { cachedFetch } from "../model-cache.js";
import { SentenceBuilder } from "./tinyasr-events.js";

const DEFAULT_THREADS = 4;
const SPIN = 2000; // checks before sleeping: the next parallel step usually comes within microseconds
const HELPER_STACK = 1 << 20;
const HELPER_START_TIMEOUT_MS = 10_000;

async function download(url, onProgress) {
    const response = await cachedFetch(url);
    if (!response.ok) {
        throw new Error(`${url}: HTTP ${response.status}`);
    }
    const file = url.split("/").at(-1);
    const parts = [];
    for await (const part of readAll(response.body)) {
        parts.push(part);
        onProgress(part.length, file);
    }
    const blob = new Blob(parts);
    const body = url.endsWith(".gz") ? blob.stream().pipeThrough(new DecompressionStream("gzip")) : blob.stream();
    return new Uint8Array(await new Response(body).arrayBuffer());
}

/** Safari has no async iteration on ReadableStream. */
async function* readAll(stream) {
    const reader = stream.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            return;
        }
        yield value;
    }
}

/** The first build this browser accepts: the list goes from relaxed SIMD to plain SIMD. */
async function compileFirstSupported(urls, onProgress) {
    for (const url of urls) {
        const bytes = await download(url, onProgress);
        if (WebAssembly.validate(bytes)) {
            return { module: await WebAssembly.compile(bytes), relaxed: url.includes("relaxed") };
        }
    }
    throw new Error("Trình duyệt không hỗ trợ WebAssembly SIMD");
}

const now = () => performance.now() / 1000;

/** Raw access to the C API: memory, strings, and the helper threads of the threaded build. */
class Runtime {
    static async createSingle(module) {
        const runtime = new Runtime();
        runtime.wasm = (await WebAssembly.instantiate(module, { env: { now } })).exports;
        runtime.memory = runtime.wasm.memory;
        return runtime;
    }

    static async createThreaded(module, threads) {
        const runtime = new Runtime();
        try {
            await runtime.#startThreads(module, threads);
            return runtime;
        } catch (error) {
            runtime.dispose();
            throw error;
        }
    }

    wasm = null;
    memory = null;
    helpers = [];

    async #startThreads(module, threads) {
        // The limits are the ones the build was linked with.
        this.memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
        // [step, task count, next task, helpers done, task, context, a helper failed]
        const control = new Int32Array(new SharedArrayBuffer(64));
        const instance = await WebAssembly.instantiate(module, {
            env: {
                memory: this.memory,
                now,
                parallel_for: (count, task, context) => this.#parallelFor(control, count, task, context),
            },
        });
        this.wasm = instance.exports;
        const starting = [];
        for (let i = 1; i < threads; i++) {
            const helper = new Worker(new URL("./tinyasr-helper.js", import.meta.url));
            this.helpers.push(helper);
            starting.push(waitForHelper(helper));
            helper.postMessage({
                module,
                memory: this.memory,
                control,
                stackTop: this.wasm.tinyasr_alloc(HELPER_STACK) + HELPER_STACK,
                tls: this.wasm.tinyasr_alloc(this.wasm.__tls_size.value),
                spin: SPIN,
            });
        }
        await Promise.all(starting);
    }

    #parallelFor(control, count, task, context) {
        control[1] = count;
        control[4] = task;
        control[5] = context;
        Atomics.store(control, 2, 0);
        Atomics.store(control, 3, 0);
        Atomics.add(control, 0, 1);
        Atomics.notify(control, 0);
        for (;;) {
            const i = Atomics.add(control, 2, 1);
            if (i >= count) {
                break;
            }
            this.wasm.tinyasr_web_task(task, context, i);
        }
        // Every helper reports once per step, so the context is no longer in use when this returns.
        for (let k = 0, done; (done = Atomics.load(control, 3)) < this.helpers.length; k++) {
            if (k > SPIN) {
                Atomics.wait(control, 3, done, 1);
            }
        }
        if (Atomics.load(control, 6)) {
            throw new Error("Một luồng của TinyASR bị lỗi, có thể do thiếu bộ nhớ");
        }
    }

    bytes() {
        return new Uint8Array(this.memory.buffer);
    }

    /** Copies data in for the duration of the call. */
    withBytes(data, use) {
        const pointer = this.wasm.tinyasr_alloc(data.length);
        this.bytes().set(data, pointer);
        try {
            return use(pointer, data.length);
        } finally {
            this.wasm.tinyasr_dealloc(pointer, data.length);
        }
    }

    readString(pointer) {
        if (!pointer) {
            return "";
        }
        const bytes = this.bytes();
        const end = bytes.indexOf(0, pointer);
        return new TextDecoder().decode(bytes.slice(pointer, end));
    }

    /** Runs a call that fills an error buffer; a falsy result becomes an Error. */
    checked(call) {
        return this.withBytes(new Uint8Array(512), (error, size) => {
            const result = call(error, size);
            if (!result) {
                throw new Error(this.readString(error) || "TinyASR báo lỗi không rõ nguyên nhân");
            }
            return result;
        });
    }

    dispose() {
        for (const helper of this.helpers) {
            helper.terminate();
        }
        this.helpers = [];
    }
}

function waitForHelper(helper) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("helper thread did not start")), HELPER_START_TIMEOUT_MS);
        helper.onmessage = () => {
            clearTimeout(timer);
            resolve();
        };
        helper.onerror = helper.onmessageerror = (event) => {
            event.preventDefault?.();
            clearTimeout(timer);
            reject(new Error(event.message || "helper thread failed"));
        };
    });
}

async function createRuntime(options, threads, onProgress) {
    if (threads > 1 && self.crossOriginIsolated) {
        try {
            const build = await compileFirstSupported(options.wasm.threaded, onProgress);
            return { runtime: await Runtime.createThreaded(build.module, threads), relaxed: build.relaxed };
        } catch (error) {
            console.warn("TinyASR: falling back to one thread", error);
        }
    }
    const build = await compileFirstSupported(options.wasm.single, onProgress);
    return { runtime: await Runtime.createSingle(build.module), relaxed: build.relaxed };
}

/** Adds the parallel downloads up, so progress is about the whole model. */
function totalProgress(expected, onProgress) {
    let loaded = 0;
    return (bytes, file) => {
        loaded += bytes;
        onProgress?.({ loaded, total: Math.max(expected, loaded), file });
    };
}

const defaultThreads = () => Math.min(DEFAULT_THREADS, navigator.hardwareConcurrency || 1);

export async function createEngine({ model, language, onProgress, onEvent, threads = defaultThreads() }) {
    const { options } = model;
    const addProgress = totalProgress(model.approxBytes, onProgress);
    const [{ runtime, relaxed }, recognizer, vad, paragraphs] = await Promise.all([
        createRuntime(options, threads, addProgress),
        download(options.recognizer, addProgress),
        download(options.vad, addProgress),
        download(options.paragraphs, addProgress),
    ]);
    const { wasm } = runtime;
    let models = 0;
    let session = 0;
    let sentences = null;

    function freeSession() {
        wasm.tinyasr_session_free(session);
        session = 0;
    }

    function dispose() {
        freeSession();
        wasm.tinyasr_free(models);
        models = 0;
        runtime.dispose();
    }

    function openSession() {
        freeSession();
        sentences = new SentenceBuilder(onEvent);
        const code = new TextEncoder().encode(`${language}\0`);
        session = runtime.withBytes(code, (lang) =>
            runtime.checked((error, size) =>
                wasm.tinyasr_session_new(models, lang, wasm.tinyasr_clock(), options.beam, 0, error, size)));
    }

    const readEvents = (pointer) => JSON.parse(runtime.readString(pointer) || "[]");

    try {
        models = runtime.withBytes(recognizer, (asr, asrSize) =>
            runtime.withBytes(vad, (vadPointer, vadSize) =>
                runtime.checked((error, size) => wasm.tinyasr_load(asr, asrSize, vadPointer, vadSize, error, size))));
        runtime.withBytes(paragraphs, (pointer, length) =>
            runtime.checked((error, size) => wasm.tinyasr_set_para(models, pointer, length, error, size)));
        if (runtime.helpers.length > 0) {
            wasm.tinyasr_set_parallel_for(models, wasm.tinyasr_web_parallel_for(), 0, runtime.helpers.length + 1);
        }
        openSession();
    } catch (error) {
        dispose();
        throw error;
    }

    return {
        info: { backend: relaxed ? "wasm (relaxed SIMD)" : "wasm (SIMD)", threads: runtime.helpers.length + 1 },
        async push(samples) {
            const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
            const events = runtime.withBytes(bytes, (pointer) =>
                readEvents(wasm.tinyasr_session_push(session, pointer, samples.length)));
            sentences.handle(events);
        },
        async finish() {
            sentences.handle(readEvents(wasm.tinyasr_session_finish(session)));
            sentences.finish();
        },
        /** Optional extension of the contract: a new session on the loaded model, instead of loading it again. */
        async reset() {
            openSession();
        },
        async close() {
            dispose();
        },
    };
}
