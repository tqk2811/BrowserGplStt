import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import * as ort from "onnxruntime-web";
import { KaldiFbank } from "../public/audio/fbank.js";
import { SpeechSegmenter } from "../public/audio/segmenter.js";
import { SileroVad, VAD_FRAME } from "../public/audio/vad.js";

const RATE = 16000;

test("fbank: frame count follows snip_edges=false", () => {
    const fbank = new KaldiFbank();
    assert.deepEqual([79, 80, 160, 239, 240, RATE].map((n) => fbank.numFrames(n)), [0, 1, 1, 1, 2, 100]);
});

test("fbank: silence hits the floor, a tone peaks in its own mel bin", () => {
    const fbank = new KaldiFbank();
    const silent = fbank.compute(new Float32Array(RATE / 10));
    assert.ok(silent.data.every((v) => Math.abs(v - Math.log(1.1920928955078125e-7)) < 1e-6));

    const hz = 1000;
    const tone = Float32Array.from({ length: RATE / 2 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE));
    const { data } = fbank.compute(tone);
    const row = [...data.subarray(25 * 80, 26 * 80)];
    const mel = (f) => 1127 * Math.log(1 + f / 700);
    const expected = Math.round((mel(hz) - mel(20)) / ((mel(7600) - mel(20)) / 81)) - 1;
    assert.ok(Math.abs(row.indexOf(Math.max(...row)) - expected) <= 1);
});

test("fbank: matches a direct DFT of the same definition", () => {
    const fbank = new KaldiFbank();
    let seed = 1;
    const noise = Float32Array.from({ length: 1600 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.2);
    const { data } = fbank.compute(noise);
    const start = 5 * 160 + 80 - 200;
    const raw = [...noise.subarray(start, start + 400)];
    const mean = raw.reduce((a, b) => a + b) / 400;
    const centred = raw.map((v) => v - mean);
    const frame = centred.map((v, i) => (v - 0.97 * centred[Math.max(0, i - 1)]) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399)) ** 0.85);
    const mel = (f) => 1127 * Math.log(1 + f / 700);
    const delta = (mel(7600) - mel(20)) / 81;
    for (const bin of [0, 10, 40, 79]) {
        let energy = 0;
        for (let k = 0; k < 256; k++) {
            const weight = 1 - Math.abs(mel((k * RATE) / 512) - (mel(20) + (bin + 1) * delta)) / delta;
            if (weight > 0) {
                let re = 0;
                let im = 0;
                frame.forEach((v, i) => {
                    re += v * Math.cos((2 * Math.PI * k * i) / 512);
                    im -= v * Math.sin((2 * Math.PI * k * i) / 512);
                });
                energy += weight * (re * re + im * im);
            }
        }
        assert.ok(Math.abs(data[5 * 80 + bin] - Math.log(Math.max(energy, 1.1920928955078125e-7))) < 1e-4, `bin ${bin}`);
    }
});

/** "Speech" is any sample other than 0, so the fake VAD and the checks below can see it exactly. */
const fakeVad = { process: async (frame) => (frame.some((v) => v !== 0) ? 0.95 : 0.01) };

function ramp(from, count) {
    return Float32Array.from({ length: count }, (_, i) => from + i);
}

async function run(audio, { decode, options, block = 1600 } = {}) {
    const events = [];
    const decoded = [];
    const segmenter = new SpeechSegmenter({
        vad: fakeVad,
        decode: async (samples, info) => {
            decoded.push({ samples, ...info });
            return decode ? decode(samples, info) : `n=${samples.length}`;
        },
        onEvent: (event) => events.push(event),
        options,
    });
    for (let i = 0; i < audio.length; i += block) {
        await segmenter.push(audio.subarray(i, i + block));
    }
    await segmenter.finish();
    return { finals: events.filter((e) => e.type === "final"), partials: events.filter((e) => e.type === "partial"), events, decoded };
}

function join(...parts) {
    const all = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0));
    let offset = 0;
    for (const part of parts) {
        all.set(part, offset);
        offset += part.length;
    }
    return all;
}

const silence = (seconds) => new Float32Array(seconds * RATE);

