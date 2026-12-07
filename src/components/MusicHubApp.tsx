"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import {
  ChevronRight,
  Disc3,
  Edit3,
  Fingerprint,
  Folder,
  FolderPlus,
  ListMusic,
  LogOut,
  Mic2,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Upload,
  User,
} from "lucide-react";
import { formatDuration } from "@/lib/lyrics";
import { getCoverUrl, getLyricsUrl, getMetaUrl, getStreamUrl } from "@/lib/media-urls";
import { DriveFolder, Playlist, RepeatMode, Track } from "@/lib/types";
import { CoverImage, pauseCoverQueueFor } from "./CoverImage";
import { DynamicIsland } from "./DynamicIsland";
import { LoginScreen } from "./LoginScreen";
import { LyricsModal } from "./LyricsModal";
import { UploadModal } from "./UploadModal";

type ActiveTab = "tracks" | "favorites" | "folders" | "albums" | "artists" | "playlists";

const LIB_CACHE_KEY = "cmh_lib_cache_v3";
const META_CACHE_KEY = "cmh_gd_meta_v1";

function mergeLocalMetaCache(incoming: Track[]): Track[] {
  try {
    const cache: Record<string, Partial<Track>> = JSON.parse(
      localStorage.getItem(META_CACHE_KEY) || "{}"
    );
    return incoming.map((t) => (cache[t.id] ? { ...t, ...cache[t.id] } : t));
  } catch {
    return incoming;
  }
}

