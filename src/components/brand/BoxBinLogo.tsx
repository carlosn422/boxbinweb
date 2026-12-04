import type { CSSProperties } from 'react';
import { BoxBinAiIcon } from '@/components/ai/BoxBinAiIcon';
import { cn } from '@/lib/utils';
import './brand.css';

/** The same badge, proportions and tilt as Binventory's BoxBinLogo. */
export function BoxBinLogo({ size = 36, className = '', upright = false }: {
  size?: number;
  className?: string;
  upright?: boolean;
}) {
  return (
    <span className={`boxbin-logo ${upright ? 'is-upright' : ''} ${className}`} style={{ '--logo-size': `${size}px` } as CSSProperties} aria-hidden="true">
      <BoxBinAiIcon size={Math.round(size * 0.66)} showSparkle={false} />
    </span>
  );
}

export function BoxBinBrand({ className = '', compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn('boxbin-wordmark inline-flex h-10', className)} role="img" aria-label="BoxBin">
      <span className="boxbin-logo-bounce"><BoxBinLogo size={40} /></span>
      {!compact && <span className="boxbin-wordmark-name">BoxBin</span>}
    </span>
  );
}
