"use client";

/**
 * 自定义滚动容器。
 *
 * 隐藏浏览器原生滚动条，改用跟随主题 token 的细滚动滑块；
 * 支持滚轮/触控板/键盘与拖动滑块，内容或容器尺寸变化时自动重算。
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "@/lib/cn";

interface ScrollAreaProps {
  children: ReactNode;
  className?: string;
  viewportClassName?: string;
  /** 可选：把内部滚动视口 ref 暴露给调用方（例如聊天区自动滚到底部）。 */
  viewportRef?: RefObject<HTMLDivElement | null>;
  /** 可选：限制滚动视口最大高度（例如下拉菜单展开区域）。 */
  maxHeight?: number | string;
}

interface ThumbMetrics {
  height: number;
  top: number;
  scrollable: boolean;
}

const MIN_THUMB_HEIGHT = 28;

export function ScrollArea({
  children,
  className,
  viewportClassName,
  viewportRef,
  maxHeight,
}: ScrollAreaProps) {
  const viewportNode = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const [metrics, setMetrics] = useState<ThumbMetrics>({ height: 0, top: 0, scrollable: false });
  const [dragging, setDragging] = useState(false);
  const [hovering, setHovering] = useState(false);

  const assignViewport = useCallback(
    (node: HTMLDivElement | null) => {
      viewportNode.current = node;
      if (viewportRef) viewportRef.current = node;
    },
    [viewportRef],
  );

  const update = useCallback(() => {
    const viewport = viewportNode.current;
    if (!viewport) return;
    const trackHeight = trackRef.current?.clientHeight ?? viewport.clientHeight - 8;
    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (maxScroll < 1 || trackHeight <= 0 || viewport.scrollHeight <= 0) {
      setMetrics((current) =>
        current.scrollable || current.height !== 0 ? { height: 0, top: 0, scrollable: false } : current,
      );
      return;
    }
    const height = Math.max(
      MIN_THUMB_HEIGHT,
      Math.min(trackHeight, (viewport.clientHeight / viewport.scrollHeight) * trackHeight),
    );
    const maxTop = Math.max(1, trackHeight - height);
    const top = (viewport.scrollTop / maxScroll) * maxTop;
    setMetrics((current) =>
      current.scrollable &&
      Math.abs(current.height - height) < 0.5 &&
      Math.abs(current.top - top) < 0.5
        ? current
        : { height, top, scrollable: true },
    );
  }, []);

  const scheduleUpdate = useCallback(() => {
    window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(update);
  }, [update]);

  useLayoutEffect(() => {
    update();
    scheduleUpdate();
  }, [update, scheduleUpdate, maxHeight]);

  useEffect(() => {
    const viewport = viewportNode.current;
    if (!viewport) return;
    viewport.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => scheduleUpdate()) : null;
    observer?.observe(viewport);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      viewport.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      observer?.disconnect();
      window.cancelAnimationFrame(rafRef.current);
    };
  }, [scheduleUpdate]);

  function handleThumbPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const viewport = viewportNode.current;
    if (!viewport) return;
    event.preventDefault();
    event.stopPropagation();

    const startY = event.clientY;
    const startScroll = viewport.scrollTop;
    const trackHeight = trackRef.current?.clientHeight ?? viewport.clientHeight;
    const maxScroll = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
    const thumbHeight = Math.max(
      MIN_THUMB_HEIGHT,
      Math.min(trackHeight, (viewport.clientHeight / viewport.scrollHeight) * trackHeight),
    );
    const ratio = maxScroll / Math.max(1, trackHeight - thumbHeight);

    setDragging(true);
    const onMove = (moveEvent: PointerEvent) => {
      viewport.scrollTop = startScroll + (moveEvent.clientY - startY) * ratio;
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  return (
    <div
      className={cn("relative min-h-0 overflow-hidden", className)}
      onMouseEnter={() => setHovering(true)}
      onMouseLeave={() => setHovering(false)}
    >
      <div
        ref={assignViewport}
        className={cn("scroll-area-viewport h-full w-full overflow-y-auto", viewportClassName)}
        style={maxHeight !== undefined ? { maxHeight } : undefined}
      >
        <div ref={contentRef}>{children}</div>
      </div>

      <div
        ref={trackRef}
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute bottom-1 right-1 top-1 w-1.5 transition-opacity duration-150",
          metrics.scrollable ? "opacity-100" : "opacity-0",
        )}
      >
        {metrics.scrollable ? (
          <div
            onPointerDown={handleThumbPointerDown}
            className={cn(
              "pointer-events-auto absolute left-0 top-0 w-full rounded-full bg-line2 shadow-sm transition-[background-color,opacity] duration-150 hover:bg-ink3",
              dragging ? "cursor-grabbing bg-ink3 opacity-100" : hovering ? "cursor-grab opacity-100" : "cursor-grab opacity-70",
            )}
            style={{ height: metrics.height, transform: `translate3d(0, ${metrics.top}px, 0)` }}
          />
        ) : null}
      </div>
    </div>
  );
}
