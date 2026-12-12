import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Eraser,
  Eye,
  Film,
  FlipHorizontal2,
  Image as ImageIcon,
  Monitor,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  Square,
  Upload,
} from 'lucide-react';
import {
  DetectedRegion,
  ScanHistoryEntry,
  SensitivityLevel,
  ShieldConfig,
} from '../types';
import { BROWSER_PREVIEW_SCENES, SENSITIVITY_LABELS } from '../data/presets';
import { analyzeFrame } from '../utils/api';
import { captureElementToJpegBase64, renderRegionalBlur } from '../utils/blurRenderer';
import {
  computeFrameSignature,
  computeSignatureDelta,
  detectLocalMultiAngleRegions,
  interpolateRegions,
  TransformParams,
} from '../utils/fastVisionEngine';
import { RegionalBlurCanvas } from './RegionalBlurCanvas';

interface LiveBlurLabViewProps {
  config: ShieldConfig;
  onUpdateConfig: (updater: (prev: ShieldConfig) => ShieldConfig) => void;
  onAddHistory: (entry: ScanHistoryEntry) => void;
}

type LabInputMode = 'image' | 'video' | 'screen';

const ROTATION_PRESETS = [
  { label: '0°', deg: 0 },
  { label: '-30°', deg: -30 },
  { label: '+30°', deg: 30 },
  { label: '90°', deg: 90 },
];

