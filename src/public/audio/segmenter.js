/**
 * Turns an offline recogniser into a live one: a VAD cuts sentences on pauses, each finished sentence is decoded
 * once ("final"), and the open one is decoded again from time to time ("partial").
 */
import { VAD_FRAME } from "./vad.js";

const RATE = 16000;
const samplesOf = (ms) => Math.round((ms * RATE) / 1000);

export const DEFAULT_SEGMENTER_OPTIONS = {
    threshold: 0.5,
    /** Below this a frame counts as silence; in between it keeps the current state (hysteresis). */
    negativeThreshold: 0.35,
    /** [segment length, pause that ends it]: a long one is cut sooner. Last matching row wins. */
    pauses: [[0, 800], [10000, 500]],
    leadPadMs: 500,
    tailPadMs: 300,
    minSpeechMs: 160,
    maxSegmentMs: 20000,
    /** A forced cut lands on the quietest point of this much audio at the end of the segment. */
    cutSearchMs: 4000,
    minPartialIntervalMs: 640,
    /** Share of real time that decoding may use before partials stop, and how much unused time can be saved up. */
    maxLoad: 0.7,
    maxCreditMs: 3000,
};

export class SpeechSegmenter {
    #vad;
    #decode;
    #onEvent;
    #opts;
    #queue = Promise.resolve();
    #closed = false;
    #nextId = 1;

    /** Audio kept in memory: #length samples, the first one being sample #base of the session. */
    #buffer;
    #length = 0;
    #base = 0;
    /** Next sample to hand to the VAD, and the first sample no segment has used yet (session positions). */
    #scanned = 0;
    #unused = 0;
    /** Open segment: { start, frames: [{ at, energy, voiced }], voicedEnd, voicedCount, partialAt, hadPartial }. */
    #open = null;

    /** Unused compute time in ms. Every decode is paid from it, so partials cannot make a slow machine fall behind. */
    #credit = 0;
    /** Smoothed decode cost, split because Whisper costs the same for any length while a transducer is linear. */
    #lastCost = null;

    /**
     * vad: { process(frame): Promise<probability> }.
     * decode: (samples, { final, voicedSec }) => Promise<string>; samples is a private copy, voicedSec how much of it is speech.
     */
    constructor({ vad, decode, onEvent, options = {} }) {
        this.#vad = vad;
        this.#decode = decode;
        this.#onEvent = onEvent;
        this.#opts = { ...DEFAULT_SEGMENTER_OPTIONS, ...options };
        this.#buffer = new Float32Array(samplesOf(this.#opts.maxSegmentMs + this.#opts.leadPadMs) + RATE);
    }

    push(samples) {
        return this.#enqueue(() => this.#push(samples));
    }

