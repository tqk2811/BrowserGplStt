// The npm package @moonshine-ai/moonshine-wasm 0.1.6 contains an old binary that cannot read the split frontend files
// of the Vietnamese streaming model. The archive of the GitHub release v0.1.6 has the right build of the same version.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const ARCHIVE = {
    url: "https://github.com/moonshine-ai/moonshine/releases/download/v0.1.6/moonshine-voice-wasm.tar.gz",
    sha256: "47a8b94f0b10f9b0687491d86e4606a3cd2b332e566766774f8eb0f984d0ed42",
};

/** Relative to src/, as copyFrom wants it. */
export const MOONSHINE_RELEASE_DIR = "node_modules/.cache/moonshine-wasm-0.1.6/";

/** Name -> content of the plain files in a tar. Only what is needed here: no links, no names over 100 bytes. */
export function readTar(tar) {
    const files = new Map();
    const text = (start, length) => tar.toString("latin1", start, start + length).split("\0")[0];
    for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
        const size = parseInt(text(at + 124, 12), 8);
        const type = String.fromCharCode(tar[at + 156]);
        if (type === "0" || type === "\0") {
            files.set(text(at, 100), tar.subarray(at + 512, at + 512 + size));
        }
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return files;
}

/** Puts dist/<name> of the release into MOONSHINE_RELEASE_DIR, unless it is there. fetch-assets checks each file again. */
export async function unpackMoonshineRelease(names) {
    const directory = path.resolve(import.meta.dirname, "..", MOONSHINE_RELEASE_DIR);
    const existing = await Promise.all(names.map((name) => readFile(path.join(directory, name)).catch(() => null)));
    if (existing.every(Boolean)) {
        return;
    }
    const response = await fetch(ARCHIVE.url);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status} for ${ARCHIVE.url}`);
    }
    const archive = Buffer.from(await response.arrayBuffer());
    const actual = createHash("sha256").update(archive).digest("hex");
    if (actual !== ARCHIVE.sha256) {
        throw new Error(`SHA-256 of ${ARCHIVE.url} is ${actual}, expected ${ARCHIVE.sha256}`);
    }
    const files = readTar(gunzipSync(archive));
    await mkdir(directory, { recursive: true });
    for (const name of names) {
        const content = files.get(`dist/${name}`);
        if (!content) {
            throw new Error(`${ARCHIVE.url} has no dist/${name}`);
        }
        // Renamed when complete, so an interrupted run leaves no half file behind.
        const target = path.join(directory, name);
        await writeFile(`${target}.part`, content);
        await rename(`${target}.part`, target);
    }
}
