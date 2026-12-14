import { useState, type PointerEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_PHONE_CARD,
  DEFAULT_PHYSICAL_CARD,
  memberCardDesignSchema,
  memberCardSvg,
  type MemberCardDesign,
  type MembershipTypeSummary,
  type SettingsMap,
} from '@likapcs/shared';
import { api } from '../../lib/api';
import { Button, Dialog } from '../ui/primitives';
import type { CardFace } from '../../lib/membership';

type Format = 'physical' | 'phone';
type Element = 'shop' | 'name' | 'level' | 'logo';
type Point = { x: number; y: number; scale: number };
type Overrides = { physical: MemberCardDesign | null; phone: MemberCardDesign | null };
const defaults: Record<Format, Record<Element, Point>> = {
  physical: {
    shop: { x: 8.4, y: 13.3, scale: 1 },
    name: { x: 4.9, y: 45.4, scale: 1 },
    level: { x: 4.9, y: 51, scale: 1 },
    logo: { x: 83.6, y: 5.9, scale: 1 },
  },
  phone: {
    shop: { x: 9.3, y: 10.94, scale: 1 },
    name: { x: 6.5, y: 40.6, scale: 1 },
    level: { x: 6.5, y: 44.8, scale: 1 },
    logo: { x: 79.2, y: 4.7, scale: 1 },
  },
};
const labels: Record<Element, string> = {
  shop: 'Emri i biznesit',
  name: 'Emri i klientit',
  level: 'Niveli',
  logo: 'Logo',
};
export function CardDesigner({
  face,
  open,
  onClose,
}: {
  face: CardFace;
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ['settings', 'public'],
    queryFn: () => api<Partial<SettingsMap>>('/settings/public', { auth: false }),
  });
  const levels = useQuery({
    queryKey: ['membership-types', 'all'],
    queryFn: () => api<{ items: MembershipTypeSummary[] }>('/membership-types'),
    enabled: open,
  });
  const [format, setFormat] = useState<Format>('physical');
  const [scope, setScope] = useState('global');
  const [element, setElement] = useState<Element>('name');
  const [edits, setEdits] = useState<Record<string, MemberCardDesign>>({});
  const [uploadError, setUploadError] = useState('');
  const overrides = useQuery({
    queryKey: ['card-design', scope],
    queryFn: () => api<Overrides>(`/membership-types/${scope}/card-design`),
    enabled: open && scope !== 'global',
  });
  const key =
    format === 'physical' ? 'membership.card_physical_design' : 'membership.card_phone_design';
  const draftKey = `${scope}:${format}`;
  const globalParsed = memberCardDesignSchema.safeParse(settings.data?.[key]);
  const base = globalParsed.success
    ? globalParsed.data
    : format === 'physical'
      ? DEFAULT_PHYSICAL_CARD
      : DEFAULT_PHONE_CARD;
  const levelParsed = memberCardDesignSchema.safeParse(overrides.data?.[format]);
  const current =
    edits[draftKey] ?? (scope !== 'global' && levelParsed.success ? levelParsed.data : base);
  const change = (next: MemberCardDesign) => setEdits((old) => ({ ...old, [draftKey]: next }));
  const point = current.positions?.[element] ?? defaults[format][element];
  const move = (next: Partial<Point>) =>
    change({ ...current, positions: { ...current.positions, [element]: { ...point, ...next } } });
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type === 'pointermove' && e.buttons !== 1) return;
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    move({
      x: Math.max(0, Math.min(95, Math.round((1000 * (e.clientX - rect.left)) / rect.width) / 10)),
      y: Math.max(2, Math.min(52, Math.round((1000 * (e.clientY - rect.top)) / rect.height) / 10)),
    });
  };
  const upload = (field: 'logo' | 'background', file: File | undefined) => {
    if (!file) return;
    setUploadError('');
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 175000) {
      setUploadError('Përdorni PNG ose JPEG deri në 175 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setUploadError('Fotoja nuk u lexua dot.');
    reader.onload = () => {
      const parsed = memberCardDesignSchema.safeParse({ ...current, [field]: reader.result });
      if (!parsed.success) {
        setUploadError('Fotoja nuk është e vlefshme.');
        return;
      }
      setEdits((old) => ({
        ...old,
        [draftKey]: { ...(old[draftKey] ?? current), [field]: parsed.data[field] },
      }));
    };
    reader.readAsDataURL(file);
  };
  const preview = memberCardSvg({ ...face, level: face.level?.name ?? null }, current, format);
  const save = useMutation({
    mutationFn: (reset: boolean) =>
      scope === 'global'
        ? api('/settings', { method: 'PATCH', body: { [key]: current } })
        : api(`/membership-types/${scope}/card-design`, {
            method: 'PATCH',
            body: { format, design: reset ? null : current },
          }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['settings', 'public'] }),
        qc.invalidateQueries({ queryKey: ['card-design'] }),
      ]);
      setEdits((old) => {
        const copy = { ...old };
        delete copy[draftKey];
        return copy;
      });
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Dizajni i kartelave"
      description="Dizajne të ndara për kartën fizike dhe telefonin. Barkodi mbetet në zonën e mbrojtur."
    >
      <div className="stack" style={{ gap: 12 }}>
        <label>
          Për cilin nivel?{' '}
          <select
            value={scope}
            disabled={save.isPending}
            onChange={(e) => {
              setScope(e.target.value);
              save.reset();
            }}
          >
            <option value="global">Të gjithë — dizajni bazë</option>
            {levels.data?.items.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        {scope !== 'global' && overrides.isError && (
          <p role="alert">Nuk u lexua dizajni i nivelit. Provoni përsëri.</p>
        )}
        <div className="row" style={{ gap: 8 }}>
          <Button
            variant={format === 'physical' ? 'primary' : 'ghost'}
            disabled={save.isPending}
            onClick={() => {
              setFormat('physical');
              save.reset();
            }}
          >
            Kartela fizike
          </Button>
          <Button
            variant={format === 'phone' ? 'primary' : 'ghost'}
            disabled={save.isPending}
            onClick={() => {
              setFormat('phone');
              save.reset();
            }}
          >
            Telefon
          </Button>
        </div>
        <div
          onPointerDown={drag}
          onPointerMove={drag}
          style={{
            position: 'relative',
            width: '100%',
            maxWidth: format === 'phone' ? 220 : 440,
            alignSelf: 'center',
            touchAction: 'none',
            cursor: 'crosshair',
          }}
          title="Tërhiq elementin e zgjedhur"
        >
          <img
            alt="Pamja paraprake"
            draggable={false}
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(preview)}`}
            style={{ display: 'block', width: '100%', borderRadius: 14, pointerEvents: 'none' }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: `${point.x}%`,
              top: `${point.y}%`,
              width: 14,
              height: 14,
              borderRadius: '50%',
              border: '2px solid white',
              background: '#4f46e5',
              transform: 'translate(-50%, -50%)',
              pointerEvents: 'none',
            }}
          />
        </div>
        <p className="faint">
          Zgjidh elementin, pastaj tërhiqe mbi pamjen ose përdor shiritat. Barkodi nuk mund të
          mbulohet.
        </p>
        <label>
          Elementi{' '}
          <select value={element} onChange={(e) => setElement(e.target.value as Element)}>
            {(Object.keys(labels) as Element[]).map((v) => (
              <option key={v} value={v}>
                {labels[v]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Majtas / djathtas{' '}
          <input
            aria-label="Pozicioni horizontal"
            type="range"
            min="0"
            max="95"
            step="0.5"
            value={point.x}
            onChange={(e) => move({ x: Number(e.target.value) })}
          />
        </label>
        <label>
          Lart / poshtë{' '}
          <input
            aria-label="Pozicioni vertikal"
            type="range"
            min="2"
            max="52"
            step="0.5"
            value={point.y}
            onChange={(e) => move({ y: Number(e.target.value) })}
          />
        </label>
        <label>
          Madhësia{' '}
          <input
            aria-label="Madhësia"
            type="range"
            min="0.5"
            max="1.5"
            step="0.05"
            value={point.scale}
            onChange={(e) => move({ scale: Number(e.target.value) })}
          />
        </label>
        <label>
          Stili{' '}
          <select
            value={current.template}
            onChange={(e) =>
              change({ ...current, template: e.target.value as MemberCardDesign['template'] })
            }
          >
            <option value="midnight">Midnight</option>
            <option value="minimal">Minimal</option>
            <option value="aurora">Aurora</option>
          </select>
        </label>
        <label>
          Ngjyra{' '}
          <input
            type="color"
            value={current.accent}
            onChange={(e) => change({ ...current, accent: e.target.value })}
          />
        </label>
        {(['logo', 'background'] as const).map((field) => (
          <div key={field}>
            <label>
              {field === 'logo' ? 'Logo' : 'Foto e sfondit'}{' '}
              <input
                type="file"
                accept="image/png,image/jpeg"
                onChange={(e) => upload(field, e.target.files?.[0])}
              />
            </label>
            {current[field] && (
              <Button
                variant="ghost"
                onClick={() => {
                  const next = { ...current };
                  delete next[field];
                  change(next);
                }}
              >
                Hiq
              </Button>
            )}
          </div>
        ))}
        {uploadError && <p role="alert">{uploadError}</p>}
        {save.isSuccess && <p role="status">Dizajni u ruajt.</p>}
        {save.error && <p role="alert">Nuk u ruajt dizajni. Kontrolloni lidhjen dhe lejet.</p>}
        <Button
          onClick={() => save.mutate(false)}
          disabled={scope !== 'global' && (overrides.isLoading || overrides.isError)}
          loading={save.isPending}
        >
          Ruaj dizajnin
        </Button>
        {scope !== 'global' && (
          <Button
            variant="ghost"
            disabled={save.isPending || overrides.isLoading || overrides.isError}
            onClick={() => save.mutate(true)}
          >
            Përdor dizajnin bazë
          </Button>
        )}
      </div>
    </Dialog>
  );
}
