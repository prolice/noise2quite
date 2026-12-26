import type { jsPDF } from 'jspdf';
import { locale } from '../i18n/i18n';

/**
 * The look of the site on paper: its blue header, its cards, its tables and its sans-serif letters. Every PDF report of
 * the site is laid out with this, so that they read as one family. Sizes are millimetres on an A4 page.
 */
export const SITE = {
  navy: '#1e3a8a', blue: '#1d4ed8', pale: '#dbeafe', ink: '#0f172a', text: '#1f2937', soft: '#526077', faint: '#94a3b8', rule: '#e2e8f0',
  card: '#f1f5f9', zebra: '#f8fafc', head: '#e8eefb', good: '#1d64be', bad: '#dc2626', warn: '#b45309', warnPale: '#fffbeb', teal: '#0f766e', night: '#e9eef7',
} as const;
export const L = 16, R = 194, W = R - L, TOP = 20, BOTTOM = 274;

export type Tone = 'plain' | 'good' | 'bad' | 'quiet';
const TONES: Record<Tone, string> = { plain: SITE.navy, good: SITE.good, bad: SITE.bad, quiet: SITE.soft };
export type Mark = 'box' | 'line' | 'dash' | 'dot' | 'ring';
export interface TableLook {
  /** Columns whose cells are cut to their width instead of running into the next one. */
  cut?: number[];
  /** Columns whose cells go on as many lines as they need. */
  wrap?: number[];
  bold?: (row: number) => boolean;
  /** A column drawn as a numbered disc: the number of the same thing on a picture. */
  badge?: { column: number; colour: string };
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => { const [x, y] = [rgb(a), rgb(b)]; return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); };

export class Sheet {
  y = TOP;
  constructor(readonly pdf: jsPDF) {}

  font(size: number, colour: string = SITE.text, bold = false): void { this.pdf.setFont('site', bold ? 'bold' : 'normal').setFontSize(size).setTextColor(colour); }
  room(height: number): void { if (this.y + height > BOTTOM) { this.pdf.addPage(); this.y = TOP; } }
  /** Lines never start with a sign that belongs to the word before it, as French writes " :" and "« ". */
  private lines(text: string, size: number, width: number, bold = false): string[] {
    this.font(size, SITE.text, bold);
    return this.pdf.splitTextToSize(text.replace(/ ([:;!?%»])/g, '\u00a0$1').replace(/« /g, '«\u00a0'), width) as string[];
  }
  /** A text cut with "…" so that it holds in this width. */
  fit(text: string, width: number, size = 8.2, bold = false): string {
    this.font(size, SITE.text, bold);
    if (this.pdf.getTextWidth(text) <= width) return text;
    let cut = text;
    while (cut.length > 1 && this.pdf.getTextWidth(cut + '…') > width) cut = cut.slice(0, -1);
    return cut.trimEnd() + '…';
  }

  /** The blue band of the site, with what the report is and small facts in pills. */
  cover(brand: string, title: string, subtitle: string, chips: readonly string[]): void {
    const { pdf } = this, height = 50, strips = 70;
    pdf.setFillColor('#ffffff');
    for (let i = 0; i < strips; i++) pdf.setFillColor(mix(SITE.navy, SITE.blue, i / (strips - 1))).rect(i * 210 / strips, 0, 210 / strips + 0.3, height, 'F');
    this.font(8, SITE.pale, true); pdf.text(brand.toUpperCase(), L, 13, { charSpace: 0.6 });
    this.font(22, '#ffffff', true); pdf.text(title, L, 24);
    this.font(11, SITE.pale); pdf.text(subtitle, L, 31.5);
    let x = L;
    for (const chip of chips) {
      this.font(8.2, '#ffffff', true);
      const width = pdf.getTextWidth(chip) + 6;
      pdf.setFillColor(mix(SITE.blue, '#ffffff', 0.2)).roundedRect(x, 37, width, 6.4, 3.2, 3.2, 'F');
      pdf.text(chip, x + 3, 41.3);
      x += width + 2.5;
    }
    this.y = height + 7;
  }

  /** What must be read before any figure. */
  notice(title: string, text: string): void {
    const { pdf } = this, lines = this.lines(text, 8.8, W - 12), height = 10.5 + lines.length * 4.3;
    this.room(height + 3);
    pdf.setFillColor(SITE.warnPale).roundedRect(L, this.y, W, height, 2, 2, 'F');
    pdf.setFillColor(SITE.warn).roundedRect(L, this.y, 1.4, height, 0.7, 0.7, 'F');
    this.font(9.6, SITE.warn, true); pdf.text(title, L + 6, this.y + 6.3);
    this.font(8.8, '#78350f'); pdf.text(lines, L + 6, this.y + 11.4, { lineHeightFactor: 1.38 });
    this.y += height + 5;
  }

