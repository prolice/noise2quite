import { bootstrapApplication } from '@angular/platform-browser';
import { registerLocaleData } from '@angular/common';
import { LOCALE_ID, mergeApplicationConfig } from '@angular/core';
import { watchAddress } from './app/core/airport/airport-choice';
import { Language, Texts, locale, preferredLanguage, tr, useLanguage } from './app/core/i18n/i18n';

const LOADERS: Record<Exclude<Language, 'en'>, () => Promise<[Texts, unknown]>> = {
  fr: () => Promise.all([import('./app/core/i18n/fr').then(m => m.FR), import('@angular/common/locales/fr-BE').then(m => m.default)]),
  nl: () => Promise.all([import('./app/core/i18n/nl').then(m => m.NL), import('@angular/common/locales/nl-BE').then(m => m.default)]),
  de: () => Promise.all([import('./app/core/i18n/de').then(m => m.DE), import('@angular/common/locales/de-BE').then(m => m.default)]),
};

async function start(): Promise<void> {
  const asked = preferredLanguage();
  try {
    const [texts, data] = asked === 'en' ? [{}, (await import('@angular/common/locales/en-GB')).default] : await LOADERS[asked]();
    useLanguage(asked, texts);
    registerLocaleData(data);
  } catch (err) {   // English is in the code
    console.error(err);
  }
  const loading = document.querySelector('.n2q-spin-label');
  if (loading) loading.textContent = tr('Loading traffic data…');
  document.title = tr('Noise2Quite – Noise Map');

  // Only now: many texts of the site are read once, when its code is loaded.
  const [{ App }, { appConfig }] = await Promise.all([import('./app/app'), import('./app/app.config')]);
  watchAddress();
  await bootstrapApplication(App, mergeApplicationConfig(appConfig, { providers: [{ provide: LOCALE_ID, useFactory: () => locale() }] }));
}

start().catch(err => console.error(err));
