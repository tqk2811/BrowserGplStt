// Runs one engine. Messages: docs/Design-vi.md. Everything goes through one serial queue, so audio that arrives while
// the engine is loading or busy waits its turn and is reported as lag.
import { findModel } from "./models.js";

const SAMPLE_RATE = 16_000;
const STATS_INTERVAL_MS = 500;
// `finish` and the audio port are not ordered with each other: the port has to stay silent this long first.
const PORT_QUIET_MS = 100;
const PORT_QUIET_ROUNDS = 3;

const queue = [];
let running = false;

let request = null; // { modelId, language }
let engine = null;
let engineUsed = false;
let session = "closed"; // "open" between start and finish; "failed" drops everything after an error was reported
let audioPort = null;
let portActivity = 0;

let receivedSamples = 0;
let processedSamples = 0;
let busyMs = 0;
let lastStatsAt = 0;
let reportedSamples = 0;

const seconds = (samples) => samples / SAMPLE_RATE;

/** Lets messages that arrived during a long step in, so the reported lag includes them. */
const yieldChannel = new MessageChannel();
const yieldWaiters = [];
yieldChannel.port1.onmessage = () => yieldWaiters.shift()();
const yieldToMessages = () => new Promise((resolve) => {
    yieldWaiters.push(resolve);
    yieldChannel.port2.postMessage(null);
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function postStats() {
    lastStatsAt = performance.now();
    reportedSamples = processedSamples;
    self.postMessage({
        type: "stats",
        audioSec: seconds(receivedSamples),
        processedSec: seconds(processedSamples),
        busyMs,
        lagSec: seconds(receivedSamples - processedSamples),
    });
}

/** 1 without shared memory; the limit from ?threads= for measurements; otherwise undefined: the engine knows best. */
function chooseThreads() {
    if (!self.crossOriginIsolated) {
        return 1;
    }
    const limit = Number(new URL(self.location.href).searchParams.get("threads"));
    return limit > 0 ? Math.min(Math.floor(limit), navigator.hardwareConcurrency || 1) : undefined;
}

function resetCounters() {
    receivedSamples = queue.reduce((sum, task) => sum + (task.samples?.length ?? 0), 0);
    processedSamples = 0;
    busyMs = 0;
}

async function closeEngine() {
    const closing = engine;
    engine = null;
    await closing?.close();
}

async function createFreshEngine() {
    await closeEngine();
    const model = findModel(request.modelId);
    if (!model) {
        throw new Error(`Không có model "${request.modelId}"`);
    }
    const { createEngine } = await import(`./engines/${model.engine}.js`);
    engine = await createEngine({
        model,
        language: request.language,
        threads: chooseThreads(),
        onProgress: (progress) => self.postMessage({ type: "progress", ...progress }),
        onEvent: (event) => self.postMessage(event),
    });
    engineUsed = false;
}

async function load({ modelId, language }) {
    const started = performance.now();
    const same = engine && session !== "failed" && request.modelId === modelId && request.language === language;
    request = { modelId, language };
    session = "closed";
    if (!same) {
        await createFreshEngine();
    } else if (engineUsed) {
        await renewEngine();
    }
    self.postMessage({ type: "ready", info: engine.info, loadMs: performance.now() - started, reused: Boolean(same) });
}

/** An engine serves one session. Some offer reset() to keep the loaded model for the next one. */
async function renewEngine() {
    if (engine.reset && session !== "failed") {
        await engine.reset();
        engineUsed = false;
    } else {
        await createFreshEngine();
    }
}

async function start() {
    if (session === "failed" && !engine) {
        return; // loading failed, and that error is the one to show
    }
    requireEngine();
    if (engineUsed) {
        await renewEngine();
    }
    engineUsed = true;
    session = "open";
}

function requireEngine() {
    if (!engine) {
        throw new Error("Chưa nạp model");
    }
}

async function push(samples) {
    if (session === "failed") {
        return; // the error that ended the session told how much is missing
    }
    if (session !== "open") {
        throw new Error("Âm thanh đến khi phiên chưa bắt đầu");
    }
    const started = performance.now();
    await engine.push(samples);
    busyMs += performance.now() - started;
    processedSamples += samples.length;
    if (performance.now() - lastStatsAt >= STATS_INTERVAL_MS) {
        await yieldToMessages();
        postStats();
    }
}

async function finish() {
    if (audioPort) {
        await drainAudioPort();
    }
    if (session === "open") {
        const started = performance.now();
        await engine.finish();
        busyMs += performance.now() - started;
        session = "closed";
    }
    audioPort?.close();
    audioPort = null;
    postStats();
    self.postMessage({ type: "finished", failed: session === "failed" });
}

async function drainAudioPort() {
    for (let quietRounds = 0; quietRounds < PORT_QUIET_ROUNDS;) {
        const before = portActivity;
        await delay(PORT_QUIET_MS);
        quietRounds = before === portActivity ? quietRounds + 1 : 0;
        while (queue[0]?.type === "audio") {
            await push(queue.shift().samples);
        }
    }
}

async function close() {
    audioPort?.close();
    await closeEngine();
    self.close();
}

const handlers = { load, start, finish, close, audio: ({ samples }) => push(samples) };

function reportFailure(task, error) {
    console.error(error);
    let message = error?.message || String(error);
    session = "failed";
    if (task.type === "audio" || task.type === "finish") {
        const lost = seconds(receivedSamples - processedSamples);
        if (lost > 0) {
            message += ` (${lost.toFixed(1)} giây âm thanh cuối chưa được nhận dạng)`;
        }
    }
    self.postMessage({ type: "error", message });
}

async function runQueue() {
    if (running) {
        return;
    }
    running = true;
    while (queue.length > 0) {
        const task = queue.shift();
        try {
            await handlers[task.type](task);
        } catch (error) {
            reportFailure(task, error);
            if (task.type === "finish") {
                self.postMessage({ type: "finished", failed: true });
            }
        }
        await yieldToMessages();
    }
    running = false;
}

function enqueueAudio(samples) {
    if (!(samples instanceof Float32Array) || samples.length === 0) {
        return;
    }
    receivedSamples += samples.length;
    enqueue({ type: "audio", samples });
}

function enqueue(task) {
    queue.push(task);
    runQueue();
}

self.onmessage = ({ data }) => {
    switch (data?.type) {
        case "audio":
            enqueueAudio(data.samples);
            break;
        case "start":
            // Counting starts here, not when the task runs: audio sent while the model loads is lag.
            resetCounters();
            attachAudioPort(data.audioPort);
            enqueue({ type: "start" });
            break;
        case "close":
            queue.length = 0;
            enqueue({ type: "close" });
            break;
        case "load":
        case "finish":
            enqueue(data);
            break;
    }
};

function attachAudioPort(port) {
    audioPort?.close();
    audioPort = port ?? null;
    if (audioPort) {
        audioPort.onmessage = (event) => {
            portActivity++;
            enqueueAudio(event.data);
        };
    }
}

// Shows the lag also while the engine is loading or waiting on something asynchronous, and the last progress once the
// queue has run empty: a sender that waits for the lag to shrink would otherwise wait forever.
setInterval(() => {
    const waiting = running && receivedSamples > processedSamples;
    if (session !== "failed" && (waiting || reportedSamples !== processedSamples) && performance.now() - lastStatsAt >= STATS_INTERVAL_MS) {
        postStats();
    }
}, STATS_INTERVAL_MS);
