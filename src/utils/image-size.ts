/**
 * Lightweight PNG and JPEG pixel dimension reader (zero external dependencies).
 */
export function readImageDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width at 16, height at 20 (big-endian uint32)
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // JPEG: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      // Skip fill bytes 0xFF
      while (offset < buf.length && buf[offset] === 0xff) offset++;
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segmentLength = buf.readUInt16BE(offset);
      if (segmentLength < 2 || offset + segmentLength > buf.length) break;

      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSof && offset + 7 < buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0) return { width, height };
        return null;
      }
      offset += segmentLength;
    }
  }

  return null;
}

/**
 * Infer iOS scale factor (2x or 3x) from pixel dimensions and device name.
 */
export function inferLogicalSize(
  pixelWidth: number,
  pixelHeight: number,
  deviceName = '',
): { logicalWidth: number; logicalHeight: number; scale: number } {
  const lower = deviceName.toLowerCase();
  let scale = 3;
  if (lower.includes('ipad')) {
    scale = 2;
  } else if (lower.includes('se') || lower.includes('xr') || lower.includes('iphone 11') && !lower.includes('pro')) {
    scale = 2;
  } else if (Math.min(pixelWidth, pixelHeight) <= 828) {
    scale = 2;
  } else {
    scale = 3;
  }

  return {
    logicalWidth: Math.round(pixelWidth / scale),
    logicalHeight: Math.round(pixelHeight / scale),
    scale,
  };
}
