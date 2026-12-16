import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, thumbSrc } from "../bridge";

export type ExternalKind = "folder" | "image" | "video";

export type ExternalItem = {
  path: string;
  name: string;
  kind: ExternalKind;
  fileSize?: number | null;
  modifiedAt?: number | null;
  mime?: string | null;
  people?: string[];
  place?: string | null;
  keywords?: string[];
};

export type ExternalListing = {
  root: string;
  path: string;
  parent?: string | null;
  folders: ExternalItem[];
  media: ExternalItem[];
  truncated: boolean;
  totalMedia: number;
};

export const GRID_CELL_BASE = 148;
const DIRECT_MAX_BYTES = 512 * 1024;

export function thumbSideForScale(scale: number): number {
  const cell = Math.round((GRID_CELL_BASE * scale) / 100);
  return Math.min(720, Math.max(240, cell * 2));
}

export const GridScaleContext = createContext(100);

export const aspectCache = new Map<string, string>();

export function ratioFromSize(w?: number | null, h?: number | null): string | undefined {
  if (!w || !h || w <= 0 || h <= 0) return undefined;
  return `${w} / ${h}`;
}

export function ConcealedMark() {
  return (
    <span className="thumb-concealed" title="已从素材库隐藏" aria-label="已从素材库隐藏">
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          d="M3 12c2.2-3.2 5-5 9-5s6.8 1.8 9 5"
        />
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          d="M4.2 14.2c2.1 1.5 4.7 2.3 7.8 2.3s5.7-.8 7.8-2.3"
        />
      </svg>
    </span>
  );
}

export function ExternalThumb({
  item,
  large = false,
  concealed = false,
}: {
  item: ExternalItem;
  large?: boolean;
  concealed?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(large);
  const [useOrig, setUseOrig] = useState(false);
  const [origReady, setOrigReady] = useState(false);
  const [err, setErr] = useState(false);
  const [ratio, setRatio] = useState(
    () =>
      aspectCache.get(item.path) ??
      (item.kind === "video" ? "16 / 9" : "3 / 4"),
  );
  const [ready, setReady] = useState(
    () => aspectCache.has(item.path) || item.kind === "video",
  );

  const rememberRatio = useCallback((w: number, h: number) => {
    const r = ratioFromSize(w, h);
    if (r) {
      aspectCache.set(item.path, r);
      setRatio(r);
    }
    setReady(true);
  }, [item.path]);

  useEffect(() => {
    const cached = aspectCache.get(item.path);
    setRatio(cached ?? (item.kind === "video" ? "16 / 9" : "3 / 4"));
    setReady(Boolean(cached) || item.kind === "video");
    setUseOrig(false);
    setOrigReady(false);
    setErr(false);
    if (!large) setVisible(false);
  }, [item.path, item.kind, large]);

  useEffect(() => {
    if (large || visible) return;
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { root: null, rootMargin: "240px", threshold: 0.01 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [item.path, large, visible]);

  const gridScale = useContext(GridScaleContext);
  const smallEnough =
    item.kind === "image" &&
    item.fileSize != null &&
    item.fileSize > 0 &&
    item.fileSize <= DIRECT_MAX_BYTES;
  const thumb = visible ? thumbSrc(item.path, large ? 960 : thumbSideForScale(gridScale)) : null;
  const original = convertFileSrc(item.path);
  const gridSrc = useOrig && smallEnough ? original : thumb;

  let body: ReactNode;
  if (err) {
    body = (
      <div className="thumb-fallback">
        {item.kind === "video" ? "视频" : "无法预览"}
      </div>
    );
  } else if (!visible || !thumb) {
    body = <div className="thumb-fallback" />;
  } else if (item.kind === "video" && large) {
    body = (
      <div className="thumb-inner">
        <video
          src={original}
          poster={thumb}
          muted
          controls
          preload="metadata"
          className="video-thumb"
          onLoadedMetadata={(e) =>
            rememberRatio(e.currentTarget.videoWidth, e.currentTarget.videoHeight)
          }
          onError={() => setErr(true)}
        />
      </div>
    );
  } else if (large) {
    // 详情：先显示已缓存小图，再换原图
    body = (
      <div className="thumb-inner detail-progressive">
        {!origReady ? (
          <img
            src={thumb}
            alt=""
            decoding="async"
            className="detail-thumb-placeholder"
            onLoad={(e) =>
              rememberRatio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
            }
          />
        ) : null}
        <img
          src={original}
          alt={item.name}
          decoding="async"
          className={origReady ? "detail-orig-ready" : "detail-orig-loading"}
          onLoad={(e) => {
            rememberRatio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
            setOrigReady(true);
          }}
          onError={() => setErr(true)}
        />
      </div>
    );
  } else {
    body = (
      <div className="thumb-inner">
        <img
          src={gridSrc!}
          alt={item.name}
          loading="lazy"
          decoding="async"
          onLoad={(e) =>
            rememberRatio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
          }
          onError={() => {
            if (smallEnough && !useOrig) {
              setUseOrig(true);
            } else {
              setErr(true);
            }
          }}
        />
        {item.kind === "video" ? (
          <span className="thumb-play" aria-hidden>
            ▶
          </span>
        ) : null}
      </div>
    );
  }

  if (large) {
    return <div ref={rootRef}>{body}</div>;
  }
  return (
    <div
      ref={rootRef}
      className={`thumb${ready ? " thumb-ready" : ""}`}
      style={ready ? { aspectRatio: ratio } : undefined}
    >
      {body}
      {concealed ? <ConcealedMark /> : null}
    </div>
  );
}

export function RatioThumb({
  src,
  alt,
  cacheKey,
  width,
  height,
  background,
  eager = false,
  concealed = false,
}: {
  src?: string | null;
  alt: string;
  cacheKey: string;
  width?: number | null;
  height?: number | null;
  background?: string;
  eager?: boolean;
  concealed?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const known = ratioFromSize(width, height);
  const [visible, setVisible] = useState(eager);
  const [ratio, setRatio] = useState(
    () => known ?? aspectCache.get(cacheKey) ?? "3 / 4",
  );
  const [ready, setReady] = useState(() => Boolean(known || aspectCache.get(cacheKey)));

  useEffect(() => {
    if (eager) {
      setVisible(true);
      return;
    }
    setVisible(false);
  }, [cacheKey, eager]);

  useEffect(() => {
    if (eager || visible) return;
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { root: null, rootMargin: "240px", threshold: 0.01 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [cacheKey, eager, visible]);

  useEffect(() => {
    if (!known) return;
    aspectCache.set(cacheKey, known);
    setRatio(known);
    setReady(true);
  }, [cacheKey, known]);

  return (
    <div
      ref={rootRef}
      className={`thumb${ready ? " thumb-ready" : ""}`}
      style={{
        background: background || "var(--surface-2)",
        aspectRatio: ready ? ratio : undefined,
      }}
    >
      {src && visible ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          onLoad={(e) => {
            const r = ratioFromSize(
              e.currentTarget.naturalWidth,
              e.currentTarget.naturalHeight,
            );
            if (r) {
              aspectCache.set(cacheKey, r);
              setRatio(r);
            }
            setReady(true);
          }}
        />
      ) : null}
      {concealed ? <ConcealedMark /> : null}
    </div>
  );
}
