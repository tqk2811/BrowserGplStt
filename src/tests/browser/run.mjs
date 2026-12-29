// Runs the lab in a real, headless Chrome. See `usage` below.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { MODELS } from "../../public/models.js";
import { wordErrorRate } from "../../public/wer.js";
import { createEmbedDemoServer, createLabServer, listen } from "../../serve.mjs";
import { Browser, waitFor } from "./cdp.mjs";

const TESTS_DIR = path.resolve(import.meta.dirname, "..");
const SAMPLES_DIR = path.join(TESTS_DIR, "samples");
const RESULTS_DIR = path.join(TESTS_DIR, "results");
const MODEL_TIMEOUT_MS = 20 * 60_000;

const usage = `Usage: node tests/browser/run.mjs [options]
  --model <id>     measure a model on the samples; repeatable, or "all"
  --limit <n>      use only the first n samples
  --threads <n>    upper limit of threads the worker may use
  --embed          embed test: a page of another origin sends a file over the embed protocol
  --ui             click through the lab page with a file and take screenshots
  --mic            record from Chrome's fake microphone, which plays a sample
  --text           print what was recognized for each sample
The first --model also is the model for --embed, --ui and --mic (default: ${MODELS[0].id}).
Results go to tests/results. ASR_TEST_TMP: folder for the Chrome profile. CHROME_PATH: another Chrome.
--mic needs a 16-bit PCM file; it is made from the first sample.`;

const { values: options } = parseArgs({
    options: {
        model: { type: "string", multiple: true, default: [] },
        limit: { type: "string" },
        threads: { type: "string" },
        embed: { type: "boolean", default: false },
        ui: { type: "boolean", default: false },
        mic: { type: "boolean", default: false },
        text: { type: "boolean", default: false },
        help: { type: "boolean", default: false },
    },
});

/** Runs inside the page. Sends every sample through one worker, then one of them again at the pace of speech. */
async function measureInPage(modelId, files, threads) {
    const { decodeAudioFile, feedSamples } = await import("/audio/capture.js");
    const worker = new Worker(`/asr-worker.js${threads ? `?threads=${threads}` : ""}`, { type: "module" });
    let events = [];
    let wake = () => {};
    worker.onmessage = ({ data }) => {
        events.push({ ...data, at: performance.now() });
        wake();
    };
    worker.onerror = (event) => {
        events.push({ type: "error", message: event.message || "the worker could not start", crashed: true });
        wake();
    };
    const answer = async (type) => {
        for (;;) {
            const error = events.find((event) => event.type === "error");
            const found = events.find((event) => event.type === type);
            if (found && !error) {
                return found;
            }
            if (error) {
                throw new Error(error.message);
            }
            await new Promise((resolve) => {
                wake = resolve;
            });
        }
    };
    const load = async () => {
        events = [];
        worker.postMessage({ type: "load", modelId, language: "vi" });
        return answer("ready");
    };
    const decode = async (file) => decodeAudioFile(await (await fetch(`/test-samples/${file}`)).blob());
    const run = async (samples, realtime) => {
        await load();
        events = [];
        worker.postMessage({ type: "start" });
        const startedAt = performance.now();
        await feedSamples(samples, {
            realtime,
            onChunk: (chunk) => worker.postMessage({ type: "audio", samples: chunk }, [chunk.buffer]),
        });
        worker.postMessage({ type: "finish" });
        await answer("finished");
        const finals = new Map(events.filter(({ type }) => type === "final").map((event) => [event.id, event]));
        const stats = events.filter(({ type }) => type === "stats");
        const firstText = (types) => events.find(({ type, text }) => types.includes(type) && text)?.at - startedAt || null;
        return {
            text: [...finals.values()].map(({ text }) => text.trim()).join(" "),
            sentences: [...finals.values()].map(({ id, text, start, end }) => ({ id, text, start, end })),
            audioSec: samples.length / 16000,
            busyMs: stats.at(-1).busyMs,
            processedSec: stats.at(-1).processedSec,
            maxLagSec: Math.max(...stats.map(({ lagSec }) => lagSec)),
            firstPartialMs: firstText(["partial"]),
            firstTextMs: firstText(["partial", "final"]),
        };
    };
    try {
        const ready = await load();
        const result = { loadMs: ready.loadMs, info: ready.info, clips: [], errors: [] };
        for (const file of files) {
            try {
                result.clips.push({ file, ...await run(await decode(file), false) });
            } catch (error) {
                result.errors.push(`${file}: ${error.message}`);
            }
        }
        const samples = await decode(files[0]);
        // Rough start of speech: the first 100 ms block that is clearly louder than the quietest one.
        const levels = [];
        for (let i = 0; i + 1600 <= samples.length; i += 1600) {
            levels.push(Math.hypot(...samples.subarray(i, i + 1600)) / 40);
        }
        const threshold = Math.max(0.01, Math.min(...levels) * 4);
        result.realtime = { file: files[0], speechStartMs: levels.findIndex((level) => level > threshold) * 100, ...await run(samples, true) };
        return result;
    } finally {
        worker.postMessage({ type: "close" });
        await new Promise((resolve) => setTimeout(resolve, 200));
        worker.terminate();
    }
}

