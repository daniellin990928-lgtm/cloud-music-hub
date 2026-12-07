"use client";

import React, { useState } from "react";
import JSZip from "jszip";
import {
  CheckCircle2,
  Disc3,
  FileAudio,
  Folder,
  FolderUp,
  Loader2,
  Music,
  UploadCloud,
  X,
} from "lucide-react";
import { formatDuration } from "@/lib/lyrics";
import { ExtractedAudioMetadata, extractAudioMetadata } from "@/lib/metadata";
import { Track } from "@/lib/types";

const AUDIO_EXT_RE = /\.(flac|m4a|mp3|wav|ogg|opus|aac|alac|aiff)$/i;

interface StagedItem {
  localId: string;
  file: File;
  folderPath: string;
  pairedLrcText?: string;
  meta: ExtractedAudioMetadata;
  coverPreviewUrl?: string;
  progress: number;
  status: "ready" | "uploading" | "done" | "error";
  error?: string;
}

interface UploadModalProps {
  open: boolean;
  storageMode: "r2" | "local" | "gdrive";
  gdriveCanUpload?: boolean;
  adminPassword: string;
  onClose: () => void;
  onUploaded: (tracks: Track[]) => void;
  onGDriveRefresh?: () => void;
  onNeedAuth: () => void;
}

function getBaseKey(folderPath: string, filename: string): string {
  const base = filename.replace(/\.[^/.]+$/, "").toLowerCase().trim();
  return `${folderPath.toLowerCase()}::${base}`;
}

function splitRelativePath(relPath: string): { folderPath: string; filename: string } {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 1) {
    return { folderPath: "", filename: parts[0] || relPath };
  }
  const filename = parts.pop()!;
  return { folderPath: parts.join("/"), filename };
}

