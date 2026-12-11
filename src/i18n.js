import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import translationEN from './locales/en/translation.json'
import translationES from './locales/es/translation.json'

const supported = value => typeof value === 'string' && /^(en|es)(?:[-_]|$)/i.test(value)
  ? value.slice(0, 2).toLowerCase() : null
const nativeBridge = () => typeof window.ReactNativeWebView?.postMessage === 'function'
const appLanguage = () => nativeBridge()
  ? supported(window.__BOXBIN_APP_LANGUAGE__) : null
const handoffLanguage = nativeBridge() || ['/login-by-token', '/app-checkout'].includes(window.location.pathname)
  ? supported(new URLSearchParams(window.location.search).get('lang')) : null
let savedLanguage = 'en'
try {
  // Retain the handoff language through redirects and payment authentication.
  if (handoffLanguage) localStorage.setItem('lang', handoffLanguage)
  savedLanguage = supported(localStorage.getItem('lang')) || 'en'
} catch { /* Storage restrictions must not prevent checkout from loading. */ }
const initialLanguage = appLanguage() || handoffLanguage || savedLanguage

const resources = {
  en: { translation: translationEN },
  es: { translation: translationES },
}

i18n
  .use(initReactI18next)
  .init({
    resources,
    lng: initialLanguage,
    supportedLngs: ['en', 'es'],
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
  })

document.documentElement.lang = initialLanguage
i18n.on('languageChanged', language => { document.documentElement.lang = language })

export function applyAppLanguage(value) {
  const language = supported(value)
  if (!language) return null
  // Persist the app's choice so a WebView reload/redirect cannot restore a
  // previous English web preference before the native script runs again.
  try { localStorage.setItem('lang', language) } catch { /* Private storage. */ }
  if (language !== i18n.resolvedLanguage) void i18n.changeLanguage(language)
  document.documentElement.lang = language
  return language
}

function syncNativeLanguage() {
  const language = appLanguage()
  if (language) applyAppLanguage(language)
  return !!language
}

let retryTimer
function recoverNativeLanguage() {
  clearTimeout(retryTimer)
  let attempts = 0
  const check = () => {
    // Android may inject the language before exposing ReactNativeWebView, or
    // before this module subscribes. Recover the value, not just the event.
    if (!syncNativeLanguage() && ++attempts < 40) retryTimer = setTimeout(check, 250)
  }
  check()
}
window.addEventListener('boxbin:language-changed', recoverNativeLanguage)
window.addEventListener('boxbin:native-payments-ready', recoverNativeLanguage)
window.addEventListener('pageshow', recoverNativeLanguage)
window.addEventListener('focus', recoverNativeLanguage)
recoverNativeLanguage()

export default i18n