async function measureModel(browser, origin, modelId, samples) {
    const page = await browser.newPage();
    try {
        await page.goto(`${origin}/`);
        const files = samples.map(({ file }) => file);
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("the model took too long")), MODEL_TIMEOUT_MS);
        });
        const result = await Promise.race([page.evaluate(measureInPage, modelId, files, options.threads), timeout])
            .finally(() => clearTimeout(timer));
        const references = new Map(samples.map(({ file, text }) => [file, text]));
        for (const clip of [...result.clips, result.realtime]) {
            clip.reference = references.get(clip.file);
            clip.wer = wordErrorRate(clip.reference, clip.text);
        }
        const sum = (pick) => result.clips.reduce((total, clip) => total + pick(clip), 0);
        const summary = {
            model: modelId,
            loadMs: Math.round(result.loadMs),
            backend: result.info.backend,
            threads: result.info.threads,
            clips: result.clips.length,
            audioSec: sum((clip) => clip.audioSec),
            words: sum((clip) => clip.wer.words),
            substitutions: sum((clip) => clip.wer.substitutions),
            deletions: sum((clip) => clip.wer.deletions),
            insertions: sum((clip) => clip.wer.insertions),
            wer: sum((clip) => clip.wer.edits) / sum((clip) => clip.wer.words),
            rtf: sum((clip) => clip.busyMs) / 1000 / sum((clip) => clip.processedSec),
            realtime: {
                rtf: result.realtime.busyMs / 1000 / result.realtime.processedSec,
                firstPartialMs: result.realtime.firstPartialMs,
                firstTextMs: result.realtime.firstTextMs,
                speechStartMs: result.realtime.speechStartMs,
                maxLagSec: result.realtime.maxLagSec,
            },
            errors: result.errors,
            console: page.messages,
        };
        return { summary, clips: result.clips, realtime: result.realtime };
    } catch (error) {
        error.message += page.messages.length > 0 ? `\n${page.messages.join("\n")}` : "";
        throw error;
    } finally {
        await browser.closePage(page);
    }
}

function printSummary({ summary, clips }) {
    const ms = (value) => (value === null ? "none" : `${Math.round(value)} ms`);
    const { realtime } = summary;
    console.log(`\n${summary.model}: ${summary.backend}, ${summary.threads} thread(s), load ${summary.loadMs} ms`);
    console.log(`  WER ${(summary.wer * 100).toFixed(1)}% on ${summary.words} words of ${summary.clips} clips`
        + ` (S ${summary.substitutions}, D ${summary.deletions}, I ${summary.insertions}), RTF ${summary.rtf.toFixed(3)}`);
    console.log(`  at speech pace: first partial ${ms(realtime.firstPartialMs)}, first text ${ms(realtime.firstTextMs)} after the audio starts`
        + ` (speech starts at about ${realtime.speechStartMs} ms), RTF ${realtime.rtf.toFixed(3)}, largest lag ${realtime.maxLagSec.toFixed(1)} s`);
    for (const line of [...summary.errors, ...summary.console]) {
        console.log(`  ! ${line}`);
    }
    if (options.text) {
        for (const clip of clips) {
            console.log(`  ${clip.file} ${(clip.wer.rate * 100).toFixed(0)}%\n    ref ${clip.reference}\n    hyp ${clip.text}`);
        }
    }
}

