/** Silero VAD v5 (MIT) at 16 kHz: one speech probability per 512 new samples. */
const CONTEXT = 64;
const STATE_SIZE = 2 * 128;

export const VAD_FRAME = 512;

export class SileroVad {
    #ort;
    #session;
    #input = new Float32Array(CONTEXT + VAD_FRAME);
    #state = new Float32Array(STATE_SIZE);
    #rate;

    constructor(ort, session) {
        this.#ort = ort;
        this.#session = session;
        this.#rate = new ort.Tensor("int64", BigInt64Array.of(16000n), []);
    }

    static async create(ort, modelBytes) {
        return new SileroVad(ort, await ort.InferenceSession.create(modelBytes, { executionProviders: ["wasm"] }));
    }

    /** frame must hold exactly VAD_FRAME samples; calls must not overlap. */
    async process(frame) {
        this.#input.copyWithin(0, VAD_FRAME);
        this.#input.set(frame, CONTEXT);
        const { Tensor } = this.#ort;
        const { output, stateN } = await this.#session.run({
            input: new Tensor("float32", this.#input, [1, this.#input.length]),
            state: new Tensor("float32", this.#state, [2, 1, 128]),
            sr: this.#rate,
        });
        this.#state.set(stateN.data);
        const probability = output.data[0];
        output.dispose();
        stateN.dispose();
        return probability;
    }

    /** Forgets the audio heard so far, for a new session. */
    reset() {
        this.#input.fill(0);
        this.#state.fill(0);
    }

    async close() {
        await this.#session.release();
    }
}
