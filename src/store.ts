/**
 * In-memory data store: one ordered collection of records per resource.
 *
 * The store itself knows nothing about files. Persistence (a Pro feature) is
 * layered on top via the `onChange` callback — see `persistence.ts`.
 */
import { randomUUID } from 'node:crypto';

export type RecordId = string | number;
export type Item = Record<string, unknown> & { id: RecordId };

/** Plain JSON snapshot of the whole store: `{ users: [...], posts: [...] }`. */
export type StoreSnapshot = Record<string, Item[]>;

export class MemoryStore {
  /** resource name -> (String(id) -> item). Maps preserve insertion order. */
  private readonly collections = new Map<string, Map<string, Item>>();
  /**
   * Highest numeric id ever stored per resource, so deleting the newest record
   * doesn't make the next POST reuse its id (clients may still hold it).
   */
  private readonly highWater = new Map<string, number>();

  /** Called after every mutation. Used for Pro persistence. */
  onChange?: () => void;

  /** Replaces a resource's entire collection. */
  setCollection(resource: string, items: Item[]): void {
    const map = new Map<string, Item>();
    for (const item of items) {
      map.set(String(item.id), item);
      this.bumpHighWater(resource, item.id);
    }
    this.collections.set(resource, map);
  }

  hasCollection(resource: string): boolean {
    return this.collections.has(resource);
  }

  list(resource: string): Item[] {
    return [...this.col(resource).values()];
  }

  get(resource: string, id: RecordId): Item | undefined {
    return this.col(resource).get(String(id));
  }

  /** Inserts or replaces an item. Returns the stored item. */
  upsert(resource: string, item: Item): Item {
    this.col(resource).set(String(item.id), item);
    this.bumpHighWater(resource, item.id);
    this.onChange?.();
    return item;
  }

  /** Removes an item. Returns true if it existed. */
  remove(resource: string, id: RecordId): boolean {
    const removed = this.col(resource).delete(String(id));
    if (removed) this.onChange?.();
    return removed;
  }

  /** Generates the next id: (highest id ever used)+1 for numeric ids, a UUID for string ids. */
  nextId(resource: string, kind: 'number' | 'string'): RecordId {
    if (kind === 'string') return randomUUID();
    let max = Math.max(0, this.highWater.get(resource) ?? 0);
    for (const item of this.col(resource).values()) {
      const n = Number(item.id);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return Math.floor(max) + 1;
  }

  /** Per-resource numeric id high-water marks, for persistence. */
  lastIds(): Record<string, number> {
    return Object.fromEntries(this.highWater);
  }

  /** Restores high-water marks saved by `lastIds()` (never lowers an existing mark). */
  restoreLastIds(lastIds: Record<string, unknown>): void {
    for (const [resource, value] of Object.entries(lastIds)) {
      if (typeof value === 'number') this.bumpHighWater(resource, value);
    }
  }

  snapshot(): StoreSnapshot {
    const out: StoreSnapshot = {};
    for (const [name, map] of this.collections) out[name] = [...map.values()];
    return out;
  }

  private bumpHighWater(resource: string, id: unknown): void {
    if (typeof id !== 'number' || !Number.isFinite(id)) return;
    if (id > (this.highWater.get(resource) ?? -Infinity)) this.highWater.set(resource, id);
  }

  private col(resource: string): Map<string, Item> {
    let map = this.collections.get(resource);
    if (!map) {
      map = new Map();
      this.collections.set(resource, map);
    }
    return map;
  }
}
