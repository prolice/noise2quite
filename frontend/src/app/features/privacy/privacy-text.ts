import { Language, language } from '../../core/i18n/i18n';

/** Who answers for the site, shown to everybody. */
export const OWNER = { name: 'Christophe Van Beneden', mail: 'contact@noise2quite.be' };

/**
 * The page about privacy in one language. It says what the code does: change it with what is kept about people
 * (accounts, AccountRemoval, logs, copies in infra/main.bicep, outside services), and its date.
 */
export interface PrivacyText {
  title: string; lead: string; updated: string; ownerIs: string; home: string; account: string; signIn: string;
  /** [title, paragraphs] */
  parts: readonly (readonly [string, readonly string[]])[];
}

const FILES: Record<Language, () => Promise<PrivacyText>> = {
  en: () => import('./text-en').then(m => m.PRIVACY_EN),
  fr: () => import('./text-fr').then(m => m.PRIVACY_FR),
  nl: () => import('./text-nl').then(m => m.PRIVACY_NL),
  de: () => import('./text-de').then(m => m.PRIVACY_DE),
};
export const loadPrivacy = (): Promise<PrivacyText> => FILES[language()]();
