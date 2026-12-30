import * as ng from '@angular/compiler';
import * as ts from 'typescript';

const WORD = /\p{L}{3,}/u;
/** What is the same in every language: names, units, addresses. */
const SAME = /^(?:Noise2Quite|POST|https?:\S+|\/api\/\S*|X-Collector-Key:|collector=|station,unixSeconds,dB,code|dB\(A\)|CSV|SID01|hPa|LAmax|Lden|Leq|METAR|UTC|max|min|km\/h|[\s·:=?&,.()/–—|→←↔✓✕⚠🎧🔒\d-])+$/u;

/** For the test only: the words of a template that do not go through the pipe `t`. */
export function rawTexts(file: string, source: string): string[] {
  const found: string[] = [];
  const keep = (text: string): void => { const t = text.replace(/\s+/g, ' ').trim(); if (WORD.test(t) && !SAME.test(t)) found.push(t); };
  const inTemplate = (html: string): void => {
    const seen = new Set<object>();
    const visit = (x: unknown): void => {
      if (!x || typeof x !== 'object' || seen.has(x) || x instanceof ng.ParseSourceSpan) return;
      seen.add(x);
      if (x instanceof ng.TmplAstText) keep(x.value);
      if (x instanceof ng.TmplAstElement && x.name === 'code') return;
      if (x instanceof ng.TmplAstTextAttribute && /^(title|aria-label|placeholder|alt)$/.test(x.name)) keep(x.value);
      if (x instanceof ng.Interpolation) x.strings.forEach(keep);
      if (x instanceof ng.BindingPipe && x.name === 't') { x.args.forEach(visit); return; }
      for (const v of Array.isArray(x) ? x : Object.values(x)) visit(v);
    };
    visit(ng.parseTemplate(html, file, {}).nodes);
  };
  if (file.endsWith('.html')) { inTemplate(source); return found; }
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && n.name.getText() === 'template' && ts.isStringLiteralLike(n.initializer)) inTemplate(n.initializer.text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}
