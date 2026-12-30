import { Language, Texts, addTexts, language } from '../../../core/i18n/i18n';

const LOADERS: Record<Exclude<Language, 'en'>, () => Promise<Texts>> = {
  fr: () => import('./fr').then(m => m.FR_ADMIN),
  nl: () => import('./nl').then(m => m.NL_ADMIN),
  de: () => import('./de').then(m => m.DE_ADMIN),
};

/** Before any page of the administration. Visitors never download these texts. */
export async function loadAdminTexts(): Promise<void> {
  const id = language();
  if (id === 'en') return;
  try { addTexts(await LOADERS[id]()); } catch (err) { console.error(err); }   // English is in the code
}
