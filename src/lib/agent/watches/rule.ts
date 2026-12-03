export type Expr =
  | { num: number }
  | { path: string }
  | { count: string }
  | { op: '+' | '-' | '*' | '/'; args: [Expr, Expr] }
  | { pct_change: [Expr, Expr] };

export type CmpOp = '>' | '>=' | '<' | '<=' | '==' | '!=';

export type Cond =
  | { cmp: CmpOp; left: Expr; right: Expr }
  | { and: Cond[] }
  | { or: Cond[] }
  | { not: Cond }
  | { contains: { path: string; text: string } }
  | { any: { path: string; where: Cond } }
  | { all: { path: string; where: Cond } };

export type RuleValue = number | string | null;

export interface Evaluation {
  result: boolean | null;
  values: Record<string, RuleValue>;
}

interface Scope {
  data: Record<string, unknown>;
  item: unknown;
  inItem: boolean;
  values: Record<string, RuleValue>;
}

export function resolvePath(path: string, data: Record<string, unknown>, item?: unknown): unknown {
  const segments = path.split('.');
  let current: unknown = data;
  if (segments[0] === '$') {
    current = item;
    segments.shift();
  }
  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return undefined;
      current = current[Number(segment)];
    } else if (current !== null && typeof current === 'object') {
      if (!Object.hasOwn(current, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

const toRuleValue = (v: unknown): RuleValue =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? v : null;

const record = (scope: Scope, key: string, value: RuleValue) => {
  if (!scope.inItem) scope.values[key] = value;
};

const read = (path: string, scope: Scope) => resolvePath(path, scope.data, scope.item);

function evalExpr(expr: Expr, scope: Scope): number | null {
  if ('num' in expr) return Number.isFinite(expr.num) ? expr.num : null;
  if ('path' in expr) {
    const v = read(expr.path, scope);
    record(scope, expr.path, toRuleValue(v));
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  if ('count' in expr) {
    const v = read(expr.count, scope);
    const n = Array.isArray(v) ? v.length : null;
    record(scope, `count(${expr.count})`, n);
    return n;
  }
  if ('pct_change' in expr) {
    const a = evalExpr(expr.pct_change[0], scope);
    const b = evalExpr(expr.pct_change[1], scope);
    const n = a === null || b === null || b === 0 ? null : ((a - b) / b) * 100;
    record(scope, describeExpr(expr), n);
    return n;
  }
  const a = evalExpr(expr.args[0], scope);
  const b = evalExpr(expr.args[1], scope);
  if (a === null || b === null) return null;
  switch (expr.op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return b === 0 ? null : a / b;
  }
}

function compare(op: CmpOp, a: number, b: number): boolean {
  switch (op) {
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '==':
      return a === b;
    case '!=':
      return a !== b;
  }
}

function evalCond(cond: Cond, scope: Scope): boolean | null {
  if ('cmp' in cond) {
    const a = evalExpr(cond.left, scope);
    const b = evalExpr(cond.right, scope);
    return a === null || b === null ? null : compare(cond.cmp, a, b);
  }
  if ('and' in cond) {
    let unknown = false;
    for (const c of cond.and) {
      const r = evalCond(c, scope);
      if (r === false) return false;
      if (r === null) unknown = true;
    }
    return unknown ? null : true;
  }
  if ('or' in cond) {
    let unknown = false;
    for (const c of cond.or) {
      const r = evalCond(c, scope);
      if (r === true) return true;
      if (r === null) unknown = true;
    }
    return unknown ? null : false;
  }
  if ('not' in cond) {
    const r = evalCond(cond.not, scope);
    return r === null ? null : !r;
  }
  if ('contains' in cond) {
    const v = read(cond.contains.path, scope);
    record(scope, cond.contains.path, toRuleValue(v));
    if (typeof v !== 'string') return null;
    return v.toLowerCase().includes(cond.contains.text.toLowerCase());
  }
  const quantifier = 'any' in cond ? 'any' : 'all';
  const { path, where } = 'any' in cond ? cond.any : cond.all;
  const list = read(path, scope);
  record(scope, `count(${path})`, Array.isArray(list) ? list.length : null);
  if (!Array.isArray(list) || list.length === 0) return null;
  let unknown = false;
  for (const item of list) {
    const r = evalCond(where, { ...scope, item, inItem: true });
    if (quantifier === 'any' && r === true) return true;
    if (quantifier === 'all' && r === false) return false;
    if (r === null) unknown = true;
  }
  if (unknown) return null;
  return quantifier === 'all';
}

export function evaluate(cond: Cond, data: Record<string, unknown>): Evaluation {
  const values: Record<string, RuleValue> = {};
  const result = evalCond(cond, { data, item: undefined, inItem: false, values });
  return { result, values };
}

export function describeExpr(expr: Expr): string {
  if ('num' in expr) return String(expr.num);
  if ('path' in expr) return expr.path;
  if ('count' in expr) return `count(${expr.count})`;
  if ('pct_change' in expr) {
    return `pct_change(${describeExpr(expr.pct_change[0])}, ${describeExpr(expr.pct_change[1])})`;
  }
  return `(${describeExpr(expr.args[0])} ${expr.op} ${describeExpr(expr.args[1])})`;
}

const isJunction = (c: Cond) => 'and' in c || 'or' in c;

export function describe(cond: Cond): string {
  if ('cmp' in cond) return `${describeExpr(cond.left)} ${cond.cmp} ${describeExpr(cond.right)}`;
  if ('and' in cond || 'or' in cond) {
    const word = 'and' in cond ? 'and' : 'or';
    const parts = 'and' in cond ? cond.and : cond.or;
    return parts.map((c) => (isJunction(c) ? `(${describe(c)})` : describe(c))).join(` ${word} `);
  }
  if ('not' in cond) {
    const inner = describe(cond.not);
    return isJunction(cond.not) || 'cmp' in cond.not ? `not (${inner})` : `not ${inner}`;
  }
  if ('contains' in cond) return `contains(${cond.contains.path}, ${JSON.stringify(cond.contains.text)})`;
  if ('any' in cond) return `any(${cond.any.path}: ${describe(cond.any.where)})`;
  return `all(${cond.all.path}: ${describe(cond.all.where)})`;
}
