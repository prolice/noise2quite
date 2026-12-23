/** What the server says is wrong with a request, or the fallback when it says nothing readable. */
export function refusalMessage(err: unknown, fallback: string): string {
  const body = (err as { error?: { error?: unknown; errors?: Record<string, string[]> } } | null)?.error;
  if (typeof body?.error === 'string') return body.error;
  const messages = Object.values(body?.errors ?? {}).flat();
  return messages.length ? messages.join(' ') : fallback;
}