const sampleFile = (sample) => path.join(SAMPLES_DIR, sample.file);

function check(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

async function testEmbed(browser, servers, modelId, sample) {
    const page = await browser.newPage();
    await page.goto(`${servers.demo}/?model=${modelId}`);
    await waitFor(() => page.evaluate(`!document.getElementById("sendFile").disabled`), { timeout: 15_000, what: "hello from the frame" });
    const isolation = {
        parent: await page.evaluate("self.crossOriginIsolated"),
        frame: await page.evaluateInFrame(servers.lab, "self.crossOriginIsolated"),
    };
    await page.setFile("#file", sampleFile(sample));
    await page.evaluate(`document.getElementById("sendFile").click()`);
    const read = () => page.evaluate(`({ state: state.textContent, final: final.textContent, numbers: numbers.textContent })`);
    const threadsLine = await waitFor(async () => /luồng/.test((await read()).state) && (await read()).state, { timeout: 60_000, what: "ready" });
    const result = await waitFor(async () => {
        const now = await read();
        return /^(Đã xong|Lỗi)/.test(now.state) && now;
    }, { timeout: 90_000, what: "the end of the embedded session" });
    await writeFile(path.join(RESULTS_DIR, "embed.png"), await page.screenshot());
    check(result.state === "Đã xong", result.state);
    const wer = wordErrorRate(sample.text, result.final);
    check(wer.rate < 0.5, `Embedded result is wrong: ${result.final}`);
    await browser.closePage(page);
    return { isolation, ready: threadsLine, wer: wer.rate, text: result.final, console: page.messages };
}

async function testForbiddenParent(browser, servers) {
    // Same demo page under another name for this machine, so another origin, which is not on the list.
    const page = await browser.newPage();
    await page.goto(`${servers.demo.replace("localhost", "127.0.0.1")}/`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const accepted = await page.evaluate(`!document.getElementById("sendFile").disabled`);
    const blocked = page.messages.some((message) => message.includes("frame-ancestors"));
    await browser.closePage(page);
    check(!accepted && blocked, "A parent that is not on the list was accepted");
    return { blockedByFrameAncestors: blocked };
}

async function testUi(browser, servers, modelId, sample) {
    const page = await browser.newPage();
    const errorsOf = () => page.evaluate("error.hidden ? null : error.textContent");
    const status = () => page.evaluate(`document.getElementById("status").textContent`);
    const finished = async () => {
        const problem = await errorsOf();
        check(!problem, problem);
        return await status() === "Đã xong.";
    };
    const shoot = async (name, view, fullPage = true) => {
        await page.setView(view);
        await writeFile(path.join(RESULTS_DIR, `${name}.png`), await page.screenshot({ fullPage }));
        const overflow = await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth");
        check(overflow <= 0, `${name}: the page scrolls sideways by ${overflow}px`);
    };
    await page.setView({ width: 1280, height: 900 });
    await page.goto(`${servers.lab}/?model=${modelId}&source=file&pace=realtime`);
    await waitFor(() => page.evaluate("!load.disabled"), { timeout: 15_000, what: "the page" });
    await shoot("ui-idle-light", { width: 1280, height: 900 });
    check(await page.evaluate("start.disabled"), "Start must wait for a file");
    await page.setFile("#file", sampleFile(sample));
    await page.evaluate("start.click()");
    await waitFor(() => page.evaluate("partial.textContent.length > 20 || finals.childElementCount > 0"), { timeout: 90_000, what: "the first text" });
    await shoot("ui-running-dark", { width: 1280, height: 900, dark: true });
    await waitFor(finished, { timeout: 60_000, what: "the end of the file" });
    await page.evaluate((text) => {
        document.getElementById("referenceBox").open = true;
        document.getElementById("reference").value = text;
        document.getElementById("reference").dispatchEvent(new Event("change"));
    }, sample.text);
    const wer = await page.evaluate("document.getElementById('wer').textContent");
    check(wer.includes("Tỉ lệ từ sai"), "No WER on the page");
    await shoot("ui-done-light", { width: 1280, height: 900 });
    await shoot("ui-done-dark", { width: 1280, height: 900, dark: true });
    await shoot("ui-done-phone", { width: 390, height: 844, mobile: true });
    // A second session on the loaded model, at full speed.
    await page.evaluate(`document.querySelector('[name=pace][value=fast]').click(); start.click()`);
    await waitFor(finished, { timeout: 60_000, what: "the second session" });
    const url = await page.evaluate("location.search");
    check(url.includes("pace=fast") && url.includes(`model=${modelId}`), `Settings are not in the URL: ${url}`);
    // Changing the model in the middle of a session.
    const other = await page.evaluate((id) => [...document.querySelectorAll("#model option")].find((o) => !o.disabled && o.value !== id)?.value, modelId);
    if (other) {
        await page.evaluate(`document.querySelector('[name=pace][value=realtime]').click(); start.click()`);
        await waitFor(() => page.evaluate('!document.getElementById("stop").disabled'), { timeout: 60_000, what: "the third session" });
        await page.evaluate((id) => {
            const select = document.getElementById("model");
            select.value = id;
            select.dispatchEvent(new Event("change"));
        }, other);
        await waitFor(() => page.evaluate('!start.disabled && document.getElementById("stop").disabled'), { timeout: 5_000, what: "the switch to another model" });
        check(!await errorsOf(), await errorsOf());
    }
    await browser.closePage(page);
    return { wer, switchedTo: other ?? null, console: page.messages };
}

async function testMicrophone(browser, servers, modelId, sample) {
    const page = await browser.newPage();
    await page.goto(`${servers.lab}/?model=${modelId}&source=mic`);
    await waitFor(() => page.evaluate("!load.disabled"), { timeout: 15_000, what: "the page" });
    await page.evaluate("load.click()");
    await waitFor(() => page.evaluate("!start.disabled"), { timeout: 120_000, what: "the model" });
    await page.evaluate("start.click()");
    await waitFor(() => page.evaluate('!document.getElementById("stop").disabled'), { timeout: 10_000, what: "the microphone" });
    await new Promise((resolve) => setTimeout(resolve, sample.durationSec * 1000 + 1500));
    await page.evaluate('document.getElementById("stop").click()');
    await waitFor(() => page.evaluate(`document.getElementById("status").textContent === "Đã xong."`), { timeout: 30_000, what: "the last text" });
    const text = await page.evaluate("finals.textContent.trim()");
    // The capture path for browsers that cannot run a context at 16 kHz.
    const resampled = await page.evaluate(async () => {
        const { openMicrophone } = await import("/audio/capture.js");
        const lengths = [];
        const microphone = await openMicrophone({ sampleRate: 44100, onChunk: (chunk) => lengths.push(chunk.length) });
        while (lengths.length < 5) {
            await new Promise((resolve) => setTimeout(resolve, 30));
        }
        await microphone.stop();
        return { contextRate: microphone.contextRate, chunks: lengths.length, lastChunk: lengths.at(-1), whole: lengths.slice(0, -1).every((n) => n === 1600) };
    });
    await browser.closePage(page);
    check(resampled.whole && resampled.contextRate === 44100, `Resampled capture: ${JSON.stringify(resampled)}`);
    const wer = wordErrorRate(sample.text, text);
    check(wer.rate < 0.5, `The microphone text is wrong: ${text}`);
    return { text, wer: wer.rate, resampled, console: page.messages };
}

/** Chrome's fake microphone reads 16-bit files only, so the sample is converted. */
async function makeMicrophoneFile(sample) {
    const { encodeWav, toInt16 } = await import("../../public/wav.js");
    const { Resampler } = await import("../../public/audio/resampler.js");
    const wav = await readFile(sampleFile(sample));
    const dataAt = wav.indexOf("data", 12, "latin1") + 8;
    const floats = new Float32Array(wav.buffer.slice(wav.byteOffset + dataAt, wav.byteOffset + wav.length - ((wav.length - dataAt) % 4)));
    const resampler = new Resampler(16000, 48000);
    const blocks = [toInt16(resampler.push(floats)), toInt16(resampler.flush())];
    const file = path.join(RESULTS_DIR, "microphone.wav");
    await writeFile(file, Buffer.concat(encodeWav(blocks, 48000).map((part) => Buffer.from(part.buffer ?? part, part.byteOffset ?? 0, part.byteLength))));
    return { file, durationSec: floats.length / 16000 };
}

/** Not port 0: the system may hand out one that Chrome refuses (the highest of those is 10080). */
async function listenOnFreePort(server) {
    for (;;) {
        try {
            return await listen(server, 20_000 + Math.floor(Math.random() * 25_000), "127.0.0.1");
        } catch (error) {
            if (!["EADDRINUSE", "EACCES"].includes(error.code)) {
                throw error;
            }
        }
    }
}

async function main() {
    const wantsPageTest = options.embed || options.ui || options.mic;
    if (options.help || (options.model.length === 0 && !wantsPageTest)) {
        console.log(usage);
        return;
    }
    const modelIds = options.model.includes("all") ? MODELS.map(({ id }) => id) : options.model;
    for (const id of modelIds) {
        check(MODELS.some((model) => model.id === id), `Unknown model ${id}. Known: ${MODELS.map((model) => model.id).join(", ")}`);
    }
    const manifest = JSON.parse(await readFile(path.join(SAMPLES_DIR, "manifest.json"), "utf8"));
    const samples = manifest.slice(0, Number(options.limit) || undefined);
    await mkdir(RESULTS_DIR, { recursive: true });

    // Free ports, so a lab that is already running is not disturbed. The demo's port must be known to the lab first.
    const config = { allowedParentOrigins: [], sourceUrl: "" };
    const demoConfig = { labOrigin: "" };
    const demoServer = createEmbedDemoServer(demoConfig);
    config.allowedParentOrigins.push(`http://localhost:${await listenOnFreePort(demoServer)}`);
    const labServer = createLabServer(config, { "/test-samples/": SAMPLES_DIR });
    const servers = { demo: config.allowedParentOrigins[0], lab: `http://localhost:${await listenOnFreePort(labServer)}` };
    demoConfig.labOrigin = servers.lab;

    const microphone = options.mic ? await makeMicrophoneFile(samples[0]) : null;
    const browser = await Browser.launch(microphone ? [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        `--use-file-for-fake-audio-capture=${microphone.file}%noloop`,
    ] : []);
    let failed = false;
    const attempt = async (name, run) => {
        try {
            return await run();
        } catch (error) {
            failed = true;
            console.log(`\n${name}: FAILED: ${error.message}`);
            return null;
        }
    };
    try {
        for (const id of wantsPageTest ? [] : modelIds) {
            const result = await attempt(id, () => measureModel(browser, servers.lab, id, samples));
            if (result) {
                failed ||= result.summary.errors.length > 0;
                printSummary(result);
                await writeFile(path.join(RESULTS_DIR, `${id}${options.threads ? `-t${options.threads}` : ""}.json`), JSON.stringify(result, null, 2));
            }
        }
        const pageModel = modelIds[0] ?? MODELS[0].id;
        const report = (name, result) => result && console.log(`\n${name}: ok ${JSON.stringify(result, null, 2)}`);
        if (options.embed) {
            report("embed", await attempt("embed", () => testEmbed(browser, servers, pageModel, samples[0])));
            report("forbidden parent", await attempt("forbidden parent", () => testForbiddenParent(browser, servers)));
        }
        if (options.ui) {
            report("ui", await attempt("ui", () => testUi(browser, servers, pageModel, samples[0])));
        }
        if (options.mic) {
            report("mic", await attempt("mic", () => testMicrophone(browser, servers, pageModel, { ...samples[0], ...microphone })));
        }
    } finally {
        await browser.close();
        for (const server of [labServer, demoServer]) {
            server.closeAllConnections();
            server.close();
        }
    }
    process.exitCode = failed ? 1 : 0;
}

await main();
