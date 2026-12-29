import assert from "node:assert/strict";
import { test } from "node:test";
import { detokenize, parseTokens } from "../public/engines/transducer.js";
import { cleanTranscript, collapseLoops, endsInLoop } from "../public/engines/whisper-text.js";
import { MOONSHINE_MODELS } from "../public/engines/moonshine.models.js";
import { VIETASR_MODELS } from "../public/engines/vietasr.models.js";
import { WHISPER_MODELS } from "../public/engines/whisper.models.js";
import { ASSETS } from "../scripts/assets.d/engines.mjs";

test("tokens and byte units become text", () => {
    const tokens = parseTokens("<blk> 0\r\n\u2581xin 1\r\nch 2\r\n\u00e0o 3\r\n<0xE1> 4\r\n<0xBA> 5\r\n<0xBF> 6\r\n");
    assert.equal(tokens.length, 7);
    assert.equal(detokenize([1, 0, 2, 3, 4, 5, 6].map((id) => tokens[id])), "xinch\u00e0o\u1ebf");
    assert.equal(detokenize(["\u2581A", "\u2581", "\u2581b", "."]), "A b.");
    assert.equal(detokenize([]), "");
});

test("token loops are found, ordinary repetition is not", () => {
    assert.ok(endsInLoop(Array(12).fill(7)));
    assert.ok(endsInLoop([1, 2, 3, ...Array(4).fill([5, 6, 7]).flat()]));
    assert.ok(!endsInLoop([5, 5, 5, 5]));
    assert.ok(!endsInLoop([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]));
    assert.ok(!endsInLoop([...Array(4).fill([5, 6, 7]).flat(), 9]));
});

test("looped words are written once", () => {
    assert.equal(collapseLoops("Tôi đi, tôi đi, tôi đi, tôi đi, về nhà."), "Tôi đi, về nhà.");
    assert.equal(collapseLoops("không không không được"), "không không không được");
    assert.equal(collapseLoops(""), "");
});

test("invented text is dropped, real text stays", () => {
    assert.equal(cleanTranscript("Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những video hấp dẫn", 9), "");
    assert.equal(cleanTranscript("Cảm ơn các bạn đã theo dõi và hẹn gặp lại các bạn", 0.3), "");
    assert.equal(cleanTranscript(" Cảm ơn các bạn đã theo dõi. ", 1.6), "Cảm ơn các bạn đã theo dõi.");
    assert.equal(cleanTranscript("...", 2), "");
    assert.equal(cleanTranscript("văn hóa và bộ lạc unk.", 2), "văn hóa và bộ lạc.");
    assert.equal(cleanTranscript("unk đi chunk về", 2), "đi chunk về");
});

test("every file an engine asks for is in the asset list", () => {
    const wanted = (id) => new Set(ASSETS.filter((asset) => asset.model.includes(id)).map((asset) => asset.dest));
    for (const { id, options } of MOONSHINE_MODELS) {
        options.files.forEach((name) => assert.ok(wanted(id).has(options.dir + name), name));
    }
    for (const { id, options } of VIETASR_MODELS) {
        const { dir, ...names } = options;
        Object.values(names).forEach((name) => assert.ok(wanted(id).has(dir + name), name));
    }
    const suffix = { fp32: "", q8: "_quantized", q4f16: "_q4f16" };
    for (const { id, options } of WHISPER_MODELS) {
        for (const part of ["encoder_model", "decoder_model_merged"]) {
            assert.ok(wanted(id).has(`models/${options.dir}/onnx/${part}${suffix[options.dtype[part]]}.onnx`), id);
        }
    }
});

test("assets are pinned, and one destination has one source", () => {
    const seen = new Set();
    for (const asset of ASSETS) {
        assert.match(asset.sha256, /^[0-9a-f]{64}$/);
        assert.ok(!seen.has(asset.dest), asset.dest);
        seen.add(asset.dest);
        if (asset.url?.includes("huggingface.co")) {
            assert.match(asset.url, /\/resolve\/[0-9a-f]{40}\//);
        }
    }
});
