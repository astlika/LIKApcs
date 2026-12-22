import { useQueries } from '@tanstack/react-query';
import type { ProductSummary } from '@likapcs/shared';
import { useI18n } from '../../i18n';
import { api } from '../../lib/api';
import { ProductPicker } from '../catalog/ProductPicker';
import { Button, Card } from '../ui/primitives';

export function QuickProductsSettings({
  ids,
  disabled,
  onChange,
}: {
  ids: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { language } = useI18n();
  const sq = language === 'sq';
  const products = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['products', 'quick', id],
      queryFn: () => api<ProductSummary>(`/products/${id}`),
      staleTime: 30_000,
    })),
  });
  return (
    <Card
      title={sq ? 'Produktet e shpejta për PC' : 'Quick products for PCs'}
      subtitle={
        sq
          ? 'Zgjidh deri në 12 produkte; shfaqen si butona kur shton produkte në faturën e PC-së.'
          : 'Choose up to 12 products; they appear as buttons when adding to a PC bill.'
      }
    >
      <div className="stack">
        {ids.map((id, index) => (
          <div key={id} className="row" style={{ gap: 8 }}>
            <span>
              {products[index]?.data?.name ??
                (sq ? 'Produkt i padisponueshëm' : 'Unavailable product')}
            </span>
            <Button
              size="sm"
              disabled={disabled}
              onClick={() => onChange(ids.filter((x) => x !== id))}
            >
              ×
            </Button>
          </div>
        ))}
        {!disabled && ids.length < 12 && (
          <ProductPicker
            browse
            exclude={ids}
            onPick={(product) => onChange([...ids, product.id])}
          />
        )}
      </div>
    </Card>
  );
}
