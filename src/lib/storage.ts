import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { promises as fs } from "fs";
import path from "path";
import { LibraryCatalog } from "./types";

const CATALOG_KEY = "library/catalog.json";
const LOCAL_ROOT = path.join(process.cwd(), ".local-music-hub");

export function isR2Configured(): boolean {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_BUCKET_NAME
  );
}

export function getR2Client(): S3Client {
  const accountId = process.env.R2_ACCOUNT_ID!;
  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });
}

export function getBucketName(): string {
  return process.env.R2_BUCKET_NAME!;
}

const EMPTY_CATALOG: LibraryCatalog = {
  tracks: [],
  playlists: [],
  updatedAt: new Date().toISOString(),
};

async function ensureLocalDir(subPath: string) {
  const target = path.join(LOCAL_ROOT, subPath);
  await fs.mkdir(target, { recursive: true });
  return target;
}

export async function readCatalog(): Promise<LibraryCatalog> {
  if (isR2Configured()) {
    try {
      const client = getR2Client();
      const res = await client.send(
        new GetObjectCommand({
          Bucket: getBucketName(),
          Key: CATALOG_KEY,
        })
      );
      const body = await res.Body?.transformToString("utf-8");
      if (!body) return { ...EMPTY_CATALOG };
      const parsed = JSON.parse(body) as LibraryCatalog;
      return {
        tracks: parsed.tracks || [],
        playlists: parsed.playlists || [],
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name;
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (name === "NoSuchKey" || status === 404) {
        return { ...EMPTY_CATALOG };
      }
      throw err;
    }
  }

  // Local fallback mode
  try {
    const filePath = path.join(LOCAL_ROOT, "catalog.json");
    const raw = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw) as LibraryCatalog;
    return {
      tracks: parsed.tracks || [],
      playlists: parsed.playlists || [],
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { ...EMPTY_CATALOG };
  }
}

export async function writeCatalog(catalog: LibraryCatalog): Promise<void> {
  const payload: LibraryCatalog = {
    ...catalog,
    updatedAt: new Date().toISOString(),
  };
  const json = JSON.stringify(payload, null, 2);

  if (isR2Configured()) {
    const client = getR2Client();
    await client.send(
      new PutObjectCommand({
        Bucket: getBucketName(),
        Key: CATALOG_KEY,
        Body: json,
        ContentType: "application/json",
      })
    );
    return;
  }

  await ensureLocalDir("");
  await fs.writeFile(path.join(LOCAL_ROOT, "catalog.json"), json, "utf-8");
}

export async function createPresignedUploadUrl(
  key: string,
  contentType: string
): Promise<string> {
  if (isR2Configured()) {
    const client = getR2Client();
    const command = new PutObjectCommand({
      Bucket: getBucketName(),
      Key: key,
      ContentType: contentType,
    });
    return getSignedUrl(client, command, { expiresIn: 3600 });
  }

  return `/api/upload/local?key=${encodeURIComponent(key)}`;
}

export async function createPresignedDownloadUrl(key: string): Promise<string> {
  const client = getR2Client();
  const command = new GetObjectCommand({
    Bucket: getBucketName(),
    Key: key,
  });
  return getSignedUrl(client, command, { expiresIn: 3600 });
}

export async function deleteStorageObject(key: string): Promise<void> {
  if (isR2Configured()) {
    const client = getR2Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: getBucketName(),
        Key: key,
      })
    );
    return;
  }

  const localPath = getLocalFilePath(key);
  try {
    await fs.unlink(localPath);
  } catch {
    // ignore missing file
  }
}

export function getLocalFilePath(key: string): string {
  const normalized = path.normalize(key).replace(/^(\.\.(\/|\\|$))+/, "");
  return path.join(LOCAL_ROOT, normalized);
}

export async function saveLocalFile(key: string, buffer: Buffer): Promise<void> {
  const fullPath = getLocalFilePath(key);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, buffer);
}