function uploadWithProgress(
  url: string,
  body: Blob | File,
  contentType: string,
  adminPassword: string,
  isLocal: boolean,
  onProgress: (pct: number) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", contentType);
    if (isLocal && adminPassword) {
      xhr.setRequestHeader("x-admin-password", adminPassword);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve(xhr.responseText || "");
      } else {
        reject(new Error(`上傳失敗 (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("網路連線錯誤，請確認目標儲存設定"));
    xhr.send(body);
  });
}

export function UploadModal({
  open,
  storageMode,
  gdriveCanUpload = false,
  adminPassword,
  onClose,
  onUploaded,
  onGDriveRefresh,
  onNeedAuth,
}: UploadModalProps) {
  const [items, setItems] = useState<StagedItem[]>([]);
  const [parsing, setParsing] = useState(false);
  const [parseStatus, setParseStatus] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [extractZip, setExtractZip] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  if (!open) return null;

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setParsing(true);
    setParseStatus(
      storageMode === "gdrive" && !extractZip
        ? "正在掃描與準備檔案..."
        : "正在掃描與解壓縮檔案..."
    );
    setGlobalError(null);

    try {
      const lrcMap = new Map<string, string>();
      const audioEntries: Array<{ file: File; folderPath: string }> = [];
      const parsedItems: StagedItem[] = [];

      const rawFiles = Array.from(fileList);
      for (const f of rawFiles) {
        // Ignore macOS hidden files
        if (f.name.startsWith("._") || f.name === ".DS_Store") continue;

        if (f.name.toLowerCase().endsWith(".zip")) {
          // Google Drive mode defaults to uploading .zip as-is for zero-extraction remote streaming
          if (storageMode === "gdrive" && !extractZip) {
            const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
            const { folderPath, filename } = rel
              ? splitRelativePath(rel)
              : { folderPath: "", filename: f.name };
            const baseName = filename.replace(/\.zip$/i, "");
            parsedItems.push({
              localId: crypto.randomUUID(),
              file: f,
              folderPath,
              meta: {
                title: baseName,
                artist: "ZIP 專輯包（直接串流播放）",
                album: baseName,
                duration: 0,
                format: "ZIP",
                lossless: false,
                hasSyncedLyrics: false,
              },
              progress: 0,
              status: "ready",
            });
            continue;
          }

          setParseStatus(`正在解壓縮 ${f.name}...`);
          const zip = await JSZip.loadAsync(f);
          const entries = Object.values(zip.files);

          for (const entry of entries) {
            if (entry.dir) continue;
            if (entry.name.includes("__MACOSX") || entry.name.split("/").pop()?.startsWith("._")) {
              continue;
            }

            const { folderPath, filename } = splitRelativePath(entry.name);
            const lower = filename.toLowerCase();

            if (lower.endsWith(".lrc") || lower.endsWith(".txt")) {
              const text = await entry.async("string");
              lrcMap.set(getBaseKey(folderPath, filename), text);
            } else if (AUDIO_EXT_RE.test(lower)) {
              const blob = await entry.async("blob");
              const extractedFile = new File([blob], filename, {
                type: "application/octet-stream",
              });
              audioEntries.push({ file: extractedFile, folderPath });
            }
          }
          continue;
        }

        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
        const { folderPath, filename } = rel
          ? splitRelativePath(rel)
          : { folderPath: "", filename: f.name };
        const lower = filename.toLowerCase();

        if (lower.endsWith(".lrc") || lower.endsWith(".txt")) {
          const text = await f.text();
          lrcMap.set(getBaseKey(folderPath, filename), text);
        } else if (AUDIO_EXT_RE.test(lower) || f.type.startsWith("audio/")) {
          audioEntries.push({ file: f, folderPath });
        }
      }

      for (let i = 0; i < audioEntries.length; i++) {
        const { file, folderPath } = audioEntries[i];
        setParseStatus(`正在解析標籤 (${i + 1}/${audioEntries.length})：${file.name}`);
        const pairedLrc =
          lrcMap.get(getBaseKey(folderPath, file.name)) ||
          lrcMap.get(getBaseKey("", file.name));
        const meta = await extractAudioMetadata(file, pairedLrc);
        const coverPreviewUrl = meta.coverBlob
          ? URL.createObjectURL(meta.coverBlob)
          : undefined;

        parsedItems.push({
          localId: crypto.randomUUID(),
          file,
          folderPath,
          pairedLrcText: pairedLrc,
          meta,
          coverPreviewUrl,
          progress: 0,
          status: "ready",
        });
      }

      if (parsedItems.length === 0) {
        setGlobalError("未偵測到支援的音訊檔案（FLAC / M4A / MP3 / WAV / OGG / ZIP）");
      } else {
        setItems((prev) => [...prev, ...parsedItems]);
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "讀取或解壓縮檔案失敗");
    } finally {
      setParsing(false);
      setParseStatus("");
    }
  };

  const updateMetaField = (
    localId: string,
    field: "title" | "artist" | "album",
    value: string
  ) => {
    setItems((prev) =>
      prev.map((item) =>
        item.localId === localId
          ? { ...item, meta: { ...item.meta, [field]: value } }
          : item
      )
    );
  };

  const removeItem = (localId: string) => {
    setItems((prev) => prev.filter((i) => i.localId !== localId));
  };

  const handleStartUpload = async () => {
    const pending = items.filter((i) => i.status === "ready" || i.status === "error");
    if (pending.length === 0) return;

    setUploading(true);
    setGlobalError(null);
    const completedTracks: Track[] = [];

    for (const item of pending) {
      setItems((prev) =>
        prev.map((x) =>
          x.localId === item.localId ? { ...x, status: "uploading", progress: 0 } : x
        )
      );

      try {
        const audioContentType = item.file.name.toLowerCase().endsWith(".zip")
          ? "application/zip"
          : item.file.type || "application/octet-stream";

        if (storageMode === "gdrive") {
          const initRes = await fetch("/api/gdrive/upload/init", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
            },
            body: JSON.stringify({
              filename: item.file.name,
              mimeType: audioContentType,
              fileSize: item.file.size,
              folderPath: item.folderPath,
            }),
          });

          if (initRes.status === 401) {
            onNeedAuth();
            throw new Error("需要登入驗證");
          }
          if (!initRes.ok) {
            const errData = await initRes.json().catch(() => ({}));
            throw new Error(errData.error || "初始化 Google Drive 上傳失敗");
          }

          const { uploadUrl } = await initRes.json();
          const uploadRespText = await uploadWithProgress(
            uploadUrl,
            item.file,
            audioContentType,
            adminPassword,
            false,
            (pct) => {
              setItems((prev) =>
                prev.map((x) =>
                  x.localId === item.localId ? { ...x, progress: pct } : x
                )
              );
            }
          );

          // Automatically cache extracted cover into .cmh-covers/<fileId>.jpg
          if (item.meta.coverBlob && item.meta.coverMimeType) {
            try {
              const uploadedJson = JSON.parse(uploadRespText || "{}") as { id?: string };
              if (uploadedJson.id) {
                const ext = item.meta.coverMimeType.includes("png") ? "png" : "jpg";
                const covInitRes = await fetch("/api/gdrive/upload/init", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
                  },
                  body: JSON.stringify({
                    filename: `${uploadedJson.id}.${ext}`,
                    mimeType: item.meta.coverMimeType,
                    fileSize: item.meta.coverBlob.size,
                    folderPath: ".cmh-covers",
                  }),
                });
                if (covInitRes.ok) {
                  const { uploadUrl: covUploadUrl } = await covInitRes.json();
                  await uploadWithProgress(
                    covUploadUrl,
                    item.meta.coverBlob,
                    item.meta.coverMimeType,
                    adminPassword,
                    false,
                    () => {}
                  );
                }
              }
            } catch {
              // best-effort cover cache
            }
          }

          if (item.pairedLrcText) {
            const lrcName = `${item.file.name.replace(/\.[^/.]+$/, "")}.lrc`;
            const lrcBlob = new Blob([item.pairedLrcText], {
              type: "text/plain;charset=utf-8",
            });
            const lrcInitRes = await fetch("/api/gdrive/upload/init", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
              },
              body: JSON.stringify({
                filename: lrcName,
                mimeType: "text/plain",
                fileSize: lrcBlob.size,
                folderPath: item.folderPath,
              }),
            });
            if (lrcInitRes.ok) {
              const { uploadUrl: lrcUploadUrl } = await lrcInitRes.json();
              await uploadWithProgress(
                lrcUploadUrl,
                lrcBlob,
                "text/plain",
                adminPassword,
                false,
                () => {}
              );
            }
          }

          setItems((prev) =>
            prev.map((x) =>
              x.localId === item.localId ? { ...x, status: "done", progress: 100 } : x
            )
          );
          continue;
        }

        const trackId = crypto.randomUUID();
        const presignRes = await fetch("/api/upload/presign", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
          },
          body: JSON.stringify({
            trackId,
            audioFilename: item.file.name,
            audioContentType,
            coverMimeType: item.meta.coverMimeType,
          }),
        });

        if (presignRes.status === 401) {
          onNeedAuth();
          throw new Error("需要登入驗證");
        }

        if (!presignRes.ok) {
          const errData = await presignRes.json().catch(() => ({}));
          throw new Error(errData.error || "取得上傳網址失敗");
        }

        const { audioKey, audioUploadUrl, coverKey, coverUploadUrl } =
          await presignRes.json();

        if (item.meta.coverBlob && coverUploadUrl && item.meta.coverMimeType) {
          await uploadWithProgress(
            coverUploadUrl,
            item.meta.coverBlob,
            item.meta.coverMimeType,
            adminPassword,
            storageMode === "local",
            () => {}
          );
        }

        await uploadWithProgress(
          audioUploadUrl,
          item.file,
          audioContentType,
          adminPassword,
          storageMode === "local",
          (pct) => {
            setItems((prev) =>
              prev.map((x) =>
                x.localId === item.localId ? { ...x, progress: pct } : x
              )
            );
          }
        );

        const newTrack: Track = {
          id: trackId,
          title: item.meta.title.trim() || item.file.name,
          artist: item.meta.artist.trim() || "未知歌手",
          album: item.meta.album.trim() || "未知專輯",
          albumArtist: item.meta.albumArtist,
          genre: item.meta.genre,
          year: item.meta.year,
          trackNumber: item.meta.trackNumber,
          duration: item.meta.duration,
          format: item.meta.format,
          fileSize: item.file.size,
          sampleRate: item.meta.sampleRate,
          bitrate: item.meta.bitrate,
          lossless: item.meta.lossless,
          audioKey,
          coverKey,
          folderPath: item.folderPath,
          lyrics: item.meta.lyrics,
          hasSyncedLyrics: item.meta.hasSyncedLyrics,
          createdAt: new Date().toISOString(),
        };

        completedTracks.push(newTrack);
        setItems((prev) =>
          prev.map((x) =>
            x.localId === item.localId ? { ...x, status: "done", progress: 100 } : x
          )
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "上傳失敗";
        setItems((prev) =>
          prev.map((x) =>
            x.localId === item.localId ? { ...x, status: "error", error: msg } : x
          )
        );
        setGlobalError(msg);
      }
    }

    if (storageMode === "gdrive") {
      onGDriveRefresh?.();
    } else if (completedTracks.length > 0) {
      const saveRes = await fetch("/api/tracks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(adminPassword ? { "x-admin-password": adminPassword } : {}),
        },
        body: JSON.stringify({ tracks: completedTracks }),
      });

      if (saveRes.ok) {
        const data = await saveRes.json();
        onUploaded(data.tracks);
      }
    }

    setUploading(false);
  };

  const readyCount = items.filter((i) => i.status === "ready" || i.status === "error").length;

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="上傳並自動歸檔音樂">
      <div className="modal-card upload-modal">
        <div className="modal-header">
          <div>
            <h2>上傳音樂 / ZIP 壓縮檔 / 整個資料夾</h2>
            <p className="modal-subtitle">
              {storageMode === "gdrive"
                ? "Google Drive 模式支援直接上傳 .zip 不解壓串流播放，也支援單曲或整個資料夾（自動配對 .lrc）"
                : "支援單曲、.zip 壓縮檔自動解壓或整個資料夾，會保留原有目錄結構並自動配對 .lrc 歌詞"}
            </p>
          </div>
          <button type="button" className="icon-close-btn" onClick={onClose} aria-label="關閉">
            <X size={20} />
          </button>
        </div>

        <div
          className={`dropzone ${dragOver ? "drag-over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFiles(e.dataTransfer.files);
          }}
        >
          <UploadCloud size={34} />
          <div className="dropzone-text">
            <strong>拖曳音樂檔或 .zip 壓縮檔到此處</strong>
            <span>或選擇以下方式匯入</span>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center", marginTop: 6 }}>
            <label className="secondary-btn" style={{ cursor: "pointer" }}>
              <Music size={15} />
              <span>選擇音樂 / ZIP 檔</span>
              <input
                type="file"
                multiple
                accept="audio/*,.flac,.m4a,.mp3,.wav,.ogg,.opus,.aac,.lrc,.txt,.zip"
                onChange={(e) => handleFiles(e.target.files)}
                hidden
              />
            </label>
            <label className="secondary-btn" style={{ cursor: "pointer" }}>
              <FolderUp size={15} />
              <span>選擇整個資料夾</span>
              <input
                type="file"
                multiple
                webkitdirectory=""
                onChange={(e) => handleFiles(e.target.files)}
                hidden
              />
            </label>
          </div>
          {storageMode === "gdrive" && (
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontSize: "0.82rem",
                color: "var(--text-muted)",
                marginTop: 8,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={extractZip}
                onChange={(e) => setExtractZip(e.target.checked)}
              />
              <span>解壓縮成個別檔案上傳（較慢；預設保留 .zip 直接串流播放）</span>
            </label>
          )}
        </div>

        {parsing && (
          <div className="parsing-indicator">
            <Loader2 size={16} className="spin" />
            <span>{parseStatus || "正在解析音訊標籤與封面..."}</span>
          </div>
        )}

        {globalError && <div className="error-banner">{globalError}</div>}

        {items.length > 0 && (
          <div className="staged-list">
            {items.map((item) => (
              <div key={item.localId} className="staged-item">
                <div className="staged-cover">
                  {item.coverPreviewUrl ? (
                    <img src={item.coverPreviewUrl} alt={item.meta.title} />
                  ) : (
                    <Disc3 size={22} />
                  )}
                </div>

                <div className="staged-fields">
                  <div className="staged-inputs">
                    <input
                      type="text"
                      value={item.meta.title}
                      onChange={(e) =>
                        updateMetaField(item.localId, "title", e.target.value)
                      }
                      placeholder="歌名"
                      disabled={item.status === "uploading" || item.status === "done"}
                    />
                    <input
                      type="text"
                      value={item.meta.artist}
                      onChange={(e) =>
                        updateMetaField(item.localId, "artist", e.target.value)
                      }
                      placeholder="歌手"
                      disabled={item.status === "uploading" || item.status === "done"}
                    />
                    <input
                      type="text"
                      value={item.meta.album}
                      onChange={(e) =>
                        updateMetaField(item.localId, "album", e.target.value)
                      }
                      placeholder="專輯"
                      disabled={item.status === "uploading" || item.status === "done"}
                    />
                  </div>
                  <div className="staged-meta-line">
                    <span className="tech-badge">{item.meta.format}</span>
                    {item.folderPath && (
                      <span className="tech-badge" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <Folder size={11} />
                        {item.folderPath}
                      </span>
                    )}
                    {item.meta.format === "ZIP" ? (
                      <span>免解壓直接索引播放</span>
                    ) : (
                      <span>{formatDuration(item.meta.duration)}</span>
                    )}
                    <span>{(item.file.size / (1024 * 1024)).toFixed(1)} MB</span>
                    {item.meta.lyrics && (
                      <span className="lyric-tag">
                        {item.meta.hasSyncedLyrics ? "已配對動態歌詞" : "已含歌詞"}
                      </span>
                    )}
                    {item.status === "error" && (
                      <span className="err-text">{item.error}</span>
                    )}
                  </div>
                  {item.status === "uploading" && (
                    <div className="upload-bar-track">
                      <div
                        className="upload-bar-fill"
                        style={{ width: `${item.progress}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className="staged-status">
                  {item.status === "done" ? (
                    <CheckCircle2 size={20} className="ok-icon" />
                  ) : item.status === "uploading" ? (
                    <Loader2 size={20} className="spin" />
                  ) : (
                    <button
                      type="button"
                      className="icon-close-btn"
                      onClick={() => removeItem(item.localId)}
                      aria-label="移除"
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {storageMode === "gdrive" && !gdriveCanUpload && (
          <div className="error-banner">
            目前僅設定唯讀 API Key。若要從網頁直接上傳到 Google Drive，請在 Vercel 環境變數補上{" "}
            <code>GOOGLE_CLIENT_ID</code>、<code>GOOGLE_CLIENT_SECRET</code> 與{" "}
            <code>GOOGLE_REFRESH_TOKEN</code>。
          </div>
        )}

        <div className="modal-footer">
          <div className="storage-pill">
            <FileAudio size={14} />
            <span>
              儲存目標：
              {storageMode === "gdrive"
                ? "Google Drive 專屬資料夾（嚴格隔離）"
                : storageMode === "r2"
                ? "Cloudflare R2 雲端"
                : "本機測試目錄"}
            </span>
          </div>
          <div className="modal-footer-btns">
            <button type="button" className="secondary-btn" onClick={onClose}>
              關閉
            </button>
            <button
              type="button"
              className="primary-btn"
              onClick={handleStartUpload}
              disabled={
                uploading ||
                readyCount === 0 ||
                (storageMode === "gdrive" && !gdriveCanUpload)
              }
            >
              <Music size={16} />
              <span>
                {uploading
                  ? "上傳歸檔中..."
                  : `開始上傳 (${readyCount})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
