/** Keyboard policy editor. The caller owns persistence and supplies an authoritative clock. */
import { useState } from 'react';
import { KEYBOARD_ROWS, keyboardBlockAt, type KeyboardPolicy } from '@likapcs/shared';
import { useI18n } from '../../i18n';
import { Button, Dialog } from '../ui/primitives';

type DraftRule = { code: string; label: string; delay: string | null; blockAt: number | null };

export function KeyboardEditor({
  initial,
  serverNow,
  saving,
  onSave,
  onClose,
  notice,
  failures,
}: {
  initial: KeyboardPolicy;
  serverNow: () => number;
  saving: boolean;
  onSave: (policy: KeyboardPolicy) => void;
  onClose: () => void;
  notice?: string;
  failures: string[];
}) {
  const { t } = useI18n();
  const [rules, setRules] = useState<DraftRule[]>(() =>
    initial.rules.map((rule) => ({
      code: rule.code,
      label: KEYBOARD_ROWS.flat().find((key) => key.code === rule.code)?.label ?? rule.code,
      delay: null,
      blockAt: rule.blockAt,
    })),
  );
  const valid = rules.every(
    (rule) => rule.delay === null || (/^\d+$/.test(rule.delay) && Number(rule.delay) <= 10080),
  );
  const toggle = (code: string, label: string) => {
    setRules((current) =>
      current.some((rule) => rule.code === code)
        ? current.filter((rule) => rule.code !== code)
        : [...current, { code, label, delay: '0', blockAt: null }],
    );
  };
  const save = () => {
    if (!valid) return;
    const savedAt = serverNow();
    onSave({
      rules: rules.map((rule) => ({
        code: rule.code,
        blockAt: rule.delay === null ? rule.blockAt! : keyboardBlockAt(savedAt, Number(rule.delay)),
      })),
    });
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={t('stations.keyboardEditor.title')}
      description={t('stations.keyboardEditor.hint')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!valid || saving} loading={saving} onClick={save}>
            {t('stations.keyboardEditor.save')}
          </Button>
        </>
      }
    >
      <div role="note">{t('stations.keyboardEditor.warning')}</div>
      {notice && <div role="note">{notice}</div>}
      {failures.length > 0 && (
        <div role="alert" className="text-danger">
          {t('stations.keyboardEditor.failed', { codes: failures.join(', ') })}
        </div>
      )}
      <div className="keyboard-editor__actions">
        <Button
          size="sm"
          onClick={() =>
            setRules((current) => {
              const existing = new Map(current.map((rule) => [rule.code, rule]));
              return KEYBOARD_ROWS.flat().map(
                (key) =>
                  existing.get(key.code) ?? {
                    code: key.code,
                    label: key.label,
                    delay: '0',
                    blockAt: null,
                  },
              );
            })
          }
        >
          {t('stations.keyboardEditor.blockAll')}
        </Button>{' '}
        <Button size="sm" onClick={() => setRules([])}>
          {t('stations.keyboardEditor.clear')}
        </Button>
        <span> {t('stations.keyboardEditor.exceptionsHint')}</span>
      </div>
      <div className="keyboard-editor__scroll">
        <div
          className="keyboard-editor"
          role="group"
          aria-label={t('stations.keyboardEditor.title')}
        >
          {KEYBOARD_ROWS.map((row, i) => (
            <div className="keyboard-editor__row" key={i}>
              {row.map((key) => {
                const selected = rules.some((rule) => rule.code === key.code);
                return (
                  <button
                    type="button"
                    key={key.code}
                    className="keyboard-editor__key"
                    style={{ flexGrow: key.width ?? 1, flexBasis: 0 }}
                    aria-label={`${key.label} (${key.code})`}
                    aria-pressed={selected}
                    onClick={() => toggle(key.code, key.label)}
                  >
                    {key.label}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="keyboard-editor__rules">
        <strong>{t('stations.keyboardEditor.selected')}</strong>
        {rules.length === 0 && <span className="muted">{t('stations.keyboardEditor.empty')}</span>}
        {rules.map((rule) => (
          <div key={rule.code} className="keyboard-editor__rule">
            <strong title={rule.code}>
              {rule.label} ({rule.code})
            </strong>
            {rule.delay === null ? (
              <span>
                {t('stations.keyboardEditor.scheduled', {
                  time: new Date(rule.blockAt!).toLocaleString(),
                })}
              </span>
            ) : (
              <label>
                {t('stations.keyboardEditor.delay')}{' '}
                <input
                  className="input"
                  type="number"
                  min="0"
                  max="10080"
                  step="1"
                  value={rule.delay}
                  onChange={(e) =>
                    setRules((old) =>
                      old.map((r) => (r.code === rule.code ? { ...r, delay: e.target.value } : r)),
                    )
                  }
                />
              </label>
            )}
            <Button size="sm" onClick={() => toggle(rule.code, rule.label)}>
              {t('stations.keyboardEditor.remove')}
            </Button>
          </div>
        ))}
        {!valid && (
          <span role="alert" className="text-danger">
            {t('stations.keyboardEditor.invalid')}
          </span>
        )}
        {rules.length > 0 && (
          <Button size="sm" onClick={() => setRules([])}>
            {t('stations.keyboardEditor.clear')}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
