// A minimal parent page: everything another site needs to embed the lab is in this file.
import { decodeAudioFile, feedSamples, openMicrophone } from "/audio/capture.js";

const LAG_LIMIT_SEC = 5;
const element = (id) => document.getElementById(id);
const { labOrigin } = await (await fetch("demo.json")).json();
const frame = element("frame");
let session = null;

window.addEventListener("message", (event) => {
    const { data } = event;
    if (event.source !== frame.contentWindow || event.origin !== labOrigin || data?.protocol !== "browser-gpl-stt") {
        return;
    }
    if (data.version === 1 && data.type === "hello") {
        element("model").replaceChildren(...data.models.map((model) => {
            const option = new Option(model.label, model.id);
            option.disabled = model.unavailableReason !== null;
            return option;
        }));
        const wanted = new URLSearchParams(location.search).get("model");
        if (data.models.some((model) => model.id === wanted)) {
            element("model").value = wanted;
        }
        setIdle("Khung đã sẵn sàng");
    }
});
frame.src = `${labOrigin}/embed.html`;

function setIdle(text) {
    element("state").textContent = text;
    element("microphone").disabled = element("sendFile").disabled = false;
    element("stop").disabled = true;
}

function openSession() {
    session?.text.postMessage({ type: "close" });
    const audio = new MessageChannel();
    const text = new MessageChannel();
    const finals = new Map();
    const opened = { audio: audio.port1, text: text.port1, stop: null };
    session = opened;
    text.port1.onmessage = ({ data }) => {
        if (session !== opened) {
            return;
        }
        switch (data.type) {
            case "ready":
                element("state").textContent = `Đang nhận dạng (${data.info.threads} luồng)`;
                break;
            case "partial":
                element("partial").textContent = data.text;
                break;
            case "final":
                finals.set(data.id, data.text);
                element("final").textContent = [...finals.values()].join(" ");
                element("partial").textContent = "";
                break;
            case "stats":
                element("numbers").textContent = `Trễ ${data.lagSec.toFixed(1)} giây${data.lagSec > LAG_LIMIT_SEC ? ", máy này chạy không kịp" : ""}`;
                break;
            case "finished":
                if (!data.failed) {
                    setIdle("Đã xong");
                }
                break;
            case "error":
                opened.stop?.();
                setIdle(`Lỗi: ${data.message}`);
                break;
        }
    };
    frame.contentWindow.postMessage(
        { protocol: "browser-gpl-stt", version: 1, type: "start", model: element("model").value, language: "vi", sampleRate: 16000 },
        labOrigin,
        [audio.port2, text.port2],
    );
    element("final").textContent = element("partial").textContent = element("numbers").textContent = "";
    element("state").textContent = "Đang nạp model…";
    element("microphone").disabled = element("sendFile").disabled = true;
    element("stop").disabled = false;
    return opened;
}

const send = (target, chunk) => target.audio.postMessage(chunk, [chunk.buffer]);

element("sendFile").addEventListener("click", async () => {
    const file = element("file").files[0];
    if (!file) {
        element("state").textContent = "Hãy chọn tệp trước";
        return;
    }
    element("microphone").disabled = element("sendFile").disabled = true;
    try {
        const samples = await decodeAudioFile(file);
        const target = openSession();
        const controller = new AbortController();
        target.stop = () => controller.abort();
        await feedSamples(samples, {
            realtime: true,
            signal: controller.signal,
            onChunk: (chunk) => send(target, chunk),
        });
        target.text.postMessage({ type: "finish" });
    } catch (error) {
        setIdle(`Lỗi: ${error.message}`);
    }
});

element("microphone").addEventListener("click", async () => {
    element("microphone").disabled = element("sendFile").disabled = true;
    try {
        let target = null;
        const early = [];
        const microphone = await openMicrophone({ onChunk: (chunk) => (target ? send(target, chunk) : early.push(chunk)) });
        target = openSession();
        early.forEach((chunk) => send(target, chunk));
        target.stop = async () => {
            await microphone.stop();
            target.text.postMessage({ type: "finish" });
        };
    } catch (error) {
        setIdle(`Lỗi: ${error.message}`);
    }
});

element("stop").addEventListener("click", () => {
    element("stop").disabled = true;
    session?.stop?.();
});