  /** @param with_ Room wanted under the title, so that it is not left alone at the foot of a page. */
  section(number: number, title: string, with_ = 26): void {
    const { pdf } = this;
    this.y += 4; this.room(with_ + 14);
    pdf.setFillColor(SITE.navy).roundedRect(L, this.y, 6.6, 6.6, 1.6, 1.6, 'F');
    this.font(9.5, '#ffffff', true); pdf.text(String(number), L + 3.3, this.y + 4.7, { align: 'center' });
    this.font(13.5, SITE.ink, true); pdf.text(title, L + 9.6, this.y + 5.1);
    pdf.setDrawColor(SITE.rule).setLineWidth(0.3).line(L, this.y + 8.8, R, this.y + 8.8);
    this.y += 13;
  }
  /** @param with_ Room wanted under the title. */
  sub(title: string, with_ = 12): void { this.y += 1.5; this.room(with_ + 6); this.font(10, SITE.ink, true); this.pdf.text(title, L, this.y + 3.4); this.y += 6.5; }

  text(text: string, size = 9, colour: string = SITE.text, left = L, bold = false): void {
    const lines = this.lines(text, size, R - left, bold), step = size * 0.48;
    if (lines.length <= 3) this.room(lines.length * step);
    for (const line of lines) { this.room(step); this.font(size, colour, bold); this.pdf.text(line, left, this.y + step * 0.76); this.y += step; }
    this.y += 1.8;
  }
  small(text: string): void { this.text(text, 7.8, SITE.soft); }
  /** Each bullet stays with its text. */
  bullets(items: readonly string[]): void {
    for (const item of items) {
      this.room(this.lines(item, 9, W - 5).length * 4.4 + 1);
      this.pdf.setFillColor(SITE.blue).circle(L + 1.4, this.y + 2.2, 0.75, 'F');
      this.text(item, 9, SITE.text, L + 5);
      this.y -= 0.6;
    }
    this.y += 2;
  }

  /** Figures as cards, four on a line. */
  tiles(items: readonly { label: string; value: string; note: string; tone?: Tone }[]): void {
    const { pdf } = this, gap = 3, width = (W - gap * (items.length - 1)) / items.length, height = 24;
    this.room(height + 4);
    items.forEach((item, i) => {
      const x = L + i * (width + gap), colour = TONES[item.tone ?? 'plain'];
      pdf.setFillColor(SITE.card).roundedRect(x, this.y, width, height, 2.2, 2.2, 'F');
      pdf.setFillColor(colour).roundedRect(x + 3.5, this.y, width - 7, 1.1, 0.55, 0.55, 'F');
      this.font(7.6, SITE.soft); pdf.text(this.fit(item.label, width - 5, 7.6), x + width / 2, this.y + 6.6, { align: 'center' });
      this.font(17, colour, true); pdf.text(item.value, x + width / 2, this.y + 15, { align: 'center' });
      this.font(7.2, SITE.soft); pdf.text(this.fit(item.note, width - 5, 7.2), x + width / 2, this.y + 20.4, { align: 'center' });
    });
    this.y += height + 5;
  }

  /** One bar cut into shares, each named under it with its figure. */
  shares(parts: readonly { label: string; value: number; colour: string }[]): void {
    const { pdf } = this, total = parts.reduce((sum, p) => sum + p.value, 0), height = 4.6;
    this.room(16);
    let x = L;
    pdf.setFillColor(SITE.rule).roundedRect(L, this.y, W, height, 2.3, 2.3, 'F');
    for (const part of parts) {
      const width = total ? W * part.value / total : 0;
      if (width > 0.6) pdf.setFillColor(part.colour).roundedRect(x + 0.25, this.y, width - 0.5, height, 1.6, 1.6, 'F');
      x += width;
    }
    this.y += height + 3;
    this.legend(parts.map(p => ({ label: `${p.label}  ${p.value}`, colour: p.colour, mark: 'box' as Mark })));
  }

