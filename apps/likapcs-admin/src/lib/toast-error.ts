import { ApiError } from './api';
import type { useI18n } from '../i18n';

type Translate = ReturnType<typeof useI18n>['t'];
interface ErrorToast {
  error: (title: string, message?: string) => void;
}

/**
 * One toast for every failed request, telling the person behind the till what they can do:
 *
 *  - network (the server never answered): say it is about the connection, not about what they
 *    pressed — with the two checks worth doing right now;
 *  - 5xx: the server's own message, plus the request id (`#…`) so support can find the exact
 *    error in the server log instead of hearing "it said error";
 *  - 4xx: the server's own message — it already says what is wrong ("PC is busy", "not enough
 *    stock"…); nothing more to add.
 */
export function toastApiError(toast: ErrorToast, err: unknown, t: Translate): void {
  if (err instanceof ApiError) {
    if (err.isNetwork) {
      toast.error(t('common.errorServerDown'), t('common.errorServerDownHint'));
      return;
    }
    if (err.status >= 500) {
      toast.error(
        err.message || t('common.errorGeneric'),
        err.requestId ? `#${err.requestId}` : undefined,
      );
      return;
    }
    toast.error(err.message || t('common.errorGeneric'));
    return;
  }
  toast.error(t('common.errorGeneric'));
}
