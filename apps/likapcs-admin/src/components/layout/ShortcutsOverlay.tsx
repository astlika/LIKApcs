import { Dialog, Kbd } from '../ui/primitives';
import { useI18n } from '../../i18n';

interface ShortcutRow {
  keys: string[];
  text: string;
}
interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

/**
 * `?` — the whole keyboard map on one screen, split by where the shortcut works. It reuses the
 * board's own help strings so the two never drift apart. Opened from the keyboard or the user
 * menu; dismiss with Esc or a click outside.
 */
export function ShortcutsOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const groups: ShortcutGroup[] = [
    {
      title: t('shortcuts.everywhere'),
      rows: [
        { keys: ['Ctrl', 'K'], text: t('shortcuts.palette') },
        { keys: ['F9'], text: t('map.help.pos') },
        { keys: ['F11', 'F12'], text: t('shortcuts.fullscreen') },
        { keys: ['Enter'], text: t('shortcuts.confirm') },
        { keys: ['Esc'], text: t('map.help.clear') },
        { keys: ['?'], text: t('shortcuts.overlay') },
      ],
    },
    {
      title: t('shortcuts.board'),
      rows: [
        { keys: ['Ctrl', 'A'], text: t('map.help.all') },
        { keys: ['↑↓←→'], text: t('map.help.move') },
        { keys: ['2×', 'Enter'], text: t('map.help.primary') },
        { keys: ['Ctrl/Shift', t('shortcuts.click')], text: t('map.help.multi') },
        { keys: ['Shift', 'F10'], text: t('shortcuts.contextMenu') },
      ],
    },
  ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('shortcuts.title')}
      description={t('shortcuts.subtitle')}
    >
      {groups.map((group) => (
        <section key={group.title} className="shortcuts__group">
          <h3 className="shortcuts__title">{group.title}</h3>
          <ul className="map-help__list">
            {group.rows.map((row) => (
              <li key={row.text}>
                <span className="map-help__keys">
                  {row.keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
                <span>{row.text}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Dialog>
  );
}
