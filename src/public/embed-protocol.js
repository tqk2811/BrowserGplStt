// The rules of the embed protocol (docs/EmbedProtocol.md), apart from the page so they can be tested.
import { unavailableReason } from "./capabilities.js";

export const PROTOCOL = "browser-gpl-stt";
export const VERSION = 1;
export const SAMPLE_RATE = 16_000;

export function isAllowedOrigin(origin, allowedOrigins) {
    return typeof origin === "string" && origin !== "null" && allowedOrigins.includes(origin);
}

export function createHello(models, capabilities) {
    return {
        protocol: PROTOCOL,
        version: VERSION,
        type: "hello",
        models: models.map((model) => {
            const { id, label, license, approxBytes, languages, punctuation, streaming, requires } = model;
            return {
                id, label, license, approxBytes, languages, punctuation, streaming, requires,
                unavailableReason: unavailableReason(model, capabilities),
            };
        }),
    };
}

/** The start request in a message event, or null when the message is not one for us from someone we trust. */
export function readStartRequest(event, parentWindow, allowedOrigins) {
    const { data, origin, source, ports } = event;
    if (source !== parentWindow || !isAllowedOrigin(origin, allowedOrigins)) {
        return null;
    }
    if (data?.protocol !== PROTOCOL || data.version !== VERSION || data.type !== "start" || ports.length !== 2) {
        return null;
    }
    return {
        modelId: data.model,
        language: data.language ?? "vi",
        sampleRate: data.sampleRate,
        audioPort: ports[0],
        textPort: ports[1],
    };
}

/** Everything the text port may carry: message type -> field -> how to copy it. The document lists the same fields. */
const same = (value) => value;
const PUBLIC_FIELDS = {
    progress: { loaded: same, total: same },
    ready: { info: ({ backend, threads }) => ({ backend, threads }), loadMs: same },
    partial: { text: same, start: same },
    final: { id: same, text: same, start: same, end: same },
    stats: { audioSec: same, processedSec: same, busyMs: same, lagSec: same },
    finished: { failed: Boolean },
    error: { message: same },
};

/** The part of a worker message that belongs to the protocol, or null: what the worker says beyond it stays inside. */
export function toPublicMessage(message) {
    if (!Object.hasOwn(PUBLIC_FIELDS, message?.type)) {
        return null;
    }
    const result = { type: message.type };
    for (const [field, copy] of Object.entries(PUBLIC_FIELDS[message.type])) {
        if (message[field] !== undefined) {
            result[field] = copy(message[field]);
        }
    }
    return result;
}

/** What is wrong with a start request, or null. */
export function findStartProblem({ modelId, language, sampleRate }, models, capabilities) {
    const model = models.find((candidate) => candidate.id === modelId);
    if (!model) {
        return `Không có model "${modelId}"`;
    }
    if (sampleRate !== SAMPLE_RATE) {
        return `sampleRate phải là ${SAMPLE_RATE}`;
    }
    if (!model.languages.includes(language)) {
        return `Model "${modelId}" không hỗ trợ ngôn ngữ "${language}"`;
    }
    const reason = unavailableReason(model, capabilities);
    return reason && `Không chạy được model "${modelId}": ${reason}`;
}
