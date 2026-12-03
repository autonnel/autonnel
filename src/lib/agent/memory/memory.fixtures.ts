// In-memory stand-in for the Prisma models the memory code uses; tests only.
type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (key === 'AND') return (cond as Row[]).every((c) => matches(row, c));
    const value = row[key] ?? null;
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return value === cond || (value instanceof Date && +value === +cond);
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      if (op === 'not') return arg === null ? value !== null : value !== arg;
      if (op === 'in') return arg.includes(value);
      if (value === null) return false;
      if (op === 'lt') return value < arg;
      if (op === 'lte') return value <= arg;
      if (op === 'gt') return value > arg;
      if (op === 'gte') return value >= arg;
      throw new Error(`op ${op}`);
    });
  });
}

let clock = 0;
const tick = () => new Date(Date.UTC(2026, 11, 3, 10) + ++clock * 1000);

function table(prefix: string, defaults: Row = {}, uniqueKey?: string) {
  const rows: Row[] = [];
  let n = 0;
  const sortRows = (list: Row[], orderBy: any) => {
    const orders = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Row[];
    return [...list].sort((a, b) => {
      for (const o of orders) {
        const [k, dir] = Object.entries(o)[0] as [string, 'asc' | 'desc'];
        const av = a[k] ?? null;
        const bv = b[k] ?? null;
        if (av === bv) continue;
        if (av === null) return 1;
        if (bv === null) return -1;
        const c = av < bv ? -1 : 1;
        return dir === 'desc' ? -c : c;
      }
      return 0;
    });
  };
  return {
    rows,
    create: async ({ data }: any) => {
      const now = tick();
      const row = { id: `${prefix}${++n}`, createdAt: now, updatedAt: now, ...defaults, ...data };
      rows.push(row);
      return { ...row };
    },
    findFirst: async ({ where, orderBy }: any = {}) => {
      const hit = sortRows(rows.filter((r) => matches(r, where)), orderBy)[0];
      return hit ? { ...hit } : null;
    },
    findMany: async ({ where, orderBy, take, cursor, skip }: any = {}) => {
      let list = sortRows(rows.filter((r) => matches(r, where)), orderBy);
      if (cursor) list = list.slice(list.findIndex((r) => r.id === cursor.id) + (skip ?? 0));
      return list.slice(0, take ?? list.length).map((r) => ({ ...r }));
    },
    count: async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).length,
    update: async ({ where, data }: any) => {
      const row = rows.find((r) => matches(r, where));
      if (!row) throw new Error('not found');
      Object.assign(row, { updatedAt: tick() }, data);
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      const hits = rows.filter((r) => matches(r, where));
      hits.forEach((r) => Object.assign(r, { updatedAt: tick() }, data));
      return { count: hits.length };
    },
    createMany: async ({ data, skipDuplicates }: any) => {
      let count = 0;
      for (const d of data as Row[]) {
        if (skipDuplicates && uniqueKey && rows.some((r) => r[uniqueKey] === d[uniqueKey])) continue;
        const now = tick();
        rows.push({ id: `${prefix}${++n}`, createdAt: now, updatedAt: now, ...defaults, ...d });
        count++;
      }
      return { count };
    },
    deleteMany: async ({ where }: any) => {
      const hits = rows.filter((r) => matches(r, where));
      for (const r of hits) rows.splice(rows.indexOf(r), 1);
      return { count: hits.length };
    },
  };
}

export function makeMemoryDb() {
  const db: any = {
    agentMemory: table('m', { text: '', updatedBy: null }, 'ownerKey'),
    agentNote: table('n', { stale: false, staleReason: null, archivedAt: null, lastReadAt: null, scopeId: null }),
    agentMemoryRevision: table('r'),
    agentMemorySuggestion: table('s', { status: 'pending', decidedBy: null }),
  };
  db.$transaction = (fn: (tx: any) => Promise<unknown>) => fn(db);
  return db;
}
