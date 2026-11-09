/**
 * The id-literal rule of the final guard (step 3.3f, K10 b): where production code still decides something by the NAME of a built-in provider.
 *
 * A hit is a comparison (`===`, `!==`, `==`, `!=`, or a `case` inside a `switch` over such an expression) of which
 *   - one side is a string literal equal to the id of a built-in provider (the ids are passed in: the guard derives them from the registry), and
 *   - the other side is a CARRIER of a provider id: an identifier, a property access or a string-keyed element access whose LAST name is
 *     `providerId`, `provider` or `providerName` (never a call), a PROPERTY named `id` (`provider.id`, `info?.id`, `resolution.provider.id`; a bare identifier `id` is
 *     too common to count), or the call `config.get('provider')`.
 * Parentheses, `as`, `satisfies`, `<T>` assertions and `!` around either side are looked through.
 *
 * What is NOT a hit, though a text search finds it because it is written with the same words: a PROTOCOL comparison (`protocol === 'anthropic'`,
 * `stored === 'openai'`: the other side is no carrier), a KIND comparison (`identity.kind === 'openrouter'`, `providerInfo(p)?.kind === 'ollama'`:
 * the last name is `kind`), and the name of a SUB-COMMAND (`switch (sub) { case 'openrouter': }`: the switch is over no carrier).
 * What it does not see (written in the guard's header): a test through a list (`['ollama', 'custom'].includes(providerId)`), a lookup table keyed by
 * id, a carrier under another name (`const p = config.get('provider'); p === 'ollama'`), `String(config.get('provider'))`.
 *
 * Pure: no file system; the guard reads the files and counts. idLiterals.test.ts holds the examples in both directions, run on a COPY of the source.
 */
import ts from 'typescript';

/** The last names that carry a provider id. */
export const CARRIER_NAMES: ReadonlySet<string> = new Set(['providerId', 'provider', 'providerName']);

export interface IdLiteralHit {
  file: string;
  line: number;
  id: string;
  /** The comparison as written, for the report. */
  text: string;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
    } else {
      return current;
    }
  }
}

/** Whether the expression holds a provider id (see the header). */
export function isCarrier(expression: ts.Expression): boolean {
  const e = unwrap(expression);
  if (ts.isIdentifier(e)) return CARRIER_NAMES.has(e.text);
  // `.id` is a carrier too: the registry hands out objects that have one (`provider.id`, `info?.id`, `resolution.provider.id`), and compared with the id of a
  // built-in provider it is a name-keyed branch (review E-4). A false hit on another object's `id` costs one counted line in the table.
  if (ts.isPropertyAccessExpression(e)) return CARRIER_NAMES.has(e.name.text) || e.name.text === 'id';
  if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) && CARRIER_NAMES.has(e.argumentExpression.text);
  if (ts.isCallExpression(e)) {
    const callee = unwrap(e.expression);
    return ts.isPropertyAccessExpression(callee) && callee.name.text === 'get' && ts.isIdentifier(callee.expression) && callee.expression.text === 'config' &&
      e.arguments.length >= 1 && ts.isStringLiteralLike(e.arguments[0]) && e.arguments[0].text === 'provider';
  }
  return false;
}

const COMPARISONS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
]);

/** The id-literal comparisons in one file's text. */
export function scanIdLiterals(fileRel: string, text: string, ids: ReadonlySet<string>): IdLiteralHit[] {
  const source = ts.createSourceFile(fileRel, text, ts.ScriptTarget.Latest, true, fileRel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: IdLiteralHit[] = [];
  const literalOf = (expression: ts.Expression): string | null => {
    const e = unwrap(expression);
    return ts.isStringLiteralLike(e) && ids.has(e.text) ? e.text : null;
  };
  const add = (node: ts.Node, id: string) => {
    out.push({ file: fileRel, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, id, text: node.getText(source).replace(/\s+/g, ' ').slice(0, 120) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
      const left = literalOf(node.left);
      const right = literalOf(node.right);
      if (left !== null && isCarrier(node.right)) add(node, left);
      else if (right !== null && isCarrier(node.left)) add(node, right);
    }
    if (ts.isSwitchStatement(node) && isCarrier(node.expression)) {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) {
          const id = literalOf(clause.expression);
          if (id !== null) add(clause, id);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}
