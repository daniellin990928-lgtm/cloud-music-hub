import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Cloud Music Hub — 私人雲端無損音樂庫",
    short_name: "Music Hub",
    description: "上傳 FLAC / M4A / MP3 自動歸檔，支援同步歌詞與動態島播放體驗",
    start_url: "/",
    display: "standalone",
    background_color: "#09090b",
    theme_color: "#09090b",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
