// Starts an installed Chrome with a profile of its own and drives it over the DevTools protocol.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const START_TIMEOUT_MS = 20_000;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(check, { timeout, what, interval = 100 }) {
    const deadline = Date.now() + timeout;
    for (;;) {
        const value = await check();
        if (value) {
            return value;
        }
        if (Date.now() > deadline) {
            throw new Error(`Timed out after ${timeout / 1000} s waiting for ${what}`);
        }
        await sleep(interval);
    }
}

class Page {
    constructor(browser, sessionId) {
        this.browser = browser;
        this.sessionId = sessionId;
        this.messages = []; // console errors, warnings and uncaught exceptions
        this.frames = new Map(); // execution context id → { sessionId, origin }
    }

    send(method, params = {}, sessionId = this.sessionId) {
        return this.browser.send(method, params, sessionId);
    }

    /** Evaluates an expression, or a function with JSON arguments, and returns its JSON value. */
    async evaluate(code, ...args) {
        const expression = typeof code === "function" ? `(${code})(...${JSON.stringify(args)})` : code;
        return this.#value(await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }));
    }

    async evaluateInFrame(origin, expression) {
        const found = [...this.frames].reverse().find(([, frame]) => frame.origin === origin);
        if (!found) {
            throw new Error(`No frame of ${origin}`);
        }
        const [key, frame] = found;
        const contextId = Number(key.split(":")[1]);
        return this.#value(await this.send("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: true }, frame.sessionId));
    }

    #value({ result, exceptionDetails }) {
        if (exceptionDetails) {
            throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        }
        return result.value;
    }

    async goto(url) {
        const { errorText } = await this.send("Page.navigate", { url });
        if (errorText) {
            throw new Error(`${url}: ${errorText}`);
        }
        await waitFor(() => this.evaluate(`document.readyState === "complete" && location.href !== "about:blank"`).catch(() => false),
            { timeout: 15_000, what: url });
    }

    async setFile(selector, file) {
        const { root } = await this.send("DOM.getDocument");
        const { nodeId } = await this.send("DOM.querySelector", { nodeId: root.nodeId, selector });
        await this.send("DOM.setFileInputFiles", { nodeId, files: [path.resolve(file)] });
    }

    async setView({ width, height, dark = false, mobile = false }) {
        await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
        await this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
    }

    async screenshot({ fullPage = false } = {}) {
        const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage });
        return Buffer.from(data, "base64");
    }

    onEvent({ method, params, sessionId }) {
        const text = (args) => args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
        if (method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(params.type)) {
            this.messages.push(`${params.type}: ${text(params.args)}`);
        } else if (method === "Runtime.exceptionThrown") {
            this.messages.push(`exception: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
        } else if (method === "Log.entryAdded" && params.entry.level === "error") {
            this.messages.push(`log: ${params.entry.text} ${params.entry.url ?? ""}`);
        } else if (method === "Runtime.executionContextCreated") {
            const { id, origin, auxData } = params.context;
            if (auxData?.isDefault) {
                this.frames.set(`${sessionId}:${id}`, { sessionId, origin });
            }
        } else if (method === "Runtime.executionContextDestroyed") {
            this.frames.delete(`${sessionId}:${params.executionContextId}`);
        }
    }
}

export class Browser {
    #process;
    #socket;
    #nextId = 1;
    #pending = new Map();
    #pages = new Map(); // session id → page, also for frames in other processes
    #profile;

    static async launch(extraArgs = []) {
        const browser = new Browser();
        browser.#profile = await mkdtemp(path.join(process.env.ASR_TEST_TMP || os.tmpdir(), "browser-gpl-stt-chrome-"));
        browser.#process = spawn(CHROME, [
            "--headless=new",
            "--remote-debugging-port=0",
            `--user-data-dir=${browser.#profile}`,
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            // Measurements must not run at the reduced priority of a page nobody looks at.
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--disable-background-timer-throttling",
            "--disable-features=UseEcoQoSForBackgroundProcess",
            "--autoplay-policy=no-user-gesture-required",
            ...extraArgs,
            "about:blank",
        ], { stdio: "ignore" });
        try {
            await browser.#connect();
            return browser;
        } catch (error) {
            await browser.close();
            throw error;
        }
    }

    async #connect() {
        const portFile = path.join(this.#profile, "DevToolsActivePort");
        const [port, endpoint] = await waitFor(async () => {
            const lines = (await readFile(portFile, "utf8").catch(() => "")).split("\n");
            return lines.length >= 2 && lines;
        }, { timeout: START_TIMEOUT_MS, what: "Chrome to start" });
        this.#socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
        await new Promise((resolve, reject) => {
            this.#socket.onopen = resolve;
            this.#socket.onerror = () => reject(new Error("Cannot connect to Chrome"));
        });
        this.#socket.onmessage = ({ data }) => this.#receive(JSON.parse(data));
        this.#socket.onclose = () => {
            for (const { reject } of this.#pending.values()) {
                reject(new Error("Chrome closed the connection"));
            }
            this.#pending.clear();
        };
    }

    #receive(message) {
        if (message.id) {
            const { resolve, reject, method } = this.#pending.get(message.id);
            this.#pending.delete(message.id);
            message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result);
            return;
        }
        const page = this.#pages.get(message.sessionId);
        if (message.method === "Target.attachedToTarget" && page) {
            // A frame in another process, or a worker.
            const child = message.params.sessionId;
            this.#pages.set(child, page);
            this.#enable(child, message.params.targetInfo.type).catch(() => {});
        }
        page?.onEvent(message);
    }

    async #enable(sessionId, type) {
        const attach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
        await Promise.all([
            this.send("Runtime.enable", {}, sessionId),
            type === "worker" ? null : this.send("Log.enable", {}, sessionId),
            this.send("Target.setAutoAttach", attach, sessionId),
        ]);
    }

    send(method, params = {}, sessionId = undefined) {
        const id = this.#nextId++;
        return new Promise((resolve, reject) => {
            this.#pending.set(id, { resolve, reject, method });
            this.#socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }

    async newPage() {
        const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
        const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
        const page = new Page(this, sessionId);
        page.targetId = targetId;
        this.#pages.set(sessionId, page);
        await this.send("Page.enable", {}, sessionId);
        await this.#enable(sessionId, "page");
        return page;
    }

    async closePage(page) {
        await this.send("Target.closeTarget", { targetId: page.targetId });
    }

    /** Ends only the process started here. */
    async close() {
        const exited = new Promise((resolve) => {
            this.#process.exitCode !== null ? resolve() : this.#process.once("exit", resolve);
        });
        if (this.#socket?.readyState === WebSocket.OPEN) {
            this.send("Browser.close").catch(() => {});
        }
        const timer = setTimeout(() => this.#process.kill(), 5_000);
        await exited;
        clearTimeout(timer);
        await rm(this.#profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    }
}
