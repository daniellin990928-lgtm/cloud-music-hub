import { ParsedLyricLine, ParsedLyrics } from "./types";

const LRC_TIME_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLyrics(raw?: string | null): ParsedLyrics {
  if (!raw || !raw.trim()) {
    return { isSynced: false, lines: [] };
  }

  const rawLines = raw.split(/\r?\n/);
  const syncedLines: ParsedLyricLine[] = [];
  const plainLines: ParsedLyricLine[] = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Skip LRC metadata tags like [ar:Artist], [ti:Title], [al:Album], [by:...]
    if (/^\[(ar|ti|al|by|offset|re|ve):.*\]$/i.test(trimmed)) {
      continue;
    }

    const matches = [...trimmed.matchAll(LRC_TIME_REGEX)];
    const text = trimmed.replace(LRC_TIME_REGEX, "").trim();

    if (matches.length > 0) {
      for (const match of matches) {
        const minutes = parseInt(match[1], 10);
        const seconds = parseInt(match[2], 10);
        const fractionStr = match[3] || "0";
        const divisor = fractionStr.length === 3 ? 1000 : fractionStr.length === 2 ? 100 : 10;
        const fraction = parseInt(fractionStr, 10) / divisor;
        const time = minutes * 60 + seconds + fraction;

        if (text.length > 0) {
          syncedLines.push({ time, text });
        }
      }
    } else {
      plainLines.push({ time: -1, text: trimmed });
    }
  }

  if (syncedLines.length > 0) {
    syncedLines.sort((a, b) => a.time - b.time);
    return { isSynced: true, lines: syncedLines };
  }

  return { isSynced: false, lines: plainLines };
}

export function getActiveLyricIndex(lines: ParsedLyricLine[], currentTime: number): number {
  if (lines.length === 0) return -1;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= currentTime + 0.15) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
