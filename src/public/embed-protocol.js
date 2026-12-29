// The rules of the embed protocol (docs/Design-vi.md), apart from the page so they can be tested.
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
