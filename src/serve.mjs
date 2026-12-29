// Static server of the lab, without dependencies.
//   node serve.mjs [--embed-demo]
// PORT (8787), HOST (127.0.0.1), ASR_CONFIG (public/config.json), EMBED_DEMO_PORT (8788).
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";

const SRC_DIR = import.meta.dirname;
const PUBLIC_DIR = path.join(SRC_DIR, "public");
const OCTET_STREAM = "application/octet-stream";

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".wav": "audio/wav",
    ".svg": "image/svg+xml",
};

export function contentType(file) {
    const name = path.basename(file);
    return /^(LICENSE|NOTICE|COPYING)$/i.test(name) ? MIME_TYPES[".txt"] : MIME_TYPES[path.extname(name).toLowerCase()] ?? OCTET_STREAM;
}

/** Origins end up in a header, so anything that is not exactly an origin is refused. */
export function readAllowedOrigins(config) {
    const origins = config.allowedParentOrigins ?? [];
    for (const origin of origins) {
        if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) {
            throw new Error(`allowedParentOrigins: "${origin}" is not an origin such as https://example.com`);
        }
    }
    return origins;
}

export function contentSecurityPolicy(frameAncestors) {
    return [
        "default-src 'none'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self'",
        "connect-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "media-src 'self' blob:",
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${frameAncestors.join(" ")}`,
    ].join("; ");
}

export function labHeaders(urlPath, allowedOrigins) {
    const embed = urlPath === "/embed.html";
    const headers = {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Content-Security-Policy": contentSecurityPolicy(embed && allowedOrigins.length > 0 ? allowedOrigins : ["'self'"]),
        "Permissions-Policy": "camera=(), geolocation=()",
        "Referrer-Policy": "strict-origin-when-cross-origin",
    };
    if (embed) {
        // Chrome isolates the frame by itself with this, whatever the embedding page sends.
        headers["Document-Isolation-Policy"] = "isolate-and-require-corp";
    }
    return headers;
}

/** Maps a raw request path to a file below one of the mounts, or null. `mounts` is { "/prefix/": directory }. */
export function resolveFile(rawPath, mounts) {
    let urlPath;
    try {
        urlPath = decodeURIComponent(rawPath);
    } catch {
        return null;
    }
    // No backslash, drive or alternate stream syntax, control character, or dot segment ever reaches the file system.
    if (!urlPath.startsWith("/") || /[\\:\u0000-\u001f]/.test(urlPath) || urlPath.split("/").some((part) => /^\.|[. ]$/.test(part))) {
        return null;
    }
    const prefix = Object.keys(mounts).filter((p) => urlPath.startsWith(p)).sort((a, b) => b.length - a.length)[0];
    if (prefix === undefined) {
        return null;
    }
    const relative = urlPath.slice(prefix.length);
    return path.join(mounts[prefix], relative === "" || relative.endsWith("/") ? `${relative}index.html` : relative);
}

async function statInside(file, mounts) {
    try {
        const real = await realpath(file);
        const roots = await Promise.all(Object.values(mounts).map((root) => realpath(root)));
        if (!roots.some((root) => real.startsWith(root + path.sep))) {
            return null;
        }
        const info = await stat(real);
        return info.isFile() ? info : null;
    } catch {
        return null;
    }
}

/** `virtual` maps a path to generated JSON; `headersFor(path)` gives the policy headers. */
export function createStaticServer({ mounts, virtual = {}, headersFor = () => ({}) }) {
    return http.createServer(async (request, response) => {
        const rawPath = request.url.split("?")[0];
        for (const [name, value] of Object.entries(headersFor(rawPath === "/" ? "/index.html" : rawPath))) {
            response.setHeader(name, value);
        }
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Cache-Control", "no-cache");
        const plain = (status, text) => {
            response.writeHead(status, { "Content-Type": MIME_TYPES[".txt"] });
            response.end(text);
        };
        if (request.method !== "GET" && request.method !== "HEAD") {
            response.setHeader("Allow", "GET, HEAD");
            return plain(405, "Method not allowed");
        }
        if (Object.hasOwn(virtual, rawPath)) {
            response.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
            return response.end(request.method === "HEAD" ? undefined : JSON.stringify(virtual[rawPath]));
        }
        const file = resolveFile(rawPath, mounts);
        const info = file && await statInside(file, mounts);
        if (!info) {
            return plain(404, "Not found");
        }
        const etag = `"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
        response.setHeader("ETag", etag);
        if (request.headers["if-none-match"] === etag) {
            response.writeHead(304);
            return response.end();
        }
        response.writeHead(200, { "Content-Type": contentType(file), "Content-Length": info.size });
        if (request.method === "HEAD") {
            return response.end();
        }
        pipeline(createReadStream(file), response, () => {});
    });
}

export function createLabServer(config, extraMounts = {}) {
    const allowedOrigins = readAllowedOrigins(config);
    return createStaticServer({
        mounts: { "/": PUBLIC_DIR, ...extraMounts },
        virtual: { "/config.json": config },
        headersFor: (urlPath) => labHeaders(urlPath, allowedOrigins),
    });
}

/** A page of some other site that embeds the lab. It sends no isolation headers on purpose. */
export function createEmbedDemoServer(demoConfig) {
    return createStaticServer({
        mounts: { "/": path.join(SRC_DIR, "embed-demo"), "/audio/": path.join(PUBLIC_DIR, "audio") },
        virtual: { "/demo.json": demoConfig },
    });
}

export function listen(server, port, host) {
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve(server.address().port));
    });
}

async function main() {
    const host = process.env.HOST || "127.0.0.1";
    const config = JSON.parse(await readFile(process.env.ASR_CONFIG || path.join(PUBLIC_DIR, "config.json"), "utf8"));
    const port = await listen(createLabServer(config), Number(process.env.PORT || 8787), host);
    console.log(`Lab:        http://localhost:${port}/`);
    if (process.argv.includes("--embed-demo")) {
        const demo = createEmbedDemoServer({ labOrigin: `http://localhost:${port}` });
        const demoPort = await listen(demo, Number(process.env.EMBED_DEMO_PORT || 8788), host);
        console.log(`Embed demo: http://localhost:${demoPort}/`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
