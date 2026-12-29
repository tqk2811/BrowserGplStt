import assert from "node:assert/strict";
import test from "node:test";
import { Chunker, Resampler } from "../public/audio/resampler.js";

const tone = (frequency, rate, sec = 1) => Float32Array.from({ length: Math.round(rate * sec) }, (_, i) => Math.sin(2 * Math.PI * frequency * i / rate));
const rms = (samples) => Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
const middle = (samples) => samples.subarray(1000, samples.length - 1000);

function resample(samples, from, to, blockSize = samples.length) {
    const resampler = new Resampler(from, to);
    const parts = [];
    for (let i = 0; i < samples.length; i += blockSize) {
        parts.push(resampler.push(samples.subarray(i, i + blockSize)));
    }
    parts.push(resampler.flush());
    return Float32Array.from(parts.flatMap((part) => [...part]));
}

for (const rate of [48000, 44100, 22050, 8000]) {
    test(`keeps speech frequencies, time and length from ${rate} Hz`, () => {
        const output = resample(tone(1000, rate), rate, 16000);
        assert.equal(output.length, 16000);
        const expected = tone(1000, 16000);
        const error = middle(output.map((v, i) => v - expected[i]));
        assert.ok(rms(error) < 1e-3, `error ${rms(error)}`);
    });
}

test("removes what 16 kHz cannot hold instead of folding it back", () => {
    for (const frequency of [9000, 12000, 15500, 20000]) {
        const output = middle(resample(tone(frequency, 48000), 48000, 16000));
        assert.ok(rms(output) < 1e-3, `${frequency} Hz leaves ${rms(output)}`);
    }
});

test("gives the same output however the input is cut", () => {
    const input = tone(440, 44100, 0.3);
    assert.deepEqual(resample(input, 44100, 16000, 128), resample(input, 44100, 16000));
});

test("passes equal rates through and refuses nonsense", () => {
    const input = tone(440, 16000, 0.1);
    assert.deepEqual(resample(input, 16000, 16000, 128), input);
    assert.throws(() => new Resampler(0, 16000));
});

test("chunker gives equal blocks and then the rest", () => {
    const chunker = new Chunker(4);
    const input = Float32Array.from({ length: 10 }, (_, i) => i);
    const chunks = [...chunker.push(input.subarray(0, 3)), ...chunker.push(input.subarray(3))];
    assert.deepEqual(chunks.map((c) => [...c]), [[0, 1, 2, 3], [4, 5, 6, 7]]);
    assert.deepEqual([...chunker.flush()], [8, 9]);
    assert.equal(chunker.flush(), null);
});
