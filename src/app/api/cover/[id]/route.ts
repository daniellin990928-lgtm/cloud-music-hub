import { promises as fs } from "fs";
import { parseBuffer, parseWebStream } from "music-metadata";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { fetchGDriveMedia, saveGDriveCoverCache } from "@/lib/gdrive";
import {
  createPresignedDownloadUrl,
  getLocalFilePath,
  isR2Configured,
  readCatalog,
} from "@/lib/storage";

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1c1917"/>
      <stop offset="50%" stop-color="#292524"/>
      <stop offset="100%" stop-color="#09090b"/>
    </linearGradient>
    <radialGradient id="glow" cx="35%" cy="30%" r="60%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="400" height="400" fill="url(#g)"/>
  <rect width="400" height="400" fill="url(#glow)"/>
  <circle cx="200" cy="200" r="96" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2"/>
  <circle cx="200" cy="200" r="64" fill="none" stroke="#f59e0b" stroke-opacity="0.35" stroke-width="2"/>
  <circle cx="200" cy="200" r="22" fill="#f59e0b" fill-opacity="0.85"/>
</svg>`;

function extractMp4Covr(buf: Uint8Array): { data: Buffer; contentType: string } | null {
  // Search for 'covr' (0x63 0x6f 0x76 0x72) followed by 'data' (0x64 0x61 0x74 0x61)
  for (let i = 4; i < buf.length - 24; i++) {
    if (
      buf[i] === 0x63 &&
      buf[i + 1] === 0x6f &&
      buf[i + 2] === 0x76 &&
      buf[i + 3] === 0x72
    ) {
      // Check child box at i + 8 for 'data'
      const dataTagIdx = i + 8;
      if (
        dataTagIdx + 12 < buf.length &&
        buf[dataTagIdx] === 0x64 &&
        buf[dataTagIdx + 1] === 0x61 &&
        buf[dataTagIdx + 2] === 0x74 &&
        buf[dataTagIdx + 3] === 0x61
      ) {
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const dataBoxSize = view.getUint32(dataTagIdx - 4, false);
        const imgStart = dataTagIdx + 12;
        const imgLen = dataBoxSize - 16;
        if (imgLen > 64 && imgStart + imgLen <= buf.length) {
          const imgBytes = buf.subarray(imgStart, imgStart + imgLen);
          const isPng =
            imgBytes[0] === 0x89 &&
            imgBytes[1] === 0x50 &&
            imgBytes[2] === 0x4e &&
            imgBytes[3] === 0x47;
          const isJpg = imgBytes[0] === 0xff && imgBytes[1] === 0xd8;
          if (isPng || isJpg) {
            return {
              data: Buffer.from(imgBytes),
              contentType: isPng ? "image/png" : "image/jpeg",
            };
          }
        }
      }
    }
  }
  return null;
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
      const ck = req.nextUrl.searchParams.get("ck") || "";
      const fmt = (req.nextUrl.searchParams.get("fmt") || "").toUpperCase();
      const sz = Number(req.nextUrl.searchParams.get("sz") || "0");

      const mimeHint =
        fmt === "FLAC"
          ? "audio/flac"
          : fmt === "MP3"
          ? "audio/mpeg"
          : fmt === "M4A" || fmt === "AAC" || fmt === "ALAC"
          ? "audio/mp4"
          : fmt === "OGG" || fmt === "OPUS"
          ? "audio/ogg"
          : fmt === "WAV"
          ? "audio/wav"
          : undefined;

      // Fast path: if folder already has cover.jpg / folder.jpg, fetch that image directly
      if (ck.startsWith("gdrive://")) {
        const imgId = ck.replace("gdrive://", "");
        const imgRes = await fetchGDriveMedia(imgId);
        if (imgRes.ok) {
          const buf = Buffer.from(await imgRes.arrayBuffer());
          const ct = imgRes.headers.get("content-type") || "image/jpeg";
          return new NextResponse(buf, {
            status: 200,
            headers: {
              "Content-Type": ct,
              "Cache-Control": "private, max-age=2592000, immutable",
            },
          });
        }
      }

      // Stream-based metadata extraction: stops reading immediately once embedded picture is parsed (6 MB cap)
      const streamRes = await fetchGDriveMedia(fileId, "bytes=0-6291455");
      if ((streamRes.ok || streamRes.status === 206) && streamRes.body) {
        const respCt = streamRes.headers.get("content-type") || "";
        const effectiveMime =
          mimeHint ||
          (respCt && !respCt.includes("octet-stream") ? respCt : undefined);
        try {
          const meta = await parseWebStream(
            streamRes.body as unknown as Parameters<typeof parseWebStream>[0],
            effectiveMime ? { mimeType: effectiveMime } : undefined,
            { skipPostHeaders: true }
          );
          streamRes.body.cancel().catch(() => {});
          const pic = meta.common.picture?.[0];
          if (pic) {
            const picBuf = Buffer.from(pic.data);
            const picCt = pic.format || "image/jpeg";
            saveGDriveCoverCache(fileId, picBuf, picCt).catch(() => {});
            return new NextResponse(picBuf, {
              status: 200,
              headers: {
                "Content-Type": picCt,
                "Cache-Control": "private, max-age=2592000, immutable",
              },
            });
          }
        } catch {
          streamRes.body.cancel().catch(() => {});
        }
      }

      // Explicit tail Range fallback for M4A files where 'moov'/'covr' is at the end of the file (up to 3 MB)
      if ((fmt === "M4A" || fmt === "AAC" || fmt === "ALAC" || !fmt) && sz > 0) {
        const tailBytes = 3145728;
        const start = Math.max(0, sz - tailBytes);
        const end = sz - 1;
        const tailRes = await fetchGDriveMedia(fileId, `bytes=${start}-${end}`);
        if (tailRes.ok || tailRes.status === 206) {
          const arr = new Uint8Array(await tailRes.arrayBuffer());
          const extracted = extractMp4Covr(arr);
          if (extracted) {
            saveGDriveCoverCache(fileId, extracted.data, extracted.contentType).catch(() => {});
            return new NextResponse(new Uint8Array(extracted.data), {
              status: 200,
              headers: {
                "Content-Type": extracted.contentType,
                "Cache-Control": "private, max-age=2592000, immutable",
              },
            });
          }
        }
      }

      return new NextResponse(FALLBACK_SVG, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "no-store",
        },
      });
    }

    const catalog = await readCatalog();
    const track = catalog.tracks.find((t) => t.id === id);

    if (!track || !track.coverKey) {
      return new NextResponse(FALLBACK_SVG, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    if (isR2Configured()) {
      const signedUrl = await createPresignedDownloadUrl(track.coverKey);
      return NextResponse.redirect(signedUrl, 302);
    }

    const filePath = getLocalFilePath(track.coverKey);
    const buf = await fs.readFile(filePath);
    const contentType = track.coverKey.endsWith(".png")
      ? "image/png"
      : "image/jpeg";

    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return new NextResponse(FALLBACK_SVG, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }
}