export function MusicHubApp() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [storageMode, setStorageMode] = useState<"r2" | "local" | "gdrive">("local");
  const [gdriveCanUpload, setGdriveCanUpload] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [passkeyCount, setPasskeyCount] = useState(0);
  const [passkeyModalOpen, setPasskeyModalOpen] = useState(false);
  const [passkeyList, setPasskeyList] = useState<
    Array<{ id: string; deviceName: string; createdAt: string }>
  >([]);
  const [passkeyDeviceName, setPasskeyDeviceName] = useState("");
  const [passkeyMsg, setPasskeyMsg] = useState<string | null>(null);
  const [adminProtected, setAdminProtected] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authDraft, setAuthDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [libraryError, setLibraryError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("tracks");
  const [currentFolderPath, setCurrentFolderPath] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedFilter, setSelectedFilter] = useState<{
    type: "album" | "artist" | "playlist";
    value: string;
    label: string;
  } | null>(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);

  // Player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [eqLevels, setEqLevels] = useState<[number, number, number, number] | undefined>(undefined);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [spectralCutoffKhz, setSpectralCutoffKhz] = useState<number | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  const startAudioForTrack = useCallback((track: Track) => {
    const audio = audioRef.current;
    if (!audio) return;
    setLibraryError(null);
    setBufferedPct(0);
    pauseCoverQueueFor(2200);

    const streamUrl = getStreamUrl(track);
    if (loadedTrackIdRef.current !== track.id || !audio.src) {
      loadedTrackIdRef.current = track.id;
      audio.src = streamUrl;
      audio.load();
    }

    const p = audio.play();
    if (p && typeof p.catch === "function") {
      p.catch((err) => {
        console.warn("Playback failed:", err);
        setIsPlaying(false);
        if (err?.name === "NotSupportedError") {
          setLibraryError(
            `瀏覽器不支援直接播放此格式 (${track.format})，建議使用 FLAC / MP3 / AAC M4A`
          );
        } else if (err?.name !== "AbortError") {
          setLibraryError("播放失敗，請再點一次播放鍵或檢查網路連線");
        }
      });
    }
  }, []);

  const fetchLibrary = useCallback((forceRefresh = false, silent = false) => {
    const force = forceRefresh === true;
    if (!silent) setLoading(true);
    setLibraryError(null);
    const endpoint = force ? "/api/library?refresh=1" : "/api/library";
    fetch(endpoint)
      .then(async (res) => {
        if (res.status === 401) {
          setAuthenticated(false);
          return null;
        }
        const data = await res.json();
        if (!res.ok) {
          if (data.storageMode) setStorageMode(data.storageMode);
          throw new Error(data.error || `載入失敗 (${res.status})`);
        }
        return data;
      })
      .then((data) => {
        if (!data) return;
        const incoming: Track[] = data.tracks || [];
        const merged = mergeLocalMetaCache(incoming);
        const nextFolders: DriveFolder[] = data.folders || [];
        const nextFavs: string[] = data.favorites || [];
        const nextPlaylists: Playlist[] = data.playlists || [];
        const nextStorageMode: "r2" | "local" | "gdrive" = data.storageMode || "local";
        const nextCanUpload = Boolean(data.gdriveCanUpload);
        const nextAdminProtected = Boolean(data.adminProtected);

        setTracks(merged);
        setFolders(nextFolders);
        setFavoriteIds(nextFavs);
        setPlaylists(nextPlaylists);
        setStorageMode(nextStorageMode);
        setGdriveCanUpload(nextCanUpload);
        setAdminProtected(nextAdminProtected);

        try {
          localStorage.setItem(
            LIB_CACHE_KEY,
            JSON.stringify({
              tracks: merged,
              folders: nextFolders,
              favorites: nextFavs,
              playlists: nextPlaylists,
              storageMode: nextStorageMode,
              gdriveCanUpload: nextCanUpload,
              adminProtected: nextAdminProtected,
              savedAt: Date.now(),
            })
          );
        } catch {
          // ignore storage quota
        }
      })
      .catch((err) => {
        console.error("Failed to load library:", err);
        if (!silent) {
          setLibraryError(err instanceof Error ? err.message : "無法載入音樂庫");
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const startWithStaleCache = useCallback(() => {
    let hasCached = false;
    try {
      const raw = localStorage.getItem(LIB_CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw);
        if (Array.isArray(cached.tracks) && cached.tracks.length > 0) {
          hasCached = true;
          setTracks(mergeLocalMetaCache(cached.tracks));
          if (Array.isArray(cached.folders)) setFolders(cached.folders);
          if (Array.isArray(cached.favorites)) setFavoriteIds(cached.favorites);
          if (Array.isArray(cached.playlists)) setPlaylists(cached.playlists);
          if (cached.storageMode) setStorageMode(cached.storageMode);
          if (typeof cached.gdriveCanUpload === "boolean") {
            setGdriveCanUpload(cached.gdriveCanUpload);
          }
          if (typeof cached.adminProtected === "boolean") {
            setAdminProtected(cached.adminProtected);
          }
          setLoading(false);
        }
      }
    } catch {
      hasCached = false;
    }
    fetchLibrary(false, hasCached);
  }, [fetchLibrary]);

  useEffect(() => {
    const savedPw = sessionStorage.getItem("cmh_admin_pw") || "";
    if (savedPw) setAdminPassword(savedPw);

    fetch("/api/auth/status")
      .then((r) => r.json())
      .then((st) => {
        setAuthEnabled(Boolean(st.authEnabled));
        setAuthenticated(Boolean(st.authenticated));
        setPasskeyCount(st.passkeyCount || 0);
        if (!st.authEnabled || st.authenticated) {
          startWithStaleCache();
        } else {
          setLoading(false);
        }
      })
      .catch(() => {
        startWithStaleCache();
      })
      .finally(() => setAuthChecking(false));
  }, [startWithStaleCache]);

  const playTrackFromList = useCallback(
    (track: Track, list: Track[]) => {
      const idx = list.findIndex((t) => t.id === track.id);
      setQueue(list);
      setCurrentIndex(idx >= 0 ? idx : 0);
      setIsPlaying(true);
      // Synchronously start playback inside the user gesture for iOS Safari / mobile compatibility
      startAudioForTrack(track);
    },
    [startAudioForTrack]
  );

  const handleNext = useCallback(() => {
    if (queue.length === 0) return;
    if (repeatMode === "one" && audioRef.current) {
      audioRef.current.currentTime = 0;
      audioRef.current.play().catch(() => {});
      return;
    }
    if (shuffle && queue.length > 1) {
      let nextIdx = Math.floor(Math.random() * queue.length);
      if (nextIdx === currentIndex) {
        nextIdx = (currentIndex + 1) % queue.length;
      }
      pauseCoverQueueFor(2200);
      setCurrentIndex(nextIdx);
      setIsPlaying(true);
      return;
    }
    if (currentIndex + 1 < queue.length) {
      pauseCoverQueueFor(2200);
      setCurrentIndex(currentIndex + 1);
      setIsPlaying(true);
    } else if (repeatMode === "all") {
      pauseCoverQueueFor(2200);
      setCurrentIndex(0);
      setIsPlaying(true);
    } else {
      setIsPlaying(false);
    }
  }, [queue.length, currentIndex, repeatMode, shuffle]);

  const handlePrev = useCallback(() => {
    if (queue.length === 0) return;
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }
    if (currentIndex > 0) {
      pauseCoverQueueFor(2200);
      setCurrentIndex(currentIndex - 1);
      setIsPlaying(true);
    } else if (repeatMode === "all") {
      pauseCoverQueueFor(2200);
      setCurrentIndex(queue.length - 1);
      setIsPlaying(true);
    }
  }, [queue.length, currentIndex, repeatMode]);

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (audio.paused) {
      if (audio.error || loadedTrackIdRef.current !== currentTrack.id || !audio.src) {
        startAudioForTrack(currentTrack);
      } else {
        setLibraryError(null);
        audio.play().catch((err) => {
          console.warn("Resume failed:", err);
          startAudioForTrack(currentTrack);
        });
      }
    } else {
      audio.pause();
    }
  }, [currentTrack, startAudioForTrack]);

  const handleSeek = useCallback((time: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = time;
    setCurrentTime(time);
  }, []);

  // Load new track source when currentTrack changes via Next/Prev & enrich GDrive/ZIP metadata/lyrics
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (loadedTrackIdRef.current !== currentTrack.id) {
      pauseCoverQueueFor(2200);
      loadedTrackIdRef.current = currentTrack.id;
      audio.src = getStreamUrl(currentTrack);
      audio.load();
      if (isPlaying) {
        audio.play().catch(() => setIsPlaying(false));
      }
    }

    const lyricsUrl = getLyricsUrl(currentTrack);
    if (lyricsUrl) {
      fetch(lyricsUrl)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.lyrics) {
            setTracks((prev) =>
              prev.map((t) =>
                t.id === currentTrack.id
                  ? { ...t, lyrics: d.lyrics, hasSyncedLyrics: d.hasSyncedLyrics }
                  : t
              )
            );
            setQueue((prev) =>
              prev.map((t) =>
                t.id === currentTrack.id
                  ? { ...t, lyrics: d.lyrics, hasSyncedLyrics: d.hasSyncedLyrics }
                  : t
              )
            );
          }
        })
        .catch(() => {});
    }

    const metaUrl = getMetaUrl(currentTrack);
    if (metaUrl) {
      let cache: Record<string, Partial<Track>> = {};
      try {
        cache = JSON.parse(localStorage.getItem(META_CACHE_KEY) || "{}");
      } catch {
        cache = {};
      }
      if (!cache[currentTrack.id]) {
        const timer = setTimeout(() => {
          fetch(metaUrl)
            .then((r) => (r.ok ? r.json() : null))
            .then((meta) => {
              if (!meta) return;
              const patch: Partial<Track> = {};
              if (meta.title) patch.title = meta.title;
              if (meta.artist) patch.artist = meta.artist;
              if (meta.album) patch.album = meta.album;
              if (meta.duration) patch.duration = meta.duration;
              if (meta.sampleRate) patch.sampleRate = meta.sampleRate;
              if (meta.bitrate) patch.bitrate = meta.bitrate;
              if (typeof meta.lossless === "boolean") patch.lossless = meta.lossless;
              if (meta.lyrics && !currentTrack.lyrics) {
                patch.lyrics = meta.lyrics;
                patch.hasSyncedLyrics = meta.hasSyncedLyrics;
              }
              cache[currentTrack.id] = patch;
              try {
                localStorage.setItem(META_CACHE_KEY, JSON.stringify(cache));
              } catch {
                // ignore storage quota
              }
              setTracks((prev) =>
                prev.map((t) => (t.id === currentTrack.id ? { ...t, ...patch } : t))
              );
              setQueue((prev) =>
                prev.map((t) => (t.id === currentTrack.id ? { ...t, ...patch } : t))
              );
            })
            .catch(() => {});
        }, 1800);
        return () => clearTimeout(timer);
      }
    }
  }, [currentTrack?.id]);

  // iOS Dynamic Island & Lock Screen integration via Media Session API
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!currentTrack) return;

    const origin = window.location.origin;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      artwork: [
        {
          src: `${origin}${getCoverUrl(currentTrack)}`,
          sizes: "512x512",
          type: "image/png",
        },
      ],
    });

    navigator.mediaSession.setActionHandler("play", () => {
      audioRef.current?.play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      audioRef.current?.pause();
    });
    navigator.mediaSession.setActionHandler("stop", () => {
      if (audioRef.current) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
    });
    navigator.mediaSession.setActionHandler("previoustrack", handlePrev);
    navigator.mediaSession.setActionHandler("nexttrack", handleNext);
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (typeof details.seekTime === "number") {
        handleSeek(details.seekTime);
      }
    });
    navigator.mediaSession.setActionHandler("seekbackward", (details) => {
      const offset = details.seekOffset || 10;
      if (audioRef.current) {
        handleSeek(Math.max(0, audioRef.current.currentTime - offset));
      }
    });
    navigator.mediaSession.setActionHandler("seekforward", (details) => {
      const offset = details.seekOffset || 10;
      if (audioRef.current) {
        handleSeek(Math.min(duration || 9999, audioRef.current.currentTime + offset));
      }
    });
  }, [currentTrack, handleNext, handlePrev, handleSeek, duration]);

  // Sync MediaSession playbackState & pause cleanly on audio device changes (e.g. mic/headset switch)
  useEffect(() => {
    if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = currentTrack
        ? isPlaying
          ? "playing"
          : "paused"
        : "none";
    }
  }, [isPlaying, currentTrack]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) {
      return;
    }
    const onDeviceChange = () => {
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
    };
  }, []);

  // Real-time audio-reactive EQ bars (skipped on iOS to preserve background lock-screen audio)
  useEffect(() => {
    setSpectralCutoffKhz(null);
  }, [currentTrack?.id]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isPlaying) {
      setEqLevels(undefined);
      return;
    }

    const isIOS =
      typeof navigator !== "undefined" &&
      /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (isIOS) return;

    try {
      if (!audioCtxRef.current) {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;
        const source = ctx.createMediaElementSource(audio);
        source.connect(analyser);
        analyser.connect(ctx.destination);
        audioCtxRef.current = ctx;
        analyserRef.current = analyser;
      }
      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    } catch {
      return;
    }

    const analyser = analyserRef.current;
    if (!analyser) return;
    const bins = new Uint8Array(analyser.frequencyBinCount);

    const timer = setInterval(() => {
      analyser.getByteFrequencyData(bins);
      const band = (start: number, end: number) => {
        let sum = 0;
        for (let i = start; i < end && i < bins.length; i++) sum += bins[i];
        return Math.min(1, sum / Math.max(1, end - start) / 200);
      };
      setEqLevels([band(1, 5), band(5, 16), band(16, 40), band(40, 80)]);
    }, 60);

    return () => clearInterval(timer);
  }, [isPlaying, currentTrack?.id]);

  // Update Media Session position state for Dynamic Island progress bar
  useEffect(() => {
    if (
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator) ||
      !navigator.mediaSession.setPositionState ||
      !currentTrack
    ) {
      return;
    }
    const effectiveDur = duration || currentTrack.duration || 0;
    if (effectiveDur > 0 && currentTime <= effectiveDur) {
      try {
        navigator.mediaSession.setPositionState({
          duration: effectiveDur,
          playbackRate: 1,
          position: currentTime,
        });
      } catch {
        // ignore invalid state during track transitions
      }
    }
  }, [currentTime, duration, currentTrack]);

  // Derived collections (auto-archived by album & artist)
  const albums = useMemo(() => {
    const map = new Map<
      string,
      { name: string; artist: string; coverTrackId: string; tracks: Track[] }
    >();
    for (const t of tracks) {
      const key = `${t.album}__${t.albumArtist || t.artist}`;
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(t);
      } else {
        map.set(key, {
          name: t.album,
          artist: t.albumArtist || t.artist,
          coverTrackId: t.id,
          tracks: [t],
        });
      }
    }
    return Array.from(map.values());
  }, [tracks]);

  const artists = useMemo(() => {
    const map = new Map<
      string,
      { name: string; coverTrackId: string; tracks: Track[] }
    >();
    for (const t of tracks) {
      const existing = map.get(t.artist);
      if (existing) {
        existing.tracks.push(t);
      } else {
        map.set(t.artist, {
          name: t.artist,
          coverTrackId: t.id,
          tracks: [t],
        });
      }
    }
    return Array.from(map.values());
  }, [tracks]);

  const folderView = useMemo(() => {
    const prefix = currentFolderPath ? `${currentFolderPath}/` : "";
    const subfolderMap = new Map<
      string,
      { id?: string; name: string; fullPath: string; count: number; isZip?: boolean }
    >();
    const directTracks: Track[] = [];

    for (const f of folders) {
      const fp = f.path.replace(/^\/+|\/+$/g, "");
      if (fp.startsWith(prefix)) {
        const rest = fp.slice(prefix.length);
        if (rest && !rest.includes("/")) {
          subfolderMap.set(fp, {
            id: f.id,
            name: f.name,
            fullPath: fp,
            count: 0,
            isZip: f.isZip,
          });
        }
      }
    }

    for (const t of tracks) {
      const fp = (t.folderPath || "").replace(/^\/+|\/+$/g, "");
      if (fp === currentFolderPath) {
        directTracks.push(t);
      } else if (fp.startsWith(prefix)) {
        const rest = fp.slice(prefix.length);
        const nextSegment = rest.split("/")[0];
        if (nextSegment) {
          const fullPath = `${prefix}${nextSegment}`;
          const existing = subfolderMap.get(fullPath);
          if (existing) {
            existing.count += 1;
          } else {
            subfolderMap.set(fullPath, { name: nextSegment, fullPath, count: 1 });
          }
        }
      }
    }

    return {
      subfolders: Array.from(subfolderMap.values()).sort((a, b) =>
        a.name.localeCompare(b.name, "zh-Hant")
      ),
      directTracks,
    };
  }, [tracks, folders, currentFolderPath]);

  const filteredTracks = useMemo(() => {
    let base = tracks;
    if (activeTab === "favorites" && !selectedFilter) {
      const favSet = new Set(favoriteIds);
      base = base.filter((t) => favSet.has(t.id));
    }
    if (selectedFilter) {
      if (selectedFilter.type === "album") {
        base = base.filter((t) => t.album === selectedFilter.value);
      } else if (selectedFilter.type === "artist") {
        base = base.filter((t) => t.artist === selectedFilter.value);
      } else if (selectedFilter.type === "playlist") {
        const pl = playlists.find((p) => p.id === selectedFilter.value);
        const idSet = new Set(pl?.trackIds || []);
        base = base.filter((t) => idSet.has(t.id));
      }
    }
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q) ||
        t.format.toLowerCase().includes(q)
    );
  }, [tracks, playlists, selectedFilter, searchQuery]);

  const handleSaveLyrics = async (trackId: string, lyrics: string) => {
    const res = await fetch(`/api/tracks/${trackId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
      },
      body: JSON.stringify({ lyrics }),
    });
    if (res.status === 401) {
      setAuthModalOpen(true);
      return;
    }
    if (res.ok) {
      const data = await res.json();
      setTracks(data.tracks);
      setQueue((prev) =>
        prev.map((t) => (t.id === trackId ? data.track : t))
      );
    }
  };

  const handleDeleteTrack = async (trackId: string) => {
    if (trackId.startsWith("gdz_")) {
      alert("此歌曲位於 ZIP 壓縮包內，請前往「資料夾管理」對該 ZIP 壓縮檔進行重新命名或刪除。");
      return;
    }
    if (!confirm("確定要從雲端移除這首歌嗎？（Google Drive 將移至垃圾桶）")) return;
    const res = await fetch(`/api/tracks/${trackId}`, {
      method: "DELETE",
      headers: adminPassword ? { "x-admin-password": adminPassword } : {},
    });
    if (res.status === 401) {
      setAuthModalOpen(true);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.error || "刪除失敗");
      return;
    }
    try {
      localStorage.removeItem(LIB_CACHE_KEY);
    } catch {
      // ignore storage errors
    }
    if (Array.isArray(data.tracks)) {
      setTracks(data.tracks);
      setPlaylists(data.playlists || []);
    } else {
      setTracks((prev) => prev.filter((t) => t.id !== trackId));
    }
    setQueue((prev) => prev.filter((t) => t.id !== trackId));
  };

  const handleToggleFavorite = async (trackId: string) => {
    const wasFav = favoriteIds.includes(trackId);
    setFavoriteIds((prev) =>
      wasFav ? prev.filter((id) => id !== trackId) : [trackId, ...prev]
    );
    try {
      const res = await fetch("/api/favorites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackId }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.favorites)) {
          setFavoriteIds(data.favorites);
        }
      }
    } catch {
      // revert on error
      setFavoriteIds((prev) =>
        wasFav ? [trackId, ...prev] : prev.filter((id) => id !== trackId)
      );
    }
  };

  const handleRenameFolder = async (
    folderId: string,
    currentName: string,
    isZip?: boolean
  ) => {
    const nextName = prompt(
      isZip ? "輸入新的 ZIP 壓縮檔名稱：" : "輸入新的資料夾名稱：",
      currentName
    );
    const trimmed = nextName?.trim();
    if (!trimmed || trimmed === currentName) return;
    const finalName =
      isZip && !trimmed.toLowerCase().endsWith(".zip")
        ? `${trimmed}.zip`
        : trimmed;
    try {
      const res = await fetch("/api/gdrive/folder", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderId, name: finalName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "重新命名失敗");
        return;
      }
      fetchLibrary(true);
    } catch {
      alert("重新命名失敗");
    }
  };

  const handleDeleteFolder = async (
    folderId: string,
    folderName: string,
    isZip?: boolean
  ) => {
    const msg = isZip
      ? `確定要刪除 ZIP 壓縮檔「${folderName}」及其內部所有歌曲嗎？（將移至 Google Drive 垃圾桶）`
      : `確定要刪除資料夾「${folderName}」及其內部歌曲嗎？（將移至 Google Drive 垃圾桶）`;
    if (!confirm(msg)) {
      return;
    }
    try {
      const res = await fetch("/api/gdrive/folder", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "刪除資料夾失敗");
        return;
      }
      fetchLibrary(true);
    } catch {
      alert("刪除資料夾失敗");
    }
  };

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;
    const res = await fetch("/api/library", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
      },
      body: JSON.stringify({ action: "createPlaylist", name: newPlaylistName }),
    });
    if (res.status === 401) {
      setAuthModalOpen(true);
      return;
    }
    if (res.ok) {
      const data = await res.json();
      setPlaylists(data.playlists);
      setNewPlaylistName("");
    }
  };

  const handleToggleTrackInPlaylist = async (playlistId: string, trackId: string) => {
    const res = await fetch("/api/library", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
      },
      body: JSON.stringify({
        action: "toggleTrackInPlaylist",
        playlistId,
        trackId,
      }),
    });
    if (res.status === 401) {
      setAuthModalOpen(true);
      return;
    }
    if (res.ok) {
      const data = await res.json();
      setPlaylists(data.playlists);
    }
  };

  const totalSizeMB = useMemo(
    () => (tracks.reduce((acc, t) => acc + (t.fileSize || 0), 0) / (1024 * 1024)).toFixed(1),
    [tracks]
  );

  const loadPasskeyList = async () => {
    try {
      const res = await fetch("/api/auth/passkey");
      if (res.ok) {
        const data = await res.json();
        setPasskeyList(data.passkeys || []);
        setPasskeyCount((data.passkeys || []).length);
      }
    } catch {
      // ignore
    }
  };

  const openPasskeyManager = () => {
    setPasskeyMsg(null);
    setPasskeyModalOpen(true);
    loadPasskeyList();
  };

  const handleRegisterPasskey = async () => {
    setPasskeyMsg(null);
    try {
      const optRes = await fetch("/api/auth/passkey/register-options", {
        method: "POST",
      });
      if (!optRes.ok) {
        const err = await optRes.json().catch(() => ({}));
        throw new Error(err.error || "無法產生註冊請求");
      }
      const options = await optRes.json();
      const regResp = await startRegistration({ optionsJSON: options });

      const verifyRes = await fetch("/api/auth/passkey/register-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          response: regResp,
          deviceName: passkeyDeviceName.trim() || "我的裝置",
        }),
      });
      if (!verifyRes.ok) {
        const err = await verifyRes.json().catch(() => ({}));
        throw new Error(err.error || "儲存密碼金鑰失敗");
      }
      const data = await verifyRes.json();
      setPasskeyCount(data.passkeyCount || 1);
      setPasskeyDeviceName("");
      setPasskeyMsg("已成功新增密碼金鑰！");
      await loadPasskeyList();
    } catch (err) {
      setPasskeyMsg(err instanceof Error ? err.message : "設定失敗");
    }
  };

  const handleDeletePasskey = async (id: string) => {
    if (!confirm("確定要移除這組密碼金鑰嗎？")) return;
    setPasskeyMsg(null);
    try {
      const res = await fetch("/api/auth/passkey", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "刪除失敗");
      }
      const data = await res.json();
      setPasskeyList(data.passkeys || []);
      setPasskeyCount((data.passkeys || []).length);
      setPasskeyMsg("已刪除密碼金鑰");
    } catch (err) {
      setPasskeyMsg(err instanceof Error ? err.message : "刪除失敗");
    }
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    try {
      localStorage.removeItem(LIB_CACHE_KEY);
    } catch {
      // ignore storage errors
    }
    setAuthenticated(false);
    setTracks([]);
    setQueue([]);
    setCurrentIndex(-1);
  };

  if (authChecking) {
    return (
      <div className="login-page">
        <Disc3 size={34} className="spin" />
      </div>
    );
  }

  if (authEnabled && !authenticated) {
    return (
      <LoginScreen
        passkeyCount={passkeyCount}
        onSuccess={() => {
          setAuthenticated(true);
          startWithStaleCache();
        }}
      />
    );
  }

  return (
    <div className="hub-shell">
      <audio
        ref={audioRef}
        preload="auto"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onProgress={(e) => {
          const el = e.currentTarget;
          if (el.duration > 0 && el.buffered.length > 0) {
            const end = el.buffered.end(el.buffered.length - 1);
            setBufferedPct(Math.min(100, Math.round((end / el.duration) * 100)));
          }
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          setCurrentTime(el.currentTime);
          if (el.duration > 0 && el.buffered.length > 0) {
            const end = el.buffered.end(el.buffered.length - 1);
            setBufferedPct(Math.min(100, Math.round((end / el.duration) * 100)));
          }
        }}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onEnded={handleNext}
        onError={() => {
          setIsPlaying(false);
          if (currentTrack) {
            setLibraryError(`無法載入或播放「${currentTrack.title}」，請確認格式或網路連線`);
          }
        }}
      />

      {/* Top Dynamic Island */}
      <DynamicIsland
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        bufferedPct={bufferedPct}
        eqLevels={eqLevels}
        storageMode={storageMode}
        isFavorite={currentTrack ? favoriteIds.includes(currentTrack.id) : false}
        onToggleFavorite={
          currentTrack ? () => handleToggleFavorite(currentTrack.id) : undefined
        }
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onOpenLyrics={() => setLyricsOpen(true)}
      />

      {/* Sidebar */}
      <aside className="hub-sidebar">
        <div className="brand-block">
          <div className="brand-icon">
            <Music2 size={20} />
          </div>
          <div>
            <h1>Music Hub</h1>
            <span className="brand-sub">
              {tracks.length} 首 · {totalSizeMB} MB
            </span>
          </div>
        </div>

        <nav className="nav-list" aria-label="音樂庫導覽">
          <button
            type="button"
            className={`nav-item ${activeTab === "tracks" && !selectedFilter ? "active" : ""}`}
            onClick={() => {
              setActiveTab("tracks");
              setSelectedFilter(null);
            }}
          >
            <Music2 size={18} />
            <span>所有歌曲</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeTab === "favorites" && !selectedFilter ? "active" : ""}`}
            onClick={() => {
              setActiveTab("favorites");
              setSelectedFilter(null);
            }}
          >
            <Star size={18} />
            <span>我的最愛 ({favoriteIds.length})</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeTab === "folders" ? "active" : ""}`}
            onClick={() => {
              setActiveTab("folders");
              setSelectedFilter(null);
            }}
          >
            <Folder size={18} />
            <span>資料夾管理</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeTab === "albums" ? "active" : ""}`}
            onClick={() => {
              setActiveTab("albums");
              setSelectedFilter(null);
            }}
          >
            <Disc3 size={18} />
            <span>專輯歸檔</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeTab === "artists" ? "active" : ""}`}
            onClick={() => {
              setActiveTab("artists");
              setSelectedFilter(null);
            }}
          >
            <User size={18} />
            <span>歌手分類</span>
          </button>
          <button
            type="button"
            className={`nav-item ${activeTab === "playlists" ? "active" : ""}`}
            onClick={() => {
              setActiveTab("playlists");
              setSelectedFilter(null);
            }}
          >
            <ListMusic size={18} />
            <span>播放清單</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="primary-btn full-width"
            onClick={() => setUploadOpen(true)}
          >
            <Upload size={16} />
            <span>上傳音樂</span>
          </button>
          {storageMode === "gdrive" && (
            <button
              type="button"
              className="secondary-btn full-width"
              onClick={() => fetchLibrary(true)}
            >
              <RefreshCw size={15} />
              <span>重新掃描雲端硬碟</span>
            </button>
          )}
          <button
            type="button"
            className="ghost-btn full-width"
            onClick={openPasskeyManager}
          >
            <Fingerprint size={15} />
            <span>管理密碼金鑰 ({passkeyCount})</span>
          </button>
          {authEnabled && (
            <button
              type="button"
              className="ghost-btn full-width"
              onClick={handleLogout}
            >
              <LogOut size={15} />
              <span>登出網站</span>
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="hub-main">
        <header className="main-header">
          <div className="search-box">
            <Search size={17} />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜尋歌名、歌手、專輯或 FLAC / M4A / MP3..."
            />
          </div>

          <div className="mobile-actions" style={{ gap: 8 }}>
            {storageMode === "gdrive" && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => fetchLibrary(true)}
                aria-label="重新掃描"
              >
                <RefreshCw size={16} />
              </button>
            )}
            <button
              type="button"
              className="secondary-btn"
              onClick={openPasskeyManager}
              aria-label="管理密碼金鑰"
              title="管理密碼金鑰"
            >
              <Fingerprint size={16} />
            </button>
            <button
              type="button"
              className="primary-btn"
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={16} />
              <span>上傳</span>
            </button>
            {authEnabled && (
              <button
                type="button"
                className="secondary-btn"
                onClick={handleLogout}
                aria-label="登出"
                title="登出"
              >
                <LogOut size={16} />
              </button>
            )}
          </div>
        </header>

        {/* Mobile Tab Pills */}
        <div className="mobile-tabs">
          {(
            [
              ["tracks", "歌曲"],
              ["favorites", "最愛"],
              ["folders", "資料夾"],
              ["albums", "專輯"],
              ["artists", "歌手"],
              ["playlists", "清單"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`mobile-tab ${activeTab === key ? "active" : ""}`}
              onClick={() => {
                setActiveTab(key);
                setSelectedFilter(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {selectedFilter && (
          <div className="filter-banner">
            <div>
              <span className="filter-label">目前檢視</span>
              <strong>{selectedFilter.label}</strong>
            </div>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setSelectedFilter(null)}
            >
              顯示全部
            </button>
          </div>
        )}

        {libraryError && (
          <div className="error-banner" style={{ marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <span>連線錯誤：{libraryError}</span>
            <button type="button" className="secondary-btn" onClick={() => fetchLibrary(true)}>
              重試
            </button>
          </div>
        )}

        {loading ? (
          <div className="empty-state">
            <Disc3 size={36} className="spin" />
            <p>正在載入雲端音樂庫...</p>
          </div>
        ) : activeTab === "folders" && !selectedFilter ? (
          <div className="folders-section" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div className="filter-banner" style={{ marginBottom: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: "0.88rem" }}>
                <button
                  type="button"
                  className="ghost-btn"
                  style={{ padding: "4px 8px" }}
                  onClick={() => setCurrentFolderPath("")}
                >
                  <Folder size={15} />
                  <span>根目錄</span>
                </button>
                {currentFolderPath
                  .split("/")
                  .filter(Boolean)
                  .map((seg, i, arr) => {
                    const target = arr.slice(0, i + 1).join("/");
                    return (
                      <React.Fragment key={target}>
                        <ChevronRight size={14} style={{ opacity: 0.5 }} />
                        <button
                          type="button"
                          className="ghost-btn"
                          style={{ padding: "4px 8px" }}
                          onClick={() => setCurrentFolderPath(target)}
                        >
                          {seg}
                        </button>
                      </React.Fragment>
                    );
                  })}
              </div>
              {currentFolderPath && (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => {
                    const parts = currentFolderPath.split("/").filter(Boolean);
                    parts.pop();
                    setCurrentFolderPath(parts.join("/"));
                  }}
                >
                  回上一層
                </button>
              )}
            </div>

            {folderView.subfolders.length > 0 && (
              <div className="card-grid">
                {folderView.subfolders.map((sf) => (
                  <div
                    key={sf.fullPath}
                    className="archive-card"
                    style={{ position: "relative" }}
                  >
                    <button
                      type="button"
                      style={{ textAlign: "left", width: "100%" }}
                      onClick={() => setCurrentFolderPath(sf.fullPath)}
                    >
                      <div className="archive-cover placeholder" style={{ color: "var(--accent)", position: "relative" }}>
                        <Folder size={42} />
                        {sf.isZip && (
                          <span
                            className="tech-badge"
                            style={{
                              position: "absolute",
                              top: 8,
                              right: 8,
                              fontSize: "0.68rem",
                              padding: "2px 6px",
                            }}
                          >
                            ZIP
                          </span>
                        )}
                      </div>
                      <div className="archive-title">{sf.name}</div>
                      <div className="archive-sub">{sf.count} 首歌曲</div>
                    </button>
                    {sf.id && (
                      <div style={{ display: "flex", gap: 4, marginTop: 8, justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="row-icon-btn"
                          onClick={() => handleRenameFolder(sf.id!, sf.name, sf.isZip)}
                          title={sf.isZip ? "重新命名 ZIP 壓縮檔" : "重新命名資料夾"}
                          aria-label={sf.isZip ? "重新命名 ZIP 壓縮檔" : "重新命名資料夾"}
                        >
                          <Edit3 size={14} />
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn danger"
                          onClick={() => handleDeleteFolder(sf.id!, sf.name, sf.isZip)}
                          title={sf.isZip ? "刪除 ZIP 壓縮檔" : "刪除資料夾"}
                          aria-label={sf.isZip ? "刪除 ZIP 壓縮檔" : "刪除資料夾"}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {folderView.directTracks.length > 0 ? (
              <div className="track-list">
                {folderView.directTracks.map((track, idx) => {
                  const isCurrent = currentTrack?.id === track.id;
                  return (
                    <div
                      key={track.id}
                      className={`track-row ${isCurrent ? "playing" : ""}`}
                    >
                      <button
                        type="button"
                        className="track-play-area"
                        onClick={() => {
                          if (isCurrent) {
                            handleTogglePlay();
                          } else {
                            playTrackFromList(track, folderView.directTracks);
                          }
                        }}
                      >
                        <span className="track-index">
                          {isCurrent && isPlaying ? (
                            <Pause size={15} />
                          ) : isCurrent ? (
                            <Play size={15} />
                          ) : (
                            idx + 1
                          )}
                        </span>
                        <CoverImage
                          src={getCoverUrl(track)}
                          alt={track.album}
                          className="track-cover"
                        />
                        <div className="track-titles">
                          <div className="track-name">{track.title}</div>
                          <div className="track-sub">
                            {track.artist} · {track.album}
                          </div>
                        </div>
                      </button>
                      <div className="track-badges">
                        <span className="tech-badge">{track.format}</span>
                      </div>
                      <div className="track-duration">
                        {formatDuration(track.duration)}
                      </div>
                      <div className="track-actions" />
                    </div>
                  );
                })}
              </div>
            ) : folderView.subfolders.length === 0 ? (
              <div className="empty-state">
                <Folder size={40} strokeWidth={1.5} />
                <p>此資料夾目前沒有歌曲</p>
              </div>
            ) : null}
          </div>
        ) : activeTab === "albums" && !selectedFilter ? (
          albums.length === 0 ? (
            <div className="empty-state">
              <Disc3 size={40} strokeWidth={1.5} />
              <p>還沒有專輯，上傳音樂後會自動依標籤歸檔！</p>
            </div>
          ) : (
            <div className="card-grid">
              {albums.map((alb) => (
                <button
                  key={`${alb.name}-${alb.artist}`}
                  type="button"
                  className="archive-card"
                  onClick={() => {
                    setSelectedFilter({
                      type: "album",
                      value: alb.name,
                      label: `專輯：${alb.name}`,
                    });
                    setActiveTab("tracks");
                  }}
                >
                  <CoverImage
                    src={getCoverUrl(alb.tracks[0])}
                    alt={alb.name}
                    className="archive-cover"
                  />
                  <div className="archive-title">{alb.name}</div>
                  <div className="archive-sub">
                    {alb.artist} · {alb.tracks.length} 首
                  </div>
                </button>
              ))}
            </div>
          )
        ) : activeTab === "artists" && !selectedFilter ? (
          artists.length === 0 ? (
            <div className="empty-state">
              <User size={40} strokeWidth={1.5} />
              <p>還沒有歌手資料，上傳音樂後會自動分類！</p>
            </div>
          ) : (
            <div className="card-grid">
              {artists.map((art) => (
                <button
                  key={art.name}
                  type="button"
                  className="archive-card"
                  onClick={() => {
                    setSelectedFilter({
                      type: "artist",
                      value: art.name,
                      label: `歌手：${art.name}`,
                    });
                    setActiveTab("tracks");
                  }}
                >
                  <CoverImage
                    src={getCoverUrl(art.tracks[0])}
                    alt={art.name}
                    className="archive-cover round"
                  />
                  <div className="archive-title">{art.name}</div>
                  <div className="archive-sub">{art.tracks.length} 首歌曲</div>
                </button>
              ))}
            </div>
          )
        ) : activeTab === "playlists" && !selectedFilter ? (
          <div className="playlists-section">
            <form className="playlist-form" onSubmit={handleCreatePlaylist}>
              <input
                type="text"
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder="輸入新播放清單名稱（例如：通勤無損精選）"
              />
              <button type="submit" className="primary-btn">
                <FolderPlus size={16} />
                <span>建立清單</span>
              </button>
            </form>

            {playlists.length === 0 ? (
              <div className="empty-state">
                <ListMusic size={40} strokeWidth={1.5} />
                <p>尚未建立任何播放清單</p>
              </div>
            ) : (
              <div className="card-grid">
                {playlists.map((pl) => {
                  const firstId = pl.trackIds[0];
                  const firstTrack = firstId
                    ? tracks.find((t) => t.id === firstId)
                    : undefined;
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      className="archive-card"
                      onClick={() => {
                        setSelectedFilter({
                          type: "playlist",
                          value: pl.id,
                          label: `播放清單：${pl.name}`,
                        });
                        setActiveTab("tracks");
                      }}
                    >
                      {firstId ? (
                        <CoverImage
                          src={firstTrack ? getCoverUrl(firstTrack) : `/api/cover/${firstId}`}
                          alt={pl.name}
                          className="archive-cover"
                        />
                      ) : (
                        <div className="archive-cover placeholder">
                          <ListMusic size={32} />
                        </div>
                      )}
                      <div className="archive-title">{pl.name}</div>
                      <div className="archive-sub">{pl.trackIds.length} 首歌曲</div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : filteredTracks.length === 0 ? (
          <div className="empty-state">
            <Sparkles size={40} strokeWidth={1.5} />
            <h3>你的私人雲端音樂庫準備好了</h3>
            <p>點擊右上角「上傳音樂」，把 FLAC、M4A、MP3 或 .lrc 歌詞拖進去即可自動歸檔</p>
            <button
              type="button"
              className="primary-btn"
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={16} />
              <span>立即上傳第一首歌</span>
            </button>
          </div>
        ) : (
          <div className="track-list">
            {filteredTracks.map((track, idx) => {
              const isCurrent = currentTrack?.id === track.id;
              return (
                <div
                  key={track.id}
                  className={`track-row ${isCurrent ? "playing" : ""}`}
                >
                  <button
                    type="button"
                    className="track-play-area"
                    onClick={() => {
                      if (isCurrent) {
                        handleTogglePlay();
                      } else {
                        playTrackFromList(track, filteredTracks);
                      }
                    }}
                  >
                    <span className="track-index">
                      {isCurrent && isPlaying ? (
                        <Pause size={15} />
                      ) : isCurrent ? (
                        <Play size={15} />
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <CoverImage
                      src={getCoverUrl(track)}
                      alt={track.album}
                      className="track-cover"
                    />
                    <div className="track-titles">
                      <div className="track-name">{track.title}</div>
                      <div className="track-sub">
                        {track.artist} · {track.album}
                      </div>
                    </div>
                  </button>

                  <div className="track-badges">
                    <span className="tech-badge">{track.format}</span>
                    {track.lyrics && (
                      <button
                        type="button"
                        className="lyric-tag clickable"
                        onClick={() => {
                          if (!isCurrent) {
                            playTrackFromList(track, filteredTracks);
                          }
                          setLyricsOpen(true);
                        }}
                        title="查看歌詞"
                      >
                        <Mic2 size={11} />
                        <span>{track.hasSyncedLyrics ? "LRC" : "詞"}</span>
                      </button>
                    )}
                  </div>

                  <div className="track-duration">
                    {formatDuration(track.duration)}
                  </div>

                  <div className="track-actions">
                    <button
                      type="button"
                      className="row-icon-btn"
                      onClick={() => handleToggleFavorite(track.id)}
                      title={favoriteIds.includes(track.id) ? "取消我的最愛" : "加入我的最愛"}
                      aria-label={favoriteIds.includes(track.id) ? "取消我的最愛" : "加入我的最愛"}
                      style={{
                        color: favoriteIds.includes(track.id) ? "#f59e0b" : undefined,
                      }}
                    >
                      <Star
                        size={15}
                        fill={favoriteIds.includes(track.id) ? "#f59e0b" : "none"}
                      />
                    </button>
                    <div className="playlist-dropdown-wrap">
                      <button
                        type="button"
                        className="row-icon-btn"
                        onClick={() =>
                          setPlaylistMenuTrackId(
                            playlistMenuTrackId === track.id ? null : track.id
                          )
                        }
                        title="加入播放清單"
                        aria-label="加入播放清單"
                      >
                        <Plus size={16} />
                      </button>
                      {playlistMenuTrackId === track.id && (
                        <div className="playlist-popover">
                          <div className="popover-title">加入播放清單</div>
                          {playlists.length === 0 ? (
                            <div className="popover-empty">請先在「播放清單」分頁建立清單</div>
                          ) : (
                            playlists.map((pl) => {
                              const included = pl.trackIds.includes(track.id);
                              return (
                                <button
                                  key={pl.id}
                                  type="button"
                                  className={`popover-item ${included ? "included" : ""}`}
                                  onClick={() => {
                                    handleToggleTrackInPlaylist(pl.id, track.id);
                                    setPlaylistMenuTrackId(null);
                                  }}
                                >
                                  <span>{pl.name}</span>
                                  <span>{included ? "✓" : "+"}</span>
                                </button>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="row-icon-btn danger"
                      onClick={() => handleDeleteTrack(track.id)}
                      title="刪除歌曲"
                      aria-label="刪除歌曲"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Modals */}
      <UploadModal
        open={uploadOpen}
        storageMode={storageMode}
        gdriveCanUpload={gdriveCanUpload}
        adminPassword={adminPassword}
        onClose={() => setUploadOpen(false)}
        onUploaded={(nextTracks) => setTracks(nextTracks)}
        onGDriveRefresh={() => fetchLibrary(true)}
        onNeedAuth={() => setAuthModalOpen(true)}
      />

      <LyricsModal
        open={lyricsOpen}
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        bufferedPct={bufferedPct}
        shuffle={shuffle}
        repeatMode={repeatMode}
        spectralCutoffKhz={spectralCutoffKhz}
        isFavorite={currentTrack ? favoriteIds.includes(currentTrack.id) : false}
        onToggleFavorite={
          currentTrack ? () => handleToggleFavorite(currentTrack.id) : undefined
        }
        onClose={() => setLyricsOpen(false)}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onCycleRepeat={() =>
          setRepeatMode((m) => (m === "off" ? "all" : m === "all" ? "one" : "off"))
        }
        onSaveLyrics={handleSaveLyrics}
      />

      {authModalOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-card auth-modal">
            <div className="modal-header">
              <h2>管理員密碼驗證</h2>
            </div>
            <p className="modal-subtitle">
              此音樂庫已啟用寫入保護，請輸入環境變數 <code>ADMIN_PASSWORD</code> 設定的密碼以進行上傳或修改。
            </p>
            <input
              type="password"
              value={authDraft}
              onChange={(e) => setAuthDraft(e.target.value)}
              placeholder="輸入管理密碼"
              className="auth-input"
            />
            <div className="modal-footer-btns" style={{ marginTop: 16, justifyContent: "flex-end" }}>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setAuthModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  setAdminPassword(authDraft);
                  sessionStorage.setItem("cmh_admin_pw", authDraft);
                  setAuthModalOpen(false);
                }}
              >
                確認
              </button>
            </div>
          </div>
        </div>
      )}
      {passkeyModalOpen && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="密碼金鑰管理">
          <div className="modal-card auth-modal" style={{ maxWidth: 480 }}>
            <div className="modal-header">
              <div>
                <h2>密碼金鑰（Passkey）管理</h2>
                <p className="modal-subtitle">
                  僅儲存公鑰憑證於雲端；私鑰永遠保留在你的裝置安全晶片內。
                </p>
              </div>
              <button
                type="button"
                className="icon-close-btn"
                onClick={() => setPasskeyModalOpen(false)}
                aria-label="關閉"
              >
                ✕
              </button>
            </div>

            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="text"
                value={passkeyDeviceName}
                onChange={(e) => setPasskeyDeviceName(e.target.value)}
                placeholder="裝置名稱（例如：iPhone 16 / MacBook）"
                className="auth-input"
              />
              <button
                type="button"
                className="primary-btn"
                style={{ whiteSpace: "nowrap" }}
                onClick={handleRegisterPasskey}
              >
                <Fingerprint size={16} />
                <span>新增金鑰</span>
              </button>
            </div>

            {passkeyMsg && (
              <div style={{ fontSize: "0.84rem", color: "#f59e0b" }}>{passkeyMsg}</div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 240, overflowY: "auto" }}>
              {passkeyList.length === 0 ? (
                <div style={{ fontSize: "0.84rem", color: "var(--text-muted)", padding: "12px 0", textAlign: "center" }}>
                  尚未綁定任何密碼金鑰
                </div>
              ) : (
                passkeyList.map((pk) => (
                  <div
                    key={pk.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "10px 12px",
                      borderRadius: 10,
                      background: "var(--surface-elevated)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div>
                      <div style={{ fontSize: "0.88rem", fontWeight: 600 }}>
                        {pk.deviceName || "我的裝置"}
                      </div>
                      <div style={{ fontSize: "0.74rem", color: "var(--text-muted)" }}>
                        建立於 {new Date(pk.createdAt).toLocaleString("zh-TW")}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="row-icon-btn danger"
                      onClick={() => handleDeletePasskey(pk.id)}
                      title="刪除此密碼金鑰"
                      aria-label="刪除此密碼金鑰"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
