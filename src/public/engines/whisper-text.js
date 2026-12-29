/** Guards against Whisper's two typical failures: endless repetition, and invented text on noise or silence. */

const MAX_PERIOD = 24;
const MIN_LOOP_TOKENS = 12;
const LOOP_REPEATS = 4;

/** True when the ids end with the same group of tokens at least LOOP_REPEATS times in a row. */
export function endsInLoop(ids) {
    for (let period = 1; period <= MAX_PERIOD; period++) {
        const span = Math.max(MIN_LOOP_TOKENS, period * LOOP_REPEATS);
        if (span > ids.length) {
            continue;
        }
        let i = ids.length - 1;
        while (i >= ids.length - span + period && ids[i] === ids[i - period]) {
            i--;
        }
        if (i < ids.length - span + period) {
            return true;
        }
    }
    return false;
}

const normalizeWord = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Keeps one copy of a group of up to 12 words that is said LOOP_REPEATS or more times in a row. */
export function collapseLoops(text) {
    const words = text.split(/\s+/).filter(Boolean);
    const keys = words.map(normalizeWord);
    const kept = [];
    for (let i = 0; i < words.length;) {
        let skipTo = 0;
        for (let size = 1; size <= 12 && !skipTo; size++) {
            let end = i + size;
            while (end < words.length && keys[end] === keys[end - size]) {
                end++;
            }
            if (end - i >= size * LOOP_REPEATS) {
                kept.push(...words.slice(i, i + size));
                skipTo = end;
            }
        }
        if (!skipTo) {
            kept.push(words[i]);
        }
        i = skipTo || i + 1;
    }
    return kept.join(" ");
}

/** Subtitle credits from the training data; nobody says these in the recordings this page is for. */
const CREDITS = /ghiền mì gõ|(?:hãy )?subscribe cho kênh|(?:đăng ký|theo dõi) kênh để (?:ủng hộ|không bỏ lỡ)|amara\.org/iu;

/** Vietnamese speech stays below about 8 syllables a second; a few words more are allowed for short segments. */
const MAX_WORDS_PER_SECOND = 9;
const SPARE_WORDS = 3;

/** PhoWhisper writes "unk", a leftover of its training transcripts, where it did not catch a word. */
const UNKNOWN_WORD = /(?<!\p{L})unk(?!\p{L})\s*/giu;

/** Returns the usable text of a segment, or "" when it looks invented. voicedSec is the speech the VAD found. */
export function cleanTranscript(text, voicedSec) {
    const cleaned = collapseLoops(text.replace(UNKNOWN_WORD, "").replace(/\s+(?=[.,?!])/g, ""));
    const words = cleaned.split(/\s+/).filter((word) => normalizeWord(word));
    if (words.length === 0 || CREDITS.test(cleaned) || words.length > SPARE_WORDS + voicedSec * MAX_WORDS_PER_SECOND) {
        return "";
    }
    return cleaned;
}
