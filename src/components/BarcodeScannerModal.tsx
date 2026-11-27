import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import {
  Camera,
  Check,
  Crosshair,
  Flashlight,
  Focus,
  Minus,
  Plus,
  Save,
  Sparkles,
  SwitchCamera,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';

export interface ContinuousScanEntry {
  barcode: string;
  quantity: number;
}

interface BarcodeScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  initialMode?: 'single' | 'continuous';
  continuousItems?: ContinuousScanEntry[];
  onContinuousDetected?: (code: string) => void;
  onUpdateContinuousQty?: (barcode: string, qty: number) => void;
  onRemoveContinuousItem?: (barcode: string) => void;
  onClearContinuous?: () => void;
  onSaveContinuous?: () => Promise<void>;
  savingContinuous?: boolean;
  canSave?: boolean;
}

type FocusModeValue = 'continuous' | 'single-shot' | 'manual';

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  focusMode?: string[];
  focusDistance?: { min: number; max: number; step?: number };
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
  pointsOfInterest?: boolean;
}

interface ExtendedTrackSettings extends MediaTrackSettings {
  focusMode?: string;
  focusDistance?: number;
  zoom?: number;
  torch?: boolean;
}

interface ExtendedConstraintSet extends MediaTrackConstraintSet {
  focusMode?: FocusModeValue;
  focusDistance?: number;
  zoom?: number;
  torch?: boolean;
  pointsOfInterest?: Array<{ x: number; y: number }>;
}

interface NativeBarcodeResult {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect(source: ImageBitmapSource): Promise<NativeBarcodeResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
}

const SUPPORTED_BARCODE_FORMATS: BarcodeFormat[] = [
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
  BarcodeFormat.PDF_417,
];

const NATIVE_DETECTOR_FORMATS = [
  'ean_13',
  'ean_8',
  'code_128',
  'code_39',
  'code_93',
  'upc_a',
  'upc_e',
  'itf',
  'codabar',
  'qr_code',
  'data_matrix',
  'pdf417',
];

function createConfiguredReader(): BrowserMultiFormatReader {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.TRY_HARDER, true);
  hints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_BARCODE_FORMATS);
  return new BrowserMultiFormatReader(hints, {
    delayBetweenScanAttempts: 110,
    delayBetweenScanSuccess: 300,
  });
}

function getNativeBarcodeDetector(): BarcodeDetectorInstance | null {
  try {
    const ctor = (
      window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }
    ).BarcodeDetector;
    if (!ctor) return null;
    return new ctor({ formats: NATIVE_DETECTOR_FORMATS });
  } catch {
    return null;
  }
}

/**
 * Computes a fast Laplacian edge-sharpness score (0-100) on a canvas
 * and optionally applies contrast stretching + 3x3 unsharp sharpening
 * to make soft close-up barcode edges crisper for decoding.
 */
function analyzeAndSharpenCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  applySharpen: boolean
): number {
  const imgData = ctx.getImageData(0, 0, width, height);
  const src = imgData.data;
  const totalPixels = width * height;
  if (totalPixels === 0) return 0;

  const luma = new Uint8Array(totalPixels);
  let minLum = 255;
  let maxLum = 0;

  for (let i = 0, p = 0; i < src.length; i += 4, p += 1) {
    // Rec. 601 luminance
    const y = (src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29) >> 8;
    luma[p] = y;
    if (y < minLum) minLum = y;
    if (y > maxLum) maxLum = y;
  }

  // Laplacian variance sampled on center band for focus quality score
  const yStart = Math.max(1, Math.floor(height * 0.2));
  const yEnd = Math.min(height - 1, Math.ceil(height * 0.8));
  const xStart = Math.max(1, Math.floor(width * 0.1));
  const xEnd = Math.min(width - 1, Math.ceil(width * 0.9));

  let lapSum = 0;
  let lapSqSum = 0;
  let count = 0;

  for (let y = yStart; y < yEnd; y += 2) {
    const row = y * width;
    for (let x = xStart; x < xEnd; x += 2) {
      const idx = row + x;
      const lap =
        luma[idx - width] +
        luma[idx + width] +
        luma[idx - 1] +
        luma[idx + 1] -
        4 * luma[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      count += 1;
    }
  }

  const mean = count > 0 ? lapSum / count : 0;
  const variance = count > 0 ? Math.max(0, lapSqSum / count - mean * mean) : 0;
  const sharpnessScore = Math.min(100, Math.round((Math.sqrt(variance) / 38) * 100));

  if (!applySharpen) {
    return sharpnessScore;
  }

  // Contrast stretch + unsharp boost (stronger when frame is soft)
  const range = Math.max(24, maxLum - minLum);
  const scale = 255 / range;
  const sharpenStrength = sharpnessScore < 45 ? 1.45 : 0.95;

  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < height; y += 1) {
    const yUp = Math.max(0, y - 1);
    const yDown = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const xLeft = Math.max(0, x - 1);
      const xRight = Math.min(width - 1, x + 1);
      const p = y * width + x;

      const center = (luma[p] - minLum) * scale;
      const avgNeighbor =
        ((luma[yUp * width + x] - minLum) * scale +
          (luma[yDown * width + x] - minLum) * scale +
          (luma[y * width + xLeft] - minLum) * scale +
          (luma[y * width + xRight] - minLum) * scale) *
        0.25;

      const val = Math.max(
        0,
        Math.min(255, Math.round(center + (center - avgNeighbor) * sharpenStrength))
      );
      const o = p * 4;
      out[o] = val;
      out[o + 1] = val;
      out[o + 2] = val;
      out[o + 3] = 255;
    }
  }

  imgData.data.set(out);
  ctx.putImageData(imgData, 0, 0);
  return sharpnessScore;
}

