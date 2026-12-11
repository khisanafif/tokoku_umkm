import React, { useMemo } from 'react';
import { barcodeBitsToRects, encodeBarcodeAuto } from '@tokoku/shared/barcode';

interface BarcodeSvgProps {
  code: string;
  height?: number;
  showText?: boolean;
  className?: string;
}

export function BarcodeSvg({
  code,
  height = 46,
  showText = true,
  className = '',
}: BarcodeSvgProps) {
  const { encoded, rects, totalModules } = useMemo(() => {
    const enc = encodeBarcodeAuto(code);
    const r = barcodeBitsToRects(enc.bits);
    const quietZone = 7;
    return {
      encoded: enc,
      rects: r,
      totalModules: enc.bits.length + quietZone * 2,
    };
  }, [code]);

  const quietZone = 7;

  return (
    <div className={`w-full bg-white ${className}`}>
      <svg
        role="img"
        aria-label={`Barcode ${encoded.symbology} ${encoded.value}`}
        viewBox={`0 0 ${totalModules} ${height}`}
        preserveAspectRatio="none"
        className="w-full block"
        style={{ height: `${height}px` }}
      >
        <rect x="0" y="0" width={totalModules} height={height} fill="#FFFFFF" />
        {rects.map((bar, idx) => (
          <rect
            key={`${bar.x}-${idx}`}
            x={bar.x + quietZone}
            y={2}
            width={bar.width}
            height={height - 4}
            fill="#000000"
          />
        ))}
      </svg>
      {showText && (
        <div className="text-[11px] font-mono font-semibold text-slate-900 text-center tracking-[0.12em] leading-tight pt-1 select-all">
          {encoded.displayText}
        </div>
      )}
    </div>
  );
}
