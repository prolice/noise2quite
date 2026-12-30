import { tr } from '../i18n/i18n';

/** What the server says is wrong with a request, or the fallback when it says nothing readable. */
export function refusalMessage(err: unknown, fallback: string): string {
  const body = (err as { error?: { error?: unknown; errors?: Record<string, string[]> } } | null)?.error;
  if (typeof body?.error === 'string') return translated(body.error);
  const messages = Object.values(body?.errors ?? {}).flat();
  return messages.length ? messages.map(translated).join(' ') : fallback;
}

/** The server speaks English only. These sentences are those of PasswordRules, AuthDtos, UserEndpoints and AdminGuard. */
const translated = (text: string): string => ({
  'This password is too easy to guess. Choose another one, for example a few unrelated words.': tr('This password is too easy to guess. Choose another one, for example a few unrelated words.'),
  'Too many wrong passwords. Wait 15 minutes and try again.': tr('Too many wrong passwords. Wait 15 minutes and try again.'),
  'A username cannot contain the sign @.': tr('A username cannot contain the sign @.'),
  'This is not right. The account was not deleted.': tr('This is not right. The account was not deleted.'),
  'The first administrator account cannot be deleted.': tr('The first administrator account cannot be deleted.'),
  'This is the last active super administrator.': tr('This is the last active super administrator.'),
  'This code is not right, or has already been used.': tr('This code is not right, or has already been used.'),
  'Too many wrong codes. Wait 15 minutes and try again.': tr('Too many wrong codes. Wait 15 minutes and try again.'),
  'This password is not right.': tr('This password is not right.'),
  'The second step is already on.': tr('The second step is already on.'),
}[text] ?? text);
