import { TINYASR_MODELS } from "./engines/tinyasr.models.js";
import { MOONSHINE_MODELS } from "./engines/moonshine.models.js";
import { VIETASR_MODELS } from "./engines/vietasr.models.js";
import { WHISPER_MODELS } from "./engines/whisper.models.js";
import { ENABLED_MODELS } from "./enabled-models.js";

/** Shape of an entry: docs/Design-vi.md. The first entry is the default. */
export const MODELS = [...TINYASR_MODELS, ...MOONSHINE_MODELS, ...VIETASR_MODELS, ...WHISPER_MODELS]
    .filter(({ id }) => !ENABLED_MODELS || ENABLED_MODELS.includes(id));

export function findModel(id) {
    return MODELS.find((model) => model.id === id) ?? null;
}
