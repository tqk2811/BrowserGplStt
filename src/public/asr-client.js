const CLOSE_TIMEOUT_MS = 5_000;

/** The page's side of asr-worker.js. */
export class AsrClient {
    #worker = new Worker(new URL("./asr-worker.js", import.meta.url), { type: "module" });
    #onMessage;
    #waiting = null; // { type, resolve, reject }: the answer that load() or finish() is waiting for
    #sentSamples = 0;
    #processedSec = 0;
    #sampleRate;

    constructor(sampleRate, onMessage) {
        this.#sampleRate = sampleRate;
        this.#onMessage = onMessage;
        this.#worker.onmessage = ({ data }) => this.#receive(data);
        this.#worker.onerror = (event) => this.#crash(event.message || "Không chạy được Worker");
    }

    /** Seconds of audio that were sent but not processed yet, also while the worker is too busy to report. */
    get lagSec() {
        return Math.max(0, this.#sentSamples / this.#sampleRate - this.#processedSec);
    }

    load(modelId, language) {
        return this.#ask("ready", { type: "load", modelId, language });
    }

    start() {
        this.#sentSamples = 0;
        this.#processedSec = 0;
        this.#worker.postMessage({ type: "start" });
    }

    sendAudio(samples) {
        this.#sentSamples += samples.length;
        this.#worker.postMessage({ type: "audio", samples }, [samples.buffer]);
    }

    finish() {
        return this.#ask("finished", { type: "finish" });
    }

    /** Frees the engine. No message is delivered after this. A long step cannot keep the worker alive for ever. */
    close() {
        this.#onMessage = () => {};
        this.#waiting?.reject(new DOMException("closed", "AbortError"));
        this.#waiting = null;
        this.#worker.postMessage({ type: "close" });
        setTimeout(() => this.#worker.terminate(), CLOSE_TIMEOUT_MS);
    }

    #ask(answer, message) {
        return new Promise((resolve, reject) => {
            this.#waiting = { type: answer, resolve, reject };
            this.#worker.postMessage(message);
        });
    }

    /** An error outside the worker's own handling: no answer will come any more. */
    #crash(message) {
        this.#onMessage({ type: "error", message });
        this.#waiting?.reject(new Error(message));
        this.#waiting = null;
    }

    #receive(message) {
        if (message.type === "stats") {
            this.#processedSec = message.processedSec;
        }
        this.#onMessage(message);
        const waiting = this.#waiting;
        // After an error while finishing, the worker still sends "finished".
        if (waiting && message.type === waiting.type) {
            this.#waiting = null;
            waiting.resolve(message);
        } else if (waiting?.type === "ready" && message.type === "error") {
            this.#waiting = null;
            waiting.reject(new Error(message.message));
        }
    }
}
