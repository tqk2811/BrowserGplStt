/** viet-asr (Apache-2.0): an offline Zipformer2 transducer made live by the shared segmenter. */
import { SpeechSegmenter } from "../audio/segmenter.js";
import { SileroVad } from "../audio/vad.js";
import { VAD_MODEL, fetchAssets, loadOrt, pickThreads } from "./runtime.js";
import { TransducerRecognizer, parseTokens } from "./transducer.js";

export async function createEngine({ model, onProgress, onEvent, threads }) {
    const { dir, ...names } = model.options;
    const paths = Object.fromEntries(Object.entries(names).map(([role, name]) => [role, dir + name]));
    const files = await fetchAssets([VAD_MODEL, ...Object.values(paths)], onProgress);
    const threadCount = pickThreads(threads);
    const ort = await loadOrt(threadCount);
    const open = async (path) => {
        const session = await ort.InferenceSession.create(files.get(path), { executionProviders: ["wasm"] });
        files.delete(path);
        return session;
    };
    // One at a time: ONNX Runtime Web cannot initialise sessions concurrently.
    const vad = new SileroVad(ort, await open(VAD_MODEL));
    const recognizer = new TransducerRecognizer({
        ort,
        encoder: await open(paths.encoder),
        decoder: await open(paths.decoder),
        joiner: await open(paths.joiner),
        tokens: parseTokens(new TextDecoder().decode(files.get(paths.tokens))),
    });
    const newSegmenter = () => new SpeechSegmenter({ vad, decode: (samples) => recognizer.transcribe(samples), onEvent });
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
            await recognizer.close();
        },
        info: { backend: "wasm", threads: threadCount },
    };
}
