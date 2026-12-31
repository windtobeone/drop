/**
 * Lightweight, zero-dependency PKZIP 2.0 Store (uncompressed) archive builder.
 * Supports UTF-8 filenames (flag 0x0800), IEEE 802.3 CRC-32, duplicate filename
 * deduplication, and zero-copy Blob assembly for fast mobile/desktop batch saves.
 */

export interface ZipInputEntry {
  name: string;
  chunks: ArrayBuffer[];
  size: number;
}

export const ZIP32_MAX_BYTES = 0xfffffffe;
export const MOBILE_ZIP_MAX_BYTES = 200 * 1024 * 1024;
export const DESKTOP_ZIP_MAX_BYTES = 512 * 1024 * 1024;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Chunks(chunks: ArrayBuffer[]): number {
  let crc = 0xffffffff;
  for (const buf of chunks) {
    const view = new Uint8Array(buf);
    for (let i = 0; i < view.length; i++) {
      crc = CRC32_TABLE[(crc ^ view[i]) & 0xff] ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sanitizeEntryName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').split('/').pop() || 'file';
  const cleaned = normalized
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/^\.+/, '')
    .trim();
  return cleaned || 'file';
}

function deduplicateName(raw: string, usedLower: Set<string>): string {
  const base = sanitizeEntryName(raw);
  if (!usedLower.has(base.toLowerCase())) {
    usedLower.add(base.toLowerCase());
    return base;
  }
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  let seq = 1;
  while (true) {
    const candidate = `${stem} (${seq})${ext}`;
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase());
      return candidate;
    }
    seq += 1;
  }
}

function dosDateTime(now: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, now.getFullYear());
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);
  return { dosTime, dosDate };
}

export function buildZipBlob(entries: ZipInputEntry[]): Blob {
  if (entries.length > 0xffff) {
    throw new Error('文件数量超过标准 ZIP 上限（65535 个），请改用逐个接收原文件');
  }
  const encoder = new TextEncoder();
  const usedLower = new Set<string>();
  const { dosTime, dosDate } = dosDateTime(new Date());

  const localParts: BlobPart[] = [];
  const centralParts: BlobPart[] = [];
  let offset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    if (!Number.isFinite(entry.size) || entry.size < 0 || entry.size > ZIP32_MAX_BYTES) {
      throw new Error(`文件“${entry.name}”超出标准 ZIP 体积上限，请改用逐个接收原文件`);
    }
    const safeName = deduplicateName(entry.name, usedLower);
    const nameBytes = encoder.encode(safeName);
    if (nameBytes.length > 0xffff) {
      throw new Error(`文件名过长无法打包，请改用逐个接收原文件`);
    }
    const nextOffset = offset + 30 + nameBytes.length + entry.size;
    const nextCentralSize = centralSize + 46 + nameBytes.length;
    if (nextOffset > ZIP32_MAX_BYTES || nextCentralSize > ZIP32_MAX_BYTES) {
      throw new Error('所选文件总大小超出标准 ZIP 4GB 上限，请改用逐个接收原文件');
    }

    const crc = crc32Chunks(entry.chunks);
    const size = entry.size;

    // Local File Header (30 bytes + filename)
    const lfh = new ArrayBuffer(30);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression method: 0 (Store)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length

    localParts.push(lfh, nameBytes);
    for (const chunk of entry.chunks) {
      localParts.push(chunk);
    }

    // Central Directory File Header (46 bytes + filename)
    const cdfh = new ArrayBuffer(46);
    const cv = new DataView(cdfh);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cv.setUint16(10, 0, true); // Compression method: 0 (Store)
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // Extra field length
    cv.setUint16(32, 0, true); // File comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal file attributes
    cv.setUint32(38, 0, true); // External file attributes
    cv.setUint32(42, offset >>> 0, true); // Local header offset

    centralParts.push(cdfh, nameBytes);
    centralSize = nextCentralSize;
    offset = nextOffset;
  }

  if (offset > ZIP32_MAX_BYTES || centralSize > ZIP32_MAX_BYTES) {
    throw new Error('打包结果超出标准 ZIP 4GB 上限，请改用逐个接收原文件');
  }

  // End of Central Directory Record (22 bytes)
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize >>> 0, true);
  ev.setUint32(16, offset >>> 0, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], {
    type: 'application/zip',
  });
}

export function buildBatchZipFileName(count: number): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `Drop-${count}个文件-${stamp}.zip`;
}

