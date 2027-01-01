import { useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ShieldCheck, Usb } from 'lucide-react';
import type { LoginResponse, SetupStatusResponse } from '@likapcs/shared';
import { api, ApiError, apiUpload, fieldError } from '../lib/api';
import { useI18n } from '../i18n';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import { RestoreEntry, RestoreFileDialog } from '../components/backups/BackupFile';
import {
  Alert,
  Button,
  Dialog,
  Field,
  Input,
  Select,
  Segmented,
} from '../components/ui/primitives';
import { toastApiError } from '../lib/toast-error';

/** First-run wizard: business identity + owner account. Only works while no user exists. */
/** Suggested owner credentials shown (editable) in the wizard. */
export const DEFAULT_OWNER = { fullName: 'Administrator', username: 'admin', password: 'admin' };
const usingDefaults = (username: string, password: string) =>
  username.trim() === DEFAULT_OWNER.username && password === DEFAULT_OWNER.password;

export function SetupPage() {
  const { t, language, setLanguage } = useI18n();
  const auth = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [step, setStep] = useState<0 | 1>(0);
  const [businessName, setBusinessName] = useState('');
  // Pre-filled defaults so a first login is always `admin` / `admin`; every field stays editable
  // and the wizard says so. Nothing is created until the form is submitted — there is no hidden
  // built-in account, and the password can be changed any time from the user menu.
  const [fullName, setFullName] = useState(DEFAULT_OWNER.fullName);
  const [username, setUsername] = useState(DEFAULT_OWNER.username);
  const [password, setPassword] = useState(DEFAULT_OWNER.password);
  const [confirm, setConfirm] = useState(DEFAULT_OWNER.password);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  // 0.38.0: bring everything back from a backup file instead of starting empty.
  const [restoring, setRestoring] = useState(false);
  const status = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => api<SetupStatusResponse>('/system/setup-status', { auth: false }),
    retry: false,
  });

  if (auth.status === 'authenticated') return <Navigate to="/" replace />;
  if (status.data && !status.data.needsSetup) return <Navigate to="/login" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (step === 0) return setStep(1);
    if (password !== confirm)
      return setError(
        new ApiError(400, 'mismatch', t('auth.passwordMismatch'), { field: 'confirm' }),
      );
    setBusy(true);
    setError(null);
    try {
      const session = await api<LoginResponse>('/system/setup', {
        method: 'POST',
        auth: false,
        body: { businessName, language, owner: { fullName, username, password } },
      });
      auth.acceptSession(session);
      toast.success(t('setup.done'));
      navigate('/', { replace: true });
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && err.status === 409) void status.refetch();
    } finally {
      setBusy(false);
    }
  };
  const generic =
    error instanceof ApiError &&
    !['owner.username', 'owner.password', 'owner.fullName', 'businessName', 'confirm'].some((f) =>
      fieldError(error, f),
    )
      ? error.isNetwork
        ? t('common.networkError')
        : error.message
      : null;

  return (
    <div className="auth auth--stack">
      <form className="card auth__card auth__card--wide" onSubmit={submit}>
        <div className="auth__brand">
          <div className="brand-mark">LK</div>
          <div>
            <div className="auth__title">{t('setup.title')}</div>
            <div className="muted">{t('setup.subtitle')}</div>
          </div>
        </div>
        <div className="steps" aria-hidden>
          <div className="step step--done" />
          <div className={`step ${step === 1 ? 'step--done' : ''}`} />
        </div>
        <div className="row row--between">
          <strong>{step === 0 ? t('setup.stepBusiness') : t('setup.stepOwner')}</strong>
          <Segmented
            value={language}
            onChange={setLanguage}
            options={[
              { value: 'en', label: 'EN' },
              { value: 'sq', label: 'SQ' },
            ]}
          />
        </div>
        {generic && <Alert tone="danger">{generic}</Alert>}
        {step === 0 ? (
          <>
            <Field
              label={t('setup.businessName')}
              hint={t('setup.businessNameHint')}
              error={fieldError(error, 'businessName')}
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  autoFocus
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  aria-invalid={invalid}
                  required
                  maxLength={120}
                />
              )}
            </Field>
            <Field label={t('setup.defaultLanguage')}>
              {(id) => (
                <Select
                  id={id}
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as 'en' | 'sq')}
                >
                  <option value="en">English</option>
                  <option value="sq">Shqip</option>
                </Select>
              )}
            </Field>
          </>
        ) : (
          <>
            <Alert tone="info" icon={<ShieldCheck size={18} />}>
              {t('setup.ownerIntro')}
            </Alert>
            <Alert tone={usingDefaults(username, password) ? 'warning' : 'success'}>
              {usingDefaults(username, password)
                ? t('setup.defaultsNote', {
                    username: DEFAULT_OWNER.username,
                    password: DEFAULT_OWNER.password,
                  })
                : t('setup.defaultsChanged')}
            </Alert>
            <div className="form-grid">
              <Field label={t('setup.fullName')} error={fieldError(error, 'owner.fullName')}>
                {(id, invalid) => (
                  <Input
                    id={id}
                    autoFocus
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    aria-invalid={invalid}
                    required
                  />
                )}
              </Field>
              <Field
                label={t('auth.username')}
                hint={t('employees.usernameHint')}
                error={fieldError(error, 'owner.username')}
              >
                {(id, invalid) => (
                  <Input
                    id={id}
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    aria-invalid={invalid}
                    required
                  />
                )}
              </Field>
              <Field
                label={t('auth.password')}
                hint={t('auth.passwordRules')}
                error={fieldError(error, 'owner.password')}
              >
                {(id, invalid) => (
                  <Input
                    id={id}
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    aria-invalid={invalid}
                    required
                    minLength={4}
                  />
                )}
              </Field>
              <Field label={t('auth.confirmPassword')} error={fieldError(error, 'confirm')}>
                {(id, invalid) => (
                  <Input
                    id={id}
                    type="password"
                    autoComplete="new-password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    aria-invalid={invalid}
                    required
                  />
                )}
              </Field>
            </div>
          </>
        )}
        <div className="form-actions">
          {step === 1 && <Button onClick={() => setStep(0)}>{t('common.back')}</Button>}
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={step === 0 && !businessName.trim()}
          >
            {step === 0 ? t('common.next') : t('setup.finish')}
          </Button>
        </div>
      </form>
      <div className="card auth__card auth__card--wide" style={{ padding: 16, gap: 10 }}>
        <RestoreEntry onClick={() => setRestoring(true)} />
        <Button variant="ghost" size="sm" onClick={() => setImporting(true)}>
          <Usb size={14} /> {t('setup.importOpen')}
        </Button>
      </div>
      {restoring && <RestoreFileDialog mode="fresh" onClose={() => setRestoring(false)} />}
      {importing && <TransferImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}