export function LiveBlurLabView({
  config,
  onUpdateConfig,
  onAddHistory,
}: LiveBlurLabViewProps) {
  const [mode, setMode] = useState<LabInputMode>('image');

  // Image mode state
  const [imageUrl, setImageUrl] = useState<string>(BROWSER_PREVIEW_SCENES[0].imageUrl);
  const [sourceLabel, setSourceLabel] = useState<string>(BROWSER_PREVIEW_SCENES[0].title);
  const [isDragging, setIsDragging] = useState(false);

  // Angle / orientation state for instant multi-angle testing
  const [rotationDeg, setRotationDeg] = useState<number>(0);
  const [flipHorizontal, setFlipHorizontal] = useState<boolean>(false);

  // Video & Screen mode state
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [useBuiltInMotionDemo, setUseBuiltInMotionDemo] = useState<boolean>(true);
  const [isDemoPlaying, setIsDemoPlaying] = useState<boolean>(true);
  const [isVideoPlaying, setIsVideoPlaying] = useState<boolean>(false);
  const [isScreenSharing, setIsScreenSharing] = useState<boolean>(false);

  // Instant protection state (zero blocking overlays!)
  const [autoRegions, setAutoRegions] = useState<DetectedRegion[]>([]);
  const [manualRegions, setManualRegions] = useState<DetectedRegion[]>([]);
  const [disabledRegionIds, setDisabledRegionIds] = useState<Set<string>>(new Set());
  const [emergencyFullBlur, setEmergencyFullBlur] = useState<boolean>(false);
  const [compareOriginal, setCompareOriginal] = useState<boolean>(false);
  const [isSyncingAi, setIsSyncingAi] = useState<boolean>(false);
  const [lastElapsedMs, setLastElapsedMs] = useState<number | null>(null);
  const [statusNote, setStatusNote] = useState<string>('Anlık koruma hazır');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Video/Screen drag-to-blur draft box
  const [streamDraftBox, setStreamDraftBox] = useState<{
    xmin: number;
    ymin: number;
    xmax: number;
    ymax: number;
  } | null>(null);
  const streamDragStartRef = useRef<{ x: number; y: number } | null>(null);

  const loadedImageRef = useRef<HTMLImageElement | null>(null);
  const demoSourceImgRef = useRef<HTMLImageElement | null>(null);
  const demoGeneratorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const lastSignatureRef = useRef<Uint8ClampedArray | null>(null);
  const trackedAutoRef = useRef<DetectedRegion[]>([]);
  const confirmedSafeSceneRef = useRef<boolean>(false);
  const lastAiCallAtRef = useRef<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  const transform: TransformParams = useMemo(
    () => ({ rotationDeg, flipHorizontal }),
    [rotationDeg, flipHorizontal],
  );

  const allRegions = useMemo(
    () => [...autoRegions, ...manualRegions],
    [autoRegions, manualRegions],
  );

  const activeRegions = useMemo(
    () => allRegions.filter((r) => !disabledRegionIds.has(r.id)),
    [allRegions, disabledRegionIds],
  );

  const renderOptsRef = useRef({
    regions: activeRegions,
    enabled: config.enabled,
    blurStyle: config.blurStyle,
    blurStrength: config.blurStrength,
    marginPercent: config.marginPercent,
    showGuides: config.showGuides,
    compareOriginal,
    emergencyFullBlur,
    transform,
    draftBox: streamDraftBox,
  });

  renderOptsRef.current = {
    regions: activeRegions,
    enabled: config.enabled,
    blurStyle: config.blurStyle,
    blurStrength: config.blurStrength,
    marginPercent: config.marginPercent,
    showGuides: config.showGuides,
    compareOriginal,
    emergencyFullBlur,
    transform,
    draftBox: streamDraftBox,
  };

  // Spacebar shortcut for 0ms Emergency Full Shield (only when not typing in inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      e.preventDefault();
      setEmergencyFullBlur((prev) => !prev);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Load scene image for built-in animated angle-change test video
  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      demoSourceImgRef.current = img;
    };
    img.src = BROWSER_PREVIEW_SCENES[0].imageUrl;
  }, []);

  const stopScreenShare = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    if (videoElRef.current) {
      videoElRef.current.srcObject = null;
    }
    setIsScreenSharing(false);
  }, []);

  useEffect(() => {
    return () => {
      stopScreenShare();
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [stopScreenShare, videoUrl]);

  // Silent background AI refinement (never blocks or dims the viewport!)
  const runSilentAiRefinement = useCallback(
    async (
      sourceEl: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
      activeTransform: TransformParams,
      contextLabel: string,
      recordHistory: boolean,
    ) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      lastAiCallAtRef.current = Date.now();
      setIsSyncingAi(true);
      setErrorMessage(null);

      try {
        const { base64, mimeType } = captureElementToJpegBase64(
          sourceEl,
          512,
          0.76,
          activeTransform,
        );
        const result = await analyzeFrame({
          imageBase64: base64,
          mimeType,
          sensitivity: config.sensitivity,
          categories: config.categories,
          sourceContext: contextLabel,
        });

        confirmedSafeSceneRef.current = result.regions.length === 0;
        trackedAutoRef.current = result.regions;
        setAutoRegions(result.regions);
        setLastElapsedMs(result.elapsedMs);
        setStatusNote(
          result.regions.length > 0
            ? `${result.regions.length} bölge kilitlendi`
            : 'Güvenli içerik',
        );

        if (recordHistory) {
          const maxSeverity = result.regions.reduce<'none' | 'low' | 'medium' | 'high'>(
            (acc, r) => {
              if (r.severity === 'high') return 'high';
              if (r.severity === 'medium' && acc !== 'high') return 'medium';
              if (r.severity === 'low' && acc === 'none') return 'low';
              return acc;
            },
            'none',
          );

          onAddHistory({
            id: `lab-${Date.now()}`,
            timestamp: new Date().toLocaleTimeString('tr-TR', {
              hour: '2-digit',
              minute: '2-digit',
            }),
            sourceType: mode,
            sourceName: sourceLabel,
            regionsDetected: result.regions.length,
            maxSeverity,
            blurStyle: config.blurStyle,
            sensitivity: config.sensitivity,
            summary: result.summary,
            elapsedMs: result.elapsedMs,
          });
        }
      } catch (err: unknown) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Arka plan doğrulaması yapılamadı.',
        );
      } finally {
        inFlightRef.current = false;
        setIsSyncingAi(false);
      }
    },
    [config.blurStyle, config.categories, config.sensitivity, mode, onAddHistory, sourceLabel],
  );

  // Instant <6ms protection + automatic silent AI lock whenever image, angle, or sensitivity changes
  const protectCurrentImage = useCallback(
    (img: HTMLImageElement, recordHistory = true) => {
      // Phase 1: Instant <6ms local multi-angle mask (zero wait!)
      const localFast = detectLocalMultiAngleRegions(
        img,
        config.sensitivity,
        config.categories,
        transform,
      );
      trackedAutoRef.current = localFast;
      setAutoRegions(localFast);
      setStatusNote(
        localFast.length > 0 ? `${localFast.length} bölge anlık maskelendi` : 'Sessiz tarama',
      );

      // Phase 2: Fast background AI lock on the exact rotated/flipped frame
      void runSilentAiRefinement(
        img,
        transform,
        `Görsel (${rotationDeg}°${flipHorizontal ? ', ayna' : ''}) — ${sourceLabel}`,
        recordHistory,
      );
    },
    [
      config.categories,
      config.sensitivity,
      flipHorizontal,
      rotationDeg,
      runSilentAiRefinement,
      sourceLabel,
      transform,
    ],
  );

  // Re-run instant multi-angle protection automatically whenever angle/flip/sensitivity changes in image mode
  useEffect(() => {
    if (mode !== 'image' || !loadedImageRef.current) return;
    protectCurrentImage(loadedImageRef.current, false);
  }, [mode, rotationDeg, flipHorizontal, config.sensitivity, config.categories]);

  // Real-time 60fps Video & Screen Stream renderer with <6ms angle/motion tracking + silent scene-cut AI refinement
  useEffect(() => {
    if (mode === 'image') return;
    let rafId = 0;
    let lastTrackTick = 0;
    let demoStartTime = performance.now();

    if (!demoGeneratorCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 960;
      c.height = 540;
      demoGeneratorCanvasRef.current = c;
    }

    const tick = (now: number) => {
      const displayCanvas = streamCanvasRef.current;
      let activeSource: HTMLVideoElement | HTMLCanvasElement | null = null;

      if (mode === 'video' && useBuiltInMotionDemo && !videoUrl) {
        const gen = demoGeneratorCanvasRef.current;
        const img = demoSourceImgRef.current;
        if (gen && img) {
          const gCtx = gen.getContext('2d');
          if (gCtx) {
            const t = isDemoPlaying ? (now - demoStartTime) / 1000 : 2.1;
            // Smooth continuous camera tilt (-24°..+24°), subtle zoom, and pan to test angle stability
            const angleRad = (Math.sin(t * 0.75) * 24 * Math.PI) / 180;
            const zoom = 1.06 + Math.sin(t * 0.5) * 0.08;
            const panX = Math.cos(t * 0.6) * 48;
            const panY = Math.sin(t * 0.45) * 20;

            gCtx.save();
            gCtx.fillStyle = '#070B14';
            gCtx.fillRect(0, 0, gen.width, gen.height);
            gCtx.translate(gen.width / 2 + panX, gen.height / 2 + panY);
            gCtx.rotate(angleRad);
            gCtx.scale(zoom, zoom);
            gCtx.drawImage(img, -gen.width / 2, -gen.height / 2, gen.width, gen.height);
            gCtx.restore();
          }
          activeSource = gen;
        }
      } else {
        const video = videoElRef.current;
        if (video && video.readyState >= 2 && video.videoWidth > 0) {
          activeSource = video;
        }
      }

      if (activeSource && displayCanvas) {
        // Every ~90ms: instant <6ms angle/motion delta check & local multi-angle tracking
        if (now - lastTrackTick > 90) {
          lastTrackTick = now;
          const sig = computeFrameSignature(activeSource, renderOptsRef.current.transform);
          const delta = computeSignatureDelta(lastSignatureRef.current, sig);
          lastSignatureRef.current = sig;

          // If camera angle moved or scene changed significantly, update local tracker immediately!
          if (delta > 0.035 || (!confirmedSafeSceneRef.current && trackedAutoRef.current.length > 0)) {
            const localNow = detectLocalMultiAngleRegions(
              activeSource,
              config.sensitivity,
              config.categories,
              renderOptsRef.current.transform,
            );

            if (localNow.length > 0 || delta > 0.16) {
              const smoothed = interpolateRegions(trackedAutoRef.current, localNow, 0.5);
              trackedAutoRef.current = smoothed;
              setAutoRegions(smoothed);
              if (smoothed.length > 0) {
                confirmedSafeSceneRef.current = false;
                setStatusNote(`${smoothed.length} bölge canlı takip ediliyor`);
              } else if (delta > 0.16) {
                setStatusNote('Güvenli sahne');
              }
            }
          }

          // Trigger silent background AI refinement ONLY on scene cut / major angle shift (debounced 2.2s)
          const msSinceAi = Date.now() - lastAiCallAtRef.current;
          const isRealStream = !(mode === 'video' && useBuiltInMotionDemo && !videoUrl);
          if (isRealStream && delta > 0.15 && msSinceAi > 2200 && !inFlightRef.current) {
            void runSilentAiRefinement(
              activeSource,
              renderOptsRef.current.transform,
              mode === 'screen' ? 'Canlı ekran akışı' : `Video akışı — ${sourceLabel}`,
              false,
            );
          }
        }

        renderRegionalBlur(displayCanvas, activeSource, renderOptsRef.current);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    mode,
    useBuiltInMotionDemo,
    videoUrl,
    isDemoPlaying,
    config.sensitivity,
    config.categories,
    runSilentAiRefinement,
    sourceLabel,
  ]);

  function handleAddManualRegion(box: { xmin: number; ymin: number; xmax: number; ymax: number }) {
    const manual: DetectedRegion = {
      id: `manual-${Date.now()}`,
      label: 'Hızlı Manuel Maske',
      category: 'explicit',
      confidence: 1,
      severity: 'high',
      ...box,
    };
    setManualRegions((prev) => [...prev, manual]);
    setStatusNote('Manuel maske eklendi (0 ms)');
  }

  // Stream canvas direct drag-to-blur handlers
  function getStreamPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = streamCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1000, Math.round(((e.clientX - rect.left) / rect.width) * 1000))),
      y: Math.max(0, Math.min(1000, Math.round(((e.clientY - rect.top) / rect.height) * 1000))),
    };
  }

  function handleStreamPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const pt = getStreamPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    streamDragStartRef.current = pt;
    setStreamDraftBox({ xmin: pt.x, ymin: pt.y, xmax: pt.x, ymax: pt.y });
  }

  function handleStreamPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!streamDragStartRef.current) return;
    const pt = getStreamPoint(e);
    if (!pt) return;
    const s = streamDragStartRef.current;
    setStreamDraftBox({
      xmin: Math.min(s.x, pt.x),
      ymin: Math.min(s.y, pt.y),
      xmax: Math.max(s.x, pt.x),
      ymax: Math.max(s.y, pt.y),
    });
  }

  function handleStreamPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!streamDragStartRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const s = streamDragStartRef.current;
    streamDragStartRef.current = null;
    const pt = getStreamPoint(e);
    setStreamDraftBox(null);
    if (!pt) return;

    const xmin = Math.min(s.x, pt.x);
    const ymin = Math.min(s.y, pt.y);
    const xmax = Math.max(s.x, pt.x);
    const ymax = Math.max(s.y, pt.y);

    if (xmax - xmin < 20 && ymax - ymin < 20) {
      handleAddManualRegion({
        xmin: Math.max(0, pt.x - 85),
        ymin: Math.max(0, pt.y - 85),
        xmax: Math.min(1000, pt.x + 85),
        ymax: Math.min(1000, pt.y + 85),
      });
    } else {
      handleAddManualRegion({ xmin, ymin, xmax, ymax });
    }
  }

  function handleSelectImageFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMessage('Lütfen geçerli bir görsel dosyası (JPEG, PNG veya WebP) seçin.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageUrl(reader.result);
        setSourceLabel(file.name);
        setManualRegions([]);
        setDisabledRegionIds(new Set());
        setRotationDeg(0);
        setFlipHorizontal(false);
        setErrorMessage(null);
      }
    };
    reader.readAsDataURL(file);
  }

  function handleSelectVideoFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      setErrorMessage('Lütfen MP4 veya WebM formatında bir video seçin.');
      return;
    }
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    const nextUrl = URL.createObjectURL(file);
    setVideoUrl(nextUrl);
    setUseBuiltInMotionDemo(false);
    setSourceLabel(file.name);
    setManualRegions([]);
    setAutoRegions([]);
    trackedAutoRef.current = [];
    lastSignatureRef.current = null;
    confirmedSafeSceneRef.current = false;
    setErrorMessage(null);
    setStatusNote('Video yüklendi · sessiz koruma aktif');
  }

  async function handleStartScreenShare() {
    setErrorMessage(null);
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      setErrorMessage(
        'Bu tarayıcı çerçevesi canlı ekran paylaşımını desteklemiyor. Görsel veya Video sekmesini kullanabilirsiniz.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24, max: 30 } },
        audio: false,
      });

      mediaStreamRef.current = stream;
      const [track] = stream.getVideoTracks();
      if (track) {
        track.onended = () => stopScreenShare();
      }

      if (videoElRef.current) {
        videoElRef.current.srcObject = stream;
        await videoElRef.current.play();
      }

      setSourceLabel('Canlı Paylaşılan Ekran');
      setIsScreenSharing(true);
      setManualRegions([]);
      trackedAutoRef.current = [];
      lastSignatureRef.current = null;
      confirmedSafeSceneRef.current = false;
      setStatusNote('Canlı akış sessizce korunuyor');
    } catch {
      setErrorMessage(
        'Ekran paylaşımı izni verilmedi veya önizleme penceresi kısıtladı. Görsel veya Video sekmesiyle anlık blurlamayı hemen test edebilirsiniz.',
      );
    }
  }

  function handleExportBlurredPng() {
    const source =
      mode === 'image'
        ? loadedImageRef.current
        : mode === 'video' && useBuiltInMotionDemo && !videoUrl
          ? demoGeneratorCanvasRef.current
          : videoElRef.current;
    if (!source) return;

    const exportCanvas = document.createElement('canvas');
    renderRegionalBlur(exportCanvas, source, {
      regions: activeRegions,
      enabled: true,
      blurStyle: config.blurStyle,
      blurStrength: config.blurStrength,
      marginPercent: config.marginPercent,
      showGuides: false,
      compareOriginal: false,
      emergencyFullBlur,
      transform,
    });

    const link = document.createElement('a');
    link.download = `safekran-blurlu-${Date.now()}.png`;
    link.href = exportCanvas.toDataURL('image/png');
    link.click();
  }

  function handleSwitchMode(nextMode: LabInputMode) {
    if (mode === 'screen' && nextMode !== 'screen') {
      stopScreenShare();
    }
    setMode(nextMode);
    setManualRegions([]);
    setAutoRegions([]);
    trackedAutoRef.current = [];
    lastSignatureRef.current = null;
    confirmedSafeSceneRef.current = false;
    setDisabledRegionIds(new Set());
    setErrorMessage(null);
    if (nextMode === 'video' && !videoUrl) {
      setUseBuiltInMotionDemo(true);
      setSourceLabel('Hareketli Açı Test Videosu (Canlı 60fps)');
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Main Interactive Viewport (8 cols) */}
      <div className="xl:col-span-8 space-y-4">
        {/* Top Mode + Instant Intervention Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="inline-flex items-center gap-1 p-1 bg-[#111827] border border-slate-800/90 rounded-lg"
            role="tablist"
            aria-label="Medya kaynağı"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'image'}
              onClick={() => handleSwitchMode('image')}
              className={`flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'image' ? 'bg-slate-800 text-slate-50' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Görsel</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'video'}
              onClick={() => handleSwitchMode('video')}
              className={`flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'video' ? 'bg-slate-800 text-slate-50' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Film className="w-3.5 h-3.5" />
              <span>Video (Canlı Takip)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'screen'}
              onClick={() => handleSwitchMode('screen')}
              className={`flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'screen' ? 'bg-slate-800 text-slate-50' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>Ekran Paylaşımı</span>
            </button>
          </div>

          {/* 0ms Quick Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setEmergencyFullBlur((prev) => !prev)}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                emergencyFullBlur
                  ? 'bg-red-600 border-red-500 text-white'
                  : 'bg-[#111827] border-slate-800 text-slate-200 hover:bg-slate-800'
              }`}
              title="Boşluk tuşu ile de anında açıp kapatabilirsiniz"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>{emergencyFullBlur ? 'Acil Perde Açık' : 'Hızlı Perde (Boşluk)'}</span>
            </button>

            <button
              type="button"
              onPointerDown={() => setCompareOriginal(true)}
              onPointerUp={() => setCompareOriginal(false)}
              onPointerLeave={() => setCompareOriginal(false)}
              onBlur={() => setCompareOriginal(false)}
              disabled={activeRegions.length === 0 && !emergencyFullBlur}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#111827] hover:bg-slate-800 disabled:opacity-40 border border-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer select-none"
            >
              <Eye className="w-3.5 h-3.5 text-slate-400" />
              <span>{compareOriginal ? 'Orijinal' : 'Karşılaştır'}</span>
            </button>

            <button
              type="button"
              onClick={handleExportBlurredPng}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#111827] hover:bg-slate-800 border border-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-400" />
              <span>İndir</span>
            </button>
          </div>
        </div>

        {/* Clean Uninterrupted Media Stage (ZERO loading curtains over media!) */}
        <div
          className={`bg-[#111827] border rounded-xl overflow-hidden transition-colors ${
            isDragging ? 'border-emerald-500' : 'border-slate-800/90'
          }`}
          onDragOver={(e) => {
            if (mode !== 'image') return;
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            if (mode !== 'image') return;
            e.preventDefault();
            setIsDragging(false);
            handleSelectImageFile(e.dataTransfer.files?.[0]);
          }}
        >
          {/* Compact Stage Toolbar: Upload + Multi-Angle Controls + Quiet Status */}
          <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs min-w-0">
              <span className="font-medium text-slate-200 truncate max-w-[200px]">
                {sourceLabel}
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className={activeRegions.length > 0 ? 'text-emerald-400 font-medium' : 'text-slate-400'}>
                {statusNote}
              </span>
              {isSyncingAi && (
                <>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="text-slate-500">AI doğruluyor</span>
                </>
              )}
              {!isSyncingAi && lastElapsedMs !== null && (
                <>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-500">{lastElapsedMs} ms</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              {mode === 'image' && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => handleSelectImageFile(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Görsel Yükle</span>
                  </button>
                </>
              )}

              {mode === 'video' && (
                <>
                  <input
                    ref={videoInputRef}
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    className="hidden"
                    onChange={(e) => handleSelectVideoFile(e.target.files?.[0])}
                  />
                  {videoUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        URL.revokeObjectURL(videoUrl);
                        setVideoUrl(null);
                        setUseBuiltInMotionDemo(true);
                        setSourceLabel('Hareketli Açı Test Videosu (Canlı 60fps)');
                        trackedAutoRef.current = [];
                        setAutoRegions([]);
                      }}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 rounded-md whitespace-nowrap cursor-pointer"
                    >
                      Açı Demosuna Dön
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => videoInputRef.current?.click()}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Kendi Videonu Yükle</span>
                  </button>
                </>
              )}

              {mode === 'screen' &&
                (isScreenSharing ? (
                  <button
                    type="button"
                    onClick={stopScreenShare}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-500 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>Durdur</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStartScreenShare}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span>Sekme / Ekran Paylaş</span>
                  </button>
                ))}
            </div>
          </div>

          {/* Interactive Canvas Surface — Click or Drag directly to blur in 0ms! */}
          <div className="relative bg-[#070B14] aspect-[16/10] max-h-[520px] w-full flex items-center justify-center">
            {mode === 'image' && (
              <RegionalBlurCanvas
                imageUrl={imageUrl}
                alt={sourceLabel}
                regions={activeRegions}
                enabled={config.enabled}
                blurStyle={config.blurStyle}
                blurStrength={config.blurStrength}
                marginPercent={config.marginPercent}
                showGuides={config.showGuides}
                compareOriginal={compareOriginal}
                emergencyFullBlur={emergencyFullBlur}
                transform={transform}
                interactiveDraw
                onAddManualRegion={handleAddManualRegion}
                className="w-full h-full"
                onImageReady={(img) => {
                  loadedImageRef.current = img;
                  protectCurrentImage(img, true);
                }}
              />
            )}

            {mode === 'video' && (
              <div className="w-full h-full relative flex items-center justify-center">
                <video
                  ref={videoElRef}
                  src={videoUrl ?? undefined}
                  playsInline
                  loop
                  muted
                  onPlay={() => setIsVideoPlaying(true)}
                  onPause={() => setIsVideoPlaying(false)}
                  onLoadedData={() => {
                    if (videoElRef.current) {
                      void videoElRef.current.play();
                    }
                  }}
                  className="hidden"
                />
                <canvas
                  ref={streamCanvasRef}
                  onPointerDown={handleStreamPointerDown}
                  onPointerMove={handleStreamPointerMove}
                  onPointerUp={handleStreamPointerUp}
                  className="w-full h-full object-contain cursor-crosshair touch-none block"
                />
                {/* Minimal bottom play/pause bar inside video container */}
                <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none">
                  <button
                    type="button"
                    onClick={() => {
                      if (useBuiltInMotionDemo && !videoUrl) {
                        setIsDemoPlaying((p) => !p);
                      } else if (videoElRef.current) {
                        if (videoElRef.current.paused) {
                          void videoElRef.current.play();
                        } else {
                          videoElRef.current.pause();
                        }
                      }
                    }}
                    className="pointer-events-auto flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-950/85 border border-slate-700/80 text-xs font-medium text-slate-100 hover:bg-slate-900 cursor-pointer"
                  >
                    {(useBuiltInMotionDemo && !videoUrl ? isDemoPlaying : isVideoPlaying) ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>Duraklat</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Oynat</span>
                      </>
                    )}
                  </button>
                  <span className="px-2.5 py-1 rounded-md bg-slate-950/80 text-[11px] text-slate-300">
                    Herhangi bir yere tıklayarak veya sürükleyerek anında blurlayın
                  </span>
                </div>
              </div>
            )}

            {mode === 'screen' && (
              <div className="w-full h-full flex items-center justify-center">
                <video ref={videoElRef} playsInline muted className="hidden" />
                {isScreenSharing ? (
                  <canvas
                    ref={streamCanvasRef}
                    onPointerDown={handleStreamPointerDown}
                    onPointerMove={handleStreamPointerMove}
                    onPointerUp={handleStreamPointerUp}
                    className="w-full h-full object-contain cursor-crosshair touch-none block"
                  />
                ) : (
                  <div className="p-8 text-center space-y-3 max-w-md">
                    <Monitor className="w-7 h-7 text-slate-500 mx-auto" />
                    <p className="text-sm font-medium text-slate-200">
                      Canlı Sekme veya Ekran Koruyucu
                    </p>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Paylaşılan sekme güvenli olduğunda hiçbir uyarı veya tarama ekranı gösterilmez; yalnızca hassas bölge veya ani açı değişimi algılandığında sessizce maskelenir.
                    </p>
                    <button
                      type="button"
                      onClick={handleStartScreenShare}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-500 hover:bg-emerald-400 rounded-lg cursor-pointer"
                    >
                      <Monitor className="w-3.5 h-3.5" />
                      <span>Paylaşımı Başlat</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Direct Multi-Angle Test & Manual Intervention Strip */}
          <div className="px-4 py-3 border-t border-slate-800/80 bg-[#0D1424] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400 mr-1">Açı testi:</span>
              {ROTATION_PRESETS.map((preset) => (
                <button
                  key={preset.deg}
                  type="button"
                  onClick={() => setRotationDeg(preset.deg)}
                  className={`px-2.5 py-1 text-xs font-mono rounded transition-colors cursor-pointer ${
                    rotationDeg === preset.deg
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                aria-label="15 derece sola döndür"
                onClick={() => setRotationDeg((d) => ((d - 15 + 180) % 360) - 180)}
                className="p-1.5 text-slate-300 hover:text-white bg-slate-900 border border-slate-800 rounded cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="15 derece sağa döndür"
                onClick={() => setRotationDeg((d) => ((d + 15 + 180) % 360) - 180)}
                className="p-1.5 text-slate-300 hover:text-white bg-slate-900 border border-slate-800 rounded cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setFlipHorizontal((f) => !f)}
                className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded border transition-colors cursor-pointer ${
                  flipHorizontal
                    ? 'bg-slate-800 border-emerald-500/50 text-emerald-300'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                }`}
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
                <span>Ayna</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {manualRegions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setManualRegions([])}
                  className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-300 hover:text-white bg-slate-800 rounded cursor-pointer"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>Manuel Maskeleri Sil ({manualRegions.length})</span>
                </button>
              )}
              <span className="text-[11px] text-slate-500 hidden sm:inline">
                Görselde tıkla / sürükle → 0 ms manuel blur
              </span>
            </div>
          </div>

          {errorMessage && (
            <div className="px-4 py-2.5 bg-red-950/40 border-t border-red-900/60 text-xs text-red-200">
              {errorMessage}
            </div>
          )}
        </div>

        {/* Fast 1-Click Sample Switcher */}
        {mode === 'image' && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {BROWSER_PREVIEW_SCENES.map((sample) => {
              const isSelected = imageUrl === sample.imageUrl;
              return (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => {
                    setImageUrl(sample.imageUrl);
                    setSourceLabel(`${sample.siteTitle} · ${sample.title}`);
                    setManualRegions([]);
                    setDisabledRegionIds(new Set());
                    setRotationDeg(0);
                    setFlipHorizontal(false);
                    setErrorMessage(null);
                  }}
                  className={`group text-left rounded-lg overflow-hidden border transition-colors bg-[#111827] cursor-pointer ${
                    isSelected ? 'border-emerald-500' : 'border-slate-800/90 hover:border-slate-600'
                  }`}
                >
                  <div className="aspect-[16/10] w-full overflow-hidden bg-slate-900">
                    <img
                      src={sample.imageUrl}
                      alt={sample.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                    />
                  </div>
                  <div className="px-2.5 py-2">
                    <p className="text-xs font-medium text-slate-200 truncate">{sample.siteTitle}</p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Right Control Panel (4 cols) */}
      <div className="xl:col-span-4 bg-[#111827] border border-slate-800/90 rounded-xl divide-y divide-slate-800/80">
        <div className="p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">Hassasiyet</span>
              <span className="text-slate-400">{SENSITIVITY_LABELS[config.sensitivity].label}</span>
            </div>
            <div className="grid grid-cols-4 gap-1 p-1 bg-[#0B1120] border border-slate-800 rounded-lg">
              {(['low', 'medium', 'high', 'strict'] as SensitivityLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => onUpdateConfig((prev) => ({ ...prev, sensitivity: level }))}
                  className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    config.sensitivity === level
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {SENSITIVITY_LABELS[level].short}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">Maskeleme Stili</span>
            <div className="flex items-center gap-1 p-0.5 bg-[#0B1120] border border-slate-800 rounded-md">
              <button
                type="button"
                onClick={() => onUpdateConfig((prev) => ({ ...prev, blurStyle: 'gaussian' }))}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                  config.blurStyle === 'gaussian'
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Gaussian
              </button>
              <button
                type="button"
                onClick={() => onUpdateConfig((prev) => ({ ...prev, blurStyle: 'pixelate' }))}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer ${
                  config.blurStyle === 'pixelate'
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Mozaik
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <label htmlFor="fast-blur-strength" className="text-slate-300">
                Blur Şiddeti
              </label>
              <span className="font-mono tabular-nums text-slate-200">{config.blurStrength} px</span>
            </div>
            <input
              id="fast-blur-strength"
              type="range"
              min={12}
              max={48}
              step={2}
              value={config.blurStrength}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, blurStrength: Number(e.target.value) }))
              }
              className="w-full accent-emerald-500 cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <label htmlFor="fast-margin" className="text-slate-300">
                Kenar Güvenlik Payı
              </label>
              <span className="font-mono tabular-nums text-slate-200">+{config.marginPercent}%</span>
            </div>
            <input
              id="fast-margin"
              type="range"
              min={0}
              max={24}
              step={2}
              value={config.marginPercent}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, marginPercent: Number(e.target.value) }))
              }
              className="w-full accent-emerald-500 cursor-pointer"
            />
          </div>

          <label className="flex items-center justify-between cursor-pointer pt-1">
            <span className="text-xs text-slate-300">Kutu çizgilerini göster</span>
            <input
              type="checkbox"
              checked={config.showGuides}
              onChange={(e) =>
                onUpdateConfig((prev) => ({ ...prev, showGuides: e.target.checked }))
              }
              className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
            />
          </label>
        </div>

        {/* Active Masks List (Clean, Quiet, Interactive) */}
        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">
              Aktif Maskeler ({allRegions.length})
            </h3>
            {allRegions.length > 0 && (
              <span className="text-[11px] text-slate-500">Tek tıkla aç/kapat</span>
            )}
          </div>

          {allRegions.length === 0 ? (
            <p className="text-xs text-slate-500 leading-relaxed">
              Güvenli sahne: hiçbir maske uygulanmadı. İsterseniz görselde herhangi bir alana tıklayarak veya sürükleyerek anında manuel maske çizebilirsiniz.
            </p>
          ) : (
            <div className="divide-y divide-slate-800/80 max-h-60 overflow-y-auto">
              {allRegions.map((region) => {
                const isManual = region.id.startsWith('manual-');
                const isMasked = !disabledRegionIds.has(region.id);
                return (
                  <div
                    key={region.id}
                    className="py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-200 truncate">{region.label}</p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500">
                        {isManual ? 'Manuel · 0 ms' : `%${Math.round(region.confidence * 100)}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isManual ? (
                        <button
                          type="button"
                          onClick={() =>
                            setManualRegions((prev) => prev.filter((m) => m.id !== region.id))
                          }
                          className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-700 text-slate-300 hover:text-red-300 cursor-pointer"
                        >
                          Kaldır
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setDisabledRegionIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(region.id)) next.delete(region.id);
                              else next.add(region.id);
                              return next;
                            })
                          }
                          className={`px-2.5 py-1 text-[11px] font-medium rounded border cursor-pointer ${
                            isMasked
                              ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                              : 'bg-slate-900 border-slate-700 text-slate-400'
                          }`}
                        >
                          {isMasked ? 'Blurlu' : 'Açık'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
