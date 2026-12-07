import { promises as fs } from "fs";
import { parseBuffer, parseWebStream } from "music-metadata";
import { after, NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import {
  fetchGDriveMedia,
  probeGDriveFileSize,
  saveGDriveCoverCache,
} from "@/lib/gdrive";
import {
  extractMp4Covr,
  getMimeHint,
  parseRemoteAudio,
} from "@/lib/remote-tokenizer";
import {
  createPresignedDownloadUrl,
  getLocalFilePath,
  isR2Configured,
  readCatalog,
} from "@/lib/storage";
import {
  createZipEntryWebStream,
  parseZipTrackId,
  readZipEntryBuffer,
  resolveZipEntryDataStart,
} from "@/lib/zip-remote";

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

function detectImageMime(buf: Uint8Array): string {
  if (
    buf.byteLength >= 4 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    buf.byteLength >= 4 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46
  ) {
    return "image/webp";
  }
  return "image/jpeg";
}

function immutableImageResponse(buf: Uint8Array, contentType: string) {
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=2592000, immutable",
    },
  });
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
    const ck = sp.get("ck") || "";
    const fmt = (sp.get("fmt") || "").toUpperCase();
    const mimeHint = getMimeHint(fmt);

    if (id.startsWith("gd_") || id.startsWith("gdz_")) {
      // Fast path: already cached in .cmh-covers or folder cover.jpg
      if (ck.startsWith("gdrive://")) {
        const imgId = ck.replace("gdrive://", "");
        const imgRes = await fetchGDriveMedia(imgId);
        if (imgRes.ok) {
          const buf = new Uint8Array(await imgRes.arrayBuffer());
          const ct = imgRes.headers.get("content-type") || detectImageMime(buf);
          return immutableImageResponse(buf, ct);
        }
      }
    }

    if (id.startsWith("gdz_")) {
      const parsedId = parseZipTrackId(id);
      if (parsedId) {
        const coff = sp.get("coff");
        if (coff !== null && coff !== "") {
          const covOff = Number(coff);
          const cm = Number(sp.get("cm") || "0");
          const ccs = Number(sp.get("ccs") || "0");
          const cus = Number(sp.get("cus") || "0");
          if (cus > 0) {
            const covDataStart = await resolveZipEntryDataStart(
              parsedId.zipFileId,
              covOff
            );
            const covBuf = await readZipEntryBuffer(
              parsedId.zipFileId,
              {
                dataStart: covDataStart,
                compressionMethod: cm,
                compressedSize: ccs,
                uncompressedSize: cus,
              },
              5 * 1024 * 1024
            );
            if (covBuf.byteLength > 0) {
              const ct = detectImageMime(covBuf);
              after(() =>
                saveGDriveCoverCache(id, covBuf, ct).catch(() => {})
              );
              return immutableImageResponse(covBuf, ct);
            }
          }
        }

        const m = Number(sp.get("m") || "0");
        const cs = Number(sp.get("cs") || "0");
        const us = Number(sp.get("us") || "0");

        if (us > 0) {
          const dataStart = await resolveZipEntryDataStart(
            parsedId.zipFileId,
            parsedId.localHeaderOffset
          );

          if (m === 0) {
            try {
              const { meta } = await parseRemoteAudio(
                async (rStart, rEnd) => {
                  const r = await fetchGDriveMedia(
                    parsedId.zipFileId,
                    `bytes=${dataStart + rStart}-${dataStart + rEnd}`,
                    false
                  );
                  if (!r.ok && r.status !== 206) {
                    throw new Error(`Range read failed (${r.status})`);
                  }
                  return new Uint8Array(await r.arrayBuffer());
                },
                us,
                mimeHint,
                { skipCovers: false, duration: false }
              );
              const pic = meta.common.picture?.[0];
              if (pic) {
                const picBuf = Buffer.from(pic.data);
                const picCt = pic.format || "image/jpeg";
                after(() =>
                  saveGDriveCoverCache(id, picBuf, picCt).catch(() => {})
                );
                return immutableImageResponse(picBuf, picCt);
              }
            } catch {
              // ignore and fallback
            }
          } else if (m === 8) {
            try {
              const webStream = createZipEntryWebStream(
                parsedId.zipFileId,
                {
                  dataStart,
                  compressionMethod: 8,
                  compressedSize: cs,
                  uncompressedSize: us,
                },
                0,
                Math.min(us - 1, 6 * 1024 * 1024 - 1),
                false
              );
              const meta = await parseWebStream(
                webStream as unknown as Parameters<typeof parseWebStream>[0],
                mimeHint ? { mimeType: mimeHint } : undefined,
                { skipPostHeaders: true, skipCovers: false, duration: false }
              );
              webStream.cancel().catch(() => {});
              const pic = meta.common.picture?.[0];
              if (pic) {
                const picBuf = Buffer.from(pic.data);
                const picCt = pic.format || "image/jpeg";
                after(() =>
                  saveGDriveCoverCache(id, picBuf, picCt).catch(() => {})
                );
                return immutableImageResponse(picBuf, picCt);
              }
            } catch {
              // For deflated M4A with trailing moov, fallback to full inflate if <= 25MB
            }

            if (
              (fmt === "M4A" || fmt === "AAC" || fmt === "ALAC" || !fmt) &&
              us <= 25 * 1024 * 1024
            ) {
              try {
                const fullBuf = await readZipEntryBuffer(
                  parsedId.zipFileId,
                  {
                    dataStart,
                    compressionMethod: 8,
                    compressedSize: cs,
                    uncompressedSize: us,
                  },
                  25 * 1024 * 1024
                );
                const meta = await parseBuffer(
                  fullBuf,
                  mimeHint ? { mimeType: mimeHint } : undefined,
                  { skipCovers: false, duration: false }
                );
                const pic = meta.common.picture?.[0];
                if (pic) {
                  const picBuf = Buffer.from(pic.data);
                  const picCt = pic.format || "image/jpeg";
                  after(() =>
                    saveGDriveCoverCache(id, picBuf, picCt).catch(() => {})
                  );
                  return immutableImageResponse(picBuf, picCt);
                }
                const covr = extractMp4Covr(fullBuf);
                if (covr) {
                  after(() =>
                    saveGDriveCoverCache(
                      id,
                      covr.data,
                      covr.contentType
                    ).catch(() => {})
                  );
                  return immutableImageResponse(covr.data, covr.contentType);
                }
              } catch {
                // ignore
              }
            }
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

    if (id.startsWith("gd_")) {
      const fileId = id.slice(3);
      const sz = Number(sp.get("sz") || "0");
      const fileSize = sz > 0 ? sz : await probeGDriveFileSize(fileId);

      if (fileSize > 0) {
        try {
          const { meta } = await parseRemoteAudio(
            async (rStart, rEnd) => {
              const r = await fetchGDriveMedia(
                fileId,
                `bytes=${rStart}-${rEnd}`,
                false
              );
              if (!r.ok && r.status !== 206) {
                throw new Error(`Range read failed (${r.status})`);
              }
              return new Uint8Array(await r.arrayBuffer());
            },
            fileSize,
            mimeHint,
            { skipCovers: false, duration: false }
          );
          const pic = meta.common.picture?.[0];
          if (pic) {
            const picBuf = Buffer.from(pic.data);
            const picCt = pic.format || "image/jpeg";
            after(() =>
              saveGDriveCoverCache(fileId, picBuf, picCt).catch(() => {})
            );
            return immutableImageResponse(picBuf, picCt);
          }
        } catch {
          // ignore and fallback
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

    return new NextResponse(new Uint8Array(buf), {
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
        "Cache-Control": "no-store",
      },
    });
  }
}