test("segmenter: a pause ends a sentence, times are seconds from the start", async () => {
    const audio = join(silence(2), ramp(1, 2 * RATE), silence(2), ramp(1, RATE), silence(0.1));
    const { finals, partials } = await run(audio);
    assert.equal(finals.length, 2);
    assert.deepEqual(finals.map((f) => f.id), [1, 2]);
    assert.ok(finals[0].start >= 1.4 && finals[0].start <= 2);
    assert.ok(finals[0].end >= 4 && finals[0].end <= 4.4);
    assert.ok(finals[1].start >= 5.4 && finals[1].start <= 6);
    assert.ok(finals[1].end >= 7 && finals[1].end <= 7.1 + 1e-9);
    assert.ok(partials.length > 0);
    assert.ok(partials[0].start === finals[0].start);
});

test("segmenter: silence decodes nothing, a click is dropped", async () => {
    assert.equal((await run(silence(30))).decoded.length, 0);
    assert.equal((await run(join(silence(1), ramp(1, 600), silence(2)))).events.length, 0);
});

for (const block of [160, 1600, 50_000]) {
    test(`segmenter: forced cuts neither lose nor repeat a sample (blocks of ${block})`, async () => {
        const speech = ramp(1, 65 * RATE);
        const { finals, decoded } = await run(join(silence(1), speech, silence(1)), { block });
        const pieces = decoded.filter((d) => d.final).map((d) => d.samples);
        assert.ok(pieces.length >= 4);
        assert.ok(pieces.every((p) => p.length <= 20.1 * RATE));
        assert.deepEqual(join(...pieces).filter((v) => v !== 0), speech);
        for (let i = 1; i < finals.length; i++) {
            assert.equal(finals[i].start, finals[i - 1].end);
        }
    });
}

test("segmenter: a forced cut lands on the quietest point", async () => {
    const audio = new Float32Array(25 * RATE).fill(0.5);
    audio.fill(0.001, 18 * RATE, 18.2 * RATE);
    const { finals } = await run(audio);
    assert.ok(finals[0].end >= 18 && finals[0].end <= 18.2, `cut at ${finals[0].end}`);
});

test("segmenter: speech until the last sample is flushed by finish", async () => {
    const speech = ramp(1, 3 * RATE + 77);
    const { decoded } = await run(speech);
    const last = decoded.filter((d) => d.final);
    assert.equal(last.length, 1);
    assert.deepEqual(last[0].samples.filter((v) => v !== 0), speech);
});

test("segmenter: a slow decoder gets finals but hardly any partials", async () => {
    const busy = (ms) => {
        for (const end = performance.now() + ms; performance.now() < end;);
    };
    const audio = join(...Array.from({ length: 6 }, () => join(ramp(1, 3 * RATE), silence(1))));
    const slow = await run(audio, { decode: (samples) => (busy((samples.length / RATE) * 250), "x"), options: { maxLoad: 0.2, maxCreditMs: 200 } });
    const fast = await run(audio, { decode: () => "x" });
    assert.equal(slow.finals.length, 6);
    assert.equal(fast.finals.length, 6);
    assert.ok(slow.partials.length <= 1, `${slow.partials.length} partials`);
    assert.ok(fast.partials.length >= 12, `${fast.partials.length} partials`);
});

test("segmenter: a partial without a final is withdrawn, a decoder error reaches the caller", async () => {
    const audio = join(ramp(1, 3 * RATE), silence(2));
    const { events } = await run(audio, { decode: (_, { final }) => (final ? "" : "maybe") });
    assert.equal(events.at(-1).type, "partial");
    assert.equal(events.at(-1).text, "");
    await assert.rejects(run(audio, { decode: () => { throw new Error("broken"); } }), /broken/);
});

const vadModel = new URL("../public/models/silero-vad/silero_vad_v5.onnx", import.meta.url);
const sample = new URL("samples/fleurs-vi-00.wav", import.meta.url);

test("silero vad: tells speech from silence", { skip: !(existsSync(vadModel) && existsSync(sample)) }, async () => {
    const vad = await SileroVad.create(ort, await readFile(vadModel));
    const wav = await readFile(sample);
    const at = wav.indexOf("data") + 8;
    const speech = new Float32Array(wav.buffer.slice(wav.byteOffset + at, wav.byteOffset + at + 6 * RATE * 4));
    const share = async (audio) => {
        vad.reset();
        let voiced = 0;
        const frames = Math.floor(audio.length / VAD_FRAME);
        for (let i = 0; i < frames; i++) {
            voiced += (await vad.process(audio.subarray(i * VAD_FRAME, (i + 1) * VAD_FRAME))) >= 0.5 ? 1 : 0;
        }
        return voiced / frames;
    };
    assert.ok((await share(speech)) > 0.5);
    assert.equal(await share(silence(3)), 0);
    await vad.close();
});
