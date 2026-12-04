type NativeWindow = Window & {
  ReactNativeWebView?: { postMessage: (message: string) => void };
};

/** Detect the native bridge, not the device size or a URL parameter. */
export function isReactNativeWebView(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as NativeWindow).ReactNativeWebView?.postMessage === 'function';
}

export function postNativeMessage(type: 'CLOSE_PORTAL' | 'NATIVE_BACK_READY'): void {
  if (!isReactNativeWebView()) return;
  (window as NativeWindow).ReactNativeWebView!.postMessage(JSON.stringify({ type }));
}
