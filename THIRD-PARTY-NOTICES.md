# Third-party models and libraries

This project is GPL-3.0-or-later ([LICENSE](LICENSE)). The files below are not in the repository:
`src/scripts/fetch-assets.mjs` downloads them, pinned to the versions in [src/scripts/assets.d](src/scripts/assets.d), and
puts the license texts next to them, so a published site carries both. A new model or library needs a row here.

## Models

| Model | License | Weights from | License text in `src/public/` |
|---|---|---|---|
| TinyASR Vietnamese (with its Silero VAD and paragraph model) | GPL-3.0-or-later, with an additional permission for app stores | [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr) | `vendor/tinyasr/LICENSE`, `vendor/tinyasr/LICENSE-EXCEPTION.md` |
| Moonshine Tiny Streaming Vietnamese | MIT (the older non-streaming Vietnamese models are non-commercial and not used) | [moonshine-ai/moonshine](https://github.com/moonshine-ai/moonshine) | `vendor/moonshine/LICENSE` |
| viet-asr int8 | Apache-2.0 | [coflar-ai/viet-asr](https://huggingface.co/coflar-ai/viet-asr) | `models/viet-asr-int8/LICENSE` |
| PhoWhisper Tiny, Base, Small | BSD-3-Clause, by VinAI | converted by [pdnhan](https://huggingface.co/pdnhan) from [VinAIResearch/PhoWhisper](https://github.com/VinAIResearch/PhoWhisper) | `models/phowhisper-*/LICENSE` |
| Whisper Tiny, Base, Small | MIT, by OpenAI; the conversion is marked Apache-2.0 | converted by [Xenova](https://huggingface.co/Xenova) from [openai/whisper](https://github.com/openai/whisper) | `models/whisper-*/LICENSE` |
| Whisper Large v3 Turbo | MIT, by OpenAI | [onnx-community/whisper-large-v3-turbo](https://huggingface.co/onnx-community/whisper-large-v3-turbo) | `models/whisper-large-v3-turbo/LICENSE` |
| Silero VAD (cuts sentences for viet-asr and the Whisper models) | MIT | [onnx-community/silero-vad](https://huggingface.co/onnx-community/silero-vad) | `models/silero-vad/LICENSE` |

## Libraries

| Library | License | License text in `src/public/` |
|---|---|---|
| [TinyASR](https://github.com/dkaraush/tinyasr) WebAssembly | GPL-3.0-or-later | `vendor/tinyasr/LICENSE` |
| [Moonshine](https://github.com/moonshine-ai/moonshine) WebAssembly | MIT | `vendor/moonshine/LICENSE` |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | MIT | `vendor/onnxruntime-web/LICENSE` |
| [Transformers.js](https://github.com/huggingface/transformers.js) | Apache-2.0 | `vendor/transformers/LICENSE` |
