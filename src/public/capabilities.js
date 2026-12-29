/** What this page can offer a model. An adapter must really exist: navigator.gpu alone is not enough. */
export async function detectCapabilities() {
    const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
    return { crossOriginIsolated: globalThis.crossOriginIsolated === true, webgpu: Boolean(adapter) };
}

const REASONS = {
    crossOriginIsolated: "trang chưa được cách ly nguồn nên không chạy đa luồng được",
    webgpu: "trình duyệt hoặc máy này không có WebGPU",
};

/** Why a model cannot run here, or null when it can. */
export function unavailableReason(model, capabilities) {
    const missing = model.requires.filter((name) => !capabilities[name]);
    return missing.length === 0 ? null : missing.map((name) => REASONS[name] ?? `thiếu ${name}`).join("; ");
}
