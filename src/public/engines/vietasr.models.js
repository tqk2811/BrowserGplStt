/** Catalogue entries of the viet-asr engine; entry shape: docs/Design-vi.md. */
export const VIETASR_MODELS = [
    {
        id: "viet-asr-int8",
        label: "viet-asr Zipformer int8 (chỉ tiếng Việt, có dấu câu)",
        engine: "vietasr",
        license: "Apache-2.0",
        approxBytes: 98_900_000,
        languages: ["vi"],
        punctuation: true,
        streaming: "segment",
        requires: [],
        options: {
            dir: "models/viet-asr-int8/",
            encoder: "encoder.int8.onnx",
            decoder: "decoder.int8.onnx",
            joiner: "joiner.int8.onnx",
            tokens: "tokens.txt",
        },
    },
];
