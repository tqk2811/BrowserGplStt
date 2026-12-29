// Fills src/public/vendor and src/public/models from the lists in assets.d/*.mjs.
// An entry: { url | copyFrom, dest, sha256?, model?, optional? }. See validateAsset for the rules.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC_DIR = path.resolve(import.meta.dirname, "..");
const DEST_ROOTS = ["vendor", "models"];

/** Throws unless the entry is complete, checked by hash when it comes from the network, and stays in its folders. */
export function validateAsset(asset) {
    const name = asset.dest ?? JSON.stringify(asset);
    if (Boolean(asset.url) === Boolean(asset.copyFrom)) {
        throw new Error(`${name}: exactly one of url and copyFrom is needed`);
    }
    if (asset.url && !/^https:\/\//.test(asset.url)) {
        throw new Error(`${name}: only https urls are allowed`);
    }
    if (asset.url && !asset.sha256) {
        throw new Error(`${name}: sha256 is required for a url`);
    }
    if (asset.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(asset.sha256)) {
        throw new Error(`${name}: sha256 must be 64 lowercase hex digits`);
    }
    const parts = String(asset.dest ?? "").split("/");
    if (parts.length < 2 || !DEST_ROOTS.includes(parts[0]) || parts.some((p) => !p || p === "." || p === ".." || /[\\:]/.test(p))) {
        throw new Error(`${name}: dest must be a plain path under ${DEST_ROOTS.join("/ or ")}/`);
    }
}

/** Entries without a model are shared, so they are always wanted. */
export function selectAssets(assets, only) {
    return only.length === 0 ? assets : assets.filter((asset) => {
        const models = [asset.model ?? []].flat();
        return models.length === 0 || models.some((id) => only.includes(id));
    });
}

async function hashFile(file) {
    const hash = createHash("sha256");
    await pipeline(createReadStream(file), hash);
    return hash.digest("hex");
}

const isFile = async (file) => (await stat(file).catch(() => null))?.isFile() ?? false;

/** Returns "kept" or "written". The destination only ever holds a complete, checked file. */
export async function installAsset(asset, { srcDir = SRC_DIR, fetchFile = fetch } = {}) {
    validateAsset(asset);
    const dest = path.join(srcDir, "public", asset.dest);
    const source = asset.copyFrom ? path.resolve(srcDir, asset.copyFrom) : null;
    const expected = asset.sha256 ?? await hashFile(source);
    if (await isFile(dest) && await hashFile(dest) === expected) {
        return "kept";
    }
    await mkdir(path.dirname(dest), { recursive: true });
    const temporary = `${dest}.${randomBytes(6).toString("hex")}.part`;
    try {
        let input;
        if (source) {
            input = createReadStream(source);
        } else {
            const response = await fetchFile(asset.url);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status} for ${asset.url}`);
            }
            input = Readable.fromWeb(response.body);
        }
        await pipeline(input, createWriteStream(temporary));
        const actual = await hashFile(temporary);
        if (actual !== expected) {
            throw new Error(`SHA-256 is ${actual}, expected ${expected}`);
        }
        await rename(temporary, dest);
        return "written";
    } finally {
        await rm(temporary, { force: true });
    }
}

const LISTS_DIR = path.join(import.meta.dirname, "assets.d");

async function importLists(directory) {
    const files = (await readdir(directory)).filter((file) => file.endsWith(".mjs")).sort();
    return Promise.all(files.map((file) => import(pathToFileURL(path.join(directory, file)))));
}

export async function loadAssetLists(directory = LISTS_DIR) {
    return (await importLists(directory)).flatMap((list) => list.ASSETS);
}

function parseArguments(args) {
    const only = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] !== "--only" || !args[i + 1]) {
            throw new Error("Usage: node scripts/fetch-assets.mjs [--only <model id>]...");
        }
        only.push(args[++i]);
    }
    return only;
}

async function main() {
    const only = parseArguments(process.argv.slice(2));
    const all = await loadAssetLists();
    all.forEach(validateAsset);
    const known = new Set(all.flatMap((asset) => asset.model ?? []));
    const unknown = only.filter((id) => !known.has(id));
    if (unknown.length > 0) {
        throw new Error(`Unknown model: ${unknown.join(", ")}. Known: ${[...known].join(", ")}`);
    }
    const selected = selectAssets(all, only);
    for (const list of await importLists(LISTS_DIR)) {
        await list.prepare?.(selected);
    }
    let failed = 0;
    for (const asset of selected) {
        try {
            console.log(`${(await installAsset(asset)).padEnd(8)}${asset.dest}`);
        } catch (error) {
            console.error(`${asset.optional ? "skipped " : "FAILED  "}${asset.dest}: ${error.message}`);
            failed += asset.optional ? 0 : 1;
        }
    }
    if (failed > 0) {
        throw new Error(`${failed} file(s) are missing`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
