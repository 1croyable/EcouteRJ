const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function parseMp3FrameInfo(buf, off) {
    if (!buf || off + 4 > buf.length) return null;
    const b0 = buf[off], b1 = buf[off + 1], b2 = buf[off + 2];
    if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

    const ver = (b1 >> 3) & 3;
    const layer = (b1 >> 1) & 3;
    const brIdx = (b2 >> 4) & 15;
    const srIdx = (b2 >> 2) & 3;
    if (ver === 1 || layer !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;

    const isV1 = ver === 3;
    const kbps = (isV1 ? BITRATES_V1 : BITRATES_V2)[brIdx];
    const sr = SAMPLE_RATES[ver][srIdx];
    const frameSize = Math.floor(((isV1 ? 144 : 72) * kbps * 1000) / sr) + ((b2 >> 1) & 1);
    if (frameSize < 24) return null;

    return { frameSize, durationMs: ((isV1 ? 1152 : 576) / sr) * 1000 };
}

class Mp3FrameExtractor {
    constructor() { this.reset(); }
    reset() { this.remainder = Buffer.alloc(0); this.synced = false; }

    push(chunk) {
        if (!chunk || !chunk.length) return [];
        const data = this.remainder.length ? Buffer.concat([this.remainder, chunk]) : chunk;
        const frames = [];
        let pos = 0;

        while (pos + 4 <= data.length) {
            const info = parseMp3FrameInfo(data, pos);
            if (!info) { this.synced = false; pos += 1; continue; }

            const next = pos + info.frameSize;
            if (next > data.length) break;

            if (!this.synced) {
                if (next + 4 > data.length) break;
                if (!parseMp3FrameInfo(data, next)) { pos += 1; continue; }
                this.synced = true;
            }

            frames.push({ buffer: Buffer.from(data.subarray(pos, next)), durationMs: info.durationMs });
            pos = next;
        }

        const tail = data.length - pos;
        this.remainder = tail > 0 ? Buffer.from(data.subarray(tail > 4096 ? data.length - 4096 : pos)) : Buffer.alloc(0);
        return frames;
    }
}

module.exports = { parseMp3FrameInfo, Mp3FrameExtractor };
