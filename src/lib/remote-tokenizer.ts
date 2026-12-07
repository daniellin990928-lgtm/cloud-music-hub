import {
  parseFromTokenizer,
  type IAudioMetadata,
  type IOptions,
} from "music-metadata";
import {
  AbstractTokenizer,
  EndOfStreamError,
  type IRandomAccessFileInfo,
  type IReadChunkOptions,
} from "strtok3";

export type FetchRangeFn = (start: number, end: number) => Promise<Uint8Array>;

const CHUNK_SIZE = 131072; // 128 KB
const MAX_SINGLE_FETCH = 1572864; // 1.5 MB
const MAX_TOTAL_FETCH = 8 * 1024 * 1024; // 8 MB safety cap

export class RemoteRangeTokenizer extends AbstractTokenizer {
  public fileInfo: IRandomAccessFileInfo;
  private readonly fetchRange: FetchRangeFn;
  private readonly chunks = new Map<number, Uint8Array>();
  private totalFetched = 0;

  constructor(
    fetchRange: FetchRangeFn,
    size: number,
    mimeType?: string,
    maxBufferSize = 64 * 1024 * 1024
  ) {
    super({ maxBufferSize });
    this.fetchRange = fetchRange;
    this.fileInfo = mimeType ? { size, mimeType } : { size };
  }

  public supportsRandomAccess(): boolean {
    return true;
  }

  public setPosition(position: number): void {
    this.validateLength(position, "position");
    this.position = position;
  }

  public getTotalFetched(): number {
    return this.totalFetched;
  }

  public async readBuffer(
    uint8Array: Uint8Array,
    options?: IReadChunkOptions
  ): Promise<number> {
    const normOptions = this.normalizeOptions(uint8Array, options);
    this.position = normOptions.position;
    const bytesRead = await this.readRangeAt(
      uint8Array,
      normOptions.position,
      normOptions.length,
      normOptions.mayBeLess ?? false
    );
    this.position += bytesRead;
    return bytesRead;
  }

  public async peekBuffer(
    uint8Array: Uint8Array,
    options?: IReadChunkOptions
  ): Promise<number> {
    const normOptions = this.normalizeOptions(uint8Array, options);
    return this.readRangeAt(
      uint8Array,
      normOptions.position,
      normOptions.length,
      normOptions.mayBeLess ?? false
    );
  }

  private async readRangeAt(
    uint8Array: Uint8Array,
    position: number,
    length: number,
    mayBeLess: boolean
  ): Promise<number> {
    const available = Math.max(0, this.fileInfo.size - position);
    const targetLen = Math.min(length, available);

    if (targetLen === 0) {
      if (!mayBeLess && length > 0) {
        throw new EndOfStreamError();
      }
      return 0;
    }

    const firstChunk = Math.floor(position / CHUNK_SIZE);
    const lastChunk = Math.floor((position + targetLen - 1) / CHUNK_SIZE);

    let c = firstChunk;
    while (c <= lastChunk) {
      if (this.chunks.has(c)) {
        c += 1;
        continue;
      }
      let runEnd = c;
      while (
        runEnd + 1 <= lastChunk &&
        !this.chunks.has(runEnd + 1) &&
        (runEnd + 2 - c) * CHUNK_SIZE <= MAX_SINGLE_FETCH
      ) {
        runEnd += 1;
      }

      const fetchStart = c * CHUNK_SIZE;
      const fetchEnd = Math.min(
        this.fileInfo.size - 1,
        (runEnd + 1) * CHUNK_SIZE - 1
      );
      const spanLen = fetchEnd - fetchStart + 1;
      if (this.totalFetched + spanLen > MAX_TOTAL_FETCH) {
        throw new Error("Remote metadata fetch safety cap exceeded");
      }

      const fetched = await this.fetchRange(fetchStart, fetchEnd);
      this.totalFetched += fetched.byteLength;

      for (let idx = c; idx <= runEnd; idx++) {
        const startInFetched = (idx - c) * CHUNK_SIZE;
        if (startInFetched >= fetched.byteLength) break;
        const endInFetched = Math.min(
          fetched.byteLength,
          startInFetched + CHUNK_SIZE
        );
        this.chunks.set(idx, fetched.subarray(startInFetched, endInFetched));
      }
      c = runEnd + 1;
    }

    let bytesRead = 0;
    let cursor = position;
    while (bytesRead < targetLen) {
      const chunkIdx = Math.floor(cursor / CHUNK_SIZE);
      const chunk = this.chunks.get(chunkIdx);
      if (!chunk) break;
      const offsetInChunk = cursor % CHUNK_SIZE;
      if (offsetInChunk >= chunk.byteLength) break;
      const toCopy = Math.min(
        targetLen - bytesRead,
        chunk.byteLength - offsetInChunk
      );
      uint8Array.set(
        chunk.subarray(offsetInChunk, offsetInChunk + toCopy),
        bytesRead
      );
      bytesRead += toCopy;
      cursor += toCopy;
    }

    if (!mayBeLess && bytesRead < length) {
      throw new EndOfStreamError();
    }
    return bytesRead;
  }
}

