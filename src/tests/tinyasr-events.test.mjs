import assert from "node:assert/strict";
import test from "node:test";
import { SentenceBuilder } from "../public/engines/tinyasr-events.js";

const words = (text, start = 0) => text.split(" ").map((word, i) => ({ text: word, start: start + i, end: start + i + 0.5 }));

function collect() {
    const events = [];
    return { events, builder: new SentenceBuilder((event) => events.push(event)) };
}

test("shows open and tail words as one partial, once per change", () => {
    const { events, builder } = collect();
    const partial = { type: "partial", open: words("Xin chào", 1), tail: words("các bạn", 3) };
    builder.handle([partial, partial]);
    assert.deepEqual(events, [{ type: "partial", text: "Xin chào các bạn", start: 1 }]);
});

test("closes a sentence at each end mark and numbers them", () => {
    const { events, builder } = collect();
    builder.handle([{ type: "commit", words: words("Một hai. Ba bốn?") }]);
    assert.deepEqual(events, [
        { type: "final", id: 0, text: "Một hai.", start: 0, end: 1.5 },
        { type: "final", id: 1, text: "Ba bốn?", start: 2, end: 3.5 },
    ]);
});

test("a forced cut stays in the open sentence", () => {
    const { events, builder } = collect();
    builder.handle([
        { type: "commit", words: words("một câu rất") },
        { type: "partial", open: words("dài", 3), tail: [] },
    ]);
    assert.deepEqual(events, [{ type: "partial", text: "một câu rất dài", start: 0 }]);
    builder.finish();
    assert.equal(events[1].text, "một câu rất");
    assert.equal(events[1].type, "final");
});

test("a replacement sends only changed sentences again, under their ids", () => {
    const { events, builder } = collect();
    builder.handle([{ type: "commit", words: words("Một hai. Ba bốn. Năm.") }]);
    events.length = 0;
    const [a, b, c, d, e] = words("Một hai. Ba bốn. Năm.");
    builder.handle([{ type: "replace", words: [a, b, { text: "\n\n", start: 1.5, end: 1.5, join: true }, c, d, e] }]);
    assert.deepEqual(events, [{ type: "final", id: 0, text: "Một hai.\n\n", start: 0, end: 1.5 }]);
});

test("a replacement with another word count is matched by time", () => {
    const { events, builder } = collect();
    builder.handle([{ type: "commit", words: words("Một hai. Ba bốn.") }]);
    events.length = 0;
    builder.handle([{ type: "replace", words: [...words("Một-hai."), ...words("Ba bốn.", 2)] }]);
    assert.deepEqual(events.map(({ id, text }) => [id, text]), [[0, "Một-hai."]]);
});
