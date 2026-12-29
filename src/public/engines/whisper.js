/** Whisper and PhoWhisper through transformers.js, on local weights only, made live by the shared segmenter. */
import { SpeechSegmenter } from "../audio/segmenter.js";
import { SileroVad } from "../audio/vad.js";
import { cachedFetch } from "../model-cache.js";
import { VAD_MODEL, assetUrl, fetchAssets, loadOrt, pickThreads } from "./runtime.js";
import { cleanTranscript, endsInLoop } from "./whisper-text.js";

const SAMPLE_RATE = 16000;
/** The decoder has 448 positions, some of them taken by the prompt. */
const MAX_TOKENS = 440;
const TOKENS_PER_SECOND = 16;

async function loadTransformers(threads) {
    const transformers = await import("../vendor/transformers/transformers.min.js");
    const { env } = transformers;
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    // A path, not a URL: transformers.js takes every http(s) address for a remote model.
    env.localModelPath = new URL(assetUrl("models/")).pathname;
    env.fetch = cachedFetch; // keeps the files itself, by hash, so the library must not keep them again
    env.useBrowserCache = false;
    env.useWasmCache = false;
    Object.assign(env.backends.onnx.wasm, {
        numThreads: threads,
        wasmPaths: {
            mjs: assetUrl("vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs"),
            wasm: assetUrl("vendor/onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm"),
        },
    });
    return transformers;
}

async function requireWebGpu(dtype) {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) {
        throw new Error("Trình duyệt này không có WebGPU.");
    }
    if (Object.values(dtype).some((name) => name.endsWith("f16")) && !adapter.features.has("shader-f16")) {
        throw new Error("Card đồ hoạ này không hỗ trợ số thực 16 bit (shader-f16) mà model cần.");
    }
}

/** transformers.js reports each file apart; the page wants one total. */
function totalProgress(onProgress) {
    const files = new Map();
    return ({ status, file, loaded, total }) => {
        if (status !== "progress") {
            return;
        }
        files.set(file, { loaded, total });
        const all = [...files.values()];
        onProgress({
            loaded: all.reduce((sum, f) => sum + f.loaded, 0),
            total: all.reduce((sum, f) => sum + f.total, 0),
            file,
        });
    };
}

export async function createEngine({ model, language, onProgress, onEvent, threads }) {
    const { dir, device, dtype } = model.options;
    if (device === "webgpu") {
        await requireWebGpu(dtype);
    }
    const threadCount = pickThreads(threads);
    const transformers = await loadTransformers(threadCount);
    const { AutoProcessor, StoppingCriteria, WhisperForConditionalGeneration } = transformers;

    class StopOnLoop extends StoppingCriteria {
        _call(batch) {
            return batch.map((ids) => endsInLoop(ids));
        }
    }

    const vadBytes = (await fetchAssets([VAD_MODEL])).get(VAD_MODEL);
    const vadOrt = await loadOrt(1);
    const vad = await SileroVad.create(vadOrt, vadBytes);
    const processor = await AutoProcessor.from_pretrained(dir);
    const whisper = await WhisperForConditionalGeneration.from_pretrained(dir, {
        device,
        dtype,
        progress_callback: totalProgress(onProgress),
    });

    async function decode(samples, { voicedSec }) {
        const { input_features } = await processor(samples);
        const output = await whisper.generate({
            inputs: input_features,
            language: model.languages.includes(language) ? language : model.languages[0],
            task: "transcribe",
            max_new_tokens: Math.min(MAX_TOKENS, Math.ceil(24 + (samples.length / SAMPLE_RATE) * TOKENS_PER_SECOND)),
            stopping_criteria: new StopOnLoop(),
        });
        const [text] = processor.batch_decode(output, { skip_special_tokens: true });
        input_features.dispose();
        output.dispose();
        return cleanTranscript(text, voicedSec);
    }

    const newSegmenter = () => new SpeechSegmenter({ vad, decode, onEvent });
    let segmenter = newSegmenter();
    return {
        push: (samples) => segmenter.push(samples),
        finish: () => segmenter.finish(),
        /** Starts a new session on the loaded model. */
        async reset() {
            await segmenter.close();
            vad.reset();
            segmenter = newSegmenter();
        },
        async close() {
            await segmenter.close();
            await vad.close();
            await whisper.dispose();
        },
        info: { backend: device, threads: threadCount },
    };
}