/**
 * Brings a whole system over from another PC (0.27.5). Only on a fresh installation: the server
 * refuses it as soon as a user exists. The owner logs in with the OLD PC's account afterwards.
 */
function TransferImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [code, setCode] = useState('');
  const [done, setDone] = useState(false);
  const mutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('no file');
      const uploaded = await apiUpload<{ id: string }>(
        '/system/transfer/upload',
        file,
        { fileName: file.name.replace(/[^A-Za-z0-9._-]/g, '_') },
        { headers: { 'x-archive-password': code } },
      );
      await api('/system/transfer/restore', {
        method: 'POST',
        body: { backupId: uploaded.id, code },
      });
    },
    onSuccess: () => setDone(true),
    onError: (err) => {
      if (
        err instanceof ApiError &&
        (err.code === 'ARCHIVE_PASSWORD_WRONG' || err.code === 'ARCHIVE_CORRUPT')
      ) {
        toast.error(t('setup.importWrongCode'));
        return;
      }
      if (err instanceof ApiError && err.code === 'TRANSFER_VERSION_NEWER') {
        toast.error(t('setup.importVersionNewer'));
        return;
      }
      toastApiError(toast, err, t);
    },
  });
  const valid = file !== null && /^\d{4}$/.test(code);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('setup.importTitle')}
      size="md"
      locked={mutation.isPending}
      footer={
        done ? (
          <Button variant="primary" onClick={() => window.location.reload()}>
            {t('setup.importContinue')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={mutation.isPending}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!valid}
              loading={mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {t('setup.importStart')}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <Alert tone="success">{t('setup.importDone')}</Alert>
      ) : (
        <div className="stack">
          <p className="muted">{t('setup.importHelp')}</p>
          <input
            ref={fileInput}
            type="file"
            accept=".enc"
            hidden
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
          <Field label={t('setup.importFile')}>
            {() => (
              <Button onClick={() => fileInput.current?.click()} disabled={mutation.isPending}>
                <Usb size={14} /> {file ? file.name : t('setup.importFile')}
              </Button>
            )}
          </Field>
          <Field label={t('setup.importCode')}>
            {(id) => (
              <Input
                id={id}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
            )}
          </Field>
        </div>
      )}
    </Dialog>
  );
}
