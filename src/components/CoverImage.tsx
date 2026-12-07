"use client";

import React, { useEffect, useRef, useState } from "react";

const COVER_CACHE_NAME = "cmh-covers-v3";
const MAX_CONCURRENT_COVERS = 4;

const FALLBACK_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 80 80'%3E%3Crect width='80' height='80' fill='%2318181b'/%3E%3Ccircle cx='40' cy='40' r='14' fill='none' stroke='%23f59e0b' stroke-opacity='0.35' stroke-width='2'/%3E%3C/svg%3E";

let activeCovers = 0;
let pausedUntil = 0;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;

const coverCache = new Map<string, string>();
const missingCoverSessionCache = new Set<string>();
const inFlightCovers = new Map<string, Promise<string | null>>();
const coverTaskQueue: Array<() => void> = [];

let cachePromise: Promise<Cache | null> | null = null;

export function getCoverCacheKey(src: string): string {
  if (src.startsWith("/api/cover/")) {
    const qIdx = src.indexOf("?");
    return qIdx >= 0 ? src.slice(0, qIdx) : src;
  }
  return src;
}

function getPersistentCoverCache(): Promise<Cache | null> {
  if (typeof window === "undefined" || !("caches" in window)) {
    return Promise.resolve(null);
  }
  if (!cachePromise) {
    cachePromise = window.caches.open(COVER_CACHE_NAME).catch(() => null);
  }
  return cachePromise;
}

function pumpCoverQueue() {
  const waitMs = pausedUntil - Date.now();
  if (waitMs > 0) {
    if (!resumeTimer) {
      resumeTimer = setTimeout(() => {
        resumeTimer = null;
        pumpCoverQueue();
      }, waitMs + 10);
    }
    return;
  }

  while (activeCovers < MAX_CONCURRENT_COVERS && coverTaskQueue.length > 0) {
    const next = coverTaskQueue.shift();
    if (next) next();
  }
}

/**
 * Temporarily pauses queued network cover fetches (e.g. when playback starts)
 * so the audio stream gets full bandwidth without competing HTTP requests.
 * Already cached covers in memory or Cache API still resolve immediately.
 */
export function pauseCoverQueueFor(ms: number) {
  const target = Date.now() + ms;
  if (target > pausedUntil) {
    pausedUntil = target;
    if (resumeTimer) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      pumpCoverQueue();
    }, ms + 10);
  }
}

function runWithNetworkSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const exec = () => {
      activeCovers++;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeCovers = Math.max(0, activeCovers - 1);
          pumpCoverQueue();
        });
    };

    if (Date.now() >= pausedUntil && activeCovers < MAX_CONCURRENT_COVERS) {
      exec();
    } else {
      coverTaskQueue.push(exec);
      pumpCoverQueue();
    }
  });
}

function enqueueCoverFetch(src: string): Promise<string | null> {
  if (!src || src.startsWith("data:") || src.startsWith("blob:")) {
    return Promise.resolve(src || null);
  }

  const cacheKey = getCoverCacheKey(src);
  const memCached = coverCache.get(cacheKey);
  if (memCached) return Promise.resolve(memCached);

  if (missingCoverSessionCache.has(src)) {
    return Promise.resolve(null);
  }

  const existing = inFlightCovers.get(cacheKey);
  if (existing) return existing;

  const promise = (async (): Promise<string | null> => {
    try {
      // 1. Check persistent Cache API first without taking a network slot or waiting on pause
      const cache = await getPersistentCoverCache();
      if (cache) {
        try {
          const cachedResp = await cache.match(cacheKey);
          if (cachedResp) {
            const ct = (cachedResp.headers.get("content-type") || "").toLowerCase();
            if (ct.startsWith("image/") && !ct.includes("svg")) {
              const blob = await cachedResp.blob();
              if (blob.size > 0) {
                const objUrl = URL.createObjectURL(blob);
                coverCache.set(cacheKey, objUrl);
                return objUrl;
              }
            }
          }
        } catch {
          // Ignore Cache API read errors
        }
      }

      // 2. Fetch from network using concurrency + audio-priority scheduler
      return await runWithNetworkSlot(async () => {
        const res = await fetch(src);
        if (!res.ok) return null;

        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (!ct.startsWith("image/") || ct.includes("svg")) {
          missingCoverSessionCache.add(src);
          return null;
        }

        // Persist real cover images only (never SVG fallback placeholders)
        if (cache) {
          try {
            await cache.put(cacheKey, res.clone());
          } catch {
            // Ignore quota / Cache API write errors
          }
        }

        const blob = await res.blob();
        if (blob.size <= 0) return null;

        const objUrl = URL.createObjectURL(blob);
        coverCache.set(cacheKey, objUrl);
        return objUrl;
      });
    } catch {
      return null;
    } finally {
      inFlightCovers.delete(cacheKey);
    }
  })();

  inFlightCovers.set(cacheKey, promise);
  return promise;
}

export function useCachedCoverUrl(src: string | null): string {
  const [url, setUrl] = useState<string>(() => {
    if (!src) return FALLBACK_SVG;
    if (src.startsWith("data:") || src.startsWith("blob:")) return src;
    return coverCache.get(getCoverCacheKey(src)) || FALLBACK_SVG;
  });

  useEffect(() => {
    if (!src) {
      setUrl(FALLBACK_SVG);
      return;
    }
    if (src.startsWith("data:") || src.startsWith("blob:")) {
      setUrl(src);
      return;
    }
    const cached = coverCache.get(getCoverCacheKey(src));
    if (cached) {
      setUrl(cached);
      return;
    }
    setUrl(FALLBACK_SVG);
    let cancelled = false;
    enqueueCoverFetch(src).then((objUrl) => {
      if (!cancelled && objUrl) {
        setUrl(objUrl);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [src]);

  return url;
}

interface CoverImageProps {
  src: string;
  alt: string;
  className?: string;
}

export function CoverImage({ src, alt, className }: CoverImageProps) {
  const ref = useRef<HTMLImageElement>(null);
  const [inView, setInView] = useState(false);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(
    () => coverCache.get(getCoverCacheKey(src)) || null
  );

  // Keep loadedSrc synced when src prop changes (preserving cached cover if base path matches)
  useEffect(() => {
    const cached = coverCache.get(getCoverCacheKey(src)) || null;
    setLoadedSrc(cached);
  }, [src]);

  // Fast intersection observer for viewport + pre-scroll visibility
  useEffect(() => {
    const el = ref.current;
    if (!el || loadedSrc) return;

    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [loadedSrc, src]);

  useEffect(() => {
    if (!inView || loadedSrc) return;
    let cancelled = false;
    enqueueCoverFetch(src).then((objUrl) => {
      if (!cancelled && objUrl) {
        setLoadedSrc(objUrl);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [inView, src, loadedSrc]);

  return (
    <img
      ref={ref}
      src={loadedSrc || FALLBACK_SVG}
      alt={alt}
      className={className}
      decoding="async"
    />
  );
}
