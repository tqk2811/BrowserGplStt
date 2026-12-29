const VENDOR = "/vendor/tinyasr/";
const MODELS_DIR = "/models/tinyasr/";

export const TINYASR_MODELS = [
    {
        id: "tinyasr-vi",
        label: "TinyASR tiếng Việt",
        engine: "tinyasr",
        license: "GPL-3.0-or-later",
        // vi.tzf.gz + silero_vad.onnx.gz + tinypar.tpar.gz + one wasm build
        approxBytes: 40_381_000,
        languages: ["vi"],
        punctuation: true,
        streaming: "native",
        requires: [],
        options: {
            wasm: {
                threaded: [`${VENDOR}tinyasr-mt-relaxed.wasm`, `${VENDOR}tinyasr-mt.wasm`],
                single: [`${VENDOR}tinyasr-relaxed.wasm`, `${VENDOR}tinyasr.wasm`],
            },
            recognizer: `${MODELS_DIR}vi.tzf.gz`,
            vad: `${MODELS_DIR}silero_vad.onnx.gz`,
            paragraphs: `${MODELS_DIR}tinypar.tpar.gz`,
            // Width of the full-context search. 1 (greedy) is what the upstream page uses in browsers.
            beam: 1,
        },
    },
];
