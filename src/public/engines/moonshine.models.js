/** Catalogue entries of the Moonshine engine; entry shape: docs/Design-vi.md. */
export const MOONSHINE_MODELS = [
    {
        id: "moonshine-tiny-streaming-vi",
        label: "Moonshine Tiny Streaming tiếng Việt (34 triệu tham số)",
        engine: "moonshine",
        license: "MIT",
        approxBytes: 45_700_000,
        languages: ["vi"],
        punctuation: false,
        streaming: "native",
        requires: ["crossOriginIsolated"],
        options: {
            dir: "models/moonshine-tiny-streaming-vi/",
            arch: "TinyStreaming",
            files: [
                "adapter.ort",
                "cross_kv.ort",
                "decoder_kv.ort",
                "encoder.ort",
                "frontend.model.ort",
                "frontend.weights.ort",
                "streaming_config.json",
                "tokenizer.bin",
            ],
        },
    },
];
