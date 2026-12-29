import assert from "node:assert/strict";
import test from "node:test";
import { normalizeText, wordErrorRate } from "../public/wer.js";

test("normalizes case, punctuation, composition and tone placement", () => {
    assert.equal(normalizeText("  Sữa, tóc;  THỊT… (và) da. "), "sữa tóc thịt và da");
    assert.equal(normalizeText("Tiếng Việt".normalize("NFD")), "tiếng việt");
    assert.equal(normalizeText("hoà thuý khoẻ"), normalizeText("hòa thúy khỏe"));
    assert.equal(normalizeText("Quý hoàn toàn"), "quý hoàn toàn");
    assert.equal(normalizeText("...?!"), "");
});

test("counts substitutions, deletions and insertions", () => {
    const pick = ({ substitutions, deletions, insertions, words }) => [substitutions, deletions, insertions, words];
    assert.deepEqual(pick(wordErrorRate("một hai ba bốn", "Một hai, ba bốn.")), [0, 0, 0, 4]);
    assert.deepEqual(pick(wordErrorRate("một hai ba bốn", "một hải ba bốn")), [1, 0, 0, 4]);
    assert.deepEqual(pick(wordErrorRate("một hai ba bốn", "một ba bốn")), [0, 1, 0, 4]);
    assert.deepEqual(pick(wordErrorRate("một hai ba bốn", "một hai hai ba bốn năm")), [0, 0, 2, 4]);
    assert.deepEqual(pick(wordErrorRate("một hai", "")), [0, 2, 0, 2]);
    assert.equal(wordErrorRate("một hai ba bốn", "một hải bốn").rate, 0.5);
});

test("has no rate without reference words", () => {
    assert.equal(wordErrorRate(" . ", "một").rate, null);
    assert.equal(wordErrorRate(" . ", "một").insertions, 1);
});
