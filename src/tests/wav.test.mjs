import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav, toInt16 } from "../public/wav.js";

test("writes a mono 16-bit file", async () => {
    const bytes = new DataView(await new Blob(encodeWav([toInt16(Float32Array.of(0, 1)), toInt16(Float32Array.of(-1, 2))], 16000)).arrayBuffer());
    assert.equal(bytes.byteLength, 44 + 8);
    assert.equal(bytes.getUint32(4, true), 36 + 8);
    assert.equal(bytes.getUint32(24, true), 16000);
    assert.equal(bytes.getUint32(40, true), 8);
    assert.deepEqual([44, 46, 48, 50].map((at) => bytes.getInt16(at, true)), [0, 32767, -32768, 32767]);
});
