/** Entry point of Moonshine's thread workers: they run the same embind code, so they need the same replacement first. */
import "./embind-no-eval.js";
import "../vendor/moonshine/moonshine.mjs";
