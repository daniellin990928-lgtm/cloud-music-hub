import { createReadStream, promises as fs } from "fs";
import { NextRequest, NextResponse } from "next/server";
import { Readable } from "stream";
import { verifyAdminRequest } from "@/lib/auth";
import { fetchGDriveMedia } from "@/lib/gdrive";
import {
  createPresignedDownloadUrl,
  getLocalFilePath,
  isR2Configured,
  readCatalog,
} from "@/lib/storage";

function getAudioMimeType(format: string): string {
  switch (format.toUpperCase()) {
    case "FLAC":
      return "audio/flac";
    case "M4A":
    case "ALAC":
    case "AAC":
      return "audio/mp4";
    case "MP3":
      return "audio/mpeg";
    case "WAV":
      return "audio/wav";
    case "OGG":
    case "OPUS":
      return "audio/ogg";
    default:
      return "application/octet-stream";
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "請先登入" }, { status: 401 });
  }
  try {
    const { id } = await context.params;

    if (id.startsWith("gd_")) {
      const fileId = id.slice(3);
      const range = req.headers.get("range");
      const gdRes = await fetchGDriveMedia(fileId, range, true);

      if (!gdRes.ok && gdRes.status !== 206) {
        return NextResponse.json(
          { error: `Google Drive 串流失敗 (${gdRes.status})` },
          { status: gdRes.status }
        );
      }

      const outHeaders = new Headers();
      for (const h of [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
      ]) {
        const val = gdRes.headers.get(h);
        if (val) outHeaders.set(h, val);
      }
      const fmt = req.nextUrl.searchParams.get("fmt");
      const currentCt = outHeaders.get("content-type") || "";
      if (fmt && (!currentCt || currentCt.includes("octet-stream"))) {
        outHeaders.set("content-type", getAudioMimeType(fmt));
      }
      if (!outHeaders.has("accept-ranges")) {
        outHeaders.set("accept-ranges", "bytes");
      }
      outHeaders.set("cache-control", "private, max-age=86400");

      return new NextResponse(gdRes.body, {
        status: gdRes.status,
        headers: outHeaders,
      });
    }

    const catalog = await readCatalog();
    const track = catalog.tracks.find((t) => t.id === id);

    if (!track) {
      return NextResponse.json({ error: "找不到曲目" }, { status: 404 });
    }

    if (isR2Configured()) {
      const signedUrl = await createPresignedDownloadUrl(track.audioKey);
      return NextResponse.redirect(signedUrl, 302);
    }

    // Local streaming with HTTP Range support
    const filePath = getLocalFilePath(track.audioKey);
    const stat = await fs.stat(filePath);
    const total = stat.size;
    const contentType = getAudioMimeType(track.format);
    const range = req.headers.get("range");

    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
      const chunkSize = end - start + 1;

      const nodeStream = createReadStream(filePath, { start, end });
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;

      return new NextResponse(webStream, {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(chunkSize),
          "Content-Type": contentType,
        },
      });
    }

    const nodeStream = createReadStream(filePath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;

    return new NextResponse(webStream, {
      status: 200,
      headers: {
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
        "Content-Type": contentType,
      },
    });
  } catch (err) {
    console.error("Stream error:", err);
    return NextResponse.json({ error: "無法串流音訊" }, { status: 500 });
  }
}
