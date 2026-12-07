import { Track } from "./types";

export function getStreamUrl(track: Track): string {
  if (track.id.startsWith("gdz_") && track.zipSource) {
    const z = track.zipSource;
    return `/api/stream/${encodeURIComponent(track.id)}?fmt=${encodeURIComponent(
      track.format || ""
    )}&m=${z.compressionMethod}&cs=${z.compressedSize}&us=${z.uncompressedSize}`;
  }
  if (track.id.startsWith("gd_")) {
    return `/api/stream/${encodeURIComponent(track.id)}?fmt=${encodeURIComponent(
      track.format || ""
    )}&sz=${track.fileSize || 0}`;
  }
  return `/api/stream/${encodeURIComponent(track.id)}`;
}

export function getCoverUrl(track: Track): string {
  if (track.id.startsWith("gdz_") && track.zipSource) {
    const z = track.zipSource;
    const params = new URLSearchParams({
      v: "3",
      fmt: track.format || "",
      m: String(z.compressionMethod),
      cs: String(z.compressedSize),
      us: String(z.uncompressedSize),
    });
    if (track.coverKey?.startsWith("gdrive://")) {
      params.set("ck", track.coverKey);
    }
    if (z.coverOffset !== undefined) {
      params.set("coff", String(z.coverOffset));
      params.set("cm", String(z.coverMethod ?? 0));
      params.set("ccs", String(z.coverCSize ?? 0));
      params.set("cus", String(z.coverUSize ?? 0));
    }
    return `/api/cover/${encodeURIComponent(track.id)}?${params.toString()}`;
  }
  if (track.id.startsWith("gd_")) {
    const params = new URLSearchParams({
      v: "3",
      fmt: track.format || "",
      sz: String(track.fileSize || 0),
    });
    if (track.coverKey) {
      params.set("ck", track.coverKey);
    }
    return `/api/cover/${encodeURIComponent(track.id)}?${params.toString()}`;
  }
  return `/api/cover/${encodeURIComponent(track.id)}`;
}

export function getMetaUrl(track: Track): string | null {
  if (track.id.startsWith("gdz_") && track.zipSource) {
    const z = track.zipSource;
    return `/api/gdrive/meta/${encodeURIComponent(
      track.id
    )}?fmt=${encodeURIComponent(track.format || "")}&m=${
      z.compressionMethod
    }&cs=${z.compressedSize}&us=${z.uncompressedSize}`;
  }
  if (track.id.startsWith("gd_")) {
    return `/api/gdrive/meta/${encodeURIComponent(
      track.id.slice(3)
    )}?fmt=${encodeURIComponent(track.format || "")}&sz=${track.fileSize || 0}`;
  }
  return null;
}

export function getLyricsUrl(track: Track): string | null {
  if (track.lyrics?.startsWith("__GDRIVE_LRC__:")) {
    const lrcId = track.lyrics.replace("__GDRIVE_LRC__:", "");
    return `/api/gdrive/lyrics/${encodeURIComponent(lrcId)}`;
  }
  if (
    track.lyrics === "__GDRIVE_ZIP_LRC__" &&
    track.zipSource?.lrcOffset !== undefined
  ) {
    const z = track.zipSource;
    return `/api/gdrive/lyrics/zip?zipId=${encodeURIComponent(
      z.zipFileId
    )}&off=${z.lrcOffset}&m=${z.lrcMethod ?? 0}&cs=${z.lrcCSize ?? 0}&us=${
      z.lrcUSize ?? 0
    }`;
  }
  return null;
}
