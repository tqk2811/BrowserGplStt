import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheKey } from "../public/model-cache.js";

const root = new URL("https://stt.example.com/");
const versions = { "models/a/x.onnx": "11" };

test("a listed file is kept under its hash", () => {
    assert.equal(cacheKey("/models/a/x.onnx", versions, root), "https://stt.example.com/models/a/x.onnx?sha256=11");
    assert.equal(cacheKey("https://stt.example.com/models/a/x.onnx", versions, root), "https://stt.example.com/models/a/x.onnx?sha256=11");
});

test("other files, other sites and a site without versions are not kept", () => {
    assert.equal(cacheKey("/models/a/y.onnx", versions, root), null);
    assert.equal(cacheKey("https://other.example.com/models/a/x.onnx", versions, root), null);
    assert.equal(cacheKey("/models/a/x.onnx", null, root), null);
});