  legend(items: readonly { label: string; colour: string; mark: Mark }[]): void {
    const { pdf } = this;
    this.room(6);
    let x = L;
    for (const item of items) {
      this.font(7.8);
      const width = pdf.getTextWidth(item.label) + 11;
      if (x + width > R + 2) { x = L; this.y += 5; this.room(6); }
      const cy = this.y + 1.9;
      pdf.setDrawColor(item.colour).setFillColor(item.colour).setLineWidth(0.7);
      if (item.mark === 'box') pdf.roundedRect(x, this.y + 0.2, 3.6, 3.4, 0.8, 0.8, 'F');
      else if (item.mark === 'dot') pdf.circle(x + 1.8, cy, 1.5, 'F');
      else if (item.mark === 'ring') pdf.setFillColor('#ffffff').circle(x + 1.8, cy, 1.3, 'FD');
      else if (item.mark === 'dash') { pdf.setLineDashPattern([1, 0.7], 0).line(x, cy, x + 4.2, cy); pdf.setLineDashPattern([], 0); }
      else pdf.line(x, cy, x + 4.2, cy);
      this.font(7.8, SITE.text); pdf.text(item.label, x + 5.6, this.y + 3);
      x += width;
    }
    this.y += 6.5;
  }

  /** The header comes back on every page. Widths are shares of the page width. */
  table(head: readonly string[], rows: readonly string[][], widths: readonly number[], align: readonly ('left' | 'right')[], look: TableLook = {}): void {
    const { pdf } = this, scale = W / widths.reduce((a, b) => a + b, 0), row = 5.8;
    const write = (cells: readonly string[], bold: boolean): void => {
      const lines = cells.map((cell, i) => look.wrap?.includes(i) ? this.lines(cell, 8.2, widths[i] * scale - 3, bold) : [cell]), height = row + (Math.max(...lines.map(l => l.length)) - 1) * 3.8;
      let x = L;
      cells.forEach((cell, i) => {
        const width = widths[i] * scale;
        if (look.badge?.column === i) {
          pdf.setFillColor(look.badge.colour).circle(x + 3.2, this.y + row / 2, 2.1, 'F');
          this.font(6.8, '#ffffff', true); pdf.text(cell, x + 3.2, this.y + row / 2 + 0.85, { align: 'center' });
        } else {
          const text = look.wrap?.includes(i) ? lines[i] : look.cut?.includes(i) ? this.fit(cell, width - 2.4, 8.2, bold) : cell;
          this.font(8.2, SITE.text, bold);
          pdf.text(text, align[i] === 'right' ? x + width - 1.6 : x + 1.6, this.y + 3.95, { align: align[i], lineHeightFactor: 1.31 });
        }
        x += width;
      });
      this.y += height;
    };
    const tallest = (cells: readonly string[], bold: boolean): number => row + (Math.max(1, ...(look.wrap ?? []).map(i => this.lines(cells[i], 8.2, widths[i] * scale - 3, bold).length)) - 1) * 3.8;
    // Smaller letters rather than a word cut in two.
    let small = 7.4;
    const tooLong = () => { this.font(small, SITE.navy, true); return head.some((cell, i) => cell.split(' ').some(word => pdf.getTextWidth(word) > widths[i] * scale - 2.2)); };
    while (small > 6 && tooLong()) small -= 0.2;
    const heads = head.map((cell, i) => this.lines(cell, small, widths[i] * scale - 2.2, true).slice(0, 2)), tall = Math.max(...heads.map(h => h.length)) * 3.3 + 2.6;
    const header = () => {
      pdf.setFillColor(SITE.head).roundedRect(L, this.y, W, tall, 1.4, 1.4, 'F');
      let x = L;
      heads.forEach((lines, i) => {
        const width = widths[i] * scale;
        this.font(small, SITE.navy, true);
        lines.forEach((line, k) => pdf.text(line, align[i] === 'right' ? x + width - 1.6 : x + 1.6, this.y + tall - 2 - (lines.length - 1 - k) * 3.3, { align: align[i] }));
        x += width;
      });
      this.y += tall;
    };
    this.room(tall + row * Math.min(3, rows.length));
    header();
    rows.forEach((cells, i) => {
      const bold = look.bold?.(i) ?? false, height = tallest(cells, bold);
      if (this.y + height > BOTTOM) { pdf.addPage(); this.y = TOP; header(); }
      if (i % 2) pdf.setFillColor(SITE.zebra).rect(L, this.y, W, height, 'F');
      write(cells, bold);
      pdf.setDrawColor(SITE.rule).setLineWidth(0.1).line(L, this.y, R, this.y);
    });
    this.y += 3.5;
  }

