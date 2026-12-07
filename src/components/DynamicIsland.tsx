"use client";

import React, { useMemo, useState } from "react";
import {
  ChevronDown,
  Maximize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Star,
} from "lucide-react";
import { formatDuration, getActiveLyricIndex, parseLyrics } from "@/lib/lyrics";
import { getCoverUrl } from "@/lib/media-urls";
import { Track } from "@/lib/types";
import { useCachedCoverUrl } from "./CoverImage";

interface DynamicIslandProps {
  track: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bufferedPct?: number;
  eqLevels?: [number, number, number, number];
  storageMode: "r2" | "local" | "gdrive";
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onOpenLyrics: () => void;
}

export function DynamicIsland({
  track,
  isPlaying,
  currentTime,
  duration,
  bufferedPct = 0,
  eqLevels,
  storageMode,
  isFavorite = false,
  onToggleFavorite,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onOpenLyrics,
}: DynamicIslandProps) {
  const [expanded, setExpanded] = useState(false);
  const coverSrc = useCachedCoverUrl(track ? getCoverUrl(track) : null);

  const parsedLyrics = useMemo(() => parseLyrics(track?.lyrics), [track?.lyrics]);
  const activeLyricText = useMemo(() => {
    if (parsedLyrics.lines.length === 0) return null;
    if (!parsedLyrics.isSynced) return parsedLyrics.lines[0]?.text || null;
    const idx = getActiveLyricIndex(parsedLyrics.lines, currentTime);
    if (idx >= 0) return parsedLyrics.lines[idx].text;
    return parsedLyrics.lines[0]?.text || null;
  }, [parsedLyrics, currentTime]);

  if (!track) {
    return (
      <div className="island-wrapper">
        <div className="island-pill island-idle">
          <div className="island-idle-row">
            <span className="island-dot" />
            <span className="island-idle-text">Cloud Music Hub</span>
          </div>
          <span className="island-mode-badge">
            {storageMode === "gdrive"
              ? "Google Drive"
              : storageMode === "r2"
              ? "R2 雲端"
              : "本機模式"}
          </span>
        </div>
      </div>
    );
  }

  const effectiveDuration = duration || track.duration || 0;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  return (
    <div className="island-wrapper">
      <div
        className={`island-pill ${expanded ? "island-expanded" : "island-compact"}`}
        role="region"
        aria-label="動態島播放器"
      >
        {!expanded ? (
          <div
            className="island-compact-inner"
            onClick={() => setExpanded(true)}
            title="點擊展開動態島"
          >
            <img
              src={coverSrc}
              alt={track.album}
              className={`island-mini-cover ${isPlaying ? "spinning-slow" : ""}`}
            />
            <div className="island-compact-info">
              <span className="island-compact-title">{track.title}</span>
              <span className="island-compact-sub">
                {activeLyricText ? activeLyricText : track.artist}
              </span>
            </div>
            <div
              className={`eq-bars ${isPlaying && !eqLevels ? "active" : ""}`}
              aria-hidden="true"
            >
              {[0, 1, 2, 3].map((idx) => (
                <span
                  key={idx}
                  style={
                    eqLevels
                      ? {
                          height: `${
                            isPlaying
                              ? Math.max(3, Math.round(eqLevels[idx] * 15))
                              : 3
                          }px`,
                          transition: "height 70ms linear",
                        }
                      : undefined
                  }
                />
              ))}
            </div>
            {onToggleFavorite && (
              <button
                type="button"
                className="island-icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite();
                }}
                aria-label={isFavorite ? "取消我的最愛" : "加入我的最愛"}
                title={isFavorite ? "取消我的最愛" : "加入我的最愛"}
                style={{ color: isFavorite ? "#f59e0b" : undefined }}
              >
                <Star size={14} fill={isFavorite ? "#f59e0b" : "none"} />
              </button>
            )}
            <button
              type="button"
              className="island-icon-btn"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePlay();
              }}
              aria-label={isPlaying ? "暫停" : "播放"}
            >
              {isPlaying ? <Pause size={15} /> : <Play size={15} />}
            </button>
          </div>
        ) : (
          <div className="island-expanded-inner">
            <div className="island-exp-header">
              <div className="island-exp-meta" onClick={onOpenLyrics}>
                <img
                  src={coverSrc}
                  alt={track.album}
                  className="island-exp-cover"
                />
                <div className="island-exp-titles">
                  <div className="island-exp-title">{track.title}</div>
                  <div className="island-exp-artist">
                    {track.artist} · {track.format}
                    {track.lossless ? " Lossless" : ""}
                  </div>
                </div>
              </div>
              <div className="island-exp-actions">
                {onToggleFavorite && (
                  <button
                    type="button"
                    className="island-icon-btn"
                    onClick={onToggleFavorite}
                    title={isFavorite ? "取消我的最愛" : "加入我的最愛"}
                    aria-label={isFavorite ? "取消我的最愛" : "加入我的最愛"}
                    style={{ color: isFavorite ? "#f59e0b" : undefined }}
                  >
                    <Star size={15} fill={isFavorite ? "#f59e0b" : "none"} />
                  </button>
                )}
                <button
                  type="button"
                  className="island-icon-btn"
                  onClick={onOpenLyrics}
                  title="開啟全螢幕歌詞"
                  aria-label="開啟全螢幕歌詞"
                >
                  <Maximize2 size={15} />
                </button>
                <button
                  type="button"
                  className="island-icon-btn"
                  onClick={() => setExpanded(false)}
                  title="收合動態島"
                  aria-label="收合動態島"
                >
                  <ChevronDown size={16} />
                </button>
              </div>
            </div>

            {activeLyricText && (
              <div className="island-live-lyric" onClick={onOpenLyrics}>
                {activeLyricText}
              </div>
            )}

            <div className="island-progress-row">
              <span className="island-time">{formatDuration(currentTime)}</span>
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
                aria-label="播放進度"
              />
              <span className="island-time">{formatDuration(effectiveDuration)}</span>
            </div>

            <div className="island-controls-row">
              <button
                type="button"
                className="island-ctrl-btn"
                onClick={onPrev}
                aria-label="上一首"
              >
                <SkipBack size={18} />
              </button>
              <button
                type="button"
                className="island-play-btn"
                onClick={onTogglePlay}
                aria-label={isPlaying ? "暫停" : "播放"}
              >
                {isPlaying ? <Pause size={20} /> : <Play size={20} />}
              </button>
              <button
                type="button"
                className="island-ctrl-btn"
                onClick={onNext}
                aria-label="下一首"
              >
                <SkipForward size={18} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