export function getMimeHint(format?: string | null): string | undefined {
  switch ((format || "").toUpperCase()) {
    case "FLAC":
      return "audio/flac";
    case "MP3":
      return "audio/mpeg";
    case "M4A":
    case "AAC":
    case "ALAC":
      return "audio/mp4";
    case "OGG":
    case "OPUS":
      return "audio/ogg";
    case "WAV":
      return "audio/wav";
    case "AIFF":
      return "audio/aiff";
    default:
      return undefined;
  }
}

export async function parseRemoteAudio(
  fetchRange: FetchRangeFn,
  size: number,
  mimeType?: string,
  options?: IOptions
): Promise<{ meta: IAudioMetadata; bytesFetched: number }> {
  const tokenizer = new RemoteRangeTokenizer(
    fetchRange,
    size,
    mimeType,
    options?.maxMemoryAllocation ?? 64 * 1024 * 1024
  );
  try {
    const meta = await parseFromTokenizer(tokenizer, options);
    return { meta, bytesFetched: tokenizer.getTotalFetched() };
  } finally {
    await tokenizer.close();
  }
}

export function extractMp4Covr(
  buf: Uint8Array
): { data: Buffer; contentType: string } | null {
  for (let i = 4; i < buf.length - 24; i++) {
    if (
      buf[i] === 0x63 &&
      buf[i + 1] === 0x6f &&
      buf[i + 2] === 0x76 &&
      buf[i + 3] === 0x72
    ) {
      const dataTagIdx = i + 8;
      if (
        dataTagIdx + 12 < buf.length &&
        buf[dataTagIdx] === 0x64 &&
        buf[dataTagIdx + 1] === 0x61 &&
        buf[dataTagIdx + 2] === 0x74 &&
        buf[dataTagIdx + 3] === 0x61
      ) {
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const dataBoxSize = view.getUint32(dataTagIdx - 4, false);
        const imgStart = dataTagIdx + 12;
        const imgLen = dataBoxSize - 16;
        if (imgLen > 64 && imgStart + imgLen <= buf.length) {
          const imgBytes = buf.subarray(imgStart, imgStart + imgLen);
          const isPng =
            imgBytes[0] === 0x89 &&
            imgBytes[1] === 0x50 &&
            imgBytes[2] === 0x4e &&
            imgBytes[3] === 0x47;
          const isJpg = imgBytes[0] === 0xff && imgBytes[1] === 0xd8;
          if (isPng || isJpg) {
            return {
              data: Buffer.from(imgBytes),
              contentType: isPng ? "image/png" : "image/jpeg",
            };
          }
        }
      }
    }
  }
  return null;
}