  /** Axes of a graph over the whole width. Returns where a value goes, and where the plot starts and how wide it is. */
  frame(height: number, low: number, high: number, step: number, unit: string): { top: number; x0: number; plot: number; y: (v: number) => number } {
    this.room(height + 22);
    const { pdf } = this, x0 = L + 9, top = this.y + 5, y = (v: number) => top + height * (1 - (Math.min(high, Math.max(low, v)) - low) / (high - low));
    this.font(7.2, SITE.soft); pdf.text(unit, L, this.y + 1.8);
    for (let v = low; v <= high; v += step) {
      pdf.setDrawColor(v === low ? SITE.faint : SITE.rule).setLineWidth(0.15).line(x0, y(v), R, y(v));
      this.font(7.2, SITE.soft); pdf.text(v.toLocaleString(locale()), x0 - 1.5, y(v) + 0.9, { align: 'right' });
    }
    this.y = top + height + 7;
    return { top, x0, plot: R - x0, y };
  }

  /** What a thing is, line by line: its name, then its value, on as many lines as it needs. */
  facts(rows: readonly (readonly [string, string])[], left = 47): void {
    rows.forEach(([label, value], i) => {
      const lines = this.lines(value, 8.6, R - L - left - 1.6), height = lines.length * 4.1 + 2.4;
      this.room(height);
      if (i % 2 === 0) this.pdf.setFillColor(SITE.zebra).rect(L, this.y, W, height, 'F');
      this.font(8.2, SITE.navy, true); this.pdf.text(this.fit(label, left - 3, 8.2, true), L + 1.6, this.y + 4.2);
      this.font(8.6, SITE.text); this.pdf.text(lines, L + left, this.y + 4.2, { lineHeightFactor: 1.36 });
      this.y += height;
      this.pdf.setDrawColor(SITE.rule).setLineWidth(0.1).line(L, this.y, R, this.y);
    });
    this.y += 3.5;
  }

  /** Works cited, numbered as in the text. */
  references(list: readonly string[]): void {
    list.forEach((text, i) => {
      this.room(this.lines(text, 8.2, W - 9).length * 3.95 + 1);
      this.font(8.2, SITE.navy, true); this.pdf.text(`[${i + 1}]`, L, this.y + 3);
      this.text(text, 8.2, SITE.text, L + 9); this.y -= 0.5;
    });
  }

  /** A picture over the whole width, in a frame with round corners. */
  picture(image: string, widthPx: number, heightPx: number): void {
    const { pdf } = this, height = W * heightPx / widthPx;
    this.room(height + 4);
    pdf.addImage(image, 'JPEG', L, this.y, W, height, undefined, 'FAST');
    pdf.setDrawColor(SITE.faint).setLineWidth(0.3).roundedRect(L, this.y, W, height, 1.2, 1.2, 'S');
    this.y += height + 3;
  }

  /** On every page: what the report is, and its number. After the first one, a thin band of the site on top. `foot`: a shorter name for the foot of the page, beside a long warning. */
  finish(brand: string, what: string, warning: string, foot = what): void {
    const { pdf } = this, pages = pdf.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      pdf.setPage(i);
      if (i > 1) {
        pdf.setFillColor(SITE.navy).rect(0, 0, 210, 9, 'F');
        this.font(7.4, '#ffffff', true); pdf.text(brand.toUpperCase(), L, 5.8, { charSpace: 0.5 });
        this.font(7.4, SITE.pale); pdf.text(what, R, 5.8, { align: 'right' });
      }
      pdf.setDrawColor(SITE.rule).setLineWidth(0.25).line(L, 283, R, 283);
      this.font(7.4, SITE.warn, true); pdf.text(warning, L, 287.6);
      this.font(7.4, SITE.soft); pdf.text(`${foot}   ·   ${i} / ${pages}`, R, 287.6, { align: 'right' });
    }
  }
}

/** The library and the letters of the site are only loaded for the first report. */
export async function newSitePdf(readFont: (style: string) => Promise<ArrayBuffer> = fetchFont): Promise<jsPDF> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  for (const [file, style] of [['regular', 'normal'], ['bold', 'bold']]) {
    const bytes = new Uint8Array(await readFont(file));
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    pdf.addFileToVFS(`site-${file}.ttf`, btoa(text));
    pdf.addFont(`site-${file}.ttf`, 'site', style);
  }
  return pdf;
}

async function fetchFont(file: string): Promise<ArrayBuffer> {
  const answer = await fetch(`fonts/site-${file}.ttf`);
  if (!answer.ok) throw new Error(`Font ${file}: ${answer.status}`);
  return answer.arrayBuffer();
}
