import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { registerPlugin } from '@capacitor/core';
import { isNative } from '../native';
import {
  DEFAULT_PHONE_CARD,
  memberCardSvg,
  memberCardDesignSchema,
  type CustomerSummary,
} from '@likapcs/shared';
import { api } from '../api';
import { CustomerPicker } from '../components/CustomerPicker';

const CardImage = registerPlugin<{
  save(options: { base64: string; filename: string }): Promise<{ uri: string }>;
}>('CardImage');

/** A staff member can find a customer and share that customer's card from this phone. */
export function MemberCards() {
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const settings = useQuery({
    queryKey: ['phone', 'public-settings'],
    queryFn: () => api<Record<string, unknown>>('/settings/public'),
  });
  const levelDesign = useQuery({
    queryKey: ['phone', 'card-design', customer?.membershipTypeId],
    queryFn: () =>
      api<{ physical: unknown; phone: unknown }>(
        `/membership-types/${customer!.membershipTypeId}/card-design`,
      ),
    enabled: !!customer?.membershipTypeId,
  });
  const svg = useMemo(
    () =>
      customer
        ? memberCardSvg(
            {
              shopName:
                typeof settings.data?.['business.name'] === 'string'
                  ? settings.data['business.name']
                  : 'LIKApcs',
              customerName: customer.name,
              cardNumber: customer.cardNumber,
              level: customer.member?.name ?? customer.membership ?? null,
            },
            memberCardDesignSchema.safeParse(
              levelDesign.data?.phone ?? settings.data?.['membership.card_phone_design'],
            ).success
              ? memberCardDesignSchema.parse(
                  levelDesign.data?.phone ?? settings.data?.['membership.card_phone_design'],
                )
              : DEFAULT_PHONE_CARD,
            'phone',
          )
        : null,
    [customer, settings.data, levelDesign.data],
  );

  const save = async () => {
    if (!customer || !svg) return;
    setError('');
    setMessage('');
    setWorking(true);
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Nuk u përgatit fotografia.'));
        img.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = 1080;
      canvas.height = 1920;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Nuk u përgatit fotografia.');
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Nuk u krijua fotografia.'))),
          'image/png',
        ),
      );
      const file = new File([blob], `anetaresia-${customer.cardNumber}.png`, { type: 'image/png' });
      if (isNative()) {
        const base64 = canvas.toDataURL('image/png').split(',')[1];
        if (!base64) throw new Error('Nuk u krijua fotografia.');
        await CardImage.save({ base64, filename: file.name });
        setMessage('Fotoja u ruajt te Pictures/LIKApcs.');
      } else if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Kartela e anëtarësimit' });
      } else {
        const downloadUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 60_000);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError'))
        setError(err instanceof Error ? err.message : 'Nuk u ruajt fotografia.');
    } finally {
      URL.revokeObjectURL(url);
      setWorking(false);
    }
  };
  return (
    <section className="stack">
      <div className="card stack">
        <h2>Kartela për telefon</h2>
        <p className="muted">Zgjidh klientin për të përgatitur kartelën e tij me barkod.</p>
        <CustomerPicker selected={customer} onSelect={setCustomer} />
        {customer?.membershipTypeId && levelDesign.isError && (
          <p role="alert">Dizajni i nivelit nuk u lexua. Provoni përsëri.</p>
        )}
        {svg && !(customer?.membershipTypeId && (levelDesign.isLoading || levelDesign.isError)) && (
          <>
            <img
              alt="Kartela e anëtarësimit"
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
              style={{ width: 'min(100%, 340px)', borderRadius: 14, alignSelf: 'center' }}
            />
            <button type="button" className="btn" disabled={working} onClick={() => void save()}>
              {working ? 'Duke përgatitur…' : 'Shkarko ose shpërndaj foton'}
            </button>
          </>
        )}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
