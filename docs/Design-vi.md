# Thiết kế BrowserGplStt

Trang web độc lập để thử nhận dạng giọng nói chạy hoàn toàn trong trình duyệt. Giấy phép GPL-3.0-or-later
(vì phân phối TinyASR). Trang tự dùng được một mình; trang khác nhúng được qua iframe bằng giao thức chung bên dưới.
Không có mã, tên hay khái niệm riêng của bất kỳ sản phẩm nhúng nào trong repo này.

## Luồng

1. Nguồn âm thanh (micro hoặc tệp) → mono float32 16 kHz, khối 1600 mẫu (100 ms).
2. Khối đi qua MessagePort tới `asr-worker.js` (module Worker).
3. Worker nạp engine theo model đã chọn, đẩy khối vào, phát sự kiện chữ về trang.

## Hợp đồng engine (`src/public/engines/<tên>.js`, chạy TRONG Worker, ES module)

```js
export async function createEngine({ model, language, onProgress, onEvent, threads }) {
    // model: mục trong models.js; onProgress({ loaded, total, file }); total có thể undefined
    return {
        async push(samples) {},   // Float32Array mono 16 kHz; chỉ resolve khi đã xử lý xong khối
        async finish() {},        // xả hết phần còn lại, phát nốt final
        async close() {},         // giải phóng bộ nhớ
        async reset() {},         // tuỳ chọn: mở phiên mới trên model đã nạp
        info: { backend: "wasm", threads: 1 },
    };
}
```

`onEvent` nhận:

- `{ type: "partial", text, start }`: TOÀN BỘ chữ tạm của câu đang mở (thay thế lần trước, không nối thêm).
- `{ type: "final", id, text, start, end }`: câu đã chốt. Phát lại cùng `id` nghĩa là thay câu cũ.

Thời gian tính bằng giây từ đầu phiên. Lỗi thì ném Error, worker chuyển thành tin `error`.

## Danh mục model (`src/public/models.js`)

`export const MODELS = [{ id, label, engine, license, approxBytes, languages, punctuation, streaming, requires, options }]`

- `engine` là tên tệp trong `engines/`; `requires` là mảng con của `["crossOriginIsolated", "webgpu"]`.
- `streaming`: `"native"` hoặc `"segment"` (cắt câu bằng VAD rồi giải mã lại).
- `options` là dữ liệu riêng của engine.

## Tin nhắn worker

- Vào: `{type:"load", modelId, language}`, `{type:"start"}` (kèm audio port tuỳ chọn), `{type:"audio", samples}`,
  `{type:"finish"}`, `{type:"close"}`. Audio port nhận thẳng Float32Array.
- Ra: `progress`, `ready` (`info`, `loadMs`), `partial`, `final`, `stats`,
  `finished` (`failed: true` khi phiên đã lỗi), `error` (`message`).
- `stats`: `{ audioSec, processedSec, busyMs, lagSec }`, khoảng 2 lần/giây. RTF = busyMs / 1000 / processedSec.

## Cache model

- `model-cache.js` giữ file model trong Cache Storage, khoá gồm mã băm trong `asset-versions.js` (do `build-site.mjs` ghi).
  Có bản đúng mã băm thì không gọi mạng; đổi mã băm thì tải bản mới và xoá bản cũ. Chạy dev thì danh sách trống, không giữ.
- Model chỉ tải khi trang gọi `load`. HTML, JS và thư viện dùng cache HTTP kiểu hỏi lại (`no-cache` + ETag).
- Trình duyệt tách cache theo trang nhúng, nên mỗi trang nhúng tải model một lần.

## Giao thức nhúng

Hợp đồng với trang ngoài nằm ở [EmbedProtocol.md](EmbedProtocol.md): thứ tự tin nhắn, từng trường, origin được phép, đánh số
phiên bản. Tin nhắn worker ở trên là chuyện nội bộ; `toPublicMessage` trong `embed-protocol.js` chỉ cho ra ngoài đúng các
trường có trong hợp đồng. Thêm trường cho trang ngoài thì sửa cả hai nơi, test so chúng với nhau.
