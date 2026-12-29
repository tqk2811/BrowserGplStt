import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installAsset, loadAssetLists, selectAssets, validateAsset } from "../scripts/fetch-assets.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const url = "https://example.com/file";

async function withFolder(use) {
    const srcDir = await mkdtemp(path.join(os.tmpdir(), "assets-test-"));
    try {
        await use(srcDir);
    } finally {
        await rm(srcDir, { recursive: true });
    }
}

test("refuses entries that are incomplete or leave their folders", () => {
    const good = { url, dest: "models/a/b.bin", sha256: sha256("x") };
    assert.doesNotThrow(() => validateAsset(good));
    for (const change of [
        { sha256: undefined }, { sha256: "abc" }, { copyFrom: "x" }, { url: undefined }, { url: "http://example.com/file" },
        { dest: "../x" }, { dest: "models/../../x" }, { dest: "models\\..\\x" }, { dest: "app.js" }, { dest: "/models/x" }, { dest: "models" },
    ]) {
        assert.throws(() => validateAsset({ ...good, ...change }), JSON.stringify(change));
    }
});

test("every listed asset is valid and has its own destination", async () => {
    const assets = await loadAssetLists();
    assets.forEach(validateAsset);
    assert.equal(new Set(assets.map(({ dest }) => dest)).size, assets.length);
});

test("--only keeps the model's own and the shared files", () => {
    const [a, b, shared, both] = [{ model: "a" }, { model: "b" }, {}, { model: ["a", "b"] }];
    assert.deepEqual(selectAssets([a, b, shared, both], ["a"]), [a, shared, both]);
    assert.deepEqual(selectAssets([a, b], []), [a, b]);
});

test("downloads once, and leaves nothing behind when the hash is wrong", () => withFolder(async (srcDir) => {
    let requests = 0;
    const fetchFile = async () => {
        requests++;
        return new Response("content");
    };
    const asset = { url, dest: "models/a/file.bin", sha256: sha256("content") };
    assert.equal(await installAsset(asset, { srcDir, fetchFile }), "written");
    assert.equal(await installAsset(asset, { srcDir, fetchFile }), "kept");
    assert.equal(requests, 1);
    const file = path.join(srcDir, "public/models/a/file.bin");
    await assert.rejects(installAsset({ ...asset, sha256: sha256("other") }, { srcDir, fetchFile }), /SHA-256/);
    assert.equal(await readFile(file, "utf8"), "content");
    assert.deepEqual(await readdir(path.dirname(file)), ["file.bin"]);
    await assert.rejects(installAsset({ ...asset, dest: "models/b/x" }, { srcDir, fetchFile: async () => new Response("", { status: 404 }) }), /404/);
}));

test("copies again when the source changed", () => withFolder(async (srcDir) => {
    await mkdir(path.join(srcDir, "node_modules"));
    const source = path.join(srcDir, "node_modules/lib.js");
    const asset = { copyFrom: "node_modules/lib.js", dest: "vendor/lib.js" };
    await writeFile(source, "1");
    assert.equal(await installAsset(asset, { srcDir }), "written");
    assert.equal(await installAsset(asset, { srcDir }), "kept");
    await writeFile(source, "2");
    assert.equal(await installAsset(asset, { srcDir }), "written");
    assert.equal(await readFile(path.join(srcDir, "public/vendor/lib.js"), "utf8"), "2");
}));
