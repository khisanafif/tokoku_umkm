import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CheckCircle2, Keyboard, VideoOff, X } from 'lucide-react';
import { useModalEscape } from '../lib/formatInput';

interface BarcodeDetectorResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<BarcodeDetectorResult[]>;
}

type NativeBarcodeDetectorCtor = new (options?: {
  formats?: string[];
}) => NativeBarcodeDetector;

/**
 * Zero-dependency cashier scanner "beep" using Web Audio API.
 */
export function playCashierBeep(type: 'success' | 'error' = 'success'): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type === 'success' ? 'sine' : 'sawtooth';
    osc.frequency.setValueAtTime(type === 'success' ? 1480 : 320, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (type === 'success' ? 0.11 : 0.22));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (type === 'success' ? 0.12 : 0.23));
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 300);
  } catch {
    // Ignore audio errors on restricted autoplay devices
  }
}

interface CameraBarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  /** Called when a barcode is detected. Return optional notice text to show inside viewfinder. */
  onDetected: (code: string) => string | void;
  /** Keep scanner open after each scan (great for POS multi-item checkout). */
  continuous?: boolean;
  title?: string;
  subtitle?: string;
}

export function CameraBarcodeScannerModal({
  open,
  onClose,
  onDetected,
  continuous = false,
  title = 'Scan Barcode dengan Kamera HP',
  subtitle = 'Arahkan kamera belakang ke barcode kemasan atau stiker produk.',
}: CameraBarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useModalEscape(open, () => onCloseRef.current());

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [detectorSupported, setDetectorSupported] = useState<boolean>(true);
  const [cameraReady, setCameraReady] = useState(false);
  const [lastScannedBanner, setLastScannedBanner] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    if (!open) return;

    let stopped = false;
    let stream: MediaStream | null = null;
    let timerId: number | null = null;
    let idleTimeoutId: number | null = null;

    const releaseStream = () => {
      stopped = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (idleTimeoutId !== null) {
        window.clearTimeout(idleTimeoutId);
        idleTimeoutId = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        releaseStream();
        onCloseRef.current();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    setCameraError(null);
    setCameraReady(false);
    setLastScannedBanner(null);

    const DetectorCtor = (
      window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }
    ).BarcodeDetector;

    const hasNativeDetector = typeof DetectorCtor === 'function';
    setDetectorSupported(hasNativeDetector);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Browser ini tidak mengizinkan akses kamera (pastikan situs dibuka lewat HTTPS).'
      );
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      return;
    }

    const startCamera = async () => {
      try {
        // Battery-optimized resolution & framerate (640x480 @ 15fps is sharp for 1D/2D barcodes)
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 15, max: 20 },
          },
          audio: false,
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
          setCameraReady(true);
        }

        // Auto-stop camera after 90s idle to prevent battery drain if left open
        const resetIdleGuard = () => {
          if (idleTimeoutId !== null) window.clearTimeout(idleTimeoutId);
          idleTimeoutId = window.setTimeout(() => {
            releaseStream();
            setCameraReady(false);
            setCameraError('Kamera dimatikan otomatis setelah 90 detik tidak aktif untuk menghemat baterai. Tutup dan buka lagi jika ingin scan.');
          }, 90_000);
        };
        resetIdleGuard();

        if (!hasNativeDetector || !DetectorCtor) return;

        const detector = new DetectorCtor({
          formats: ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e', 'qr_code'],
        });

        const scanFrame = async () => {
          if (stopped) return;
          const v = videoRef.current;
          if (document.visibilityState === 'visible' && v && v.readyState >= 2) {
            try {
              const results = await detector.detect(v);
              const raw = results.find((r) => r.rawValue && r.rawValue.trim())?.rawValue?.trim();
              if (raw) {
                const now = Date.now();
                const isSameRecent =
                  lastCodeRef.current.code === raw && now - lastCodeRef.current.at < 1400;
                if (!isSameRecent) {
                  resetIdleGuard();
                  lastCodeRef.current = { code: raw, at: now };
                  const feedback = onDetectedRef.current(raw);
                  if (!continuous) {
                    playCashierBeep('success');
                  }
                  setLastScannedBanner(feedback || `Terdeteksi: ${raw}`);
                  if (!continuous) {
                    releaseStream();
                    onCloseRef.current();
                    return;
                  }
                }
              }
            } catch {
              // Ignore transient frame decode error
            }
          }
          if (!stopped) {
            timerId = window.setTimeout(() => {
              void scanFrame();
            }, 350);
          }
        };

        void scanFrame();
      } catch (err) {
        if (stopped) return;
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Izin kamera ditolak. Aktifkan izin kamera di pengaturan browser HP Anda.'
            : 'Kamera tidak ditemukan atau sedang dipakai aplikasi lain.';
        setCameraError(msg);
      }
    };

    void startCamera();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      releaseStream();
    };
  }, [open, continuous]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualCode.trim();
    if (!clean) return;
    const feedback = onDetectedRef.current(clean);
    if (!continuous) {
      playCashierBeep('success');
    }
    setLastScannedBanner(feedback || `Kode dimasukkan: ${clean}`);
    setManualCode('');
    if (!continuous) {
      onCloseRef.current();
    }
  };

  const modal = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-scanner-title"
    >
      <div className="bg-slate-900 text-white border border-slate-700 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-teal-500/20 text-teal-300 flex items-center justify-center shrink-0">
              <Camera className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 id="camera-scanner-title" className="text-sm font-bold text-white truncate">
                {title}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup kamera scanner"
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Camera Viewfinder */}
        <div className="relative bg-black aspect-[4/3] w-full flex items-center justify-center overflow-hidden">
          {cameraError ? (
            <div className="p-6 text-center space-y-2.5">
              <VideoOff className="w-10 h-10 text-amber-400 mx-auto" />
              <p className="text-xs text-slate-200 leading-relaxed">{cameraError}</p>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              {/* Scanning reticle frame */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-8">
                <div className="relative w-full max-w-[260px] h-28 rounded-xl border-2 border-teal-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]">
                  <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 h-0.5 bg-emerald-400/90" />
                </div>
              </div>
              {!cameraReady && (
                <div className="absolute inset-0 bg-slate-950/70 flex items-center justify-center text-xs text-slate-300">
                  Menyalakan kamera belakang...
                </div>
              )}
            </>
          )}
        </div>

        {/* Status / Unsupported Detector Hint / Manual Fallback */}
        <div className="p-4 space-y-3 bg-slate-900">
          {lastScannedBanner && (
            <div className="flex items-center gap-2 text-xs text-emerald-200 bg-emerald-950/80 border border-emerald-700/60 rounded-xl px-3 py-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">{lastScannedBanner}</span>
            </div>
          )}

          {!detectorSupported && !cameraError && (
            <div className="text-[11px] text-amber-200 bg-amber-950/70 border border-amber-700/60 rounded-xl px-3 py-2 leading-relaxed">
              Browser ini belum mendukung deteksi barcode otomatis bawaan (gunakan <strong>Chrome Android / Edge</strong> untuk scan otomatis, atau ketik angka barcode di bawah).
            </div>
          )}

          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Keyboard className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Atau ketik angka barcode manual..."
                className="w-full pl-8 pr-3 py-2 text-xs font-mono bg-slate-800 text-white placeholder:text-slate-400 border border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
            <button
              type="submit"
              className="px-3.5 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-xl whitespace-nowrap"
            >
              Pakai
            </button>
          </form>

          {continuous && (
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-xl"
            >
              Selesai Scan &amp; Kembali ke Keranjang
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}
