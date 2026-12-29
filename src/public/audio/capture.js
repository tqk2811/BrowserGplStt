export const TARGET_RATE = 16_000;
export const CHUNK_SAMPLES = 1_600;

const FLUSH_TIMEOUT_MS = 1_000;

/** Labels are empty until the user has allowed the microphone once. */
export async function listMicrophones() {
    const devices = await navigator.mediaDevices?.enumerateDevices() ?? [];
    return devices.filter((device) => device.kind === "audioinput" && device.deviceId !== "");
}

async function connect(stream, contextOptions) {
    const context = new AudioContext(contextOptions);
    try {
        await context.audioWorklet.addModule(new URL("./capture-worklet.js", import.meta.url));
        const source = context.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(context, "capture-processor", {
            processorOptions: { targetRate: TARGET_RATE, chunkSamples: CHUNK_SAMPLES },
        });
        source.connect(node);
        // The node writes silence; the connection only keeps it running.
        node.connect(context.destination);
        return { context, source, node };
    } catch (error) {
        await context.close();
        throw error;
    }
}

/**
 * Opens a microphone and calls onChunk with mono 16 kHz blocks of 100 ms. onEnded is called when the device goes
 * away. stop() resolves after the last, possibly shorter, block was delivered. `sampleRate` forces the rate of the
 * AudioContext, to exercise the resampler.
 */
export async function openMicrophone({ deviceId, echoCancellation = false, sampleRate = TARGET_RATE, onChunk, onEnded }) {
    if (!navigator.mediaDevices?.getUserMedia) {
        throw new DOMException("getUserMedia is not available", "NotSupportedError");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            echoCancellation,
            noiseSuppression: echoCancellation,
            autoGainControl: true,
        },
    });
    const releaseStream = () => stream.getTracks().forEach((track) => track.stop());
    let graph;
    try {
        // Not every browser runs a context at 16 kHz or accepts a microphone of another rate in it.
        graph = await connect(stream, { sampleRate }).catch(() => connect(stream));
        await graph.context.resume();
    } catch (error) {
        await graph?.context.close();
        releaseStream();
        throw error;
    }
    const { context, source, node } = graph;
    let flushed;
    const flushDone = new Promise((resolve) => {
        flushed = resolve;
    });
    node.port.onmessage = ({ data }) => (data === "flushed" ? flushed() : onChunk(data));
    const track = stream.getAudioTracks()[0];
    track.addEventListener("ended", () => onEnded?.());

    let stopping = null;
    async function stop() {
        source.disconnect();
        node.port.postMessage("flush");
        await Promise.race([flushDone, new Promise((resolve) => setTimeout(resolve, FLUSH_TIMEOUT_MS))]);
        releaseStream();
        await context.close();
    }
    return {
        label: track.label,
        contextRate: context.sampleRate,
        stop: () => (stopping ??= stop()),
    };
}

/** Decodes any file the browser can play to mono 16 kHz. decodeAudioData resamples to the context's rate. */
export async function decodeAudioFile(file) {
    const context = new OfflineAudioContext(1, 1, TARGET_RATE);
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const mono = buffer.getChannelData(0).slice();
    for (let c = 1; c < buffer.numberOfChannels; c++) {
        const channel = buffer.getChannelData(c);
        for (let i = 0; i < mono.length; i++) {
            mono[i] += channel[i];
        }
    }
    if (buffer.numberOfChannels > 1) {
        for (let i = 0; i < mono.length; i++) {
            mono[i] /= buffer.numberOfChannels;
        }
    }
    return mono;
}

/**
 * Sends samples as 100 ms blocks, at the pace of a live recording or all at once. A block is sent once its last
 * sample would have been recorded; after a throttled timer the missed blocks follow immediately. onChunk may return
 * a promise to hold the next block back.
 */
export async function feedSamples(samples, { realtime, onChunk, signal }) {
    const started = performance.now();
    for (let offset = 0; offset < samples.length; offset += CHUNK_SAMPLES) {
        const chunk = samples.slice(offset, offset + CHUNK_SAMPLES);
        if (realtime) {
            const due = started + ((offset + chunk.length) / TARGET_RATE) * 1000;
            const wait = due - performance.now();
            if (wait > 0) {
                await new Promise((resolve) => setTimeout(resolve, wait));
            }
        }
        if (signal?.aborted) {
            return;
        }
        await onChunk(chunk);
    }
}
