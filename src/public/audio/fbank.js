/**
 * Kaldi-compatible log-mel filterbank as used by icefall / sherpa-onnx models: 25 ms povey window, 10 ms shift,
 * snip_edges=false, dither=0, DC removal, 0.97 pre-emphasis, power spectrum, natural log floored at FLT_EPSILON.
 * Samples are expected in [-1, 1] (these models are trained without the 32768 scaling of classic Kaldi).
 */
const FLT_EPSILON = 1.1920928955078125e-7;

const melScale = (hz) => 1127 * Math.log(1 + hz / 700);

export class KaldiFbank {
    constructor({ sampleRate = 16000, numBins = 80, frameLength = 400, frameShift = 160, preemphasis = 0.97, lowFreq = 20, highFreq = -400 } = {}) {
        this.numBins = numBins;
        this.frameLength = frameLength;
        this.frameShift = frameShift;
        this.preemphasis = preemphasis;
        this.fftSize = 2 ** Math.ceil(Math.log2(frameLength));
        const n = this.fftSize;
        this.window = Float64Array.from({ length: frameLength }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameLength - 1))) ** 0.85);
        this.cos = Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / n));
        this.sin = Float64Array.from({ length: n / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / n));
        const bits = Math.log2(n);
        this.bitReverse = Uint16Array.from({ length: n }, (_, i) => {
            let r = 0;
            for (let b = 0; b < bits; b++) {
                r |= ((i >> b) & 1) << (bits - 1 - b);
            }
            return r;
        });
        this.re = new Float64Array(n);
        this.im = new Float64Array(n);
        this.frame = new Float64Array(frameLength);
        this.power = new Float64Array(n / 2);
        this.banks = this.#buildBanks(sampleRate, lowFreq, highFreq > 0 ? highFreq : sampleRate / 2 + highFreq);
    }

    #buildBanks(sampleRate, lowFreq, highFreq) {
        const melLow = melScale(lowFreq);
        const delta = (melScale(highFreq) - melLow) / (this.numBins + 1);
        const binWidth = sampleRate / this.fftSize;
        return Array.from({ length: this.numBins }, (_, b) => {
            const left = melLow + b * delta;
            const center = left + delta;
            const right = center + delta;
            const weights = [];
            let offset = 0;
            for (let i = 0; i < this.fftSize / 2; i++) {
                const mel = melScale(binWidth * i);
                if (mel > left && mel < right) {
                    if (weights.length === 0) {
                        offset = i;
                    }
                    weights.push(mel <= center ? (mel - left) / delta : (right - mel) / delta);
                }
            }
            return { offset, weights: Float64Array.from(weights) };
        });
    }

    numFrames(sampleCount) {
        return Math.floor((sampleCount + this.frameShift / 2) / this.frameShift);
    }

    /** Returns { data, frames }: data is a frames x numBins row-major Float32Array. */
    compute(samples) {
        const frames = this.numFrames(samples.length);
        const data = new Float32Array(frames * this.numBins);
        for (let f = 0; f < frames; f++) {
            this.#extractFrame(samples, f);
            this.#powerSpectrum();
            for (let b = 0; b < this.numBins; b++) {
                const { offset, weights } = this.banks[b];
                let energy = 0;
                for (let k = 0; k < weights.length; k++) {
                    energy += weights[k] * this.power[offset + k];
                }
                data[f * this.numBins + b] = Math.log(Math.max(energy, FLT_EPSILON));
            }
        }
        return { data, frames };
    }

    /** Frames are centred on their shift; samples outside the signal are mirrored (snip_edges=false). */
    #extractFrame(samples, index) {
        const { frame, frameLength, window, preemphasis } = this;
        const size = samples.length;
        const start = index * this.frameShift + this.frameShift / 2 - frameLength / 2;
        let sum = 0;
        for (let i = 0; i < frameLength; i++) {
            let s = start + i;
            while (s < 0 || s >= size) {
                s = s < 0 ? -s - 1 : 2 * size - 1 - s;
            }
            frame[i] = samples[s];
            sum += frame[i];
        }
        const mean = sum / frameLength;
        for (let i = 0; i < frameLength; i++) {
            frame[i] -= mean;
        }
        for (let i = frameLength - 1; i >= 0; i--) {
            frame[i] = (frame[i] - preemphasis * frame[Math.max(0, i - 1)]) * window[i];
        }
    }

    #powerSpectrum() {
        const { re, im, cos, sin, fftSize: n } = this;
        im.fill(0);
        for (let i = 0; i < n; i++) {
            const source = this.bitReverse[i];
            re[i] = source < this.frameLength ? this.frame[source] : 0;
        }
        for (let half = 1; half < n; half *= 2) {
            const step = n / (2 * half);
            for (let block = 0; block < n; block += 2 * half) {
                for (let k = 0; k < half; k++) {
                    const a = block + k;
                    const b = a + half;
                    const wr = cos[k * step];
                    const wi = sin[k * step];
                    const vr = re[b] * wr - im[b] * wi;
                    const vi = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - vr;
                    im[b] = im[a] - vi;
                    re[a] += vr;
                    im[a] += vi;
                }
            }
        }
        for (let k = 0; k < n / 2; k++) {
            this.power[k] = re[k] * re[k] + im[k] * im[k];
        }
    }
}
