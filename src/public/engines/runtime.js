/** Helpers shared by the engines: same-origin asset URLs, downloads with progress, ONNX Runtime set-up. */
import { cachedFetch } from "../model-cache.js";

const PUBLIC_ROOT = new URL("../", import.meta.url);

export const assetUrl = (path) => new URL(path, PUBLIC_ROOT).href;

/** Files every VAD-segmented engine needs besides its own model. */
export const VAD_MODEL = "models/silero-vad/silero_vad_v5.onnx";

/** Threads need SharedArrayBuffer. Beyond 8 the small models here only get slower, and half the cores are often SMT. */
export function pickThreads(requested) {
    if (!globalThis.crossOriginIsolated) {
        return 1;
    }
    return requested > 0 ? Math.floor(requested) : Math.min(8, Math.max(1, Math.floor((navigator.hardwareConcurrency ?? 2) / 2)));
}

async function contentLength(url) {
    const response = await cachedFetch(url, { method: "HEAD" });
    return response.ok ? Number(response.headers.get("content-length")) || undefined : undefined;
}

/** Downloads files (paths under public/) and returns path -> Uint8Array. onProgress gets totals over all files. */
export async function fetchAssets(paths, onProgress = () => {}) {
    const sizes = await Promise.all(paths.map((path) => contentLength(assetUrl(path)).catch(() => undefined)));
    const total = sizes.includes(undefined) ? undefined : sizes.reduce((sum, size) => sum + size, 0);
    const files = new Map();
    let loaded = 0;
    for (const path of paths) {
        const response = await cachedFetch(assetUrl(path));
        if (!response.ok) {
            throw new Error(`Cannot load ${path}: HTTP ${response.status}. Run "npm run setup" to download the models.`);
        }
        const chunks = [];
        let size = 0;
        for (const reader = response.body.getReader(); ;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            chunks.push(value);
            size += value.length;
            onProgress({ loaded: loaded + size, total, file: path });
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
        }
        loaded += size;
        files.set(path, bytes);
    }
    return files;
}

/** Loads the CPU-only ONNX Runtime from vendor/. The thread count is fixed by the first session of the worker. */
export async function loadOrt(threads) {
    const ort = await import("../vendor/onnxruntime-web/ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = {
        mjs: assetUrl("vendor/onnxruntime-web/ort-wasm-simd-threaded.mjs"),
        wasm: assetUrl("vendor/onnxruntime-web/ort-wasm-simd-threaded.wasm"),
    };
    ort.env.wasm.numThreads = threads;
    return ort;
}
