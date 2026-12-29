import assert from "node:assert/strict";
import test from "node:test";
import { createHello, findStartProblem, isAllowedOrigin, readStartRequest } from "../public/embed-protocol.js";

const ORIGIN = "https://parent.example";
const allowed = [ORIGIN];
const parent = {};
const ports = [{}, {}];
const data = { protocol: "browser-gpl-stt", version: 1, type: "start", model: "m", language: "vi", sampleRate: 16000 };
const event = { data, origin: ORIGIN, source: parent, ports };
const models = [{ id: "m", label: "M", license: "MIT", languages: ["vi"], requires: ["webgpu"], options: { secret: 1 } }];

test("origins are compared exactly", () => {
    assert.ok(isAllowedOrigin(ORIGIN, allowed));
    for (const origin of ["https://parent.example.evil.example", "http://parent.example", "https://parent.example:444", "null", "", undefined]) {
        assert.ok(!isAllowedOrigin(origin, allowed), String(origin));
    }
    assert.ok(!isAllowedOrigin("null", ["null"]));
});

test("reads a proper start message", () => {
    const request = readStartRequest(event, parent, allowed);
    assert.equal(request.modelId, "m");
    assert.equal(request.audioPort, ports[0]);
    assert.equal(request.textPort, ports[1]);
});

test("ignores strangers and unknown messages", () => {
    const changes = [
        { origin: "https://evil.example" }, { source: {} }, { ports: [ports[0]] }, { data: null }, { data: "start" },
        { data: { ...data, version: 2 } }, { data: { ...data, protocol: "other" } }, { data: { ...data, type: "stop" } },
    ];
    for (const change of changes) {
        assert.equal(readStartRequest({ ...event, ...change }, parent, allowed), null, JSON.stringify(change));
    }
});

test("explains why a session cannot start", () => {
    const request = readStartRequest(event, parent, allowed);
    assert.equal(findStartProblem(request, models, { webgpu: true }), null);
    assert.match(findStartProblem(request, models, { webgpu: false }), /WebGPU/);
    assert.match(findStartProblem({ ...request, modelId: "x" }, models, {}), /Không có model/);
    assert.match(findStartProblem({ ...request, sampleRate: 48000 }, models, {}), /16000/);
    assert.match(findStartProblem({ ...request, language: "fr" }, models, {}), /fr/);
});

test("hello lists models without engine details", () => {
    const [model] = createHello(models, { webgpu: false }).models;
    assert.equal(model.options, undefined);
    assert.match(model.unavailableReason, /WebGPU/);
});
