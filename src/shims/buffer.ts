/**
 * xYang validates `binary` leaves with `Buffer.from(value, "base64")`, which does
 * not exist in browsers: without this every binary value reports
 * "Expected valid base64 string". Only the decode path xYang uses is provided.
 */
const g = globalThis as { Buffer?: unknown };
if (typeof g.Buffer === "undefined") {
  g.Buffer = {
    from(value: string, encoding?: string): Uint8Array {
      if (encoding === "base64") {
        const bin = atob(value);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      return new TextEncoder().encode(String(value));
    },
  };
}
export {};
