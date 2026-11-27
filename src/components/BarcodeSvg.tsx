import { useEffect, useRef } from 'react';
import JsBarcode from 'jsbarcode';

interface BarcodeSvgProps {
  value: string;
  format?: 'CODE128' | 'EAN13';
  height?: number;
  width?: number;
  displayValue?: boolean;
  className?: string;
}

export function BarcodeSvg({
  value,
  format = 'CODE128',
  height = 42,
  width = 1.6,
  displayValue = true,
  className = '',
}: BarcodeSvgProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!svgRef.current || !value.trim()) return;
    const isValidEan13 = format === 'EAN13' && /^\d{12,13}$/.test(value.trim());
    const targetFormat = isValidEan13 ? 'EAN13' : 'CODE128';
    try {
      JsBarcode(svgRef.current, value.trim(), {
        format: targetFormat,
        height,
        width,
        displayValue,
        fontSize: 11,
        font: 'Roboto, sans-serif',
        margin: 4,
        background: '#ffffff',
        lineColor: '#0f172a',
      });
    } catch {
      try {
        JsBarcode(svgRef.current, value.trim(), {
          format: 'CODE128',
          height,
          width,
          displayValue,
          fontSize: 11,
          font: 'Roboto, sans-serif',
          margin: 4,
        });
      } catch {
        // Ignore unrenderable string
      }
    }
  }, [value, format, height, width, displayValue]);

  return <svg ref={svgRef} className={className} aria-label={`Mã vạch ${value}`} />;
}
