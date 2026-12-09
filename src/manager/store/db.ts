// The manager's database: node:sqlite in WAL mode with synchronous=NORMAL (a crash may lose the
// last moments, never corrupt the file), numbered migrations, cached prepared statements and a
// helper to run many writes as one transaction.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import { MIGRATIONS } from './migrations.ts';

export type Row = Record<string, unknown>;

export class Db {
  readonly raw: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private depth = 0;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA journal_mode = WAL');
    this.raw.exec('PRAGMA synchronous = NORMAL');
    this.raw.exec('PRAGMA foreign_keys = OFF');
    this.raw.exec('PRAGMA busy_timeout = 2000');
    this.migrate();
  }

  /** Runs the migrations this database has not had yet, each in a transaction of its own. */
  private migrate(): void {
    const version = Number((this.raw.prepare('PRAGMA user_version').get() as Row).user_version);
    for (let i = version; i < MIGRATIONS.length; i++) {
      this.tx(() => {
        this.raw.exec(MIGRATIONS[i]!);
        this.raw.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
  }

  /** A prepared statement, made once per SQL text. */
  stmt(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  all(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.stmt(sql).all(...params) as Row[];
  }

  get(sql: string, ...params: (string | number | null)[]): Row | undefined {
    return this.stmt(sql).get(...params) as Row | undefined;
  }

  /** Runs a write; returns the rows it changed and the id of a row it added. */
  run(sql: string, ...params: (string | number | null | Uint8Array)[]): { changes: number; lastId: number } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
  }

  /** Runs `work` as one transaction (nested calls join the outer one): all of it is kept, or none. */
  tx<T>(work: () => T): T {
    if (this.depth > 0) return work();
    this.depth++;
    this.raw.exec('BEGIN');
    try {
      const result = work();
      this.raw.exec('COMMIT');
      return result;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }

  /** A single number from a query or pragma. */
  number(sql: string): number {
    return Number(Object.values(this.raw.prepare(sql).get() as Row)[0]);
  }

  close(): void {
    this.statements.clear();
    this.raw.close();
  }
}

/** Text from a row, or undefined for NULL. */
export const textOf = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));
