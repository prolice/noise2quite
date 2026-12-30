import { Pipe, PipeTransform } from '@angular/core';

/** English is written in the code: a text without a translation shows in English. */
export type Language = 'en' | 'fr' | 'nl' | 'de';
export type Texts = Record<string, string>;

export const LANGUAGES: { id: Language; name: string; locale: string }[] = [
  { id: 'fr', name: 'Français',   locale: 'fr-BE' },
  { id: 'nl', name: 'Nederlands', locale: 'nl-BE' },
  { id: 'de', name: 'Deutsch',    locale: 'de-BE' },
  { id: 'en', name: 'English',    locale: 'en-GB' },
];
const KEY = 'n2q.language';

/** Access levels as the server names them, and how to say them. */
export const ACCESS_LEVEL_WORDS: Record<string, string> = {
  Guest: 'Guest', Member: 'Member', Premium: 'Premium', PowerUser: 'Power user', Admin: 'Administrator', SuperAdmin: 'Super administrator',
};

let texts: Texts = {};
let current: Language = 'en';

export const language = (): Language => current;
/** For Intl: dates and numbers as written in Belgium. */
export const locale = (): string => LANGUAGES.find(l => l.id === current)!.locale;

/** With one decimal, as the language writes it: 57.3 or 57,3. For reading only. */
export const tenth = (x: number): string => x.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A figure as the language writes it, 57.3 or 57,3, without separating the thousands. For reading only. */
export const figure = (x: number, digits?: number): string => {
  const text = digits === undefined ? String(x) : x.toFixed(digits);
  return text.includes('e') ? text : text.replace('.', (1.5).toLocaleString(locale()).charAt(1));
};

/** What comes between a name and what is said of it: French puts a space before the colon. */
export const colon = (): string => current === 'fr' ? '\u00a0: ' : ': ';

/** Whatever was typed or received: "FR", "fr-BE"… */
export const readLanguage = (value: string | null | undefined): Language | null =>
  LANGUAGES.find(l => l.id === value?.trim().slice(0, 2).toLowerCase())?.id ?? null;

/** What the visitor chose, else the first language of the browser that the site speaks. */
export function preferredLanguage(asked = navigator.languages ?? [navigator.language]): Language {
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private browsing */ }
  return [saved, ...asked].map(readLanguage).find(l => l !== null) ?? 'en';
}

/** Whether this visitor chose a language in this browser. */
export function hasChosen(): boolean {
  try { return readLanguage(localStorage.getItem(KEY)) !== null; } catch { return true; }
}

/** Before anything of the site is read: some texts are only looked up once. Hence the reload at each change. */
export function useLanguage(id: Language, translated: Texts): void {
  [current, texts] = [id, translated];
  document.documentElement.lang = id;
}

/** More texts of the same language, for a part of the site that is loaded apart. Before its code: some texts are only looked up once. */
export function addTexts(more: Texts): void { texts = { ...texts, ...more }; }

export function chooseLanguage(id: Language): void {
  if (id === current) return;
  try { localStorage.setItem(KEY, id); } catch { /* until the page closes */ }
  location.reload();
}

/**
 * The English text in the language of the visitor. {0}, {1}… take the values. When one English word has two
 * meanings, "Light|theme" tells which: what follows the bar is never shown.
 */
export function tr(english: string, ...values: unknown[]): string {
  const text = texts[english] ?? english.split('|')[0];
  return values.length ? text.replace(/\{(\d)\}/g, (_, i) => { const v = values[+i]; return typeof v === 'number' ? figure(v) : String(v ?? ''); }) : text;
}

@Pipe({ name: 't', standalone: true })
export class TextPipe implements PipeTransform {
  transform(english: string, ...values: unknown[]): string { return tr(english, ...values); }
}