function playScanBeep() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1480, ctx.currentTime);
    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.13);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
    osc.onended = () => {
      void ctx.close();
    };
  } catch {
    // Ignore audio errors when autoplay/audio context is blocked
  }
}

export function BarcodeScannerModal({
  isOpen,
  onClose,
  onDetected,
  initialMode = 'single',
  continuousItems = [],
  onContinuousDetected,
  onUpdateContinuousQty,
  onRemoveContinuousItem,
  onClearContinuous,
  onSaveContinuous,
  savingContinuous = false,
  canSave = false,
}: BarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const roiCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const lastSuccessAtRef = useRef<number>(Date.now());
  const lastRefocusAtRef = useRef<number>(0);
  const prevSharpnessRef = useRef<number>(0);
  const isSweepRunningRef = useRef<boolean>(false);
  const isClosedRef = useRef<boolean>(false);
  const flashTimerRef = useRef<number | null>(null);
  const tapTimerRef = useRef<number | null>(null);
  const refocusTimerRef = useRef<number | null>(null);

  const [mode, setMode] = useState<'single' | 'continuous'>(initialMode);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [justScannedCode, setJustScannedCode] = useState<string | null>(null);

  // Camera focus, macro, zoom, torch, and device capabilities
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [requestedDeviceId, setRequestedDeviceId] = useState<string>('');
  const [activeDeviceId, setActiveDeviceId] = useState<string>('');
  const [autoMacroFocus, setAutoMacroFocus] = useState(true);
  const [focusStatus, setFocusStatus] = useState<'focusing' | 'sharp' | 'soft'>('focusing');
  const [sharpnessScore, setSharpnessScore] = useState<number>(0);
  const [refocusing, setRefocusing] = useState(false);
  const [tapPoint, setTapPoint] = useState<{ x: number; y: number } | null>(null);

  const [supportsContinuousAf, setSupportsContinuousAf] = useState(false);
  const [supportsSingleShotAf, setSupportsSingleShotAf] = useState(false);
  const [supportsManualAf, setSupportsManualAf] = useState(false);
  const [supportsPointsOfInterest, setSupportsPointsOfInterest] = useState(false);
  const [focusDistRange, setFocusDistRange] = useState<{
    min: number;
    max: number;
    step: number;
  } | null>(null);
  const [focusDistance, setFocusDistance] = useState<number | null>(null);
  const [manualFocusActive, setManualFocusActive] = useState(false);

  const [zoomRange, setZoomRange] = useState<{
    min: number;
    max: number;
    step: number;
  } | null>(null);
  const [zoomValue, setZoomValue] = useState<number>(1);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // Refs to avoid restarting the camera when callbacks/toggles change
  const modeRef = useRef(mode);
  const soundEnabledRef = useRef(soundEnabled);
  const autoMacroFocusRef = useRef(autoMacroFocus);
  const manualFocusActiveRef = useRef(manualFocusActive);
  const supportsContinuousAfRef = useRef(supportsContinuousAf);
  const supportsSingleShotAfRef = useRef(supportsSingleShotAf);
  const supportsManualAfRef = useRef(supportsManualAf);
  const supportsPointsOfInterestRef = useRef(supportsPointsOfInterest);
  const focusDistRangeRef = useRef(focusDistRange);
  const onDetectedRef = useRef(onDetected);
  const onCloseRef = useRef(onClose);
  const onContinuousDetectedRef = useRef(onContinuousDetected);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    autoMacroFocusRef.current = autoMacroFocus;
  }, [autoMacroFocus]);

  useEffect(() => {
    manualFocusActiveRef.current = manualFocusActive;
  }, [manualFocusActive]);

  useEffect(() => {
    supportsContinuousAfRef.current = supportsContinuousAf;
    supportsSingleShotAfRef.current = supportsSingleShotAf;
    supportsManualAfRef.current = supportsManualAf;
    supportsPointsOfInterestRef.current = supportsPointsOfInterest;
    focusDistRangeRef.current = focusDistRange;
  }, [
    supportsContinuousAf,
    supportsSingleShotAf,
    supportsManualAf,
    supportsPointsOfInterest,
    focusDistRange,
  ]);

  useEffect(() => {
    onDetectedRef.current = onDetected;
    onCloseRef.current = onClose;
    onContinuousDetectedRef.current = onContinuousDetected;
  }, [onDetected, onClose, onContinuousDetected]);

  useEffect(() => {
    if (isOpen) {
      isClosedRef.current = false;
      isSweepRunningRef.current = false;
      setRefocusing(false);
      setMode(initialMode);
      setJustScannedCode(null);
      setCameraError(null);
      setTorchOn(false);
      setManualFocusActive(false);
      lastScanRef.current = { code: '', at: 0 };
      lastSuccessAtRef.current = Date.now();
    } else {
      isClosedRef.current = true;
    }
  }, [isOpen, initialMode]);

  const applyTrackConstraints = useCallback(async (patch: ExtendedConstraintSet) => {
    const track = trackRef.current;
    if (!track || track.readyState !== 'live') return false;
    try {
      await track.applyConstraints({
        advanced: [patch as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      try {
        await track.applyConstraints(patch as MediaTrackConstraints);
        return true;
      } catch {
        return false;
      }
    }
  }, []);

  const measureCurrentVideoSharpness = useCallback((): number => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      return 0;
    }
    let canvas = roiCanvasRef.current;
    if (!canvas) {
      canvas = document.createElement('canvas');
      roiCanvasRef.current = canvas;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const roiW = Math.max(240, Math.round(vw * 0.72));
    const roiH = Math.max(120, Math.round(vh * 0.36));
    const sx = Math.max(0, Math.round((vw - roiW) * 0.5));
    const sy = Math.max(0, Math.round((vh - roiH) * 0.5));

    const targetW = Math.min(640, roiW);
    const targetH = Math.max(120, Math.round((targetW / roiW) * roiH));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 0;
    ctx.drawImage(video, sx, sy, roiW, roiH, 0, 0, targetW, targetH);
    return analyzeAndSharpenCanvas(ctx, targetW, targetH, false);
  }, []);

  /**
   * Nudges the camera AF motor or performs a close-up focusDistance sweep
   * when moving a barcode close to the lens.
   */
  const triggerRefocus = useCallback(
    async (point: { x: number; y: number } = { x: 0.5, y: 0.5 }, allowSweep = false) => {
      const track = trackRef.current;
      if (!track || track.readyState !== 'live' || isSweepRunningRef.current) return;

      lastRefocusAtRef.current = Date.now();
      setRefocusing(true);
      setFocusStatus('focusing');

      try {
        if (supportsPointsOfInterestRef.current) {
          await applyTrackConstraints({ pointsOfInterest: [point] });
        }

        // 1. Hardware single-shot -> continuous pulse forces AF re-acquisition on close subjects
        if (supportsSingleShotAfRef.current) {
          await applyTrackConstraints({
            focusMode: 'single-shot',
            ...(supportsPointsOfInterestRef.current ? { pointsOfInterest: [point] } : {}),
          });
          await new Promise((resolve) => {
            refocusTimerRef.current = window.setTimeout(resolve, 180);
          });
          if (supportsContinuousAfRef.current && !manualFocusActiveRef.current) {
            await applyTrackConstraints({
              focusMode: 'continuous',
              ...(supportsPointsOfInterestRef.current ? { pointsOfInterest: [point] } : {}),
            });
          }
        } else if (supportsContinuousAfRef.current && !manualFocusActiveRef.current) {
          await applyTrackConstraints({
            focusMode: 'continuous',
            ...(supportsPointsOfInterestRef.current ? { pointsOfInterest: [point] } : {}),
          });
        }

        // 2. If manual macro focusDistance sweep is requested/supported and frame is soft
        const distRange = focusDistRangeRef.current;
        if (allowSweep && supportsManualAfRef.current && distRange && distRange.max > distRange.min) {
          isSweepRunningRef.current = true;
          const span = distRange.max - distRange.min;
          // Bias toward close-up / macro range (0% to 55% of focusDistance range)
          const candidates = [0.02, 0.1, 0.18, 0.28, 0.4, 0.55].map((ratio) =>
            Number((distRange.min + span * ratio).toFixed(3))
          );

          let bestDist = candidates[1];
          let bestScore = -1;

          for (const dist of candidates) {
            if (isClosedRef.current || track.readyState !== 'live') break;
            const ok = await applyTrackConstraints({
              focusMode: 'manual',
              focusDistance: dist,
            });
            if (!ok) break;
            await new Promise((resolve) => window.setTimeout(resolve, 130));
            const score = measureCurrentVideoSharpness();
            if (score > bestScore) {
              bestScore = score;
              bestDist = dist;
            }
          }

          if (!isClosedRef.current && track.readyState === 'live') {
            if (bestScore >= 32) {
              await applyTrackConstraints({
                focusMode: 'manual',
                focusDistance: bestDist,
              });
              setFocusDistance(bestDist);
              setManualFocusActive(true);
            } else if (supportsContinuousAfRef.current) {
              await applyTrackConstraints({ focusMode: 'continuous' });
              setManualFocusActive(false);
            }
          }
          isSweepRunningRef.current = false;
        }
      } finally {
        isSweepRunningRef.current = false;
        if (!isClosedRef.current) {
          setRefocusing(false);
        }
      }
    },
    [applyTrackConstraints, measureCurrentVideoSharpness]
  );

  const handleCodeDetected = useCallback((rawCode: string) => {
    const code = rawCode.trim();
    if (!code || isClosedRef.current) return;

    lastSuccessAtRef.current = Date.now();

    if (modeRef.current === 'single') {
      isClosedRef.current = true;
      if (soundEnabledRef.current) playScanBeep();
      controlsRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      onDetectedRef.current(code);
      onCloseRef.current();
      return;
    }

    const now = Date.now();
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1600) {
      return;
    }
    lastScanRef.current = { code, at: now };

    if (soundEnabledRef.current) playScanBeep();
    setJustScannedCode(code);
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setJustScannedCode(null);
    }, 900);

    onContinuousDetectedRef.current?.(code);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      controlsRef.current?.stop();
      controlsRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      trackRef.current = null;
      return;
    }

    let cancelled = false;
    let roiIntervalId: number | null = null;
    let roiBusy = false;

    const streamReader = createConfiguredReader();
    const roiReader = createConfiguredReader();
    const nativeDetector = getNativeBarcodeDetector();

    async function acquireStream(): Promise<MediaStream> {
      const hdConstraints: MediaTrackConstraints = {
        ...(requestedDeviceId
          ? { deviceId: { exact: requestedDeviceId } }
          : { facingMode: { ideal: 'environment' } }),
        width: { ideal: 1920, min: 640 },
        height: { ideal: 1080, min: 480 },
        frameRate: { ideal: 30, min: 15 },
      };

      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: hdConstraints,
        });
      } catch {
        return navigator.mediaDevices.getUserMedia({
          audio: false,
          video: requestedDeviceId
            ? { deviceId: { exact: requestedDeviceId } }
            : { facingMode: { ideal: 'environment' } },
        });
      }
    }

    async function startCamera() {
      setCameraError(null);
      setScanning(true);
      setFocusStatus('focusing');

      try {
        const videoEl = videoRef.current;
        if (!videoEl) return;

        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Trình duyệt không hỗ trợ truy cập Camera.');
        }

        const stream = await acquireStream();
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        // Refresh camera list once permission is granted
        try {
          const allDevices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
          if (!cancelled) {
            setDevices(videoInputs);
            const activeTrack = stream.getVideoTracks()[0];
            const currentDevId = activeTrack?.getSettings().deviceId;
            if (currentDevId) {
              setActiveDeviceId(currentDevId);
            }
          }
        } catch {
          // Ignore device enumeration issues
        }

        const videoTrack = stream.getVideoTracks()[0] ?? null;
        trackRef.current = videoTrack;

        if (videoTrack) {
          const caps = (
            typeof videoTrack.getCapabilities === 'function'
              ? videoTrack.getCapabilities()
              : {}
          ) as ExtendedTrackCapabilities;
          const settings = (
            typeof videoTrack.getSettings === 'function'
              ? videoTrack.getSettings()
              : {}
          ) as ExtendedTrackSettings;

          const modes = Array.isArray(caps.focusMode) ? caps.focusMode : [];
          const hasCont = modes.includes('continuous');
          const hasSingle = modes.includes('single-shot');
          const hasManual = modes.includes('manual');
          const hasPoi = Boolean(caps.pointsOfInterest);

          setSupportsContinuousAf(hasCont);
          setSupportsSingleShotAf(hasSingle);
          setSupportsManualAf(hasManual);
          setSupportsPointsOfInterest(hasPoi);

          if (caps.focusDistance && caps.focusDistance.max > caps.focusDistance.min) {
            setFocusDistRange({
              min: caps.focusDistance.min,
              max: caps.focusDistance.max,
              step: caps.focusDistance.step || 0.05,
            });
            setFocusDistance(settings.focusDistance ?? caps.focusDistance.min);
          } else {
            setFocusDistRange(null);
            setFocusDistance(null);
          }

          if (caps.zoom && caps.zoom.max > caps.zoom.min) {
            setZoomRange({
              min: caps.zoom.min,
              max: caps.zoom.max,
              step: caps.zoom.step || 0.1,
            });
            setZoomValue(settings.zoom ?? caps.zoom.min);
          } else {
            setZoomRange(null);
            setZoomValue(1);
          }

          setTorchSupported(Boolean(caps.torch));

          // Immediately configure continuous autofocus + center point of interest
          const initialPatch: ExtendedConstraintSet = {};
          if (hasCont) initialPatch.focusMode = 'continuous';
          if (hasPoi) initialPatch.pointsOfInterest = [{ x: 0.5, y: 0.5 }];
          if (Object.keys(initialPatch).length > 0) {
            await applyTrackConstraints(initialPatch);
          }
        }

        const controls = await streamReader.decodeFromStream(
          stream,
          videoEl,
          (result) => {
            if (!result || cancelled) return;
            handleCodeDetected(result.getText());
          }
        );

        if (cancelled) {
          controls.stop();
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        controlsRef.current = controls;

        // Secondary ROI Sharpness Analyzer + Auto-Refocus + Sharpened Barcode Decoder Loop
        roiIntervalId = window.setInterval(async () => {
          if (cancelled || roiBusy || isClosedRef.current) return;
          const v = videoRef.current;
          if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;

          roiBusy = true;
          try {
            let canvas = roiCanvasRef.current;
            if (!canvas) {
              canvas = document.createElement('canvas');
              roiCanvasRef.current = canvas;
            }

            const vw = v.videoWidth;
            const vh = v.videoHeight;
            const roiW = Math.max(240, Math.round(vw * 0.78));
            const roiH = Math.max(120, Math.round(vh * 0.38));
            const sx = Math.max(0, Math.round((vw - roiW) * 0.5));
            const sy = Math.max(0, Math.round((vh - roiH) * 0.5));

            const targetW = Math.min(720, roiW);
            const targetH = Math.max(120, Math.round((targetW / roiW) * roiH));
            if (canvas.width !== targetW || canvas.height !== targetH) {
              canvas.width = targetW;
              canvas.height = targetH;
            }

            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return;
            ctx.drawImage(v, sx, sy, roiW, roiH, 0, 0, targetW, targetH);

            // Compute sharpness & enhance barcode edge contrast when autoMacroFocus is active
            const score = analyzeAndSharpenCanvas(
              ctx,
              targetW,
              targetH,
              autoMacroFocusRef.current
            );

            if (!cancelled) {
              setSharpnessScore(score);
              setFocusStatus((prev) => {
                if (isSweepRunningRef.current) return 'focusing';
                if (score >= 42) return 'sharp';
                if (score < 26) return 'soft';
                return prev === 'sharp' ? 'sharp' : 'soft';
              });
            }

            // Adaptive Auto-Refocus when bringing barcode close causes sudden blur or scan stall
            const now = Date.now();
            const suddenBlurDrop = prevSharpnessRef.current - score >= 14 && score < 38;
            const scanStalledSoft =
              now - lastSuccessAtRef.current > 1400 && score < 38;
            prevSharpnessRef.current = score;

            if (
              autoMacroFocusRef.current &&
              !manualFocusActiveRef.current &&
              !isSweepRunningRef.current &&
              now - lastRefocusAtRef.current > 2400 &&
              (suddenBlurDrop || scanStalledSoft)
            ) {
              const shouldSweepMacro =
                supportsManualAfRef.current &&
                Boolean(focusDistRangeRef.current) &&
                now - lastSuccessAtRef.current > 2600 &&
                score < 28;
              void triggerRefocus({ x: 0.5, y: 0.5 }, shouldSweepMacro);
            }

            // Try Native BarcodeDetector on the sharpened center ROI first
            if (nativeDetector) {
              try {
                const detected = await nativeDetector.detect(canvas);
                const firstVal = detected.find((d) => d.rawValue?.trim())?.rawValue;
                if (firstVal && !cancelled) {
                  handleCodeDetected(firstVal);
                  return;
                }
              } catch {
                // Fall back cleanly to ZXing ROI canvas decode
              }
            }

            // Try ZXing TRY_HARDER decode on the sharpened center ROI canvas
            if (autoMacroFocusRef.current) {
              try {
                const roiRes = roiReader.decodeFromCanvas(canvas);
                if (roiRes && !cancelled) {
                  handleCodeDetected(roiRes.getText());
                }
              } catch {
                // NotFoundException on frame is expected while aiming
              }
            }
          } finally {
            roiBusy = false;
          }
        }, 160);
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err instanceof Error
              ? `Không thể truy cập camera (${err.message}). Bạn có thể tải ảnh mã vạch hoặc dùng máy quét USB.`
              : 'Không thể khởi động camera. Vui lòng cấp quyền camera hoặc tải ảnh mã vạch.'
          );
          setScanning(false);
        }
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      if (roiIntervalId) window.clearInterval(roiIntervalId);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
      if (refocusTimerRef.current) window.clearTimeout(refocusTimerRef.current);
      controlsRef.current?.stop();
      controlsRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      trackRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [isOpen, requestedDeviceId, applyTrackConstraints, handleCodeDetected, triggerRefocus]);

  const handleViewfinderTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if (cameraError || !scanning) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / rect.height));
    setTapPoint({ x: x * 100, y: y * 100 });
    if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
    tapTimerRef.current = window.setTimeout(() => {
      setTapPoint(null);
    }, 900);
    setManualFocusActive(false);
    void triggerRefocus({ x, y }, false);
  };

  const handleZoomChange = async (nextZoom: number) => {
    if (!zoomRange) return;
    const clamped = Math.max(zoomRange.min, Math.min(zoomRange.max, nextZoom));
    setZoomValue(clamped);
    await applyTrackConstraints({ zoom: clamped });
  };

  const handleManualFocusDistanceChange = async (nextDist: number) => {
    if (!focusDistRange) return;
    const clamped = Math.max(focusDistRange.min, Math.min(focusDistRange.max, nextDist));
    setManualFocusActive(true);
    setFocusDistance(clamped);
    await applyTrackConstraints({
      focusMode: 'manual',
      focusDistance: clamped,
    });
  };

  const handleReturnToAutoFocus = async () => {
    setManualFocusActive(false);
    setAutoMacroFocus(true);
    await triggerRefocus({ x: 0.5, y: 0.5 }, false);
  };

  const handleToggleTorch = async () => {
    if (!torchSupported) return;
    const next = !torchOn;
    const ok = await applyTrackConstraints({ torch: next });
    if (ok) setTorchOn(next);
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCameraError(null);
    const reader = createConfiguredReader();
    const url = URL.createObjectURL(file);
    try {
      const result = await reader.decodeFromImageUrl(url);
      const code = result.getText().trim();
      if (code) {
        if (soundEnabled) playScanBeep();
        if (mode === 'continuous') {
          setJustScannedCode(code);
          onContinuousDetected?.(code);
        } else {
          onDetected(code);
          onClose();
        }
        return;
      }
    } catch {
      // Retry with client-side contrast/unsharp enhancement for soft close-up photos
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load failed'));
          el.src = url;
        });
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || 640) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || 480) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          analyzeAndSharpenCanvas(ctx, w, h, true);
          const sharpenedResult = reader.decodeFromCanvas(canvas);
          const code = sharpenedResult.getText().trim();
          if (code) {
            if (soundEnabled) playScanBeep();
            if (mode === 'continuous') {
              setJustScannedCode(code);
              onContinuousDetected?.(code);
            } else {
              onDetected(code);
              onClose();
            }
            return;
          }
        }
      } catch {
        // Fall through to error message
      }
      setCameraError(
        'Không nhận diện được mã vạch từ hình ảnh này. Vui lòng thử ảnh rõ nét hơn.'
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  if (!isOpen) return null;

  const totalContinuousQty = continuousItems.reduce((sum, item) => sum + item.quantity, 0);
  const zoomPresets = zoomRange
    ? [1, 1.5, 2].filter((z) => z >= zoomRange.min && z <= zoomRange.max)
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-700">
              <Camera className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold tracking-tight text-slate-900">
                Quét mã vạch bằng Camera
              </h3>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
              <button
                type="button"
                onClick={() => setMode('single')}
                className={`rounded-md px-2.5 py-1 transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  mode === 'single'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Quét 1 lần
              </button>
              <button
                type="button"
                onClick={() => setMode('continuous')}
                className={`rounded-md px-2.5 py-1 transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  mode === 'continuous'
                    ? 'bg-white text-sky-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Quét liên tục
              </button>
            </div>

            <button
              type="button"
              onClick={() => setSoundEnabled((prev) => !prev)}
              className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
              title={soundEnabled ? 'Tắt âm báo quét' : 'Bật âm báo quét'}
              aria-label={soundEnabled ? 'Tắt âm báo quét' : 'Bật âm báo quét'}
            >
              {soundEnabled ? (
                <Volume2 className="h-4 w-4 text-sky-700" />
              ) : (
                <VolumeX className="h-4 w-4 text-slate-400" />
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
              aria-label="Đóng"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="space-y-4 overflow-y-auto p-5">
          {/* Camera Viewfinder with Tap-to-Focus + Red Scan Alignment Line */}
          <div
            onClick={handleViewfinderTap}
            className="relative aspect-video w-full cursor-crosshair overflow-hidden rounded-xl border border-slate-200 bg-slate-950 select-none"
            title="Chạm vào khung hình để lấy nét tại điểm đó"
          >
            <video
              ref={videoRef}
              className="h-full w-full object-cover"
              muted
              playsInline
            />

            {/* Top-Right Live Focus / Sharpness Readout */}
            {!cameraError && scanning && (
              <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-md bg-slate-950/75 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
                <span
                  className={`h-2 w-2 rounded-full ${
                    refocusing || focusStatus === 'focusing'
                      ? 'animate-pulse bg-amber-400'
                      : focusStatus === 'sharp'
                        ? 'bg-emerald-400'
                        : 'bg-sky-400'
                  }`}
                />
                <span>
                  {refocusing
                    ? 'Đang điều chỉnh nét...'
                    : focusStatus === 'sharp'
                      ? `Rõ nét · ${sharpnessScore}%`
                      : `Đang lấy nét cận cảnh · ${sharpnessScore}%`}
                </span>
                {zoomValue > 1.05 && (
                  <span className="ml-1 font-mono text-sky-300">
                    {zoomValue.toFixed(1)}x
                  </span>
                )}
              </div>
            )}

            {/* Tap-to-Focus Target Ring */}
            {tapPoint && (
              <div
                style={{ left: `${tapPoint.x}%`, top: `${tapPoint.y}%` }}
                className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2"
              >
                <div className="h-12 w-12 animate-ping rounded-full border-2 border-amber-400/75" />
                <div className="absolute inset-1 rounded-full border-2 border-amber-300" />
              </div>
            )}

            {/* Reticle + Red Scan Line */}
            {!cameraError && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <div
                  className={`relative h-32 w-72 max-w-[82%] rounded border transition-colors duration-150 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] ${
                    justScannedCode
                      ? 'border-sky-400 ring-2 ring-sky-400/50'
                      : refocusing
                        ? 'border-amber-300/90'
                        : scanning
                          ? 'border-white/50'
                          : 'border-slate-500/40'
                  }`}
                >
                  {/* Four Corner Markers */}
                  <span className="absolute -left-0.5 -top-0.5 h-4 w-4 border-l-2 border-t-2 border-white" />
                  <span className="absolute -right-0.5 -top-0.5 h-4 w-4 border-r-2 border-t-2 border-white" />
                  <span className="absolute -bottom-0.5 -left-0.5 h-4 w-4 border-b-2 border-l-2 border-white" />
                  <span className="absolute -bottom-0.5 -right-0.5 h-4 w-4 border-b-2 border-r-2 border-white" />

                  {/* Steady Center Red Scan Alignment Line */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-x-2 top-1/2 flex -translate-y-1/2 items-center"
                  >
                    <span className="h-2.5 w-0.5 bg-red-500" />
                    <div className="h-[2px] flex-1 bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.95)]" />
                    <span className="h-2.5 w-0.5 bg-red-500" />
                  </div>

                  {/* Subtle Laser Sweep */}
                  {scanning && (
                    <div
                      aria-hidden="true"
                      className="animate-scan-laser absolute inset-x-3 top-1/2 h-px bg-red-400/80"
                    />
                  )}
                </div>

                <p className="relative z-10 mt-3 rounded-md bg-slate-950/75 px-2.5 py-1 text-xs font-medium text-white">
                  Căn mã vạch vào vạch đỏ · Chạm vào màn hình để lấy nét cận cảnh
                </p>
              </div>
            )}

            {/* Instant Capture Feedback */}
            {justScannedCode && mode === 'continuous' && (
              <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-md bg-sky-700 px-2.5 py-1 text-xs font-medium text-white shadow">
                <Check className="h-3.5 w-3.5" />
                <span className="font-mono">{justScannedCode}</span>
              </div>
            )}
          </div>

          {/* Camera Autofocus, Zoom & Lens Controls */}
          {!cameraError && (
            <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAutoMacroFocus((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      autoMacroFocus
                        ? 'border-sky-700/25 bg-sky-50 text-sky-800'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                    title="Tự động điều chỉnh độ nét và tăng tương phản khi đưa gần mã vạch"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Tự động nét cận cảnh: {autoMacroFocus ? 'Bật' : 'Tắt'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setManualFocusActive(false);
                      void triggerRefocus(
                        { x: 0.5, y: 0.5 },
                        supportsManualAf && Boolean(focusDistRange)
                      );
                    }}
                    disabled={refocusing}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                    title="Kích hoạt lấy nét lại vào tâm khung quét"
                  >
                    <Crosshair className={`h-3.5 w-3.5 text-sky-700 ${refocusing ? 'animate-spin' : ''}`} />
                    <span>{refocusing ? 'Đang lấy nét...' : 'Lấy nét lại'}</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {zoomPresets.length > 1 && (
                    <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-1 text-xs">
                      <ZoomIn className="h-3.5 w-3.5 text-slate-400" />
                      {zoomPresets.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => void handleZoomChange(preset)}
                          className={`rounded px-1.5 py-0.5 font-mono text-xs font-medium transition-colors ${
                            Math.abs(zoomValue - preset) < 0.15
                              ? 'bg-sky-700 text-white'
                              : 'text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {preset}x
                        </button>
                      ))}
                    </div>
                  )}

                  {torchSupported && (
                    <button
                      type="button"
                      onClick={() => void handleToggleTorch()}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        torchOn
                          ? 'border-amber-300 bg-amber-50 text-amber-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                      title="Bật/tắt đèn flash hỗ trợ thiếu sáng"
                    >
                      <Flashlight className="h-3.5 w-3.5" />
                      <span>Đèn</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Camera Lens Switcher & Hardware Macro Focus Slider (shown when supported) */}
              {(devices.length > 1 || (supportsManualAf && focusDistRange)) && (
                <div className="flex flex-wrap items-center gap-3 border-t border-slate-200/70 pt-2.5">
                  {devices.length > 1 && (
                    <div className="flex min-w-[180px] flex-1 items-center gap-1.5">
                      <SwitchCamera className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <select
                        value={requestedDeviceId || activeDeviceId}
                        onChange={(e) => setRequestedDeviceId(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 focus:border-sky-600 focus:outline-none"
                        aria-label="Chọn ống kính camera"
                      >
                        {devices.map((d, idx) => (
                          <option key={d.deviceId || idx} value={d.deviceId}>
                            {d.label || `Camera ${idx + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {supportsManualAf && focusDistRange && focusDistance !== null && (
                    <div className="flex min-w-[200px] flex-1 items-center gap-2">
                      <Focus className="h-3.5 w-3.5 shrink-0 text-sky-700" />
                      <span className="text-xs font-medium text-slate-600 whitespace-nowrap">
                        Cự ly nét:
                      </span>
                      <input
                        type="range"
                        min={focusDistRange.min}
                        max={focusDistRange.max}
                        step={focusDistRange.step}
                        value={focusDistance}
                        onChange={(e) =>
                          void handleManualFocusDistanceChange(Number(e.target.value))
                        }
                        className="h-1.5 flex-1 cursor-pointer accent-sky-700"
                        aria-label="Điều chỉnh khoảng lấy nét cận cảnh"
                      />
                      {manualFocusActive && (
                        <button
                          type="button"
                          onClick={() => void handleReturnToAutoFocus()}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs font-medium text-sky-700 hover:bg-slate-100 whitespace-nowrap"
                        >
                          Auto
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {cameraError && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
              {cameraError}
            </div>
          )}

          {/* Continuous Mode Live List (Only Barcode & Quantity) */}
          {mode === 'continuous' && (
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/60">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-3.5 py-2.5">
                <div className="text-xs font-semibold text-slate-800">
                  Phiên quét liên tục ·{' '}
                  <span className="font-mono tabular-nums text-sky-700">
                    {continuousItems.length} mã
                  </span>{' '}
                  · Tổng SL:{' '}
                  <span className="font-mono tabular-nums text-slate-900">
                    {totalContinuousQty}
                  </span>
                </div>
                {continuousItems.length > 0 && onClearContinuous && (
                  <button
                    type="button"
                    onClick={onClearContinuous}
                    className="text-xs font-medium text-slate-500 transition-colors hover:text-red-600"
                  >
                    Xoá danh sách
                  </button>
                )}
              </div>

              {continuousItems.length === 0 ? (
                <div className="px-4 py-5 text-center text-xs text-slate-500">
                  Đưa từng mã vạch vào vạch đỏ để quét liên tục. Hệ thống chỉ lưu Mã vạch và Số lượng.
                </div>
              ) : (
                <div className="max-h-48 divide-y divide-slate-200/80 overflow-y-auto bg-white">
                  {continuousItems.map((entry) => (
                    <div
                      key={entry.barcode}
                      className="flex items-center justify-between gap-3 px-3.5 py-2 text-sm"
                    >
                      <span className="truncate font-mono text-xs font-semibold text-slate-900">
                        {entry.barcode}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateContinuousQty?.(
                              entry.barcode,
                              Math.max(1, entry.quantity - 1)
                            )
                          }
                          className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50"
                          aria-label="Giảm số lượng"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={1000000}
                          value={entry.quantity}
                          onChange={(e) =>
                            onUpdateContinuousQty?.(
                              entry.barcode,
                              Math.max(1, Number(e.target.value) || 1)
                            )
                          }
                          className="w-14 rounded-md border border-slate-200 px-1.5 py-1 text-center font-mono text-xs tabular-nums focus:border-sky-600 focus:outline-none"
                          aria-label={`Số lượng mã ${entry.barcode}`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateContinuousQty?.(entry.barcode, entry.quantity + 1)
                          }
                          className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50"
                          aria-label="Tăng số lượng"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveContinuousItem?.(entry.barcode)}
                          className="ml-1 rounded-md p-1 text-slate-400 hover:text-red-600"
                          title="Xoá mã này"
                          aria-label={`Xoá mã ${entry.barcode}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Footer Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0">
              <Upload className="h-4 w-4 text-slate-500" />
              <span>Quét từ file ảnh</span>
              <input
                type="file"
                accept="image/*"
                onChange={handleImageUpload}
                className="hidden"
              />
            </label>

            <div className="flex items-center gap-2">
              {mode === 'continuous' && canSave && continuousItems.length > 0 && onSaveContinuous && (
                <button
                  type="button"
                  onClick={() => void onSaveContinuous()}
                  disabled={savingContinuous}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Save className="h-4 w-4" />
                  <span>
                    {savingContinuous
                      ? 'Đang lưu...'
                      : `Lưu mã vạch & SL (${continuousItems.length})`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
