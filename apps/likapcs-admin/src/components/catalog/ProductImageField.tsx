import { useEffect, useRef, useState } from 'react';
import { ImageIcon, Link2, Trash2, Upload } from 'lucide-react';
import { useI18n } from '../../i18n';
import { fileUrl } from '../../lib/api';
import { isSupportedImage, prepareProductImage } from '../../lib/images';
import { removePlainBackground } from '../../lib/remove-background';
import { Button, Input } from '../ui/primitives';

/** What the dialog should do with the picture when the product is saved. */
export type PendingImage =
  | { kind: 'upload'; blob: Blob; contentType: string; previewUrl: string }
  | { kind: 'link'; url: string }
  | { kind: 'remove' }
  | null;

/**
 * Picture section of the product dialog. Picking a file or a link never talks to the server by
 * itself — the dialog applies the change together with the save (so a new product gets its
 * picture right after it exists, and Cancel really cancels).
 */
export function ProductImageField({
  currentUrl,
  pending,
  onChange,
  disabled,
}: {
  currentUrl: string | null;
  pending: PendingImage;
  onChange: (next: PendingImage) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const fileInput = useRef<HTMLInputElement>(null);
  const [linkOpen, setLinkOpen] = useState(pending?.kind === 'link');
  const [link, setLink] = useState(pending?.kind === 'link' ? pending.url : '');
  const [error, setError] = useState<string | null>(null);
  const [cutout, setCutout] = useState<string | null>(null);
  const [cutoutError, setCutoutError] = useState<string | null>(null);
  const [cutoutBusy, setCutoutBusy] = useState(false);
  const generation = useRef(0);

  // Release object URLs of previews we no longer show.
  const lastPreview = useRef<string | null>(null);
  useEffect(() => {
    const url = pending?.kind === 'upload' ? pending.previewUrl : null;
    if (lastPreview.current && lastPreview.current !== url)
      URL.revokeObjectURL(lastPreview.current);
    lastPreview.current = url;
  }, [pending]);
  useEffect(
    () => () => {
      if (lastPreview.current) URL.revokeObjectURL(lastPreview.current);
    },
    [],
  );

  const preview =
    pending?.kind === 'upload'
      ? pending.previewUrl
      : pending?.kind === 'remove'
        ? null
        : pending?.kind === 'link'
          ? pending.url
          : fileUrl(currentUrl);

  useEffect(() => {
    generation.current += 1;
    setCutout(null);
    setCutoutError(null);
    setCutoutBusy(false);
    return () => {
      generation.current += 1;
    };
  }, [preview]);
  useEffect(
    () => () => {
      if (cutout) URL.revokeObjectURL(cutout);
    },
    [cutout],
  );

  // An intentionally simple, local edge-colour tool, not AI. The original is never changed.
  const makeCutout = async () => {
    if (!preview) return;
    const job = ++generation.current;
    setCutoutBusy(true);
    setCutoutError(null);
    try {
      const response = await fetch(preview);
      if (!response.ok) throw new Error('image');
      const blob = await response.blob();
      if (blob.size > 12 * 1024 * 1024 || blob.type === 'image/gif') throw new Error('image');
      const bitmap = await createImageBitmap(blob);
      const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bitmap.close();
        throw new Error('image');
      }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      data.data.set(removePlainBackground(data.data, canvas.width, canvas.height));
      ctx.putImageData(data, 0, 0);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('image');
      if (generation.current === job) setCutout(URL.createObjectURL(png));
    } catch {
      if (generation.current === job) setCutoutError(t('products.backgroundError'));
    } finally {
      if (generation.current === job) setCutoutBusy(false);
    }
  };

  const pickFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    if (!isSupportedImage(file)) {
      setError(t('products.imageInvalid'));
      return;
    }
    try {
      const prepared = await prepareProductImage(file);
      onChange({
        kind: 'upload',
        blob: prepared.blob,
        contentType: prepared.contentType,
        previewUrl: URL.createObjectURL(prepared.blob),
      });
      setLinkOpen(false);
    } catch {
      setError(t('products.imageInvalid'));
    }
  };

  return (
    <div className="product-image">
      <div className="product-image__preview" aria-hidden={!preview}>
        {preview ? (
          <img src={preview} alt="" onError={() => setError(t('products.imageInvalid'))} />
        ) : (
          <ImageIcon size={28} className="faint" />
        )}
      </div>
      <div className="stack" style={{ gap: 8, flex: 1, minWidth: 0 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            hidden
            data-testid="product-image-file"
            onChange={(e) => {
              void pickFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <Button size="sm" disabled={disabled} onClick={() => fileInput.current?.click()}>
            <Upload size={14} /> {t('products.imageUpload')}
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => setLinkOpen((v) => !v)}>
            <Link2 size={14} /> {t('products.imageFromLink')}
          </Button>
          {preview && (
            <Button size="sm" disabled={disabled || cutoutBusy} onClick={() => void makeCutout()}>
              {t('products.backgroundTry')}
            </Button>
          )}
          {(preview || currentUrl) && pending?.kind !== 'remove' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setLinkOpen(false);
                setLink('');
                onChange(currentUrl ? { kind: 'remove' } : null);
              }}
            >
              <Trash2 size={14} /> {t('products.imageRemove')}
            </Button>
          )}
        </div>
        {cutout && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="faint" style={{ fontSize: 12 }}>
              {t('products.backgroundHint')}
            </div>
            <img
              src={cutout}
              alt={t('products.backgroundPreview')}
              style={{
                maxWidth: 150,
                maxHeight: 130,
                objectFit: 'contain',
                background: 'repeating-conic-gradient(#ccc 0% 25%, #fff 0% 50%) 0 0 / 16px 16px',
              }}
            />
            <div className="row" style={{ gap: 8 }}>
              <a className="btn btn--sm" href={cutout} download="product-transparent.png">
                {t('products.backgroundDownload')}
              </a>
              <Button size="sm" onClick={() => setCutout(null)}>
                {t('common.close')}
              </Button>
            </div>
          </div>
        )}
        {cutoutError && (
          <div className="text-danger" style={{ fontSize: 12 }}>
            {cutoutError}
          </div>
        )}
        {linkOpen && (
          <div className="row" style={{ gap: 8 }}>
            <Input
              value={link}
              placeholder={t('products.imageLinkPlaceholder')}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (/^https?:\/\//i.test(link.trim()))
                    onChange({ kind: 'link', url: link.trim() });
                }
              }}
              data-testid="product-image-link"
            />
            <Button
              size="sm"
              variant="primary"
              disabled={!/^https?:\/\//i.test(link.trim())}
              onClick={() => onChange({ kind: 'link', url: link.trim() })}
            >
              {t('products.imageLinkApply')}
            </Button>
          </div>
        )}
        <div className="faint" style={{ fontSize: 12 }}>
          {pending && pending.kind !== 'remove'
            ? t('products.imagePendingHint')
            : t('products.imageHint')}
        </div>
        {error && (
          <div className="text-danger" style={{ fontSize: 12 }}>
            {error}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Small rounded thumbnail used in lists; falls back to a neutral placeholder.
 * `thumb` (0.37.0): the small copy of the picture, shown instead of the full one when it exists.
 */
export function ProductThumb({
  url,
  thumb,
  size = 36,
  name,
}: {
  url: string | null;
  thumb?: string | null;
  size?: number;
  name?: string;
}) {
  const src = fileUrl(thumb ?? url);
  return (
    <span
      className="product-thumb"
      style={{ width: size, height: size }}
      role={src ? 'img' : undefined}
      aria-label={src ? name : undefined}
    >
      {src ? (
        <img src={src} alt="" loading="lazy" decoding="async" />
      ) : (
        <ImageIcon size={Math.round(size * 0.45)} />
      )}
    </span>
  );
}
