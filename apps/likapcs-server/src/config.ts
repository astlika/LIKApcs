import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { loadInstallerCommercialConfig } from './commercial/installer-config.js';
import { z } from 'zod';
import { DEFAULT_DISCOVERY_PORT, findPostgresBinDir, resolveDataDir } from './embedded/paths.js';

/**
 * Server configuration — read from environment variables (optionally a local .env file).
 * Secrets never live in source code. See .env.example at the repository root.
 */

const envSchema = z.object({
  /** External PostgreSQL. When absent the server runs its embedded PostgreSQL (zero configuration). */
  LIKAPCS_DATABASE_URL: z.string().min(1).optional(),
  LIKAPCS_DATA_DIR: z.string().optional(),
  LIKAPCS_PG_BIN: z.string().optional(),
  LIKAPCS_LOG_FILE: z.string().optional(),
  /** Where backups are written; defaults to <data dir>/backups. Point it at a NAS/USB path if wanted. */
  LIKAPCS_BACKUP_DIR: z.string().optional(),
  /** Built phone PWA (`apps/likapcs-phone/dist`) served at /phone — unset = not served. */
  LIKAPCS_PHONE_DIR: z.string().optional(),
  LIKAPCS_DESKTOP_DIR: z.string().optional(),
  LIKAPCS_TAB_DIR: z.string().optional(),
  LIKAPCS_UPLOAD_DIR: z.string().optional(),
  LIKAPCS_UPDATE_FEED_URL: z.string().url().optional(),
  LIKAPCS_DISCOVERY: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),
  LIKAPCS_DISCOVERY_PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_DISCOVERY_PORT),
  LIKAPCS_HOST: z.string().default('0.0.0.0'),
  LIKAPCS_PORT: z.coerce.number().int().min(1).max(65535).default(4700),
  LIKAPCS_AUTO_MIGRATE: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() === 'true'),
  LIKAPCS_LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
  LIKAPCS_CORS_ORIGINS: z
    .string()
    .default(
      'http://localhost:1420,http://127.0.0.1:1420,tauri://localhost,http://tauri.localhost,https://localhost',
    ),
  LIKAPCS_TLS_CERT_FILE: z.string().optional(),
  LIKAPCS_TLS_KEY_FILE: z.string().optional(),
  LIKAPCS_SESSION_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  LIKAPCS_REMEMBER_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  LIKAPCS_MIGRATIONS_DIR: z.string().optional(),
  LIKAPCS_TRUST_PROXY: z
    .string()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true'),
});

export interface ServerConfig {
  /** null → embedded PostgreSQL managed by this process (see embedded/postgres.ts). */
  databaseUrl: string | null;
  /** Data directory (embedded database, logs, runtime config, backups). */
  dataDir: string;
  /** Portable PostgreSQL binaries, when found (required for embedded mode). */
  pgBinDir: string | null;
  /** Log destination: a file path, or null for stdout. */
  logFile: string | null;
  /** Backup archives live here — outside the installation directory by default. */
  backupDir: string;
  /** Built phone PWA served at /phone; null = not served. */
  phoneDir: string | null;
  /** The Admin desktop UI built for the browser (`apps/likapcs-admin/dist-web`), served at /desktop. */
  desktopDir: string | null;
  /** The LIKApcs Tablet build (`apps/likapcs-tablet/dist`) served at /tab; null = not served. */
  tabDir: string | null;
  /** Uploaded files (product pictures) — `<dataDir>/uploads` by default. */
  uploadDir: string;
  /** Release feed with `latest.json` / `latest-client.json`; null = the `release-feed` branch on GitHub. */
  updateFeedBaseUrl: string | null;
  discovery: { enabled: boolean; port: number };
  host: string;
  port: number;
  autoMigrate: boolean;
  logLevel: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'silent';
  corsOrigins: string[];
  tls: { certFile: string; keyFile: string } | null;
  sessionHours: number;
  /** Lifetime of "stay signed in" sessions, in days. */
  rememberDays: number;
  migrationsDir: string;
  trustProxy: boolean;
}

