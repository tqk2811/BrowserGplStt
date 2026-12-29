// "hoà" and "hòa" are the same word with the tone mark placed by the newer or the older convention.
const NEWER_TONE_PLACEMENT = /(?:o[àáảãạèéẻẽẹ]|(?<!q)u[ỳýỷỹỵ])(?!\p{L})/gu;
const OLDER_TONE_PLACEMENT = {
    oà: "òa", oá: "óa", oả: "ỏa", oã: "õa", oạ: "ọa",
    oè: "òe", oé: "óe", oẻ: "ỏe", oẽ: "õe", oẹ: "ọe",
    uỳ: "ùy", uý: "úy", uỷ: "ủy", uỹ: "ũy", uỵ: "ụy",
};

/**
 * Text as compared by the word error rate: composed characters, lower case, no punctuation, one convention
 * for the place of the tone mark. Numbers are left as written, so "5" against "năm" counts as an error.
 */
export function normalizeText(text) {
    return text
        .normalize("NFC")
        .toLowerCase()
        .replace(NEWER_TONE_PLACEMENT, (vowels) => OLDER_TONE_PLACEMENT[vowels])
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
        .trim();
}

const toWords = (text) => {
    const normalized = normalizeText(text);
    return normalized === "" ? [] : normalized.split(" ");
};

/** Counts the edits that turn the reference into the hypothesis. `rate` is null when the reference has no words. */
export function wordErrorRate(reference, hypothesis) {
    const ref = toWords(reference);
    const hyp = toWords(hypothesis);
    // One row of the edit table; each cell keeps its counts, so no back-pointers are needed for long texts.
    const width = hyp.length + 1;
    let previous = { s: new Uint32Array(width), d: new Uint32Array(width), i: Uint32Array.from({ length: width }, (_, j) => j) };
    let current = { s: new Uint32Array(width), d: new Uint32Array(width), i: new Uint32Array(width) };
    const cost = (row, j) => row.s[j] + row.d[j] + row.i[j];
    const copy = (row, j, target) => {
        current.s[target] = row.s[j];
        current.d[target] = row.d[j];
        current.i[target] = row.i[j];
    };
    for (let r = 1; r <= ref.length; r++) {
        copy(previous, 0, 0);
        current.d[0]++;
        for (let h = 1; h < width; h++) {
            const same = ref[r - 1] === hyp[h - 1];
            const diagonal = cost(previous, h - 1) + (same ? 0 : 1);
            const deletion = cost(previous, h) + 1;
            const insertion = cost(current, h - 1) + 1;
            if (diagonal <= deletion && diagonal <= insertion) {
                copy(previous, h - 1, h);
                current.s[h] += same ? 0 : 1;
            } else if (deletion <= insertion) {
                copy(previous, h, h);
                current.d[h]++;
            } else {
                copy(current, h - 1, h);
                current.i[h]++;
            }
        }
        [previous, current] = [current, previous];
    }
    const [substitutions, deletions, insertions] = [previous.s, previous.d, previous.i].map((row) => row[width - 1]);
    const edits = substitutions + deletions + insertions;
    return {
        words: ref.length,
        substitutions,
        deletions,
        insertions,
        edits,
        rate: ref.length === 0 ? null : edits / ref.length,
    };
}
