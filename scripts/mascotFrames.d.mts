/** Decode an 8-bit RGBA or RGB, non-interlaced PNG. Returns { width, height, data } with RGBA bytes. */
export function decodePng(buf: Uint8Array): { width: number; height: number; data: Uint8Array }
