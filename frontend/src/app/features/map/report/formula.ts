import type { jsPDF } from 'jspdf';

/** A piece of a formula: its size (mm) around the baseline, and how to draw it. */
interface Box { width: number; up: number; down: number; draw(x: number, y: number): void; }

const MM = 0.3528;   // of a point

/**
 * Draws a formula written in a small part of TeX: `_{}`, `^{}`, `\frac{}{}`, `\sum{below}{above}`, `\int{below}{above}`,
 * `\sqrt{}` and `\br{}` for brackets as tall as their content. A letter on its own is a variable, in italics.
 */
export function layout(pdf: jsPDF, source: string, size: number): Box {
  let at = 0;
  const group = (scale: number): Box => {
    if (source[at] !== '{') throw new Error(`"{" expected at ${at} of ${source}`);
    at++;
    const box = row(scale);
    at++;
    return box;
  };

  const text = (value: string, scale: number, italic: boolean): Box => {
    const pt = size * scale, style = italic ? 'italic' : 'normal';
    pdf.setFont('report', style).setFontSize(pt);
    return { width: pdf.getTextWidth(value), up: pt * MM * 0.74, down: pt * MM * 0.2,
             draw: (x, y) => { pdf.setFont('report', style).setFontSize(pt); pdf.text(value, x, y); } };
  };

  const row = (scale: number): Box => {
    const items: { box: Box; dy: number }[] = [];
    const em = size * scale * MM;
    while (at < source.length && source[at] !== '}') {
      const c = source[at];
      if (c === '_' || c === '^') {
        at++;
        const box = group(scale * 0.7), other = source[at];
        const last = items[items.length - 1]?.box, dy = c === '_' ? Math.max(em * 0.22, (last?.down ?? 0) * 0.6) : -Math.max(em * 0.4, (last?.up ?? 0) - em * 0.32);
        // Below and above the same letter.
        if ((other === '_' || other === '^') && other !== c) {
          at++;
          const second = group(scale * 0.7), low = c === '_' ? box : second, high = c === '_' ? second : box;
          items.push({ dy: 0, box: { width: Math.max(low.width, high.width), up: em * 0.4 + high.up, down: em * 0.22 + low.down,
                                     draw: (x, y) => { low.draw(x, y + em * 0.22); high.draw(x, y - em * 0.4); } } });
        } else items.push({ box, dy });
      } else if (c === '\\') {
        const name = /^\\([a-z]+)/.exec(source.slice(at))![1];
        at += name.length + 1;
        items.push({ box: special(name, scale, em), dy: 0 });
      } else {
        const word = /^([A-Za-z]+|[^A-Za-z_^\\{}]+)/.exec(source.slice(at))![0];
        at += word.length;
        items.push({ box: text(word, scale, /^[A-Za-z]$/.test(word)), dy: 0 });
      }
    }
    return {
      width: items.reduce((w, i) => w + i.box.width, 0),
      up:    Math.max(0, ...items.map(i => i.box.up - i.dy)), down: Math.max(0, ...items.map(i => i.box.down + i.dy)),
      draw:  (x, y) => { for (const i of items) { i.box.draw(x, y + i.dy); x += i.box.width; } },
    };
  };

  const special = (name: string, scale: number, em: number): Box => {
    const line = (...p: [number, number, number, number]) => pdf.setLineWidth(0.18).line(...p);
    if (name === 'frac') {
      const top = group(scale * 0.92), low = group(scale * 0.92), width = Math.max(top.width, low.width) + em * 0.3, axis = em * 0.26, space = em * 0.14;
      return { width: width + em * 0.2, up: axis + space + top.down + top.up, down: low.up + low.down + space - axis,
        draw: (x, y) => { x += em * 0.1; top.draw(x + (width - top.width) / 2, y - axis - space - top.down); low.draw(x + (width - low.width) / 2, y - axis + space + low.up); line(x, y - axis, x + width, y - axis); } };
    }
    if (name === 'sum' || name === 'int') {
      const low = group(scale * 0.65), high = group(scale * 0.65), sign = text(name === 'sum' ? '∑' : '∫', scale * 1.6, false);
      const width = Math.max(low.width, high.width, sign.width), drop = em * 0.25;
      return { width: width + em * 0.2, up: sign.up - drop + high.down + high.up, down: sign.down + drop + low.up + low.down,
        draw: (x, y) => { const mid = (b: Box) => x + (width - b.width) / 2; sign.draw(mid(sign), y + drop); high.draw(mid(high), y + drop - sign.up - high.down); low.draw(mid(low), y + drop + sign.down + low.up); } };
    }
    if (name === 'sqrt') {
      const inner = group(scale), lead = em * 0.55;
      return { width: inner.width + lead + em * 0.1, up: inner.up + em * 0.15, down: inner.down,
        draw: (x, y) => { const top = y - inner.up - em * 0.1; line(x, y - em * 0.2, x + lead * 0.4, y + inner.down); line(x + lead * 0.4, y + inner.down, x + lead * 0.85, top); line(x + lead * 0.85, top, x + lead + inner.width, top); inner.draw(x + lead, y); } };
    }
    if (name === 'br') {
      const inner = group(scale), foot = em * 0.18, pad = em * 0.28;
      return { width: inner.width + 2 * pad, up: inner.up + em * 0.08, down: inner.down + em * 0.08,
        draw: (x, y) => {
          const top = y - inner.up - em * 0.05, low = y + inner.down + em * 0.05, end = x + inner.width + 2 * pad;
          for (const [side, dir] of [[x + em * 0.06, 1], [end - em * 0.06, -1]]) { line(side, top, side, low); line(side, top, side + dir * foot, top); line(side, low, side + dir * foot, low); }
          inner.draw(x + pad, y);
        } };
    }
    throw new Error(`Unknown: \\${name}`);
  };

  const box = row(1);
  if (at !== source.length) throw new Error(`"}" too many at ${at} of ${source}`);
  return box;
}
