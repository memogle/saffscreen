import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { BlurStyle, DetectedRegion } from '../types';
import { renderRegionalBlur } from '../utils/blurRenderer';
import { TransformParams } from '../utils/fastVisionEngine';

interface RegionalBlurCanvasProps {
  imageUrl: string;
  alt: string;
  regions: DetectedRegion[];
  enabled: boolean;
  blurStyle: BlurStyle;
  blurStrength: number;
  marginPercent: number;
  showGuides: boolean;
  compareOriginal?: boolean;
  emergencyFullBlur?: boolean;
  transform?: TransformParams;
  interactiveDraw?: boolean;
  onAddManualRegion?: (box: { xmin: number; ymin: number; xmax: number; ymax: number }) => void;
  className?: string;
  onImageReady?: (img: HTMLImageElement) => void;
  canvasRefExternal?: React.MutableRefObject<HTMLCanvasElement | null>;
}

export function RegionalBlurCanvas({
  imageUrl,
  alt,
  regions,
  enabled,
  blurStyle,
  blurStrength,
  marginPercent,
  showGuides,
  compareOriginal = false,
  emergencyFullBlur = false,
  transform,
  interactiveDraw = false,
  onAddManualRegion,
  className = '',
  onImageReady,
  canvasRefExternal,
}: RegionalBlurCanvasProps) {
  const internalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [draftBox, setDraftBox] = useState<{
    xmin: number;
    ymin: number;
    xmax: number;
    ymax: number;
  } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setStatus('loading');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      imgRef.current = img;
      setStatus('ready');
      onImageReady?.(img);
    };
    img.onerror = () => {
      imgRef.current = null;
      setStatus('error');
    };
    img.src = imageUrl;

    return () => {
      img.onload = null;
      img.onerror = null;
    };
  }, [imageUrl]);

  useEffect(() => {
    const canvas = internalCanvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || status !== 'ready') return;

    renderRegionalBlur(canvas, img, {
      regions,
      enabled,
      blurStyle,
      blurStrength,
      marginPercent,
      showGuides,
      compareOriginal,
      emergencyFullBlur,
      transform,
      draftBox,
    });
  }, [
    status,
    regions,
    enabled,
    blurStyle,
    blurStrength,
    marginPercent,
    showGuides,
    compareOriginal,
    emergencyFullBlur,
    transform?.rotationDeg,
    transform?.flipHorizontal,
    draftBox,
  ]);

  function getNormalizedPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = internalCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.max(0, Math.min(1000, Math.round(((e.clientX - rect.left) / rect.width) * 1000)));
    const y = Math.max(0, Math.min(1000, Math.round(((e.clientY - rect.top) / rect.height) * 1000)));
    return { x, y };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!interactiveDraw || !onAddManualRegion) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = pt;
    setDraftBox({ xmin: pt.x, ymin: pt.y, xmax: pt.x, ymax: pt.y });
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!dragStartRef.current) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    const start = dragStartRef.current;
    setDraftBox({
      xmin: Math.min(start.x, pt.x),
      ymin: Math.min(start.y, pt.y),
      xmax: Math.max(start.x, pt.x),
      ymax: Math.max(start.y, pt.y),
    });
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!dragStartRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const start = dragStartRef.current;
    dragStartRef.current = null;
    const pt = getNormalizedPoint(e);
    setDraftBox(null);
    if (!pt || !onAddManualRegion) return;

    const xmin = Math.min(start.x, pt.x);
    const ymin = Math.min(start.y, pt.y);
    const xmax = Math.max(start.x, pt.x);
    const ymax = Math.max(start.y, pt.y);

    // Support both quick drag (rectangle) AND single click (instant localized 160x160 blur patch!)
    if (xmax - xmin < 20 && ymax - ymin < 20) {
      onAddManualRegion({
        xmin: Math.max(0, pt.x - 85),
        ymin: Math.max(0, pt.y - 85),
        xmax: Math.min(1000, pt.x + 85),
        ymax: Math.min(1000, pt.y + 85),
      });
    } else {
      onAddManualRegion({ xmin, ymin, xmax, ymax });
    }
  }

  if (status === 'error') {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-2 bg-slate-900/90 text-slate-400 p-6 ${className}`}
        role="img"
        aria-label={alt}
      >
        <ImageOff className="w-6 h-6 text-slate-500" />
        <p className="text-xs font-medium text-slate-300 text-center">{alt}</p>
        <p className="text-xs text-slate-500">Görsel yüklenemedi</p>
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden bg-[#070B14] flex items-center justify-center ${className}`}>
      <canvas
        ref={(el) => {
          internalCanvasRef.current = el;
          if (canvasRefExternal) {
            canvasRefExternal.current = el;
          }
        }}
        aria-label={alt}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className={`max-w-full max-h-full w-full h-full object-contain block ${
          interactiveDraw ? 'cursor-crosshair touch-none' : ''
        }`}
      />
    </div>
  );
}
