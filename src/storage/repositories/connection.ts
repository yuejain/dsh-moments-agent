import { TransactionScope, type SqlDriver } from '../database.js';
import type { MomentsStore } from '../store.js';

export class StoreContext {
  readonly tx: TransactionScope;

  constructor(readonly api: MomentsStore,
    readonly driver: SqlDriver,
    readonly dbPath: string,
    readonly now: () => Date) {
    this.tx = new TransactionScope(driver);
  }
}
