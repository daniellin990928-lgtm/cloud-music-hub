import { parseBlob } from "music-metadata";
import { parseLyrics } from "./lyrics";

export interface ExtractedAudioMetadata {
  title: string;
  artist: string;
  album: string;
  albumArtist?: string;
  genre?: string;
  year?: number;
  trackNumber?: number;
  duration: number;
  format: string;
  sampleRate?: number;
  bitrate?: number;
  lossless?: boolean;
  lyrics?: string;
  hasSyncedLyrics: boolean;
  coverBlob?: Blob;
  coverMimeType?: string;
}

function cleanTitleFromFilename(filename: string): string {
  return filename
    .replace(/\.[^/.]+$/, "")
    .replace(/^\d{1,3}[\s._-]+/, "")
    .trim();
}

function detectFormat(file: File, container?: string): string {
  const ext = file.name.split(".").pop()?.toUpperCase();
  if (ext && ["FLAC", "M4A", "MP3", "WAV", "OGG", "OPUS", "AAC", "ALAC", "AIFF"].includes(ext)) {
    return ext;
  }
  if (container) {
    return container.toUpperCase();
  }
  return "AUDIO";
}

export async function extractAudioMetadata(
  file: File,
  pairedLrcText?: string
): Promise<ExtractedAudioMetadata> {
  let title = cleanTitleFromFilename(file.name) || "未命名曲目";
  let artist = "未知歌手";
  let album = "未知專輯";
  let albumArtist: string | undefined;
  let genre: string | undefined;
  let year: number | undefined;
  let trackNumber: number | undefined;
  let duration = 0;
  let sampleRate: number | undefined;
  let bitrate: number | undefined;
  let lossless: boolean | undefined;
  let format = detectFormat(file);
  let lyrics: string | undefined = pairedLrcText?.trim() || undefined;
  let coverBlob: Blob | undefined;
  let coverMimeType: string | undefined;

  try {
    const metadata = await parseBlob(file);
    const { common, format: fmt } = metadata;

    if (common.title?.trim()) title = common.title.trim();
    if (common.artist?.trim()) artist = common.artist.trim();
    if (common.album?.trim()) album = common.album.trim();
    if (common.albumArtist?.trim()) albumArtist = common.albumArtist.trim();
    if (common.genres && common.genres.length > 0) genre = common.genres[0];
    if (common.year) year = common.year;
    if (common.trackNumber) trackNumber = common.trackNumber;

    if (fmt.duration) duration = Math.round(fmt.duration);
    if (fmt.sampleRate) sampleRate = fmt.sampleRate;
    if (duration > 0 && file.size > 0) {
      bitrate = Math.round((file.size * 8) / duration / 1000);
    } else if (fmt.bitrate) {
      bitrate = Math.round(fmt.bitrate / 1000);
    }
    if (typeof fmt.lossless === "boolean") lossless = fmt.lossless;
    format = detectFormat(file, fmt.container);

    // Extract embedded cover art
    if (common.picture && common.picture.length > 0) {
      const pic = common.picture[0];
      const bytes = new Uint8Array(pic.data);
      coverMimeType = pic.format || "image/jpeg";
      coverBlob = new Blob([bytes], { type: coverMimeType });
    }

    // Extract embedded lyrics if no external .lrc was paired
    if (!lyrics && common.lyrics && common.lyrics.length > 0) {
      const first = common.lyrics[0] as unknown;
      if (typeof first === "string") {
        lyrics = first.trim() || undefined;
      } else if (first && typeof first === "object") {
        const tag = first as { text?: string; syncText?: Array<{ timestamp?: number; text: string }> };
        if (tag.syncText && tag.syncText.length > 0) {
          lyrics = tag.syncText
            .map((item) => {
              const ms = item.timestamp ?? 0;
              const totalSec = ms / 1000;
              const mins = Math.floor(totalSec / 60);
              const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
              return `[${mins.toString().padStart(2, "0")}:${secs}]${item.text}`;
            })
            .join("\n");
        } else if (tag.text?.trim()) {
          lyrics = tag.text.trim();
        }
      }
    }
  } catch (err) {
    console.warn("Metadata parse fallback for", file.name, err);
  }

  // Fallback duration via HTMLAudioElement if container didn't report duration
  if (!duration) {
    duration = await getAudioDurationFallback(file);
  }

  const parsed = parseLyrics(lyrics);

  return {
    title,
    artist,
    album,
    albumArtist,
    genre,
    year,
    trackNumber,
    duration,
    format,
    sampleRate,
    bitrate,
    lossless,
    lyrics,
    hasSyncedLyrics: parsed.isSynced,
    coverBlob,
    coverMimeType,
  };
}

function getAudioDurationFallback(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = "metadata";
    const cleanup = () => URL.revokeObjectURL(url);
    audio.onloadedmetadata = () => {
      const d = Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0;
      cleanup();
      resolve(d);
    };
    audio.onerror = () => {
      cleanup();
      resolve(0);
    };
    audio.src = url;
  });
}
