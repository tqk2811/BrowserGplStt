const HEADER_BYTES = 44;

export function toInt16(samples) {
    return Int16Array.from(samples, (value) => {
        const clamped = Math.max(-1, Math.min(1, value));
        return Math.round(clamped * (clamped < 0 ? 0x8000 : 0x7fff));
    });
}

/** Mono 16-bit WAV from Int16Array blocks. Returns the parts of a Blob, so long recordings are not copied. */
export function encodeWav(blocks, sampleRate) {
    const dataBytes = blocks.reduce((sum, block) => sum + block.byteLength, 0);
    const header = new DataView(new ArrayBuffer(HEADER_BYTES));
    const text = (offset, value) => [...value].forEach((char, i) => header.setUint8(offset + i, char.charCodeAt(0)));
    text(0, "RIFF");
    header.setUint32(4, HEADER_BYTES - 8 + dataBytes, true);
    text(8, "WAVEfmt ");
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    text(36, "data");
    header.setUint32(40, dataBytes, true);
    return [header.buffer, ...blocks];
}
