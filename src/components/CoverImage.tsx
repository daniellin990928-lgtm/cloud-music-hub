"use client";

import React, { useEffect, useRef, useState } from "react";

// Client-side global cover request scheduler:
// Limits cover fetches to 2 at a time with a small 60ms spacing so Google Drive is never flooded.
const MAX_CONCURRENT_COVERS = 2;
let activeCovers = 0;
const coverCache = new Map<string, string>();
const coverTaskQueue: Array<() => void> = [];

function runNextCoverTask() {
  while (activeCovers < MAX_CONCURRENT_COVERS && coverTaskQueue.length > 0) {
    const task = coverTaskQueue.shift();
    if (task) task();
  }
}

function enqueueCoverFetch(url: string): Promise<string | null> {
  const cached = coverCache.get(url);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const execute = async () => {
      activeCovers += 1;
      try {
        const res = await fetch(url);
        if (!res.ok) {
          resolve(null);
          return;
        }
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        coverCache.set(url, objUrl);
        resolve(objUrl);
      } catch {
        resolve(null);
      } finally {
        setTimeout(() => {
          activeCovers = Math.max(0, activeCovers - 1);
          runNextCoverTask();
        }, 60);
      }
    };

    coverTaskQueue.push(execute);
    runNextCoverTask();
  });
}

interface CoverImageProps {
  src: string;
  alt: string;
  className?: string;
}

export function CoverImage({ src, alt, className }: CoverImageProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() => coverCache.get(src) || null);
  const [inView, setInView] = useState(false);
  const ref = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const cached = coverCache.get(src);
    if (cached) {
      setLoadedSrc(cached);
      return;
    }
    setLoadedSrc(null);
  }, [src]);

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
      { rootMargin: "160px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadedSrc]);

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
      src={
        loadedSrc ||
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 80 80'%3E%3Crect width='80' height='80' fill='%2318181b'/%3E%3Ccircle cx='40' cy='40' r='14' fill='none' stroke='%23f59e0b' stroke-opacity='0.35' stroke-width='2'/%3E%3C/svg%3E"
      }
      alt={alt}
      className={className}
      decoding="async"
    />
  );
}
