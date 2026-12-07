import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { fetchGDriveMedia } from "./gdrive";
import type { FetchRangeFn } from "./remote-tokenizer";

export interface RemoteZipEntry {
  name: string;
  compressionMethod: number; // 0 = STORE, 8 = DEFLATE
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipStreamParams {
  dataStart: number;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
}

interface ZipIndexCacheEntry {
  modifiedTime: string;
  entries: RemoteZipEntry[];
  cachedAt: number;
}

const ZIP_INDEX_TTL_MS = 10 * 60 * 1000;
const zipIndexCache = new Map<string, ZipIndexCacheEntry>();
const dataStartCache = new Map<string, number>();

export function parseZipTrackId(
  id: string
): { zipFileId: string; localHeaderOffset: number } | null {
  if (!id.startsWith("gdz_")) return null;
  const rest = id.slice(4);
  const sep = rest.lastIndexOf("_");
  if (sep <= 0) return null;
  const zipFileId = rest.slice(0, sep);
  const localHeaderOffset = Number(rest.slice(sep + 1));
  if (
    !zipFileId ||
    !Number.isSafeInteger(localHeaderOffset) ||
    localHeaderOffset < 0
  ) {
    return null;
  }
  return { zipFileId, localHeaderOffset };
}

function decodeZipFilename(bytes: Uint8Array, flags: number): string {
  const utf8Bit = (flags & 0x0800) !== 0;
  if (utf8Bit) {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  for (const encoding of ["utf-8", "big5", "gbk"] as const) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // try next encoding
    }
  }
  return new TextDecoder("latin1").decode(bytes);
}

function readUint64LE(dv: DataView, offset: number): number {
  const lo = dv.getUint32(offset, true);
  const hi = dv.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

export async function parseRemoteZipCentralDirectory(
  zipFileSize: number,
  fetchRange: FetchRangeFn
): Promise<RemoteZipEntry[]> {
  if (zipFileSize < 22) return [];

  const tailLen = Math.min(65557, zipFileSize);
  const tailStart = zipFileSize - tailLen;
  const tailBuf = await fetchRange(tailStart, zipFileSize - 1);
  const tailView = new DataView(
    tailBuf.buffer,
    tailBuf.byteOffset,
    tailBuf.byteLength
  );

  // Scan backwards for EOCD signature 0x06054b50
  let eocdOffsetInTail = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (
      tailBuf[i] === 0x50 &&
      tailBuf[i + 1] === 0x4b &&
      tailBuf[i + 2] === 0x05 &&
      tailBuf[i + 3] === 0x06
    ) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen <= tailBuf.byteLength) {
        eocdOffsetInTail = i;
        break;
      }
    }
  }

  if (eocdOffsetInTail === -1) {
    throw new Error("找不到 ZIP 目錄結尾標記 (EOCD)");
  }

  const totalEntries16 = tailView.getUint16(eocdOffsetInTail + 10, true);
  let cdSize = tailView.getUint32(eocdOffsetInTail + 12, true);
  let cdOffset = tailView.getUint32(eocdOffsetInTail + 16, true);

  // ZIP64 check
  if (
    totalEntries16 === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    const locInTail = eocdOffsetInTail - 20;
    if (
      locInTail >= 0 &&
      tailView.getUint32(locInTail, true) === 0x07064b50
    ) {
      const zip64EocdOffset = readUint64LE(tailView, locInTail + 8);
      let z64Buf: Uint8Array;
      if (
        zip64EocdOffset >= tailStart &&
        zip64EocdOffset + 56 <= zipFileSize
      ) {
        const rel = zip64EocdOffset - tailStart;
        z64Buf = tailBuf.subarray(rel, rel + 56);
      } else {
        z64Buf = await fetchRange(zip64EocdOffset, zip64EocdOffset + 55);
      }
      const z64View = new DataView(
        z64Buf.buffer,
        z64Buf.byteOffset,
        z64Buf.byteLength
      );
      if (z64View.getUint32(0, true) === 0x06064b50) {
        cdSize = readUint64LE(z64View, 40);
        cdOffset = readUint64LE(z64View, 48);
      }
    }
  }

  if (cdSize === 0 || cdOffset < 0 || cdOffset + cdSize > zipFileSize) {
    return [];
  }

  let cdBuf: Uint8Array;
  if (cdOffset >= tailStart && cdOffset + cdSize <= zipFileSize) {
    const rel = cdOffset - tailStart;
    cdBuf = tailBuf.subarray(rel, rel + cdSize);
  } else {
    cdBuf = await fetchRange(cdOffset, cdOffset + cdSize - 1);
  }

  const dv = new DataView(cdBuf.buffer, cdBuf.byteOffset, cdBuf.byteLength);
  const entries: RemoteZipEntry[] = [];
  let p = 0;

  while (p + 46 <= cdBuf.byteLength) {
    if (dv.getUint32(p, true) !== 0x02014b50) {
      break;
    }

    const flags = dv.getUint16(p + 8, true);
    const compressionMethod = dv.getUint16(p + 10, true);
    let compressedSize = dv.getUint32(p + 20, true);
    let uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    let localHeaderOffset = dv.getUint32(p + 42, true);

    const recordEnd = p + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdBuf.byteLength) break;

    const nameBytes = cdBuf.subarray(p + 46, p + 46 + nameLen);

    // Parse ZIP64 extended info extra field if needed
    if (
      (uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff) &&
      extraLen >= 4
    ) {
      let ep = p + 46 + nameLen;
      const extraEnd = ep + extraLen;
      while (ep + 4 <= extraEnd) {
        const headerId = dv.getUint16(ep, true);
        const dataSize = dv.getUint16(ep + 2, true);
        if (headerId === 0x0001 && ep + 4 + dataSize <= extraEnd) {
          let z64p = ep + 4;
          if (uncompressedSize === 0xffffffff && z64p + 8 <= ep + 4 + dataSize) {
            uncompressedSize = readUint64LE(dv, z64p);
            z64p += 8;
          }
          if (compressedSize === 0xffffffff && z64p + 8 <= ep + 4 + dataSize) {
            compressedSize = readUint64LE(dv, z64p);
            z64p += 8;
          }
          if (localHeaderOffset === 0xffffffff && z64p + 8 <= ep + 4 + dataSize) {
            localHeaderOffset = readUint64LE(dv, z64p);
          }
          break;
        }
        ep += 4 + dataSize;
      }
    }

    p = recordEnd;

    const rawName = decodeZipFilename(nameBytes, flags);
    const name = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    const baseName = name.split("/").pop() || "";

    if (
      !name ||
      name.endsWith("/") ||
      name.startsWith("__MACOSX/") ||
      name.includes("/__MACOSX/") ||
      baseName === ".DS_Store" ||
      baseName.startsWith("._")
    ) {
      continue;
    }

    // Only support STORE (0) and DEFLATE (8)
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      continue;
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return entries;
}

