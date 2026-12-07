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
import {
  createZipEntryWebStream,
  parseZipTrackId,
  resolveZipEntryDataStart,
} from "@/lib/zip-remote";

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
    const sp = req.nextUrl.searchParams;
    const fmt = sp.get("fmt") || "";

    if (id.startsWith("gdz_")) {
      const parsed = parseZipTrackId(id);
      const m = Number(sp.get("m") || "0");
      const cs = Number(sp.get("cs") || "0");
      const us = Number(sp.get("us") || "0");

      if (!parsed || us <= 0) {
        return NextResponse.json({ error: "無效的 ZIP 音訊參數" }, { status: 400 });
      }

      const dataStart = await resolveZipEntryDataStart(
        parsed.zipFileId,
        parsed.localHeaderOffset
      );
      const contentType = getAudioMimeType(fmt);
      const range = req.headers.get("range");

      if (range) {
        const match = range.match(/bytes=(\d*)-(\d*)/);
        let start = 0;
        let end = us - 1;

        if (match) {
          const [, startStr, endStr] = match;
          if (!startStr && endStr) {
            // Suffix range bytes=-N
            const suffixLen = parseInt(endStr, 10);
            start = Math.max(0, us - suffixLen);
            end = us - 1;
          } else {
            start = startStr ? parseInt(startStr, 10) : 0;
            if (endStr) {
              end = Math.min(parseInt(endStr, 10), us - 1);
            } else if (m === 0) {
              // STORE open-ended: bounded 2 MB chunk for crisp streaming & quick start
              end = Math.min(start + 2 * 1024 * 1024 - 1, us - 1);
            } else {
              // DEFLATE open-ended: stream continuously in one pass to EOF
              end = us - 1;
            }
          }
        }

        if (start >= us || start > end) {
          return new NextResponse(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${us}` },
          });
        }

        const stream = createZipEntryWebStream(
          parsed.zipFileId,
          {
            dataStart,
            compressionMethod: m,
            compressedSize: cs,
            uncompressedSize: us,
          },
          start,
          end,
          true
        );

        return new NextResponse(stream, {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end}/${us}`,
            "Accept-Ranges": "bytes",
            "Content-Length": String(end - start + 1),
            "Content-Type": contentType,
            "Cache-Control": "private, max-age=86400",
          },
        });
      }

      const stream = createZipEntryWebStream(
        parsed.zipFileId,
        {
          dataStart,
          compressionMethod: m,
          compressedSize: cs,
          uncompressedSize: us,
        },
        0,
        us - 1,
        true
      );

      return new NextResponse(stream, {
        status: 200,
        headers: {
          "Content-Length": String(us),
          "Accept-Ranges": "bytes",
          "Content-Type": contentType,
          "Cache-Control": "private, max-age=86400",
        },
      });
    }

    if (id.startsWith("gd_")) {
      const fileId = id.slice(3);
      const sz = Number(sp.get("sz") || "0");
      const range = req.headers.get("range");

      let upstreamRange = range;
      if (range && sz > 0) {
        const openMatch = range.match(/^bytes=(\d+)-$/);
        if (openMatch) {
          const start = parseInt(openMatch[1], 10);
          if (start < sz) {
            const end = Math.min(start + 2 * 1024 * 1024 - 1, sz - 1);
            upstreamRange = `bytes=${start}-${end}`;
          }
        }
      }

      const gdRes = await fetchGDriveMedia(fileId, upstreamRange, true);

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
