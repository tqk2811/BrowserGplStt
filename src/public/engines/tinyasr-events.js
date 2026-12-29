const SENTENCE_END = /[.?!…]["'”’»)\]]*$/u;

const isBreak = (word) => word.text === "\n" || word.text === "\n\n";

/** Words to text. A word marked `join` is written without a space before it. */
export function joinWords(words) {
    let text = "";
    for (const word of words) {
        if (isBreak(word)) {
            text = text.trimEnd() + word.text;
        } else {
            const glued = text === "" || word.join || text.endsWith("\n");
            text += (glued ? "" : " ") + word.text;
        }
    }
    return text;
}

/**
 * Turns the library's word events into the sentence events of docs/Design-vi.md.
 *
 * The library only commits whole sentences (it adds an end mark itself when its end-of-turn head says the speaker is
 * done), except for a forced cut in a very long sentence. So a sentence closes at an end mark, and a commit without
 * one stays part of the open sentence.
 */
export class SentenceBuilder {
    #onEvent;
    #nextId = 0;
    #open = [];
    #finals = [];
    #lastPartial = "";

    constructor(onEvent) {
        this.#onEvent = onEvent;
    }

    handle(events) {
        for (const event of events) {
            if (event.type === "commit") {
                this.#commit(event.words);
            } else if (event.type === "partial") {
                this.#partial([...this.#open, ...event.open, ...event.tail]);
            } else if (event.type === "replace") {
                this.#closeSentence();
                this.#replace(event.words);
            }
        }
    }

    finish() {
        this.#closeSentence();
        this.#partial([]);
    }

    #commit(words) {
        for (const word of words) {
            this.#open.push(word);
            if (SENTENCE_END.test(word.text)) {
                this.#closeSentence();
            }
        }
    }

    #closeSentence() {
        const words = this.#open;
        this.#open = [];
        if (words.length === 0) {
            return;
        }
        const final = {
            id: this.#nextId++,
            wordCount: words.length,
            text: joinWords(words),
            start: words[0].start,
            end: words.at(-1).end,
        };
        this.#finals.push(final);
        this.#emitFinal(final);
        this.#lastPartial = "";
    }

    #emitFinal({ id, text, start, end }) {
        this.#onEvent({ type: "final", id, text, start, end });
    }

    #partial(words) {
        const text = joinWords(words);
        if (text === this.#lastPartial) {
            return;
        }
        this.#lastPartial = text;
        this.#onEvent({ type: "partial", text, start: words[0]?.start ?? 0 });
    }

    /**
     * The last pass over the whole session returns the same words, possibly rewritten, with line breaks between
     * paragraphs. A break goes to the end of the sentence before it. Only sentences whose text changed are sent again.
     */
    #replace(words) {
        const spoken = words.filter((word) => !isBreak(word)).length;
        const expected = this.#finals.reduce((sum, final) => sum + final.wordCount, 0);
        const byCount = spoken === expected;
        const groups = this.#finals.map(() => []);
        let index = 0;
        for (const word of words) {
            if (!isBreak(word)) {
                while (index < groups.length - 1 && this.#isPast(index, groups[index], word, byCount)) {
                    index++;
                }
            }
            groups[index]?.push(word);
        }
        this.#finals.forEach((final, i) => {
            const text = joinWords(groups[i]);
            if (text !== "" && text !== final.text) {
                final.text = text;
                this.#emitFinal(final);
            }
        });
    }

    #isPast(index, group, word, byCount) {
        if (byCount) {
            return group.filter((w) => !isBreak(w)).length >= this.#finals[index].wordCount;
        }
        return word.start >= this.#finals[index + 1].start - 0.001;
    }
}