export function parseLocalHeaderDataOffset(
  headerBuf: Uint8Array,
  localHeaderOffset: number
): number {
  if (headerBuf.byteLength < 30) {
    throw new Error("ZIP Local File Header 不完整");
  }
  const dv = new DataView(
    headerBuf.buffer,
    headerBuf.byteOffset,
    headerBuf.byteLength
  );
  if (dv.getUint32(0, true) !== 0x04034b50) {
    throw new Error("無效的 ZIP Local File Header 簽章");
  }
  const nameLen = dv.getUint16(26, true);
  const extraLen = dv.getUint16(28, true);
  return localHeaderOffset + 30 + nameLen + extraLen;
}

async function fetchGDriveRange(
  fileId: string,
  start: number,
  end: number,
  priority = false
): Promise<Uint8Array> {
  const res = await fetchGDriveMedia(fileId, `bytes=${start}-${end}`, priority);
  if (!res.ok && res.status !== 206) {
    throw new Error(`Google Drive Range 讀取失敗 (${res.status})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function readRemoteZipIndex(
  zipFileId: string,
  zipFileSize: number,
  modifiedTime = ""
): Promise<RemoteZipEntry[]> {
  const cached = zipIndexCache.get(zipFileId);
  if (
    cached &&
    Date.now() - cached.cachedAt < ZIP_INDEX_TTL_MS &&
    (!modifiedTime || cached.modifiedTime === modifiedTime)
  ) {
    return cached.entries;
  }

  const entries = await parseRemoteZipCentralDirectory(
    zipFileSize,
    (start, end) => fetchGDriveRange(zipFileId, start, end, false)
  );

  zipIndexCache.set(zipFileId, {
    modifiedTime,
    entries,
    cachedAt: Date.now(),
  });
  return entries;
}

export async function resolveZipEntryDataStart(
  zipFileId: string,
  localHeaderOffset: number
): Promise<number> {
  const key = `${zipFileId}:${localHeaderOffset}`;
  const cached = dataStartCache.get(key);
  if (cached !== undefined) return cached;

  const headerBuf = await fetchGDriveRange(
    zipFileId,
    localHeaderOffset,
    localHeaderOffset + 29,
    true
  );
  const dataStart = parseLocalHeaderDataOffset(headerBuf, localHeaderOffset);
  dataStartCache.set(key, dataStart);
  return dataStart;
}

export function createZipEntryWebStreamFromUpstream(
  fetchStream: (
    start: number,
    end: number,
    signal: AbortSignal
  ) => Promise<ReadableStream<Uint8Array> | null>,
  params: ZipStreamParams,
  start: number,
  end: number
): ReadableStream<Uint8Array> {
  const safeStart = Math.max(0, start);
  const safeEnd = Math.min(end, params.uncompressedSize - 1);

  if (params.uncompressedSize <= 0 || safeStart > safeEnd) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }

  // STORE (method 0): direct exact byte-range stream
  if (params.compressionMethod === 0) {
    const abortCtrl = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const upstream = await fetchStream(
            params.dataStart + safeStart,
            params.dataStart + safeEnd,
            abortCtrl.signal
          );
          if (!upstream) {
            controller.error(new Error("無法取得 ZIP STORE 串流"));
            return;
          }
          reader = upstream.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) controller.enqueue(value);
          }
          controller.close();
        } catch (err) {
          if (!abortCtrl.signal.aborted) {
            controller.error(err);
          }
        }
      },
      async cancel() {
        abortCtrl.abort();
        try {
          await reader?.cancel();
        } catch {
          // ignore
        }
      },
    });
  }

  // DEFLATE (method 8): stream compressed payload through inflateRaw, slice [safeStart, safeEnd]
  const abortCtrl = new AbortController();
  let inflate: ReturnType<typeof createInflateRaw> | null = null;
  let nodeUpstream: Readable | null = null;
  let finished = false;

  const cleanup = () => {
    finished = true;
    abortCtrl.abort();
    if (nodeUpstream) {
      nodeUpstream.unpipe();
      nodeUpstream.destroy();
      nodeUpstream = null;
    }
    if (inflate) {
      inflate.destroy();
      inflate = null;
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const upstream = await fetchStream(
          params.dataStart,
          params.dataStart + params.compressedSize - 1,
          abortCtrl.signal
        );
        if (!upstream) {
          controller.error(new Error("無法取得 ZIP DEFLATE 串流"));
          return;
        }

        const rawInflate = createInflateRaw();
        inflate = rawInflate;
        const readable = Readable.fromWeb(
          upstream as unknown as Parameters<typeof Readable.fromWeb>[0]
        );
        nodeUpstream = readable;

        let decompressedPos = 0;

        readable.on("error", (err) => {
          if (!finished) {
            finished = true;
            controller.error(err);
          }
        });

        rawInflate.on("data", (chunk: Buffer) => {
          if (finished) return;
          const chunkStart = decompressedPos;
          const chunkEnd = decompressedPos + chunk.length - 1;
          decompressedPos += chunk.length;

          if (chunkEnd >= safeStart) {
            const sliceStart = Math.max(0, safeStart - chunkStart);
            const sliceEnd = Math.min(
              chunk.length,
              safeEnd - chunkStart + 1
            );
            if (sliceEnd > sliceStart) {
              const out = new Uint8Array(sliceEnd - sliceStart);
              out.set(chunk.subarray(sliceStart, sliceEnd));
              controller.enqueue(out);
            }
          }

          if (decompressedPos > safeEnd) {
            finished = true;
            controller.close();
            cleanup();
          } else if (
            controller.desiredSize !== null &&
            controller.desiredSize <= 0
          ) {
            rawInflate.pause();
          }
        });

        rawInflate.on("end", () => {
          if (!finished) {
            finished = true;
            controller.close();
          }
        });

        rawInflate.on("error", (err) => {
          if (!finished) {
            finished = true;
            controller.error(err);
          }
        });

        readable.pipe(rawInflate);
      } catch (err) {
        if (!finished) {
          finished = true;
          controller.error(err);
        }
      }
    },
    pull() {
      if (inflate && !finished) {
        inflate.resume();
      }
    },
    cancel() {
      cleanup();
    },
  });
}

export function createZipEntryWebStream(
  zipFileId: string,
  params: ZipStreamParams,
  start: number,
  end: number,
  priority = true
): ReadableStream<Uint8Array> {
  return createZipEntryWebStreamFromUpstream(
    async (rStart, rEnd, signal) => {
      const res = await fetchGDriveMedia(
        zipFileId,
        `bytes=${rStart}-${rEnd}`,
        priority,
        signal
      );
      if (!res.ok && res.status !== 206) {
        throw new Error(`Google Drive ZIP 讀取失敗 (${res.status})`);
      }
      return res.body;
    },
    params,
    start,
    end
  );
}

export async function readZipEntryBuffer(
  zipFileId: string,
  params: ZipStreamParams,
  maxBytes?: number
): Promise<Buffer> {
  const end =
    maxBytes !== undefined
      ? Math.min(params.uncompressedSize - 1, maxBytes - 1)
      : params.uncompressedSize - 1;
  const stream = createZipEntryWebStream(zipFileId, params, 0, end, false);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }

  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
