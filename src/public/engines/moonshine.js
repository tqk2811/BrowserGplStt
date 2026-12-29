/** Moonshine streaming models (MIT) on the stock moonshine-wasm build, which has its own VAD and needs threads. */
import "./embind-no-eval.js";
import { assetUrl, fetchAssets, pickThreads } from "./runtime.js";

const SAMPLE_RATE = 16000;

export async function createEngine({ model, onProgress, onEvent, threads }) {
    if (!globalThis.crossOriginIsolated) {
        throw new Error("Moonshine cần trang được cô lập nguồn gốc (COOP/COEP) để dùng SharedArrayBuffer.");
    }
    const { dir, arch, files } = model.options;
    const downloaded = await fetchAssets(files.map((name) => dir + name), onProgress);

    delete navigator.hardwareConcurrency; // the override below, if an earlier engine in this worker left it
    const threadCount = pickThreads(threads);
    // The build starts one worker per logical core and offers no option for it; this only affects our own worker.
    Object.defineProperty(navigator, "hardwareConcurrency", { value: threadCount, configurable: true });

    const [{ default: moonshineFactory }, { Transcriber }, { ModelArch }] = await Promise.all([
        import("../vendor/moonshine/moonshine.mjs"),
        import("../vendor/moonshine/transcriber.js"),
        import("../vendor/moonshine/enums.js"),
    ]);
    const transcriber = await Transcriber.load({
        files: new Map(files.map((name) => [name, downloaded.get(dir + name)])),
        modelArch: ModelArch[arch],
        moduleOptions: {
            locateFile: (name) => assetUrl(`vendor/moonshine/${name}`),
            factory: (args) => moonshineFactory({ ...args, mainScriptUrlOrBlob: assetUrl("engines/moonshine-thread.js") }),
        },
    });
    downloaded.clear();

    function openStream() {
        const stream = transcriber.createStream();
        let nextId = 1;
        let hasPartial = false;
        const showPartial = ({ line }) => {
            const text = line.text.trim();
            if (!line.isComplete && text) {
                hasPartial = true;
                onEvent({ type: "partial", text, start: line.startTime });
            }
        };
        stream.addListener({
            onLineStarted: showPartial,
            onLineTextChanged: showPartial,
            onLineCompleted({ line }) {
                const text = line.text.trim();
                if (text) {
                    onEvent({ type: "final", id: nextId++, text, start: line.startTime, end: line.startTime + line.duration });
                } else if (hasPartial) {
                    onEvent({ type: "partial", text: "", start: line.startTime });
                }
                hasPartial = false;
            },
        });
        stream.start();
        return stream;
    }

    let stream = openStream();
    return {
        async push(samples) {
            stream.addAudio(samples, SAMPLE_RATE);
            // Skips the pass by itself until enough new audio has come in, and spaces passes out on a slow machine.
            stream.transcribe();
        },
        async finish() {
            stream.stop();
        },
        /** Starts a new session on the loaded model. */
        async reset() {
            stream.close();
            stream = openStream();
        },
        async close() {
            stream.close();
            transcriber.close();
        },
        info: { backend: "wasm", threads: threadCount },
    };
}
