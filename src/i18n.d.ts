import type { i18n } from 'i18next';

declare const instance: i18n;
export function applyAppLanguage(value: unknown): 'en' | 'es' | null;
export default instance;
