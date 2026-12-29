import path from "node:path";
import { MOONSHINE_RELEASE_DIR, unpackMoonshineRelease } from "../moonshine-release.mjs";

// Files of the Moonshine, viet-asr and Whisper engines, installed by ../fetch-assets.mjs.
// Network files are pinned to a Hugging Face commit (or a dated CDN folder for Moonshine) and to a SHA-256.

/** optional: more than about 120 MB for the model, so a failed download is not fatal. */
function group({ model, dest, url, copyFrom, optional = false, files }) {
    return Object.entries(files).map(([name, sha256]) => ({
        ...(url ? { url: url + name } : { copyFrom: copyFrom + name }),
        dest: dest + name,
        sha256,
        model,
        optional,
    }));
}

/** License texts, because whoever hosts the page passes the files on. */
const LICENSES = [
    // Moonshine code and streaming models (MIT; the same file lists other models that are not)
    { url: "https://raw.githubusercontent.com/moonshine-ai/moonshine/d8d8fa29d05ca67441a7719e70099f9f48917a93/LICENSE", dest: "vendor/moonshine/LICENSE", sha256: "fa7d1174dd8af6a7cd280be20b80d10095ed4c19b5b20b61a7715c3ad790dc5f", model: ["moonshine-tiny-streaming-vi"] },
    // ONNX Runtime (MIT)
    { url: "https://raw.githubusercontent.com/microsoft/onnxruntime/6af1a932e2286d5c58166085d24c68783033edee/LICENSE", dest: "vendor/onnxruntime-web/LICENSE", sha256: "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c", model: ["viet-asr-int8", "whisper-tiny", "whisper-base", "whisper-small", "whisper-large-v3-turbo", "phowhisper-tiny", "phowhisper-base", "phowhisper-small"] },
    // Silero VAD (MIT)
    { url: "https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/LICENSE", dest: "models/silero-vad/LICENSE", sha256: "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b", model: ["viet-asr-int8", "whisper-tiny", "whisper-base", "whisper-small", "whisper-large-v3-turbo", "phowhisper-tiny", "phowhisper-base", "phowhisper-small"] },
    // viet-asr (Apache-2.0)
    { url: "https://raw.githubusercontent.com/dangvansam/viet-asr/e580088c8bfd68dcbc321467489c125e8e3dabf3/LICENSE", dest: "models/viet-asr-int8/LICENSE", sha256: "6d462a2d5198e17bbd7c55e3340b789416783a8d47bdbaa18fd3e64e46258ceb", model: ["viet-asr-int8"] },
    // OpenAI Whisper (MIT)
    { url: "https://raw.githubusercontent.com/openai/whisper/86098128c0b4f24f0e2aa2994de830614b474227/LICENSE", dest: "models/whisper-tiny/LICENSE", sha256: "b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d", model: ["whisper-tiny"] },
    { url: "https://raw.githubusercontent.com/openai/whisper/86098128c0b4f24f0e2aa2994de830614b474227/LICENSE", dest: "models/whisper-base/LICENSE", sha256: "b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d", model: ["whisper-base"] },
    { url: "https://raw.githubusercontent.com/openai/whisper/86098128c0b4f24f0e2aa2994de830614b474227/LICENSE", dest: "models/whisper-small/LICENSE", sha256: "b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d", model: ["whisper-small"] },
    { url: "https://raw.githubusercontent.com/openai/whisper/86098128c0b4f24f0e2aa2994de830614b474227/LICENSE", dest: "models/whisper-large-v3-turbo/LICENSE", sha256: "b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d", model: ["whisper-large-v3-turbo"] },
    // PhoWhisper (BSD-3-Clause)
    { url: "https://raw.githubusercontent.com/VinAIResearch/PhoWhisper/b06f1937995cfee75b9e4ad3e2ae0798faf1a562/LICENSE", dest: "models/phowhisper-tiny/LICENSE", sha256: "6ba6977f0a21f70170fac152bb5d7ef9c136ee708007f49efb9a8729883b60cd", model: ["phowhisper-tiny"] },
    { url: "https://raw.githubusercontent.com/VinAIResearch/PhoWhisper/b06f1937995cfee75b9e4ad3e2ae0798faf1a562/LICENSE", dest: "models/phowhisper-base/LICENSE", sha256: "6ba6977f0a21f70170fac152bb5d7ef9c136ee708007f49efb9a8729883b60cd", model: ["phowhisper-base"] },
    { url: "https://raw.githubusercontent.com/VinAIResearch/PhoWhisper/b06f1937995cfee75b9e4ad3e2ae0798faf1a562/LICENSE", dest: "models/phowhisper-small/LICENSE", sha256: "6ba6977f0a21f70170fac152bb5d7ef9c136ee708007f49efb9a8729883b60cd", model: ["phowhisper-small"] },
    // transformers.js (Apache-2.0)
    { copyFrom: "node_modules/@huggingface/transformers/LICENSE", dest: "vendor/transformers/LICENSE", model: ["whisper-tiny", "whisper-base", "whisper-small", "whisper-large-v3-turbo", "phowhisper-tiny", "phowhisper-base", "phowhisper-small"], sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30" },
];

export const ASSETS = [
    LICENSES,
    group({
        model: ["moonshine-tiny-streaming-vi"],
        dest: "vendor/moonshine/",
        copyFrom: MOONSHINE_RELEASE_DIR,
        files: {
            "module.js": "76ac4333a21258c9d80cf27a0d7804865e8fe56314fd31baf20cf286d77d3534",
            "transcriber.js": "7d18f6123a3a69a10a687c86662b3aa93748a27c95b26dc2f562ea34fe3f30d0",
            "stream.js": "443a90c0fa92f4a75d85015f9c109ab48f4201b7546bccae0749111a885fd21b",
            "events.js": "2dd5076fcc75d27d531df3de86e3fe4829e98cb39a9e9214b252ac7b10923faa",
            "enums.js": "89be6ff36e482d1e7513a6e9f9b6929ff865ab0fd265ab408511f55f6066cafa",
            "errors.js": "1f3abb56d6d28213adbb3f45e2c59eafecb48302d1e1a95164cdcb10c03576e0",
            "types.js": "7fb0bd0c6e9168b3f8b637e9267d799a570c2fb333a7fbdd69c0b067da7e2b85",
            "asset-downloader.js": "1887c3895d4d05aefacd9c7d0ca638c3b209c30de537fe65cd56595ff732d42e",
            "moonshine.mjs": "c6d8f8df6358e6cc10695774c497d74b8a9c8e6a7f9d7cae7a5e364db29b28a8",
            "moonshine.wasm": "aeb17e8b7f614796998bfb8ecaffbabf66366cb9faab9ca4de5ef39b95155830",
        },
    }),
    group({
        model: ["moonshine-tiny-streaming-vi"],
        dest: "models/moonshine-tiny-streaming-vi/",
        url: "https://download.moonshine.ai/model/tiny-streaming-vi/quantized_26_08_24/",
        files: {
            "adapter.ort": "8351344095ce2e7e8dca7a932c102c7976fd5031d9f50946c05fe4e8ea520cab",
            "cross_kv.ort": "0a245cc6b617f9c3a2aebe3ba5e4e12dc6118750fb7e478ccb95fe629abe56cf",
            "decoder_kv.ort": "b398871f7668c667f9853758e1bd5ffb77d1ddf72f90ae73ecd4b1f05b3df1d9",
            "encoder.ort": "4774270b09a51af0bc7d7a6f5d687aa832ef6ca049ea965ba0ca23f965f3f3dd",
            "frontend.model.ort": "fb8c8ae3cbc72f28e56a6f7577440b4e41e41a86b183d50ebd3d35215b712a7d",
            "frontend.weights.ort": "beb51a94a57cb33ea740c23d7841ca2855e39fd9df7468a407dfd5eea471d8ca",
            "streaming_config.json": "d31afd7c2dd5ee9ae3fa232312c5b42cb3e4fe1c6e9c53d885f2bea63023790a",
            "tokenizer.bin": "004723b832413eca43dc95f5c1e14311fa78206f81e6bf99ce0e561c657ab209",
        },
    }),
    group({
        model: ["viet-asr-int8", "whisper-tiny", "whisper-base", "whisper-small", "phowhisper-tiny", "phowhisper-base", "phowhisper-small", "whisper-large-v3-turbo"],
        dest: "vendor/onnxruntime-web/",
        copyFrom: "node_modules/onnxruntime-web/dist/",
        files: {
            "ort.wasm.min.mjs": "c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234",
            "ort-wasm-simd-threaded.mjs": "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3",
            "ort-wasm-simd-threaded.wasm": "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
        },
    }),
    [{
        url: "https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx",
        dest: "models/silero-vad/silero_vad_v5.onnx",
        sha256: "a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808",
        model: ["viet-asr-int8", "whisper-tiny", "whisper-base", "whisper-small", "phowhisper-tiny", "phowhisper-base", "phowhisper-small", "whisper-large-v3-turbo"],
        optional: false,
    }],
    group({
        model: ["viet-asr-int8"],
        dest: "models/viet-asr-int8/",
        url: "https://huggingface.co/coflar-ai/viet-asr/resolve/49150f8afd7d27527420fd172ae84d965e1b55d4/int8/",
        files: {
            "encoder.int8.onnx": "571b7801b887b1ec65630ef3adcf6c3fed610ccdaf4b8c4f8af9d2bbe558331d",
            "decoder.int8.onnx": "7158b5a057fc56a03df5a95ebc5307d5a58bd67c3180b80c4068056104a9d41c",
            "joiner.int8.onnx": "857ed7495ac0d7b109fe881a45ed56e0b54de279adc35c9364bfc721358f599a",
            "tokens.txt": "bcf511255ff5a63c6572885accac84265203fba0be304b7243cb912c3975d1e4",
        },
    }),
    group({
        model: ["whisper-tiny", "whisper-base", "whisper-small", "phowhisper-tiny", "phowhisper-base", "phowhisper-small", "whisper-large-v3-turbo"],
        dest: "vendor/transformers/",
        copyFrom: "node_modules/@huggingface/transformers/dist/",
        files: {
            "transformers.min.js": "18d9d80795bc14f6ff6e31809c83213a3b851d61b59a259ffa4e1de835729f56",
        },
    }),
    group({
        model: ["whisper-tiny", "whisper-base", "whisper-small", "phowhisper-tiny", "phowhisper-base", "phowhisper-small", "whisper-large-v3-turbo"],
        dest: "vendor/onnxruntime-web/",
        copyFrom: "node_modules/onnxruntime-web/dist/",
        files: {
            "ort-wasm-simd-threaded.asyncify.mjs": "59cf781530e1a16df2a291d78798e3ec1152467edaec402d6f9599d85047c302",
            "ort-wasm-simd-threaded.asyncify.wasm": "ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec",
        },
    }),
    group({
        model: ["whisper-tiny"],
        dest: "models/whisper-tiny/",
        url: "https://huggingface.co/Xenova/whisper-tiny/resolve/5332fcc35e32a33b86612b9a57a89be7906102b1/",
        files: {
            "config.json": "2b2e4e519084e0ea028b19b153f95202735a971870d6844aa26e559edd292e94",
            "generation_config.json": "68ac791fcb4999461a313472125042934656240ba1cba7d1c2627fcbb19ac24c",
            "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
            "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
            "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
            "onnx/encoder_model.onnx": "39e81b6c86a5b2b4beda1bb3145486a769d594801f780a66cad1ae72c7ad2c5e",
            "onnx/decoder_model_merged_quantized.onnx": "6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0",
        },
    }),
    group({
        model: ["whisper-base"],
        dest: "models/whisper-base/",
        url: "https://huggingface.co/Xenova/whisper-base/resolve/64da57285918e20ea79ea5c88eed7197933abaa8/",
        optional: true,
        files: {
            "config.json": "d1d347fdb422e6347c2f843a90d375aa67ea3f4b3e20d2c3075f9a9f6243685b",
            "generation_config.json": "3bba359e33fdd6dc1c10f71846a477d339b0242f462f70ea1dd73274caa38d05",
            "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
            "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
            "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
            "onnx/encoder_model_quantized.onnx": "3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9",
            "onnx/decoder_model_merged_quantized.onnx": "a6beb6baabb66f00b6a686d828c95ffca6146d51900cbad0266cad38f64cf861",
        },
    }),
    group({
        model: ["whisper-small"],
        dest: "models/whisper-small/",
        url: "https://huggingface.co/Xenova/whisper-small/resolve/2d67713f236afa48a18992566e7647f6ca848e13/",
        optional: true,
        files: {
            "config.json": "5a6429d21d7a3379dd0861b74510f9f7076f32b563bffc9fcb072482d55ab3be",
            "generation_config.json": "0b7407a4e53a677f826e03c75d409e6f830663932bf43dda3b08c5efa2223279",
            "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
            "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
            "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
            "onnx/encoder_model_quantized.onnx": "969f5ac12974340386bf7a02ea6626003e5e2dee396ffc6ab0eec282bf55ba06",
            "onnx/decoder_model_merged_quantized.onnx": "fcfc6100dc7339e7507e10f8b274350be7c4f8d8b575f0293f94cc0e156d6d24",
        },
    }),
    group({
        model: ["phowhisper-tiny"],
        dest: "models/phowhisper-tiny/",
        url: "https://huggingface.co/pdnhan/PhoWhisper-tiny-mobile/resolve/94387497e1a2a1e9c2c5803914d7a7163c9ccc07/",
        files: {
            "config.json": "c10160dd7cfb07a6ff15164ee32fe753d09b2a270279d07d7944b367dd970577",
            "generation_config.json": "a6594ba1304aa2bbdd5da2722055c4997376d2bebbcc55741c8736a02bda5ac2",
            "preprocessor_config.json": "994838f1fa6462c8b9b3c90edada831f11f3dd8b4664634e18f4694d005c9dbf",
            "tokenizer.json": "ef1cbdefa54ee88b08dccac83fc994fa69e45988abf0f46fecfeb2e08ac9e306",
            "tokenizer_config.json": "3787af30e85253cc6b302ba0f92bda141499488e48f9b0fed96d68b9df86f978",
            "onnx/encoder_model.onnx": "f1ceaa57ff91f20ef032ffac2d4cdb60021c639e783128f4992f7ad4e742b6b2",
            "onnx/decoder_model_merged_quantized.onnx": "5849d47d2fa8655ba9ae3860b12049032cc6cfc8058e5a34b9a91071d18e1901",
        },
    }),
    group({
        model: ["phowhisper-base"],
        dest: "models/phowhisper-base/",
        url: "https://huggingface.co/pdnhan/PhoWhisper-base-mobile/resolve/ef956ddf7eb00756538e1bbe25bea6ca03195f23/",
        optional: true,
        files: {
            "config.json": "649c6adb1bf0ed12c5ba02d89b8320d1bd49e15c0b732be599eaa257b33d6160",
            "generation_config.json": "adaad108fb6c3f2f8366d539747a236096ec5d15cde8b87e8bbc747d0460e478",
            "preprocessor_config.json": "994838f1fa6462c8b9b3c90edada831f11f3dd8b4664634e18f4694d005c9dbf",
            "tokenizer.json": "ef1cbdefa54ee88b08dccac83fc994fa69e45988abf0f46fecfeb2e08ac9e306",
            "tokenizer_config.json": "6d058d44aeebbeac1763819766b49a25a1e4fa21bb92a3c98abfba5b7e33c2cd",
            "onnx/encoder_model_quantized.onnx": "e277fe5bbf55fc434edce192c57b049124805f474687a13396035566904eaddd",
            "onnx/decoder_model_merged_quantized.onnx": "5037ae417dd1b6387d15a0785f567db493bde230ba3f03352a827ff9246c9797",
        },
    }),
    group({
        model: ["phowhisper-small"],
        dest: "models/phowhisper-small/",
        url: "https://huggingface.co/pdnhan/PhoWhisper-small-mobile/resolve/9b0cc3c44a701d6107b5ad0052e5546626e41bad/",
        optional: true,
        files: {
            "config.json": "a1ecaf6a781e5d05a1b4f6dcf9971b9f879cc23d5b620f6ea5762ae496ac495a",
            "generation_config.json": "6977c006a77ac93dacd412379d7dfa2376589a4b73e985d8ad9121e04fcbbe1e",
            "preprocessor_config.json": "994838f1fa6462c8b9b3c90edada831f11f3dd8b4664634e18f4694d005c9dbf",
            "tokenizer.json": "ef1cbdefa54ee88b08dccac83fc994fa69e45988abf0f46fecfeb2e08ac9e306",
            "tokenizer_config.json": "3787af30e85253cc6b302ba0f92bda141499488e48f9b0fed96d68b9df86f978",
            "onnx/encoder_model_quantized.onnx": "59994c14fb3e9523e1b518ffd2d9eb2152c8c6c8743bf22d8bd8adcb5870ae2f",
            "onnx/decoder_model_merged_quantized.onnx": "c524f278845ec1fdc157f5c0fc6b05a541f90ca11d9f6362c2e63dc78168e09c",
        },
    }),
    group({
        model: ["whisper-large-v3-turbo"],
        dest: "models/whisper-large-v3-turbo/",
        url: "https://huggingface.co/onnx-community/whisper-large-v3-turbo/resolve/20ccdf3fb3c2a33b7f66a4da0ce50b4b1c2db0c0/",
        optional: true,
        files: {
            "config.json": "35cd83669f75bc2867f3b3a4461850392d5e308cd6ea951c3700539883c28df1",
            "generation_config.json": "16f95291d2f47c944d3c2b19390bba7965666555c1ea2a0bdc850d1fab45612f",
            "preprocessor_config.json": "7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711",
            "tokenizer.json": "6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca",
            "tokenizer_config.json": "844b642c73a91359722f47b35705f7174686df33d252695d8572cf9ac03a6389",
            "onnx/encoder_model_q4f16.onnx": "aafd3383f1aa372db0825a885730ebbbae7e34871ec0460428663c69641a63d0",
            "onnx/decoder_model_merged_q4f16.onnx": "45981cdd958a4c8e1447839850d2e6e27e30974ccbe31b4a1e5ebe9ad8965a5f",
        },
    }),
].flat();

/** Called by fetch-assets.mjs with the assets it is about to install. */
export async function prepare(selected) {
    const names = selected.filter((asset) => asset.copyFrom?.startsWith(MOONSHINE_RELEASE_DIR)).map((asset) => path.basename(asset.copyFrom));
    if (names.length > 0) {
        // Without the archive only the files of this one engine are reported as missing.
        await unpackMoonshineRelease(names).catch((error) => console.error(`Moonshine: ${error.message}`));
    }
}
