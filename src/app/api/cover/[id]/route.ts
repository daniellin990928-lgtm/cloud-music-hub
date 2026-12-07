import { promises as fs } from "fs";
import { parseBuffer, parseWebStream } from "music-metadata";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { fetchGDriveMedia } from "@/lib/gdrive";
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

      // Stream-based metadata extraction: stops reading immediately once embedded picture is parsed
      const streamRes = await fetchGDriveMedia(fileId, "bytes=0-3145727");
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
            return new NextResponse(Buffer.from(pic.data), {
              status: 200,
              headers: {
                "Content-Type": pic.format || "image/jpeg",
                "Cache-Control": "private, max-age=2592000, immutable",
              },
            });
          }
        } catch {
          streamRes.body.cancel().catch(() => {});
        }
      }

      // Tail fallback for M4A files where 'moov' atom is at the end of the file
      if (fmt === "M4A" || fmt === "AAC" || fmt === "ALAC" || !fmt) {
        const tailRes = await fetchGDriveMedia(fileId, "bytes=-1048576");
        if (tailRes.ok || tailRes.status === 206) {
          const arr = new Uint8Array(await tailRes.arrayBuffer());
          try {
            const meta = await parseBuffer(
              arr,
              mimeHint ? { mimeType: mimeHint } : undefined
            );
            const pic = meta.common.picture?.[0];
            if (pic) {
              return new NextResponse(Buffer.from(pic.data), {
                status: 200,
                headers: {
                  "Content-Type": pic.format || "image/jpeg",
                  "Cache-Control": "private, max-age=2592000, immutable",
                },
              });
            }
          } catch {
            // ignore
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
