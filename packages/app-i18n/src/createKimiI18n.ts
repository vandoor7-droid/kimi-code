import { createI18n, type I18n } from 'vue-i18n';
import en from './locales/en';
import zh from './locales/zh';

export const messages = (import.meta.env.DEV ? { en, zh } : { zh }) as { en: typeof en; zh: typeof zh };

export function detect(): 'zh' {
  return 'zh';
}

export type KimiI18n = I18n<typeof messages, {}, {}, string, false>;

export function createKimiI18n(opts: { locale?: string }): KimiI18n {
  const locale = import.meta.env.DEV && opts.locale === 'en' ? 'en' : 'zh';
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'zh',
    messages,
    warnHtmlMessage: false,
  });
}
