/**
 * Barrel for the DTO/schema module. The implementation lives in ./dto/*.ts, split by domain:
 * common (system/auth/users), stations (board & devices), sessions (pricing & play),
 * pos (catalogue & till), sales (money trail & stock), operations (backups, debts, albums…).
 * Everything re-exports as before — `@likapcs/shared` consumers are unaffected.
 */
export * from './dto/common.js';
export * from './dto/stations.js';
export * from './dto/sessions.js';
export * from './dto/pos.js';
export * from './dto/sales.js';
export * from './dto/operations.js';
