import { inflateSync } from "node:zlib";
import { vmScreenWidth as width, vmScreenHeight as height } from "../../s15/vm/screen";

// The working VM's Fluxbox clock sits in the bottom toolbar. Only the time glyphs may
// tick between captures. Never apply this exception to CDP screenshots or panel inputs.
const pairs = [267, 290, 313];
const hash = (data: Uint8Array) => Bun.CryptoHasher.hash("sha256", data, "hex");

/** Compare decoded working-display pixels exactly outside the clock. Unsupported encodings
 * and malformed captures retain strict whole-file equality. No image leaves this call. */
export function desktopFrameKey(bytes: Uint8Array): string {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const strict = () => hash(png);
  if (png.length < 45 || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height ||
      png[24] !== 8 || png[25] !== 2 || png[26] || png[27] || png[28]) return strict();
  const chunks: Buffer[] = [];
  let offset = 8;
  for (; offset + 12 <= png.length;) {
    const end = offset + 8 + png.readUInt32BE(offset);
    if (end + 4 > png.length || Bun.hash.crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end)) return strict();
    const kind = png.toString("latin1", offset + 4, offset + 8);
    if (kind === "IDAT") chunks.push(png.subarray(offset + 8, end));
    else if (kind === "IEND" && end + 4 === png.length) break;
    else if (!(offset === 8 && kind === "IHDR" && end === 29)) return strict();
    offset = end + 4;
  }
  if (offset + 12 !== png.length || !chunks.length) return strict();
  const stride = 1 + width * 3;
  let rows: Buffer;
  try { rows = inflateSync(Buffer.concat(chunks), { maxOutputLength: height * stride }); }
  catch { return strict(); }
  if (rows.length !== height * stride) return strict();
  // Undo PNG row filters before excluding anything. A glyph can affect the encoded
  // bytes to its right and on subsequent lines. Decode every channel losslessly.
  for (let start = 0; start < rows.length; start += stride) {
    const filter = rows[start]!;
    if (!filter) continue;
    if (filter > 4) return strict();
    rows[start] = 0;
    for (let i = start + 1; i < start + stride; i++) {
      const a = i > start + 3 ? rows[i - 3]! : 0, b = start ? rows[i - stride]! : 0;
      let predictor = filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
      if (filter === 4) {
        const c = start && i > start + 3 ? rows[i - stride - 3]! : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      rows[i] = rows[i]! + predictor;
    }
  }
  // Require both separators, their gaps and the light toolbar above/below.
  // Fail closed on full-screen applications or a different panel layout.
  const green = (x: number, y: number) => rows[y * stride + 2 + x * 3]!;
  for (const x of [288, 289, 311, 312]) {
    for (const y of [783, 785, 789, 790, 794]) if (green(x, y) < 140) return strict();
    for (const y of [786, 787, 788, 791, 792, 793]) if (green(x, y) > 110) return strict();
  }
  for (const x of pairs) {
    for (let y = 784; y < 794; y++) {
      const start = y * stride + 1 + x * 3;
      rows.fill(0, start, start + 20 * 3);
    }
  }
  return "desktop:" + hash(rows);
}