/** Walks upwards from several starting points to find `database/migrations`. */
export function findMigrationsDir(explicit?: string): string {
  if (explicit) {
    if (!fs.existsSync(explicit)) throw new Error(`Migrations directory not found: ${explicit}`);
    return path.resolve(explicit);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const starts = [process.cwd(), here];
  for (const start of starts) {
    let dir = start;
    for (let i = 0; i < 6; i += 1) {
      const candidate = path.join(dir, 'database', 'migrations');
      if (fs.existsSync(candidate)) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error(
    'Could not locate database/migrations. Set LIKAPCS_MIGRATIONS_DIR to the migrations folder.',
  );
}

/**
 * The phone PWA: `LIKAPCS_PHONE_DIR` if set; otherwise the `phone/` folder next to the installed
 * server runtime (the installer ships it there, see scripts/stage-runtime.ps1). Null = not served.
 */
function phoneDirFrom(configured: string | undefined): string | null {
  return appDirFrom(configured, 'phone');
}

/** A browser app folder: the configured path, else the folder of that name next to the installed server. */
function appDirFrom(configured: string | undefined, name: string): string | null {
  if (configured) return path.resolve(configured);
  const beside = path.join(path.dirname(process.execPath), name);
  return fs.existsSync(path.join(beside, 'index.html')) ? beside : null;
}

export function loadConfig(overrides: Partial<Record<string, string>> = {}): ServerConfig {
  loadInstallerCommercialConfig();
  loadDotenv({ path: path.resolve(process.cwd(), '.env') });
  const parsed = envSchema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid server configuration: ${issues}`);
  }
  const env = parsed.data;
  const dataDir = resolveDataDir(env.LIKAPCS_DATA_DIR);
  const databaseUrl = env.LIKAPCS_DATABASE_URL ?? null;
  const pgBinDir = findPostgresBinDir(env.LIKAPCS_PG_BIN);
  if (!databaseUrl && !pgBinDir) {
    throw new Error(
      'No database configured: set LIKAPCS_DATABASE_URL to a PostgreSQL connection string, or ' +
        'install the portable PostgreSQL runtime (pgsql/bin next to the server, or LIKAPCS_PG_BIN).',
    );
  }
  // Embedded/background installs log to a file by default; LIKAPCS_LOG_FILE=stdout forces the console.
  const logFile =
    env.LIKAPCS_LOG_FILE === 'stdout'
      ? null
      : (env.LIKAPCS_LOG_FILE ?? (databaseUrl ? null : path.join(dataDir, 'logs', 'server.log')));
  const tls =
    env.LIKAPCS_TLS_CERT_FILE && env.LIKAPCS_TLS_KEY_FILE
      ? { certFile: env.LIKAPCS_TLS_CERT_FILE, keyFile: env.LIKAPCS_TLS_KEY_FILE }
      : null;
  return {
    databaseUrl,
    dataDir,
    pgBinDir,
    logFile,
    backupDir: env.LIKAPCS_BACKUP_DIR
      ? path.resolve(env.LIKAPCS_BACKUP_DIR)
      : path.join(dataDir, 'backups'),
    phoneDir: phoneDirFrom(env.LIKAPCS_PHONE_DIR),
    desktopDir: appDirFrom(env.LIKAPCS_DESKTOP_DIR, 'desktop'),
    tabDir: appDirFrom(env.LIKAPCS_TAB_DIR, 'tab'),
    uploadDir: env.LIKAPCS_UPLOAD_DIR
      ? path.resolve(env.LIKAPCS_UPLOAD_DIR)
      : path.join(dataDir, 'uploads'),
    updateFeedBaseUrl: env.LIKAPCS_UPDATE_FEED_URL?.replace(/\/+$/, '') ?? null,
    discovery: { enabled: env.LIKAPCS_DISCOVERY, port: env.LIKAPCS_DISCOVERY_PORT },
    host: env.LIKAPCS_HOST,
    port: env.LIKAPCS_PORT,
    autoMigrate: env.LIKAPCS_AUTO_MIGRATE,
    logLevel: env.LIKAPCS_LOG_LEVEL,
    corsOrigins: env.LIKAPCS_CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    tls,
    sessionHours: env.LIKAPCS_SESSION_HOURS,
    rememberDays: env.LIKAPCS_REMEMBER_DAYS,
    migrationsDir: findMigrationsDir(env.LIKAPCS_MIGRATIONS_DIR),
    trustProxy: env.LIKAPCS_TRUST_PROXY,
  };
}
