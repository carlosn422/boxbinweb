import { useEffect } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isReactNativeWebView, postNativeMessage } from '@/lib/nativeApp';
import { Button } from '@/components/ui/button';

export function NativeAppBackButton() {
  const { t } = useTranslation();
  const insideApp = isReactNativeWebView();
  useEffect(() => {
    if (insideApp) postNativeMessage('NATIVE_BACK_READY');
  }, [insideApp]);

  if (!insideApp) return null;
  return (
    <div className="native-app-navigation sticky top-0 z-40 bg-background px-3 py-1">
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 gap-1 px-2 text-sm"
        aria-label={t('nativePortal.backToApp')}
        onClick={() => postNativeMessage('CLOSE_PORTAL')}
      >
        <ChevronLeft aria-hidden="true" className="size-5" />
        {t('nativePortal.back')}
      </Button>
    </div>
  );
}
