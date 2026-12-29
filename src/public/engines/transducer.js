/** Offline Zipformer transducer: features -> encoder -> greedy search -> text. Independent of how files are loaded. */
import { KaldiFbank } from "../audio/fbank.js";

const BLANK = 0;
const SPECIAL = new Set(["<blk>", "<unk>", "<sos/eos>", "<context>", "</context>"]);
const MIN_SAMPLES = 1600;

/** Index = token id. The last field of a line is the id; the token itself never contains a space. */
export function parseTokens(text) {
    const tokens = [];
    for (const line of text.split(/\r?\n/)) {
        const space = line.lastIndexOf(" ");
        if (space > 0) {
            tokens[Number(line.slice(space + 1))] = line.slice(0, space);
        }
    }
    return tokens;
}

/** Joins sentencepiece units; <0xNN> units are raw UTF-8 bytes and may span several tokens. */
export function detokenize(pieces) {
    const encoder = new TextEncoder();
    const bytes = [];
    for (const piece of pieces) {
        const byte = /^<0x([0-9A-Fa-f]{2})>$/.exec(piece);
        if (byte) {
            bytes.push(parseInt(byte[1], 16));
        } else if (piece && !SPECIAL.has(piece)) {
            bytes.push(...encoder.encode(piece.replaceAll("\u2581", " ")));
        }
    }
    return new TextDecoder().decode(Uint8Array.from(bytes)).replace(/ {2,}/g, " ").trim();
}

function argmax(scores) {
    let best = 0;
    for (let i = 1; i < scores.length; i++) {
        if (scores[i] > scores[best]) {
            best = i;
        }
    }
    return best;
}

export class TransducerRecognizer {
    #ort;
    #sessions;
    #tokens;
    #unknown;
    #fbank = new KaldiFbank();

    constructor({ ort, encoder, decoder, joiner, tokens }) {
        this.#ort = ort;
        this.#sessions = { encoder, decoder, joiner };
        this.#tokens = tokens;
        this.#unknown = tokens.indexOf("<unk>");
    }

    async transcribe(samples) {
        if (samples.length < MIN_SAMPLES) {
            return "";
        }
        const { Tensor } = this.#ort;
        const features = this.#fbank.compute(samples);
        const encoded = await this.#sessions.encoder.run({
            x: new Tensor("float32", features.data, [1, features.frames, this.#fbank.numBins]),
            x_lens: new Tensor("int64", BigInt64Array.of(BigInt(features.frames)), [1]),
        });
        const { data, dims } = encoded.encoder_out;
        const frames = Math.min(dims[1], Number(encoded.encoder_out_lens.data[0]));
        const ids = await this.#greedySearch(data, frames, dims[2]);
        encoded.encoder_out.dispose();
        encoded.encoder_out_lens.dispose();
        return detokenize(ids.map((id) => this.#tokens[id]));
    }

    async #predict(context) {
        const { decoder_out: output } = await this.#sessions.decoder.run({
            y: new this.#ort.Tensor("int64", BigInt64Array.from(context, BigInt), [1, context.length]),
        });
        const data = output.data.slice();
        output.dispose();
        return data;
    }

    /**
     * At most one symbol per encoder frame, as in icefall's modified search with a single path. Frames are joined one
     * by one: the int8 joiner is quantised dynamically, so batching several frames changes its scores.
     */
    async #greedySearch(encoded, frames, dim) {
        const { Tensor } = this.#ort;
        const ids = [];
        let context = [-1, BLANK];
        let prediction = await this.#predict(context);
        for (let t = 0; t < frames; t++) {
            const { logit } = await this.#sessions.joiner.run({
                encoder_out: new Tensor("float32", encoded.subarray(t * dim, (t + 1) * dim), [1, dim]),
                decoder_out: new Tensor("float32", prediction, [1, prediction.length]),
            });
            const symbol = argmax(logit.data);
            logit.dispose();
            if (symbol !== BLANK && symbol !== this.#unknown) {
                ids.push(symbol);
                context = [context[1], symbol];
                prediction = await this.#predict(context);
            }
        }
        return ids;
    }

    async close() {
        await Promise.all(Object.values(this.#sessions).map((session) => session.release()));
    }
}
