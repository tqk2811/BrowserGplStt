import { AsrClient } from "./asr-client.js";
import { TARGET_RATE, decodeAudioFile, feedSamples, listMicrophones, openMicrophone } from "./audio/capture.js";
import { detectCapabilities, unavailableReason } from "./capabilities.js";
import { MODELS, findModel } from "./models.js";
import { showSourceLink } from "./source-link.js";
import { encodeWav, toInt16 } from "./wav.js";
import { wordErrorRate } from "./wer.js";

const LANGUAGE = "vi";
const LAG_WARNING_SEC = 5;
// How far a file may run ahead of the engine at full speed, so that Stop takes effect soon.
const FAST_AHEAD_SEC = 30;
const REFRESH_MS = 250;
const NEAR_BOTTOM_PX = 24;

const ENGINE_NAMES = { tinyasr: "TinyASR", moonshine: "Moonshine", vietasr: "viet-asr", whisper: "Whisper" };

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map((element) => [element.id, element]));
const number = (value, digits) => value.toLocaleString("vi-VN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const seconds = (value) => `${number(value, 1)} giây`;
const megabytes = (bytes) => `${number(bytes / 1e6, 0)} MB`;
const checkedValue = (name) => document.querySelector(`input[name="${name}"]:checked`).value;

/** "idle", "loading", "running" (audio is coming in) or "finishing" (the rest is being processed). */
let phase = "idle";
let client = null;
let loadedModelId = null;
let loadMs = null;
let engineInfo = null;
let session = null; // the transcript on screen and everything measured about it

// ---- settings and the URL ----

function restoreFromUrl(capabilities) {
    const query = new URLSearchParams(location.search);
    const wanted = findModel(query.get("model"));
    const usable = (model) => model && unavailableReason(model, capabilities) === null;
    ui.model.value = (usable(wanted) ? wanted : MODELS.find(usable))?.id ?? "";
    for (const name of ["source", "pace"]) {
        const input = [...document.querySelectorAll(`input[name="${name}"]`)].find((radio) => radio.value === query.get(name));
        if (input) {
            input.checked = true;
        }
    }
    ui.echo.checked = query.get("echo") === "1";
}

function saveToUrl() {
    const url = new URL(location.href);
    url.searchParams.set("model", ui.model.value);
    url.searchParams.set("source", checkedValue("source"));
    url.searchParams.set("pace", checkedValue("pace"));
    url.searchParams.set("echo", ui.echo.checked ? "1" : "0");
    history.replaceState(history.state, "", url);
}

function fillModels(capabilities) {
    for (const [engine, models] of Map.groupBy(MODELS, (model) => model.engine)) {
        const group = document.createElement("optgroup");
        group.label = ENGINE_NAMES[engine] ?? engine;
        for (const model of models) {
            const reason = unavailableReason(model, capabilities);
            const option = new Option(`${model.label} · ${model.license} · ${megabytes(model.approxBytes)}`, model.id);
            if (reason) {
                option.disabled = true;
                option.text += ` · không dùng được: ${reason}`;
            }
            group.append(option);
        }
        ui.model.append(group);
    }
}

function fillLicenses() {
    ui.licenses.append(...MODELS.filter((model) => model.engine !== "tinyasr").map((model) => {
        const item = document.createElement("li");
        item.textContent = `Model ${model.label}: ${model.license}`;
        return item;
    }));
}

async function refreshDevices() {
    const selected = ui.device.value;
    const devices = await listMicrophones();
    ui.device.replaceChildren(
        new Option("Micro mặc định", ""),
        ...devices.filter(({ deviceId }) => deviceId !== "default" && deviceId !== "communications")
            .map((device, i) => new Option(device.label || `Micro ${i + 1}`, device.deviceId)),
    );
    if ([...ui.device.options].some((option) => option.value === selected)) {
        ui.device.value = selected;
    }
}

// ---- what is on screen ----

function setPhase(next, status) {
    phase = next;
    ui.status.textContent = status;
    render();
}

function showError(message) {
    ui.error.textContent = message;
    ui.error.hidden = !message;
}

function render() {
    const model = findModel(ui.model.value);
    const isMic = checkedValue("source") === "mic";
    ui.modelNote.textContent = model
        ? `Giấy phép ${model.license}, tải khoảng ${megabytes(model.approxBytes)}. `
            + (model.streaming === "native" ? "Ra chữ liên tục khi đang nói. " : "Nhận dạng theo từng câu. ")
            + (model.punctuation ? "Có dấu câu." : "Không có dấu câu.")
        : "Trình duyệt này không chạy được model nào.";
    ui.micOptions.hidden = !isMic;
    ui.fileOptions.hidden = isMic;
    const idle = phase === "idle";
    ui.load.textContent = phase === "loading" ? "Huỷ tải" : loadedModelId === ui.model.value ? "Đã nạp model" : "Tải model";
    ui.load.disabled = !(phase === "loading" || (idle && model && loadedModelId !== model.id));
    ui.start.disabled = !idle || !model || (!isMic && ui.file.files.length === 0);
    ui.stop.disabled = phase !== "running";
    for (const input of document.querySelectorAll("fieldset input, fieldset select")) {
        input.disabled = !idle;
    }
    ui.exportText.disabled = ui.exportJson.disabled = !session || session.finals.size === 0;
    ui.exportWav.disabled = !session || session.audio.length === 0 || !idle;
    renderMetrics();
}

function renderMetrics() {
    ui.metricLoad.textContent = loadMs === null ? "–" : seconds(loadMs / 1000);
    ui.metricBackend.textContent = engineInfo ? `${engineInfo.backend}, ${engineInfo.threads} luồng` : "–";
    const lag = client && (phase === "running" || phase === "finishing") ? client.lagSec : null;
    ui.metricLag.textContent = lag === null ? "–" : seconds(lag);
    ui.lagWarning.hidden = !(session?.live && lag > LAG_WARNING_SEC);
    if (!ui.lagWarning.hidden) {
        // Kept without a changing number: screen readers announce every change of an alert.
        ui.lagWarning.textContent = `Đang trễ hơn ${LAG_WARNING_SEC} giây: máy này chạy không kịp model đã chọn. Âm thanh vẫn được giữ lại để xử lý, nhưng nên đổi sang model nhẹ hơn.`;
    }
    ui.metricAudio.textContent = session ? seconds(session.samples / TARGET_RATE) : "–";
    const rtf = session?.stats?.processedSec > 0 ? session.stats.busyMs / 1000 / session.stats.processedSec : null;
    ui.metricRtf.textContent = rtf === null ? "–" : `${number(rtf, 2)} (${rtf < 1 ? `nhanh gấp ${number(1 / rtf, 1)} lần` : "không kịp"})`;
    ui.metricFirst.textContent = session?.firstTextMs == null ? "–" : seconds(session.firstTextMs / 1000);
}

/** Changes the transcript, and follows its end only for a reader who is already there. */
function changeTranscript(change) {
    const box = ui.transcript;
    const follow = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX;
    change();
    ui.empty.hidden = ui.finals.childElementCount > 0 || ui.partial.textContent !== "";
    if (follow) {
        box.scrollTop = box.scrollHeight;
    }
}

function showFinal({ id, text, start, end }) {
    session.finals.set(id, { id, text, start, end });
    changeTranscript(() => {
        let span = ui.finals.querySelector(`[data-id="${CSS.escape(id)}"]`);
        if (!span) {
            span = document.createElement("span");
            span.dataset.id = id;
            ui.finals.append(span);
        }
        span.textContent = text.endsWith("\n") ? text : `${text} `;
        span.title = `${number(start, 1)} – ${number(end, 1)} giây`;
        ui.partial.textContent = "";
    });
}

const transcriptText = () => [...session.finals.values()].map(({ text }) => (text.endsWith("\n") ? text : `${text} `)).join("").trim();

function renderWer() {
    const reference = ui.reference.value;
    const result = session && phase === "idle" ? wordErrorRate(reference, transcriptText()) : null;
    ui.wer.textContent = !result || result.rate === null
        ? ""
        : `Tỉ lệ từ sai: ${number(result.rate * 100, 1)}% trên ${result.words} từ (sai ${result.substitutions}, thiếu ${result.deletions}, thừa ${result.insertions}).`;
}

// ---- the model ----

function onWorkerMessage(message) {
    switch (message.type) {
        case "progress":
            showProgress(message);
            break;
        case "ready":
            engineInfo = message.info;
            break;
        case "stats":
            if (session) {
                session.stats = message;
            }
            break;
        case "partial":
        case "final":
            noteFirstText(message.text);
            if (message.type === "final") {
                showFinal(message);
                render();
            } else {
                changeTranscript(() => {
                    ui.partial.textContent = message.text;
                });
            }
            break;
        case "error":
            showError(`Lỗi: ${message.message}`);
            // The engine takes no more audio: end the recording instead of collecting what nobody will read.
            if (session) {
                session.failed = true;
                session.stopSource?.();
            }
            break;
    }
}

function noteFirstText(text) {
    if (text && session.firstTextMs === null) {
        session.firstTextMs = performance.now() - session.startedAt;
    }
}

function showProgress({ loaded, total }) {
    const expected = Math.max(total ?? findModel(ui.model.value).approxBytes, loaded);
    ui.progress.hidden = false;
    ui.progress.max = expected;
    ui.progress.value = loaded;
    ui.progressText.textContent = `${megabytes(loaded)} / ${megabytes(expected)}`;
}

function hideProgress() {
    ui.progress.hidden = true;
    ui.progressText.textContent = "";
}

function closeClient() {
    client?.close();
    client = null;
    loadedModelId = null;
    engineInfo = null;
    loadMs = null;
    hideProgress();
}

/** Makes the chosen model ready for a new session. Returns false when it failed or was cancelled. */
async function loadModel() {
    const modelId = ui.model.value;
    if (loadedModelId !== modelId) {
        closeClient();
    }
    client ??= new AsrClient(TARGET_RATE, onWorkerMessage);
    const loading = client;
    setPhase("loading", "Đang nạp model…");
    try {
        const ready = await loading.load(modelId, LANGUAGE);
        if (!ready.reused) {
            loadMs = ready.loadMs;
        }
        loadedModelId = modelId;
        navigator.storage?.persist?.().catch(() => {}); // asks the browser not to drop the kept model when the disk fills up
        hideProgress();
        return true;
    } catch (error) {
        // A cancelled load has already been replaced on screen by whatever cancelled it.
        if (error.name !== "AbortError") {
            closeClient();
            showError(`Không nạp được model: ${error.message}`);
            setPhase("idle", "");
        }
        return false;
    }
}

// ---- a session ----

function microphoneError(error) {
    switch (error.name) {
        case "NotAllowedError":
        case "SecurityError":
            return "Trình duyệt chưa cho phép dùng micro. Hãy cấp quyền rồi thử lại.";
        case "NotFoundError":
        case "OverconstrainedError":
            return "Không tìm thấy micro đã chọn.";
        case "NotReadableError":
            return "Không mở được micro, có thể ứng dụng khác đang dùng.";
        case "NotSupportedError":
            return "Trang này không dùng được micro. Hãy mở bằng https hoặc localhost.";
        default:
            return `Không mở được micro: ${error.message}`;
    }
}

function beginSession(modelId, live) {
    session = {
        modelId,
        live,
        startedAt: performance.now(),
        createdAt: new Date(),
        finals: new Map(),
        audio: [],
        samples: 0,
        stats: null,
        firstTextMs: null,
        stopSource: null,
        failed: false,
        abandoned: false,
    };
    changeTranscript(() => {
        ui.finals.replaceChildren();
        ui.partial.textContent = "";
    });
    ui.wer.textContent = "";
    client.start();
    return session;
}

/** Sends a block of the given session; blocks of a session that was given up are dropped. */
function sendChunk(target, chunk) {
    if (target !== session || target.abandoned) {
        return;
    }
    target.audio.push(toInt16(chunk));
    target.samples += chunk.length;
    client.sendAudio(chunk);
}

async function start() {
    showError("");
    const isMic = checkedValue("source") === "mic";
    const file = ui.file.files[0];
    if (!await loadModel()) {
        return;
    }
    const model = client;
    try {
        await (isMic ? runMicrophone() : runFile(file));
    } catch (error) {
        if (client !== model) {
            return; // another model is being loaded by now
        }
        showError(isMic ? microphoneError(error) : `Không đọc được tệp: ${error.message}`);
        setPhase("idle", "");
    }
}

async function runMicrophone() {
    const model = client;
    let target = null;
    setPhase("loading", "Đang mở micro…");
    const microphone = await openMicrophone({
        deviceId: ui.device.value,
        echoCancellation: ui.echo.checked,
        onChunk: (chunk) => target && sendChunk(target, chunk),
        onEnded: () => {
            showError("Micro đã bị ngắt.");
            target?.stopSource?.();
        },
    });
    if (client !== model) {
        await microphone.stop(); // the model was changed while the permission question was open
        return;
    }
    target = beginSession(ui.model.value, true);
    setPhase("running", `Đang nghe: ${microphone.label}`);
    refreshDevices();
    target.stopSource = async () => {
        target.stopSource = null;
        if (target === session && !target.abandoned) {
            setPhase("finishing", "Đang xử lý nốt phần còn lại…");
        }
        await microphone.stop();
        await finishSession(target);
    };
}

async function runFile(file) {
    const model = client;
    setPhase("loading", "Đang đọc tệp…");
    const samples = await decodeAudioFile(file);
    if (client !== model) {
        return;
    }
    const realtime = checkedValue("pace") === "realtime";
    const target = beginSession(ui.model.value, realtime);
    const controller = new AbortController();
    target.stopSource = () => {
        target.stopSource = null;
        controller.abort();
    };
    setPhase("running", `Đang chạy tệp ${file.name} (${seconds(samples.length / TARGET_RATE)})`);
    await feedSamples(samples, {
        realtime,
        signal: controller.signal,
        onChunk: async (chunk) => {
            sendChunk(target, chunk);
            while (!realtime && !controller.signal.aborted && client?.lagSec > FAST_AHEAD_SEC) {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
        },
    });
    target.stopSource = null;
    await finishSession(target);
}

async function finishSession(target) {
    if (target !== session || target.abandoned) {
        return;
    }
    setPhase("finishing", "Đang xử lý nốt phần còn lại…");
    try {
        await client.finish();
    } catch (error) {
        if (error.name !== "AbortError") {
            showError(`Lỗi: ${error.message}`);
            abandon("Đã dừng vì lỗi.");
        }
        return;
    }
    changeTranscript(() => {
        ui.partial.textContent = "";
    });
    setPhase("idle", target.failed ? "Đã dừng vì lỗi." : "Đã xong.");
    renderWer();
}

/** Drops the running session and the engine; what was recognized stays on screen. */
function abandon(status) {
    const stopSource = session?.stopSource;
    if (session) {
        session.abandoned = true;
    }
    closeClient();
    setPhase("idle", status);
    stopSource?.();
    renderWer();
}

// ---- export ----

function save(parts, type, extension) {
    const link = document.createElement("a");
    const stamp = session.createdAt.toISOString().slice(0, 19).replace(/[:T]/g, "-");
    link.href = URL.createObjectURL(new Blob(parts, { type }));
    link.download = `${session.modelId}-${stamp}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

function exportJson() {
    const { modelId, createdAt, finals, samples, stats, firstTextMs } = session;
    const reference = ui.reference.value.trim();
    const result = {
        model: modelId,
        license: findModel(modelId).license,
        language: LANGUAGE,
        createdAt: createdAt.toISOString(),
        audioSec: samples / TARGET_RATE,
        processedSec: stats?.processedSec ?? 0,
        rtf: stats?.processedSec > 0 ? stats.busyMs / 1000 / stats.processedSec : null,
        firstTextMs,
        sentences: [...finals.values()],
        reference: reference || null,
        wer: reference ? wordErrorRate(reference, transcriptText()) : null,
    };
    save([JSON.stringify(result, null, 2)], "application/json", "json");
}

// ---- wiring ----

ui.model.addEventListener("change", () => {
    saveToUrl();
    showError("");
    if (phase !== "idle") {
        abandon("Đã dừng vì đổi model.");
    } else {
        closeClient();
        setPhase("idle", "");
    }
});
ui.load.addEventListener("click", async () => {
    if (phase === "loading") {
        abandon("Đã huỷ.");
        return;
    }
    showError("");
    if (await loadModel()) {
        setPhase("idle", "Model đã sẵn sàng.");
    }
});
ui.start.addEventListener("click", start);
ui.stop.addEventListener("click", () => {
    ui.stop.disabled = true;
    session.stopSource?.();
});
for (const input of [...document.querySelectorAll('input[name="source"], input[name="pace"]'), ui.echo]) {
    input.addEventListener("change", () => {
        saveToUrl();
        render();
    });
}
ui.file.addEventListener("change", render);
ui.reference.addEventListener("change", renderWer);
ui.exportText.addEventListener("click", () => save([`${transcriptText()}\n`], "text/plain;charset=utf-8", "txt"));
ui.exportJson.addEventListener("click", exportJson);
ui.exportWav.addEventListener("click", () => save(encodeWav(session.audio, TARGET_RATE), "audio/wav", "wav"));
navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
setInterval(() => phase !== "idle" && renderMetrics(), REFRESH_MS);

const [config, capabilities] = await Promise.all([
    fetch("config.json").then((response) => response.json()),
    detectCapabilities(),
]);
fillModels(capabilities);
fillLicenses();
restoreFromUrl(capabilities);
showSourceLink(ui.source, config.sourceUrl);
await refreshDevices();
setPhase("idle", "");
