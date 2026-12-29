import assert from "node:assert/strict";
import { test } from "node:test";
import { labHeaders } from "../serve.mjs";
import { createWebConfig } from "../scripts/build-site.mjs";

const origin = "https://app.example.com";
const unescapeXml = (text) => text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code));

function headersIn(xml) {
    return Object.fromEntries([...xml.matchAll(/<add name="([^"]*)" value="([^"]*)"/g)].map(([, name, value]) => [name, unescapeXml(value)]));
}

test("IIS sends the same headers as serve.mjs", () => {
    const [site, embed] = createWebConfig([origin]).split('<location path="embed.html">');
    const common = headersIn(site);
    for (const [name, value] of Object.entries(labHeaders("/index.html", [origin]))) {
        assert.equal(common[name], value);
    }
    assert.deepEqual({ ...common, ...headersIn(embed) }, { ...common, ...labHeaders("/embed.html", [origin]) });
    assert.match(headersIn(embed)["Content-Security-Policy"], /frame-ancestors https:\/\/app\.example\.com$/);
    assert.doesNotMatch(common["Content-Security-Policy"], /example\.com/);
});

test("every header and type is removed before it is added, so inherited ones do not clash", () => {
    const xml = createWebConfig([origin]);
    for (const [, name] of xml.matchAll(/<add name="([^"]*)"/g)) {
        assert.ok(xml.includes(`<remove name="${name}" />`), name);
    }
    for (const extension of [".wasm", ".onnx", ".ort", ".gz", ".mjs", "."]) {
        assert.ok(xml.includes(`<remove fileExtension="${extension}" />`) && xml.includes(`<mimeMap fileExtension="${extension}"`), extension);
    }
});