    finish() {
        return this.#enqueue(async () => {
            const rest = this.#base + this.#length - this.#scanned;
            if (rest > 0) {
                const end = this.#base + this.#length;
                await this.#push(new Float32Array(VAD_FRAME - rest), false); // the final follows at once
                await this.#finishOpen(end);
            } else {
                await this.#finishOpen(this.#scanned);
            }
        });
    }

    /** Resolves once the running step has ended, so the caller can release the models. */
    async close() {
        this.#closed = true;
        await this.#queue;
    }

    #enqueue(step) {
        const result = this.#queue.then(() => (this.#closed ? undefined : step()));
        this.#queue = result.catch(() => {});
        return result;
    }

    async #push(samples, withPartial = true) {
        this.#credit = Math.min(this.#opts.maxCreditMs, this.#credit + (samples.length / RATE) * 1000 * this.#opts.maxLoad);
        for (let offset = 0; offset < samples.length && !this.#closed;) {
            // Scan at most one VAD frame at a time, so a huge block needs no more memory than a small one.
            const missing = this.#scanned + VAD_FRAME - (this.#base + this.#length);
            const part = samples.subarray(offset, offset + missing);
            this.#append(part);
            offset += part.length;
            if (part.length === missing) {
                await this.#scanFrame();
            }
        }
        if (withPartial) {
            await this.#maybePartial();
        }
    }

    #append(part) {
        if (this.#length + part.length > this.#buffer.length) {
            const larger = new Float32Array(Math.max(this.#buffer.length * 2, this.#length + part.length));
            larger.set(this.#buffer.subarray(0, this.#length));
            this.#buffer = larger;
        }
        this.#buffer.set(part, this.#length);
        this.#length += part.length;
    }

    #view(start, end) {
        return this.#buffer.subarray(start - this.#base, end - this.#base);
    }

    #dropBefore(position) {
        const count = position - this.#base;
        if (count > 0) {
            this.#buffer.copyWithin(0, count, this.#length);
            this.#length -= count;
            this.#base = position;
        }
    }

    async #scanFrame() {
        const at = this.#scanned;
        const frame = this.#view(at, at + VAD_FRAME);
        const energy = frame.reduce((sum, v) => sum + v * v, 0);
        const probability = await this.#vad.process(frame);
        this.#scanned += VAD_FRAME;

        const { threshold, negativeThreshold, leadPadMs } = this.#opts;
        if (!this.#open) {
            if (probability < threshold) {
                this.#dropBefore(Math.max(this.#base, this.#scanned - samplesOf(leadPadMs)));
                return;
            }
            this.#begin(Math.max(this.#base, this.#unused, at - samplesOf(leadPadMs)));
        }
        this.#addFrame({ at, energy, voiced: probability >= threshold, silent: probability < negativeThreshold });

        const open = this.#open;
        const length = this.#scanned - open.start;
        const pause = this.#opts.pauses.findLast(([from]) => length >= samplesOf(from))[1];
        if (this.#scanned - open.voicedEnd >= samplesOf(pause)) {
            await this.#finishOpen(this.#scanned);
        } else if (length >= samplesOf(this.#opts.maxSegmentMs)) {
            await this.#forceCut();
        }
    }

    #begin(start) {
        this.#open = { start, frames: [], voicedEnd: start, voicedCount: 0, partialAt: this.#scanned, hadPartial: false };
    }

    #addFrame(frame) {
        const open = this.#open;
        open.frames.push(frame);
        if (!frame.silent) {
            open.voicedEnd = frame.at + VAD_FRAME;
        }
        open.voicedCount += frame.voiced ? 1 : 0;
    }

    async #finishOpen(limit) {
        const open = this.#open;
        if (!open) {
            return;
        }
        this.#open = null;
        const end = Math.min(limit, open.voicedEnd + samplesOf(this.#opts.tailPadMs));
        await this.#emitFinal(open, end);
        this.#unused = end;
        this.#dropBefore(Math.max(end, this.#scanned - samplesOf(this.#opts.leadPadMs)));
    }

    /** Splits a segment that never paused: everything before the cut is final, everything after stays open. */
    async #forceCut() {
        const open = this.#open;
        const { frames } = open;
        const smooth = (i) => frames[i - 1].energy + frames[i].energy + frames[i + 1].energy;
        const from = Math.max(1, frames.length - Math.floor(samplesOf(this.#opts.cutSearchMs) / VAD_FRAME));
        let best = frames.length - 2;
        for (let i = best; i >= from; i--) {
            if (smooth(i) < smooth(best)) {
                best = i;
            }
        }
        const cut = frames[best].at + VAD_FRAME / 2;
        this.#open = null;
        await this.#emitFinal(open, cut);
        this.#unused = cut;
        this.#dropBefore(cut);
        this.#begin(cut);
        frames.slice(best).forEach((frame) => this.#addFrame(frame));
    }

    async #emitFinal(open, end) {
        const { start } = open;
        let text = "";
        if (open.voicedCount * VAD_FRAME >= samplesOf(this.#opts.minSpeechMs)) {
            text = await this.#timedDecode(open, end, true);
        }
        if (this.#closed) {
            return;
        }
        if (text) {
            this.#onEvent({ type: "final", id: this.#nextId++, text, start: start / RATE, end: end / RATE });
        } else if (open.hadPartial) {
            this.#onEvent({ type: "partial", text: "", start: start / RATE });
        }
    }

    async #maybePartial() {
        const open = this.#open;
        const minSpeech = samplesOf(this.#opts.minSpeechMs);
        if (!open || this.#closed || open.voicedCount * VAD_FRAME < minSpeech
            || this.#scanned - open.partialAt < samplesOf(this.#opts.minPartialIntervalMs)
            // Nothing new was said since the last partial: the text would not change.
            || open.voicedEnd <= open.partialAt) {
            return;
        }
        const end = this.#scanned;
        if (this.#credit < this.#estimate(end - open.start)) {
            return;
        }
        open.partialAt = end;
        const text = await this.#timedDecode(open, end, false);
        if (text && !this.#closed) {
            open.hadPartial = true;
            this.#onEvent({ type: "partial", text, start: open.start / RATE });
        }
    }

    #estimate(sampleCount) {
        if (!this.#lastCost) {
            return 0;
        }
        return this.#lastCost.ms * Math.max(1, sampleCount / this.#lastCost.samples);
    }

    async #timedDecode(open, end, final) {
        const samples = this.#view(open.start, end).slice();
        const began = performance.now();
        try {
            return (await this.#decode(samples, { final, voicedSec: (open.voicedCount * VAD_FRAME) / RATE })).trim();
        } finally {
            const ms = performance.now() - began;
            this.#credit -= ms;
            this.#lastCost = { ms, samples: samples.length };
        }
    }
}
