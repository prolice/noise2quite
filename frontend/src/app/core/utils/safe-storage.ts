/**
 * localStorage, for a browser that refuses it (all cookies blocked: reading it throws). Then nothing is kept after the page
 * closes, but the site works. Other tabs do not see what is kept here in memory.
 */
const memory = new Map<string, string>();

export const storage = {
  getItem(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return memory.get(key) ?? null; }
  },
  setItem(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { memory.set(key, value); }
  },
  removeItem(key: string): void {
    try { localStorage.removeItem(key); } catch { memory.delete(key); }
  },
};
