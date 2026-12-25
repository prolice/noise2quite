import * as ng from '@angular/compiler';
import * as ts from 'typescript';

/** For the test only: every text given to `tr()` or to the pipe `t`, in a source file. */
export function usedTexts(file: string, source: string): Set<string> {
  const found = new Set<string>();
  if (file.endsWith('.html')) { inTemplate(source, file, found); return found; }

  const literals = (n: ts.Expression): void => {
    if (ts.isStringLiteralLike(n)) found.add(n.text);
    else if (ts.isConditionalExpression(n)) { literals(n.whenTrue); literals(n.whenFalse); }
    else if (ts.isParenthesizedExpression(n)) literals(n.expression);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && n.expression.getText() === 'tr' && n.arguments.length) literals(n.arguments[0]);
    if (ts.isPropertyAssignment(n) && n.name.getText() === 'template' && ts.isStringLiteralLike(n.initializer)) inTemplate(n.initializer.text, file, found);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}

function inTemplate(html: string, file: string, found: Set<string>): void {
  const literals = (e: ng.AST): void => {
    if (e instanceof ng.LiteralPrimitive) { if (typeof e.value === 'string') found.add(e.value); }
    else if (e instanceof ng.Conditional) { literals(e.trueExp); literals(e.falseExp); }
    else if (e instanceof ng.ParenthesizedExpression) literals(e.expression);
    else if (e instanceof ng.Binary && e.operation === '??') literals(e.right);
  };
  const seen = new Set<object>();
  const visit = (x: unknown): void => {
    if (!x || typeof x !== 'object' || seen.has(x)) return;
    seen.add(x);
    if (x instanceof ng.BindingPipe && x.name === 't') literals(x.exp);
    if (x instanceof ng.ParseSourceSpan) return;
    for (const v of Array.isArray(x) ? x : Object.values(x)) visit(v);
  };
  const parsed = ng.parseTemplate(html, file, {});
  if (parsed.errors?.length) throw new Error(`${file}: ${parsed.errors[0].msg}`);
  visit(parsed.nodes);
}
