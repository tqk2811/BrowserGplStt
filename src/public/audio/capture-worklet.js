import { Chunker, Resampler } from "./resampler.js";

/** Mixes the microphone to mono, resamples it off the main thread, and posts blocks to the page. */
class CaptureProcessor extends AudioWorkletProcessor {
    #resampler;
    #chunker;
    #stopped = false;

    constructor({ processorOptions }) {
        super();
        this.#resampler = new Resampler(sampleRate, processorOptions.targetRate);
        this.#chunker = new Chunker(processorOptions.chunkSamples);
        this.port.onmessage = ({ data }) => {
            if (data === "flush" && !this.#stopped) {
                this.#stopped = true;
                this.#post(this.#chunker.push(this.#resampler.flush()));
                const rest = this.#chunker.flush();
                this.#post(rest ? [rest] : []);
                this.port.postMessage("flushed");
            }
        };
    }

    #post(chunks) {
        for (const chunk of chunks) {
            this.port.postMessage(chunk, [chunk.buffer]);
        }
    }

    process([channels]) {
        if (this.#stopped) {
            return false;
        }
        if (channels.length > 0) {
            const mono = channels[0].slice();
            for (let c = 1; c < channels.length; c++) {
                for (let i = 0; i < mono.length; i++) {
                    mono[i] += channels[c][i];
                }
            }
            if (channels.length > 1) {
                for (let i = 0; i < mono.length; i++) {
                    mono[i] /= channels.length;
                }
            }
            this.#post(this.#chunker.push(this.#resampler.push(mono)));
        }
        return true;
    }
}

registerProcessor("capture-processor", CaptureProcessor);
