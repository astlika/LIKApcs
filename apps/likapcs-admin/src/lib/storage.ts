/**
 * Small typed wrapper over localStorage. In the packaged Tauri build this is the WebView's
 * storage (per installation); tokens are session-scoped on the server and can be revoked.
 */
const PREFIX = 'likapcs.';

export type Key =
  | 'token'
  | 'serverUrl'
  | 'language'
  | 'theme'
  | 'sidebarCollapsed'
  | 'mapIconSize'
  | 'mapGroupZones'
  /** Customer requests: '0' = no beep on a new request. */
  | 'requestsSound'
  | 'rememberChoice'
  /** '1' when the desktop app should start in full screen (restored at launch). */
  | 'fullscreen'
  /** Admin version seen at the previous start — used to report a completed self-update. */
  | 'lastVersion'
  /** 0.32.0: the Stations layout (grid, list, compact, detailed) for this browser; the account copy is in preferences. */
  | 'stationsView'
  /** 0.41.0: how «Backup file» wrote the file last time on this PC ('json' or 'archive'). */
  | 'backupFileFormat'
  /** 0.44.2: the stations board group filter (managed group id, or '' for all PCs). */
  | 'stationsGroupFilter'
  /** 0.44.2: the stations board status filter ('available' …, or '' for off). */
  | 'stationsStatusFilter'
  /** 0.44.2: whether the stations board shows archived PCs ('1' = on). */
  | 'stationsShowArchived';

export const storage = {
  get(key: Key): string | null {
    try {
      return window.localStorage.getItem(PREFIX + key);
    } catch {
      return null;
    }
  },
  set(key: Key, value: string): void {
    try {
      window.localStorage.setItem(PREFIX + key, value);
    } catch {
      /* storage unavailable (private mode) — keep working in memory */
    }
  },
  remove(key: Key): void {
    try {
      window.localStorage.removeItem(PREFIX + key);
    } catch {
      /* ignore */
    }
  },
};

/**
 * Window-scoped storage (sessionStorage): survives page reloads but is cleared when the app /
 * browser tab is closed. Used for sign-ins without "Stay signed in on this PC".
 */
export const sessionScoped = {
  get(key: Key): string | null {
    try {
      return window.sessionStorage.getItem(PREFIX + key);
    } catch {
      return null;
    }
  },
  set(key: Key, value: string): void {
    try {
      window.sessionStorage.setItem(PREFIX + key, value);
    } catch {
      /* ignore */
    }
  },
  remove(key: Key): void {
    try {
      window.sessionStorage.removeItem(PREFIX + key);
    } catch {
      /* ignore */
    }
  },
};
