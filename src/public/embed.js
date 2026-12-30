import { detectCapabilities } from "./capabilities.js";
import { createHello, findStartProblem, isAllowedOrigin, readStartRequest, toPublicMessage } from "./embed-protocol.js";
import { MODELS, findModel } from "./models.js";
import { showSourceLink } from "./source-link.js";

const CLOSE_TIMEOUT_MS = 5_000;

const elements = Object.fromEntries(
    ["modelName", "state", "progress", "lastText", "numbers", "source"].map((id) => [id, document.getElementById(id)]));

const [config, capabilities] = await Promise.all([
    fetch("config.json").then((response) => response.json()),
    detectCapabilities(),
]);
const allowedOrigins = config.allowedParentOrigins ?? [];
let current = null;

/** Asks the worker to free its memory, and makes sure it is gone even if a long step keeps it busy. */
function closeSession(session) {
    session.textPort.close();
    session.worker.onmessage = null;
    session.worker.postMessage({ type: "close" });
    setTimeout(() => session.worker.terminate(), CLOSE_TIMEOUT_MS);
    if (current === session) {
        current = null;
        elements.progress.hidden = true;
        elements.state.textContent = "Đã đóng";
    }
}

function show(message) {
    const { state, progress, lastText, numbers } = elements;
    progress.hidden = message.type !== "progress";
    switch (message.type) {
        case "progress":
            state.textContent = "Đang tải model…";
            if (message.total) {
                progress.max = message.total;
                progress.value = message.loaded;
            } else {
                progress.removeAttribute("value");
            }
            break;
        case "ready":
            state.textContent = `Đang nghe (${message.info.backend}, ${message.info.threads} luồng)`;
            break;
        case "partial":
        case "final":
            lastText.textContent = message.text;
            break;
        case "stats":
            numbers.textContent = `Đã xử lý ${message.processedSec.toFixed(0)} giây, đang trễ ${message.lagSec.toFixed(1)} giây`;
            break;
        case "finished":
            if (!message.failed) {
                state.textContent = "Đã xong";
            }
            break;
        case "error":
            state.textContent = `Lỗi: ${message.message}`;
            break;
    }
}

function start(request) {
    if (current) {
        closeSession(current);
    }
    const problem = findStartProblem(request, MODELS, capabilities);
    if (problem) {
        const error = { type: "error", message: problem };
        request.textPort.postMessage(error);
        request.audioPort.close();
        show(error);
        return;
    }
    elements.modelName.textContent = findModel(request.modelId).label;
    elements.state.textContent = "Đang nạp model…";
    elements.lastText.textContent = "";
    const { textPort, audioPort } = request;
    const worker = new Worker(new URL("./asr-worker.js", import.meta.url), { type: "module" });
    const session = { worker, textPort };
    current = session;
    const relay = (message) => {
        const publicMessage = toPublicMessage(message);
        if (publicMessage) {
            textPort.postMessage(publicMessage);
        }
        show(message);
    };
    worker.onmessage = ({ data }) => relay(data);
    worker.onerror = (event) => relay({ type: "error", message: event.message || "Không chạy được Worker" });
    textPort.onmessage = ({ data }) => {
        if (data?.type === "finish") {
            worker.postMessage({ type: "finish" });
        } else if (data?.type === "close") {
            closeSession(session);
        }
    };
    worker.postMessage({ type: "load", modelId: request.modelId, language: request.language });
    worker.postMessage({ type: "start", audioPort }, [audioPort]);
}

window.addEventListener("message", (event) => {
    const request = readStartRequest(event, window.parent, allowedOrigins);
    if (request) {
        start({ ...request, modelId: request.modelId ?? new URLSearchParams(location.search).get("model") });
    }
});

showSourceLink(elements.source, config.sourceUrl);
elements.modelName.textContent = findModel(new URLSearchParams(location.search).get("model"))?.label ?? "Chưa chọn model";
if (window.parent === window) {
    elements.state.textContent = "Trang này dùng để nhúng vào trang khác";
} else {
    // Where the parent's origin is not known, each allowed one is tried; the browser delivers only the right one.
    const parentOrigin = location.ancestorOrigins?.[0];
    const targets = parentOrigin === undefined ? allowedOrigins : [parentOrigin].filter((origin) => isAllowedOrigin(origin, allowedOrigins));
    for (const target of targets) {
        window.parent.postMessage(createHello(MODELS, capabilities), target);
    }
    elements.state.textContent = targets.length > 0 ? "Sẵn sàng" : "Trang nhúng không nằm trong danh sách được phép";
}
