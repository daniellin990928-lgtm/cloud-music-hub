import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Noto_Sans_TC, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const notoTc = Noto_Sans_TC({
  variable: "--font-tc",
  subsets: ["latin"],
  weight: ["400", "500", "700"],
});

const mono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
});

export const metadata: Metadata = {
  title: "Cloud Music Hub — 私人雲端無損音樂庫",
  description:
    "上傳 FLAC、M4A、MP3 自動歸檔，支援同步 LRC 歌詞與動態島播放體驗。",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Music Hub",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-Hant"
      className={`${jakarta.variable} ${notoTc.variable} ${mono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
