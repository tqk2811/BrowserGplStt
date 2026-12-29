import assert from "node:assert/strict";
import http from "node:http";
import test, { after, before } from "node:test";
import { contentType, createEmbedDemoServer, createLabServer, listen, readAllowedOrigins, resolveFile } from "../serve.mjs";

const PARENT = "https://parent.example";
const config = { allowedParentOrigins: [PARENT], sourceUrl: "" };
let lab;
let demo;

/** fetch() would clean the path up before sending it. */
const request = (server, path, options = {}) => new Promise((resolve, reject) => {
    http.request({ port: server.address().port, host: "127.0.0.1", path, ...options }, (response) => {
        let body = "";
        response.on("data", (part) => (body += part));
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
    }).on("error", reject).end();
});

before(async () => {
    lab = createLabServer(config);
    demo = createEmbedDemoServer({ labOrigin: "http://localhost:1" });
    await Promise.all([listen(lab, 0, "127.0.0.1"), listen(demo, 0, "127.0.0.1")]);
});
after(() => {
    lab.close();
    demo.close();
});

test("the lab is isolated and keeps connections to itself", async () => {
    const { status, headers } = await request(lab, "/?model=x");
    assert.equal(status, 200);
    assert.equal(headers["content-type"], "text/html; charset=utf-8");
    assert.equal(headers["cross-origin-opener-policy"], "same-origin");
    assert.equal(headers["cross-origin-embedder-policy"], "require-corp");
    assert.equal(headers["cross-origin-resource-policy"], "cross-origin");
    assert.match(headers["content-security-policy"], /default-src 'none'.*connect-src 'self';.*frame-ancestors 'self'$/);
    assert.equal(headers["document-isolation-policy"], undefined);
});

test("only the embed page may be framed, by the listed origins", async () => {
    const { headers } = await request(lab, "/embed.html");
    assert.equal(headers["document-isolation-policy"], "isolate-and-require-corp");
    assert.ok(headers["content-security-policy"].endsWith(`frame-ancestors ${PARENT}`));
    // The same file under another spelling must not get weaker rules.
    const encoded = await request(lab, "/embed%2ehtml");
    assert.ok(encoded.headers["content-security-policy"].endsWith("frame-ancestors 'self'"));
});

test("origins that could change the header are refused", () => {
    for (const origin of ["*", "https://a.example/", "https://a.example; script-src *", "a.example", "null"]) {
        assert.throws(() => readAllowedOrigins({ allowedParentOrigins: [origin] }), origin);
    }
});

test("paths cannot leave the public folder", async () => {
    for (const path of [
        "/../serve.mjs", "/%2e%2e/serve.mjs", "/..%2fserve.mjs", "/..%5cserve.mjs", "/engines/../../serve.mjs", "/%2e%2e%2f%2e%2e%2fLICENSE",
        "/index.html::$DATA", "/C:/Windows/win.ini", "/.gitignore", "/index.html%00", "/index.html.", "/%", "/missing.js", "/engines",
    ]) {
        const { status } = await request(lab, path);
        assert.equal(status, 404, path);
    }
    assert.equal(resolveFile("/a/../b", { "/": "x" }), null);
});

test("types, methods and revalidation", async () => {
    assert.equal(contentType("a/b.wasm"), "application/wasm");
    assert.match(contentType("a.mjs"), /^text\/javascript/);
    for (const file of ["a.onnx", "a.ort", "a.gz", "a.unknown"]) {
        assert.equal(contentType(file), "application/octet-stream");
    }
    assert.match(contentType("vendor/x/LICENSE"), /^text\/plain/);
    const first = await request(lab, "/app.js");
    assert.equal(first.headers["content-encoding"], undefined);
    const second = await request(lab, "/app.js", { headers: { "if-none-match": first.headers.etag } });
    assert.equal(second.status, 304);
    assert.equal((await request(lab, "/app.js", { method: "HEAD" })).body, "");
    assert.equal((await request(lab, "/app.js", { method: "POST" })).status, 405);
    assert.deepEqual(JSON.parse((await request(lab, "/config.json")).body), config);
});

test("the demo parent has no isolation headers", async () => {
    const { status, headers } = await request(demo, "/");
    assert.equal(status, 200);
    assert.equal(headers["cross-origin-opener-policy"], undefined);
    assert.equal(headers["cross-origin-embedder-policy"], undefined);
    assert.equal((await request(demo, "/audio/capture.js")).status, 200);
});
