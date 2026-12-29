// Keeps downloaded model files in the browser (Cache Storage). The key has the hash of the file, so a published site
// needs no request at all for a file it has, and a changed file is downloaded again.
import { ASSET_VERSIONS } from "./asset-versions.js";

const CACHE_NAME = "models-v1";
const ROOT = new URL("./", import.meta.url);

/** The address a file is kept under, or null when it is not one to keep. */
export function cacheKey(url, versions = ASSET_VERSIONS, root = ROOT) {
    const { origin, pathname } = new URL(url, root);
    if (!versions || origin !== root.origin || !pathname.startsWith(root.pathname)) {
        return null;
    }
    const path = decodeURIComponent(pathname.slice(root.pathname.length));
    return Object.hasOwn(versions, path) ? `${origin}${pathname}?sha256=${versions[path]}` : null;
}

async function store(cache, key, response) {
    await cache.put(key, response);
    const { pathname } = new URL(key);
    for (const request of await cache.keys()) {
        if (request.url !== key && new URL(request.url).pathname === pathname) {
            await cache.delete(request);
        }
    }
}

/** A drop-in fetch. Any trouble with the cache (private window, full disk) only means a normal download. */
export async function cachedFetch(input, init = {}) {
    const url = input instanceof Request ? input.url : String(input);
    const method = init.method ?? "GET";
    const isPartial = new Headers(init.headers).has("range");
    const key = globalThis.caches && !isPartial && ["GET", "HEAD"].includes(method) ? cacheKey(url) : null;
    const cache = key && await caches.open(CACHE_NAME).catch(() => null);
    if (!cache) {
        return fetch(input, init);
    }
    const kept = await cache.match(key).catch(() => undefined);
    if (kept) {
        return method === "HEAD" ? new Response(null, { headers: kept.headers }) : kept;
    }
    // With the hash in the address, a proxy or CDN on the way cannot answer with an older file either.
    const response = await fetch(key, init);
    if (method === "GET" && response.status === 200) {
        store(cache, key, response.clone()).catch((error) => console.warn("The model could not be kept:", error));
    }
    return response;
}
