import { useEffect, useState, type CSSProperties } from 'react';
import { useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { BoxBinLogo } from './BoxBinLogo';

/** Mirrors the mobile five-block drop, mascot landing and wordmark reveal. */
export function LaunchIntro({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const [played, setPlayed] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setPlayed(true), reduceMotion ? 0 : 1780);
    return () => window.clearTimeout(timer);
  }, [reduceMotion]);

  useEffect(() => {
    if (!played || !ready) return;
    const timer = window.setTimeout(() => setLeaving(true), reduceMotion ? 0 : 2000);
    return () => window.clearTimeout(timer);
  }, [played, ready, reduceMotion]);

  useEffect(() => {
    if (!leaving) return;
    // Timer also completes when CSS animations are disabled or the tab is hidden.
    const timer = window.setTimeout(onDone, reduceMotion ? 0 : 250);
    return () => window.clearTimeout(timer);
  }, [leaving, onDone, reduceMotion]);

  return (
    <div className={`boxbin-launch ${leaving ? 'is-leaving' : ''}`} role="status" aria-label={t('messages.loading')}>
      <div className="boxbin-launch-content">
        <div className="boxbin-launch-stack" aria-hidden="true">
          <div className="boxbin-launch-mascot"><BoxBinLogo size={124} upright /></div>
          {[[3, 4], [0, 1, 2]].map((row, index) => (
            <div className="boxbin-launch-row" key={index}>
              {row.map(i => <span className="boxbin-launch-block" key={i} style={{ '--drop-delay': `${i * 130}ms` } as CSSProperties} />)}
            </div>
          ))}
        </div>
        <div className="boxbin-launch-name">BoxBin</div>
        <div className="boxbin-launch-slogan">{t('brand.slogan')}</div>
      </div>
    </div>
  );
}
