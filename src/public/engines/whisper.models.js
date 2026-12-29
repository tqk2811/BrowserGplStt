/** Catalogue entries of the Whisper engine; entry shape: docs/Design-vi.md. */

/**
 * File precision per part, as transformers.js names it. The int8 encoder costs the tiny models a lot of accuracy
 * (PhoWhisper Tiny on 20 FLEURS clips: 25.8% word errors against 18.9%); on Base it makes no difference.
 */
const INT8 = { encoder_model: "q8", decoder_model_merged: "q8" };
const INT8_DECODER = { encoder_model: "fp32", decoder_model_merged: "q8" };
const INT4_FP16 = { encoder_model: "q4f16", decoder_model_merged: "q4f16" };

const MULTILINGUAL = ["vi", "en"];

function whisper({ id, label, approxBytes, license, languages = MULTILINGUAL, requires = [], device = "wasm", dtype = INT8 }) {
    return {
        id,
        label,
        engine: "whisper",
        license,
        approxBytes,
        languages,
        punctuation: true,
        streaming: "segment",
        requires,
        // dir is relative to models/.
        options: { dir: id, device, dtype },
    };
}

export const WHISPER_MODELS = [
    whisper({ id: "whisper-tiny", label: "OpenAI Whisper Tiny (đa ngữ, chạy tại máy)", license: "MIT / Apache-2.0", dtype: INT8_DECODER, approxBytes: 113_000_000 }),
    whisper({ id: "whisper-base", label: "OpenAI Whisper Base (đa ngữ, chạy tại máy)", license: "MIT / Apache-2.0", approxBytes: 126_000_000 }),
    whisper({ id: "whisper-small", label: "OpenAI Whisper Small (đa ngữ, chạy tại máy, nặng)", license: "MIT / Apache-2.0", approxBytes: 298_000_000 }),
    whisper({ id: "phowhisper-tiny", label: "PhoWhisper Tiny (VinAI, chỉ tiếng Việt)", license: "BSD-3-Clause", languages: ["vi"], dtype: INT8_DECODER, approxBytes: 133_000_000 }),
    whisper({ id: "phowhisper-base", label: "PhoWhisper Base (VinAI, chỉ tiếng Việt)", license: "BSD-3-Clause", languages: ["vi"], approxBytes: 156_000_000 }),
    whisper({ id: "phowhisper-small", label: "PhoWhisper Small (VinAI, chỉ tiếng Việt, nặng)", license: "BSD-3-Clause", languages: ["vi"], approxBytes: 344_000_000 }),
    whisper({
        id: "whisper-large-v3-turbo",
        label: "OpenAI Whisper Large v3 Turbo (đa ngữ, cần WebGPU, rất nặng)",
        license: "MIT",
        approxBytes: 613_000_000,
        requires: ["webgpu"],
        device: "webgpu",
        dtype: INT4_FP16,
    }),
];
