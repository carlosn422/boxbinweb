import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import translationEN from './locales/en/translation.json'
import translationES from './locales/es/translation.json'

const supported = value => value === 'en' || value === 'es' ? value : null
const appLanguage = () => window.ReactNativeWebView?.postMessage
  ? supported(window.__BOXBIN_APP_LANGUAGE__) : null
const handoffLanguage = ['/login-by-token', '/app-checkout'].includes(window.location.pathname)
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
window.addEventListener('boxbin:language-changed', () => {
  const language = appLanguage()
  if (language && language !== i18n.resolvedLanguage) void i18n.changeLanguage(language)
})

export default i18n
