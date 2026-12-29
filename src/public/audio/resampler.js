const ZERO_CROSSINGS = 32;
const KAISER_BETA = 8; // about 80 dB of stop-band attenuation
const PASS_BAND = 0.92; // of the lower Nyquist frequency; the rest is the filter's transition

function gcd(a, b) {
    return b === 0 ? a : gcd(b, a % b);
}

function besselI0(x) {
    let sum = 1;
    let term = 1;
    for (let k = 1; term > sum * 1e-12; k++) {
        term *= (x / (2 * k)) ** 2;
        sum += term;
    }
    return sum;
}

function sinc(x) {
    return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

/**
 * Streaming band-limited resampler (Kaiser-windowed sinc, one filter per output phase). Feed blocks of any size to
 * push(), then call flush() once; the output does not depend on how the input was cut into blocks.
 */
export class Resampler {
    #up;
    #down;
    #half;
    #filters;
    #input;
    #inputStart; // index, in the whole signal, of #input[0]
    #received = 0;
    #produced = 0;

    constructor(inputRate, outputRate) {
        if (!Number.isInteger(inputRate) || !Number.isInteger(outputRate) || inputRate <= 0 || outputRate <= 0) {
            throw new Error(`Unsupported sample rates: ${inputRate} to ${outputRate}`);
        }
        const divisor = gcd(inputRate, outputRate);
        this.#up = outputRate / divisor;
        this.#down = inputRate / divisor;
        if (this.#up === this.#down) {
            return;
        }
        const cutoff = Math.min(1, outputRate / inputRate) * PASS_BAND;
        this.#half = Math.ceil(ZERO_CROSSINGS / cutoff);
        this.#filters = Array.from({ length: this.#up }, (_, phase) => this.#makeFilter(phase / this.#up, cutoff));
        this.#input = new Float32Array(this.#half);
        this.#inputStart = -this.#half;
    }

    #makeFilter(fraction, cutoff) {
        const filter = new Float32Array(2 * this.#half);
        let sum = 0;
        for (let i = 0; i < filter.length; i++) {
            const distance = i - this.#half + 1 - fraction;
            const window = besselI0(KAISER_BETA * Math.sqrt(Math.max(0, 1 - (distance / this.#half) ** 2)));
            filter[i] = sinc(distance * cutoff) * window;
            sum += filter[i];
        }
        return filter.map((value) => value / sum);
    }

    push(samples) {
        this.#received += samples.length;
        if (this.#up === this.#down) {
            return samples.slice();
        }
        this.#append(samples);
        return this.#produce(Infinity);
    }

    flush() {
        if (this.#up === this.#down) {
            return new Float32Array(0);
        }
        this.#append(new Float32Array(this.#half));
        return this.#produce(Math.ceil((this.#received * this.#up) / this.#down));
    }

    #append(samples) {
        const joined = new Float32Array(this.#input.length + samples.length);
        joined.set(this.#input);
        joined.set(samples, this.#input.length);
        this.#input = joined;
    }

    #produce(limit) {
        const output = [];
        const available = this.#inputStart + this.#input.length;
        while (this.#produced < limit) {
            const position = this.#produced * this.#down;
            const center = Math.floor(position / this.#up);
            if (center + this.#half >= available) {
                break;
            }
            const filter = this.#filters[position % this.#up];
            const first = center - this.#half + 1 - this.#inputStart;
            let value = 0;
            for (let i = 0; i < filter.length; i++) {
                value += filter[i] * this.#input[first + i];
            }
            output.push(value);
            this.#produced++;
        }
        const next = Math.floor((this.#produced * this.#down) / this.#up) - this.#half + 1;
        const drop = Math.min(this.#input.length, Math.max(0, next - this.#inputStart));
        this.#input = this.#input.slice(drop);
        this.#inputStart += drop;
        return Float32Array.from(output);
    }
}

/** Cuts a stream into equal blocks; flush() returns the shorter last one, or null. */
export class Chunker {
    #pending;
    #length = 0;

    constructor(size) {
        this.#pending = new Float32Array(size);
    }

    push(samples) {
        const chunks = [];
        for (let offset = 0; offset < samples.length;) {
            const part = samples.subarray(offset, offset + this.#pending.length - this.#length);
            this.#pending.set(part, this.#length);
            this.#length += part.length;
            offset += part.length;
            if (this.#length === this.#pending.length) {
                chunks.push(this.#pending);
                this.#pending = new Float32Array(this.#pending.length);
                this.#length = 0;
            }
        }
        return chunks;
    }

    flush() {
        const rest = this.#length > 0 ? this.#pending.slice(0, this.#length) : null;
        this.#length = 0;
        return rest;
    }
}
