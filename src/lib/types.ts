export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtist?: string;
  genre?: string;
  year?: number;
  trackNumber?: number;
  duration: number; // seconds
  format: string; // e.g., 'FLAC', 'M4A', 'MP3'
  fileSize: number; // bytes
  sampleRate?: number;
  bitrate?: number;
  lossless?: boolean;
  audioKey: string;
  coverKey?: string;
  folderPath?: string;
  lyrics?: string; // LRC or plain text
  hasSyncedLyrics?: boolean;
  createdAt: string;
}

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: string;
}

export interface DriveFolder {
  id: string;
  name: string;
  path: string;
}

export interface LibraryCatalog {
  tracks: Track[];
  playlists: Playlist[];
  updatedAt: string;
}

export interface ParsedLyricLine {
  time: number; // seconds, -1 for unsynced
  text: string;
}

export interface ParsedLyrics {
  isSynced: boolean;
  lines: ParsedLyricLine[];
}

export type RepeatMode = "off" | "all" | "one";
