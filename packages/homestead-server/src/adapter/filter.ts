/**
 * Thin-layer CEL filter fallback for expressions not yet supported by
 * `myhomestead/homestead`'s SQL filter compiler (`crates/core/src/filter.rs`):
 *   - `.matches(...)`, `.exists(...)`, `.all(...)`
 *   - Legacy function-call `contains(field, "...")`, `startsWith(field, "...")`, `endsWith(field, "...")`
 *   - Filters referencing encrypted or JSON-encoded fields
 *
 * All standard comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`),
 * `has(field)`, `field.contains(...)`, `field.startsWith(...)`,
 * `field.endsWith(...)`, `value in array_field`, and `field in [...]` push
 * down directly to `myhomestead` SQL.
 */

import type { RegisteredResource } from './registry';

const LOCAL_FILTER_PATTERN =
  /\.(matches|exists|all)\s*\(|(?<!\.)\b(contains|startsWith|endsWith)\s*\(/;

/** True when a filter cannot be forwarded directly to `myhomestead`'s SQL compiler. */
export function needsLocalFilter(filter: string, reg: RegisteredResource): boolean {
  if (LOCAL_FILTER_PATTERN.test(filter)) return true;
  for (const field of reg.encryptedFields) {
    if (new RegExp(`\\b${field}\\b`).test(filter)) return true;
  }
  for (const field of reg.jsonEncodedFields) {
    if (new RegExp(`\\b${field}\\b`).test(filter)) return true;
  }
  return false;
}

type Tok =
  | { kind: 'str'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: string }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' }
  | { kind: 'dot' };

function tokenize(input: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '(') {
      out.push({ kind: 'lparen' });
      i++;
      continue;
    }
    if (c === ')') {
      out.push({ kind: 'rparen' });
      i++;
      continue;
    }
    if (c === ',') {
      out.push({ kind: 'comma' });
      i++;
      continue;
    }
    if (c === '.') {
      out.push({ kind: 'dot' });
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      let s = '';
      i++;
      while (i < input.length && input[i] !== quote) {
        if (input[i] === '\\' && i + 1 < input.length) {
          s += input[i + 1];
          i += 2;
        } else {
          s += input[i];
          i++;
        }
      }
      i++; // closing quote
      out.push({ kind: 'str', value: s });
      continue;
    }
    if (/[0-9]/.test(c) || (c === '-' && i + 1 < input.length && /[0-9]/.test(input[i + 1]!))) {
      const start = i;
      i++;
      while (i < input.length && /[0-9.]/.test(input[i]!)) i++;
      out.push({ kind: 'num', value: Number(input.slice(start, i)) });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      out.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if (['<', '>', '!'].includes(c)) {
      out.push({ kind: 'op', value: c });
      i++;
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      const start = i;
      while (i < input.length && /[a-zA-Z0-9_-]/.test(input[i]!)) i++;
      const word = input.slice(start, i);
      if (word === 'in' || word === 'AND' || word === 'OR' || word === 'NOT') {
        const mapped =
          word === 'AND' ? '&&' : word === 'OR' ? '||' : word === 'NOT' ? '!' : 'in';
        out.push({ kind: 'op', value: mapped });
      } else {
        out.push({ kind: 'ident', value: word });
      }
      continue;
    }
    i++;
  }
  return out;
}

function resolvePath(record: Record<string, unknown>, path: string[]): unknown {
  let cur: unknown = record;
  for (const seg of path) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function evalContains(haystack: unknown, needle: unknown): boolean {
  if (typeof haystack === 'string' && typeof needle === 'string') {
    return haystack.toLowerCase().includes(needle.toLowerCase());
  }
  if (Array.isArray(haystack)) {
    return haystack.some((item) => {
      if (item === needle) return true;
      if (typeof item === 'string' && typeof needle === 'string') {
        const bare = item.includes('/') ? item.slice(item.lastIndexOf('/') + 1) : item;
        const bareNeedle = needle.includes('/')
          ? needle.slice(needle.lastIndexOf('/') + 1)
          : needle;
        return bare === bareNeedle;
      }
      return false;
    });
  }
  return false;
}

function evalFilterTokens(tokens: Tok[], record: Record<string, unknown>): boolean {
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseOr = (): unknown => {
    let left = parseAnd();
    while (peek()?.kind === 'op' && (peek() as { value: string }).value === '||') {
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const parseAnd = (): unknown => {
    let left = parseNot();
    while (peek()?.kind === 'op' && (peek() as { value: string }).value === '&&') {
      consume();
      const right = parseNot();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const parseNot = (): unknown => {
    if (peek()?.kind === 'op' && (peek() as { value: string }).value === '!') {
      consume();
      return !Boolean(parseNot());
    }
    return parseComparison();
  };

  const parseComparison = (): unknown => {
    const left = parsePrimary();
    const next = peek();
    if (next?.kind === 'op' && ['==', '!=', '<', '<=', '>', '>=', 'in'].includes(next.value)) {
      consume();
      const right = parsePrimary();
      switch (next.value) {
        case '==':
          return left === right || (left == null && right == null);
        case '!=':
          return left !== right && !(left == null && right == null);
        case '<':
          return (left as number | string) < (right as number | string);
        case '<=':
          return (left as number | string) <= (right as number | string);
        case '>':
          return (left as number | string) > (right as number | string);
        case '>=':
          return (left as number | string) >= (right as number | string);
        case 'in':
          return evalContains(right, left);
      }
    }
    return left;
  };

  const parsePrimary = (): unknown => {
    const t = peek();
    if (!t) return undefined;
    if (t.kind === 'lparen') {
      consume();
      const val = parseOr();
      if (peek()?.kind === 'rparen') consume();
      return val;
    }
    if (t.kind === 'str') {
      consume();
      return t.value;
    }
    if (t.kind === 'num') {
      consume();
      return t.value;
    }
    if (t.kind === 'ident') {
      consume();
      if (t.value === 'true') return true;
      if (t.value === 'false') return false;
      if (t.value === 'null') return null;

      // Function call: `contains(field, "x")`, `timestamp("...")`, `startsWith(field, "x")`
      if (peek()?.kind === 'lparen') {
        consume();
        const args: unknown[] = [];
        while (peek() && peek()!.kind !== 'rparen') {
          args.push(parseOr());
          if (peek()?.kind === 'comma') consume();
        }
        if (peek()?.kind === 'rparen') consume();
        if (t.value === 'timestamp') return String(args[0] ?? '');
        if (t.value === 'contains') return evalContains(args[0], args[1]);
        if (t.value === 'startsWith') {
          return (
            typeof args[0] === 'string' &&
            typeof args[1] === 'string' &&
            args[0].toLowerCase().startsWith(args[1].toLowerCase())
          );
        }
        if (t.value === 'endsWith') {
          return (
            typeof args[0] === 'string' &&
            typeof args[1] === 'string' &&
            args[0].toLowerCase().endsWith(args[1].toLowerCase())
          );
        }
        return false;
      }

      // Field path with optional trailing method call: `a.b.contains("x")`
      const path = [t.value];
      while (peek()?.kind === 'dot') {
        consume();
        const seg = peek();
        if (seg?.kind !== 'ident') break;
        consume();
        if (peek()?.kind === 'lparen') {
          consume();
          const target = resolvePath(record, path);

          // CEL quantifier macros: `list.exists(x, pred)` / `list.all(x, pred)`
          if (seg.value === 'exists' || seg.value === 'all') {
            const varTok = peek();
            const varName = varTok?.kind === 'ident' ? varTok.value : undefined;
            if (varName) consume();
            if (peek()?.kind === 'comma') consume();
            // Capture the predicate token slice up to the matching `)`.
            const predTokens: Tok[] = [];
            let depth = 1;
            while (peek() && depth > 0) {
              const tok = consume()!;
              if (tok.kind === 'lparen') depth += 1;
              else if (tok.kind === 'rparen') {
                depth -= 1;
                if (depth === 0) break;
              }
              predTokens.push(tok);
            }
            if (!Array.isArray(target) || !varName || predTokens.length === 0) {
              return seg.value === 'all' && Array.isArray(target) && target.length === 0;
            }
            const testItem = (item: unknown) =>
              evalFilterTokens(predTokens, { ...record, [varName]: item });
            return seg.value === 'exists' ? target.some(testItem) : target.every(testItem);
          }

          const args: unknown[] = [];
          while (peek() && peek()!.kind !== 'rparen') {
            args.push(parseOr());
            if (peek()?.kind === 'comma') consume();
          }
          if (peek()?.kind === 'rparen') consume();
          if (seg.value === 'contains') return evalContains(target, args[0]);
          if (seg.value === 'startsWith') {
            return (
              typeof target === 'string' &&
              typeof args[0] === 'string' &&
              target.toLowerCase().startsWith(args[0].toLowerCase())
            );
          }
          if (seg.value === 'endsWith') {
            return (
              typeof target === 'string' &&
              typeof args[0] === 'string' &&
              target.toLowerCase().endsWith(args[0].toLowerCase())
            );
          }
          if (seg.value === 'matches') {
            try {
              return typeof target === 'string' && new RegExp(String(args[0] ?? '')).test(target);
            } catch {
              return false;
            }
          }
          return false;
        }
        path.push(seg.value);
      }
      return resolvePath(record, path);
    }
    return undefined;
  };

  return Boolean(parseOr());
}

/** Filter transformed records in-process using a CEL expression. */
export function filterRecordsLocally(
  records: Array<Record<string, unknown>>,
  filter: string,
): Array<Record<string, unknown>> {
  const tokens = tokenize(filter);
  if (tokens.length === 0) return records;
  return records.filter((rec) => evalFilterTokens(tokens, rec));
}
