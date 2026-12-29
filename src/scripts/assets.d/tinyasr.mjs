const COMMIT = "8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0";
const BASE = `https://raw.githubusercontent.com/dkaraush/tinyasr/${COMMIT}/`;

const FILES = [
    ["web/tinyasr.wasm", "vendor/tinyasr/tinyasr.wasm", "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7"],
    ["web/tinyasr-relaxed.wasm", "vendor/tinyasr/tinyasr-relaxed.wasm", "02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d"],
    ["web/tinyasr-mt.wasm", "vendor/tinyasr/tinyasr-mt.wasm", "80207fee72bef4b7302531f47707c33529e33c2d49f2e6cb9b9f227e8c91676e"],
    ["web/tinyasr-mt-relaxed.wasm", "vendor/tinyasr/tinyasr-mt-relaxed.wasm", "a129bb4e1eb5beabd3bdf544fc0491c7d3231d2f01aad5d1273eeb960dc4923f"],
    ["LICENSE", "vendor/tinyasr/LICENSE", "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"],
    ["LICENSE-EXCEPTION.md", "vendor/tinyasr/LICENSE-EXCEPTION.md", "3018cba111b1bd70c66dfa469e304a77dc62b56abc81ec27ad9ef0f64eeb4d19"],
    ["models/vi.tzf.gz", "models/tinyasr/vi.tzf.gz", "3181dd5e2382c447fb09e204b90dd43f5cf93d44dab32ee20bb2b162cee139bb"],
    ["models/silero_vad.onnx.gz", "models/tinyasr/silero_vad.onnx.gz", "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"],
    ["models/tinypar.tpar.gz", "models/tinyasr/tinypar.tpar.gz", "e8b35212b43fd673de7fd86ced813fe44a2b126132a52b1c394d227e04917f4c"],
];

export const ASSETS = FILES.map(([path, dest, sha256]) => ({ url: BASE + path, dest, sha256, model: "tinyasr-vi" }));
