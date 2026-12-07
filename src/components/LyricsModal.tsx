"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Edit3,
  FileText,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Star,
  Upload,
} from "lucide-react";
import { formatDuration, getActiveLyricIndex, parseLyrics } from "@/lib/lyrics";
import { getCoverUrl } from "@/lib/media-urls";
import { RepeatMode, Track } from "@/lib/types";
import { useCachedCoverUrl } from "./CoverImage";

interface LyricsModalProps {
  open: boolean;
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bufferedPct?: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  spectralCutoffKhz?: number | null;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onSaveLyrics: (trackId: string, lyrics: string) => Promise<void>;
}

export function LyricsModal({
  open,
  track,
  isPlaying,
  currentTime,
  duration,
  bufferedPct = 0,
  shuffle,
  repeatMode,
  spectralCutoffKhz,
  isFavorite = false,
  onToggleFavorite,
  onClose,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onSaveLyrics,
}: LyricsModalProps) {
  const [editing, setEditing] = useState(false);
  const [draftLyrics, setDraftLyrics] = useState("");
  const [saving, setSaving] = useState(false);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const coverSrc = useCachedCoverUrl(track ? getCoverUrl(track) : null);

  useEffect(() => {
    if (track) {
      setDraftLyrics(track.lyrics || "");
      setEditing(false);
    }
  }, [track?.id]);

  // Allow Escape key to close the fullscreen player
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const parsed = useMemo(() => parseLyrics(track?.lyrics), [track?.lyrics]);
  const activeIndex = useMemo(() => {
    if (!parsed.isSynced) return -1;
    return getActiveLyricIndex(parsed.lines, currentTime);
  }, [parsed, currentTime]);

  useEffect(() => {
    if (open && !editing && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [activeIndex, open, editing]);

  if (!open || !track) return null;

  const effectiveDuration = duration || track.duration || 0;
  const realBitrateKbps =
    track.fileSize > 0 && effectiveDuration > 0
      ? Math.round((track.fileSize * 8) / effectiveDuration / 1000)
      : track.bitrate;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  const handleLrcFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setDraftLyrics(text);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveLyrics(track.id, draftLyrics);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="lyrics-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="歌詞與播放器"
      onTouchStart={(e) => {
        touchStartYRef.current = e.touches[0]?.clientY ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartYRef.current === null) return;
        const endY = e.changedTouches[0]?.clientY ?? touchStartYRef.current;
        if (endY - touchStartYRef.current > 110) {
          onClose();
        }
        touchStartYRef.current = null;
      }}
    >
      <div
        className="lyrics-backdrop"
        style={{ backgroundImage: `url("${coverSrc}")` }}
      />
      <div className="lyrics-scrim" />

      <div className="lyrics-container">
        <header className="lyrics-topbar">
          <button
            type="button"
            className="ghost-btn"
            onClick={onClose}
            aria-label="關閉全螢幕播放器"
          >
            <ChevronDown size={20} />
            <span>返回音樂庫</span>
          </button>

          <div className="lyrics-topbar-actions" style={{ display: "flex", gap: 8 }}>
            {onToggleFavorite && (
              <button
                type="button"
                className="ghost-btn"
                onClick={onToggleFavorite}
                style={{ color: isFavorite ? "#f59e0b" : undefined }}
              >
                <Star size={16} fill={isFavorite ? "#f59e0b" : "none"} />
                <span>{isFavorite ? "已加最愛" : "加入最愛"}</span>
              </button>
            )}
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                setDraftLyrics(track.lyrics || "");
                setEditing((v) => !v);
              }}
            >
              <Edit3 size={16} />
              <span>{editing ? "取消編輯" : "編輯 / 匯入歌詞"}</span>
            </button>
          </div>
        </header>

        <div className="lyrics-main-grid">
          {/* Left column: Cover & Controls */}
          <div className="lyrics-player-col">
            <div className="lyrics-cover-wrap">
              <img
                src={coverSrc}
                alt={track.album}
                className="lyrics-cover-img"
              />
            </div>

            <div className="lyrics-track-info">
              <h2>{track.title}</h2>
              <p>
                {track.artist} — {track.album}
              </p>
              <div className="lyrics-badges" style={{ flexWrap: "wrap" }}>
                <span className="tech-badge">{track.format}</span>
                {track.sampleRate && (
                  <span className="tech-badge">
                    {(track.sampleRate / 1000).toFixed(1)} kHz
                  </span>
                )}
                {realBitrateKbps && (
                  <span className="tech-badge">實測 {realBitrateKbps} kbps</span>
                )}
                {typeof spectralCutoffKhz === "number" && spectralCutoffKhz > 0 && (
                  <span
                    className="tech-badge"
                    style={{
                      color: spectralCutoffKhz >= 19 ? "#34d399" : "#f59e0b",
                    }}
                    title="透過即時 FFT 頻譜分析偵測真實最高有效頻率"
                  >
                    頻寬 {spectralCutoffKhz.toFixed(1)} kHz
                    {track.lossless && spectralCutoffKhz < 17 ? " (疑似轉檔)" : ""}
                  </span>
                )}
              </div>
            </div>

            <div className="lyrics-progress-box">
              <input
                type="range"
                min={0}
                max={effectiveDuration || 100}
                step={0.1}
                value={Math.min(currentTime, effectiveDuration || 100)}
                onChange={(e) => onSeek(Number(e.target.value))}
                className="island-scrubber"
                style={{
                  background: `linear-gradient(to right, #f59e0b ${progressPct}%, rgba(255,255,255,0.34) ${progressPct}%, rgba(255,255,255,0.34) ${Math.max(progressPct, bufferedPct)}%, rgba(255,255,255,0.14) ${Math.max(progressPct, bufferedPct)}%)`,
                }}
              />
              <div className="lyrics-time-row">
                <span>{formatDuration(currentTime)}</span>
                <span>{formatDuration(effectiveDuration)}</span>
              </div>
            </div>

            <div className="lyrics-controls">
              <button
                type="button"
                className={`ctrl-btn ${shuffle ? "active" : ""}`}
                onClick={onToggleShuffle}
                aria-label="隨機播放"
              >
                <Shuffle size={18} />
              </button>
              <button
                type="button"
                className="ctrl-btn"
                onClick={onPrev}
                aria-label="上一首"
              >
                <SkipBack size={24} />
              </button>
              <button
                type="button"
                className="play-btn-lg"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "暫停" : "播放"}
              >
                {isPlaying ? <Pause size={26} /> : <Play size={26} />}
              </button>
              <button
                type="button"
                className="ctrl-btn"
                onClick={onNext}
                aria-label="下一首"
              >
                <SkipForward size={24} />
              </button>
              <button
                type="button"
                className={`ctrl-btn ${repeatMode !== "off" ? "active" : ""}`}
                onClick={onCycleRepeat}
                aria-label="循環模式"
              >
                {repeatMode === "one" ? <Repeat1 size={18} /> : <Repeat size={18} />}
              </button>
            </div>
          </div>

          {/* Right column: Synced Lyrics or Editor */}
          <div className="lyrics-scroll-col">
            {editing ? (
              <div className="lyrics-editor-box">
                <div className="lyrics-editor-header">
                  <h3>編輯或貼上 LRC 動態歌詞</h3>
                  <label className="upload-lrc-btn">
                    <Upload size={14} />
                    <span>選擇 .lrc 檔</span>
                    <input
                      type="file"
                      accept=".lrc,.txt"
                      onChange={handleLrcFileUpload}
                      hidden
                    />
                  </label>
                </div>
                <textarea
                  value={draftLyrics}
                  onChange={(e) => setDraftLyrics(e.target.value)}
                  placeholder={`支援標準 LRC 時間軸格式，例如：\n[00:12.50]第一句歌詞\n[00:18.20]第二句歌詞\n\n或直接貼上純文字歌詞`}
                  className="lyrics-textarea"
                />
                <div className="lyrics-editor-footer">
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleSave}
                    disabled={saving}
                  >
                    <Check size={16} />
                    <span>{saving ? "儲存中..." : "儲存歌詞"}</span>
                  </button>
                </div>
              </div>
            ) : parsed.lines.length === 0 ? (
              <div className="lyrics-empty">
                <FileText size={40} strokeWidth={1.5} />
                <p>這首歌曲尚未包含歌詞</p>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => setEditing(true)}
                >
                  貼上歌詞或匯入 .lrc
                </button>
              </div>
            ) : (
              <div className="lyrics-lines-list">
                {parsed.lines.map((line, i) => {
                  const isActive = parsed.isSynced && i === activeIndex;
                  const isPast = parsed.isSynced && activeIndex > i;
                  return (
                    <button
                      key={`${i}-${line.time}`}
                      ref={isActive ? activeLineRef : null}
                      type="button"
                      className={`lyric-line ${isActive ? "active" : ""} ${
                        isPast ? "past" : ""
                      } ${parsed.isSynced ? "clickable" : ""}`}
                      onClick={() => {
                        if (parsed.isSynced && line.time >= 0) {
                          onSeek(line.time);
                        }
                      }}
                    >
                      {line.text}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
