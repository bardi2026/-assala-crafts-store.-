import crypto from 'node:crypto';

export type PaymentMode = 'stripe' | 'sandbox';
export type PaymentProvider = 'cod' | 'bank_transfer' | 'sandbox' | 'stripe';

export function getPaymentMode(): PaymentMode {
  return process.env.STRIPE_SECRET_KEY ? 'stripe' : 'sandbox';
}

export function isOnlinePaymentMethod(method: string): boolean {
  const normalized = method.trim().toLowerCase();
  return (
    normalized.includes('بطاقة') ||
    normalized.includes('إلكتروني') ||
    normalized.includes('الكتروني') ||
    normalized.includes('card') ||
    normalized.includes('online') ||
    normalized.includes('stripe')
  );
}

export function resolvePaymentProvider(method: string): PaymentProvider {
  if (isOnlinePaymentMethod(method)) {
    return getPaymentMode();
  }
  const normalized = method.trim().toLowerCase();
  if (normalized.includes('تحويل') || normalized.includes('bank')) {
    return 'bank_transfer';
  }
  return 'cod';
}

export function generateSandboxReference(): string {
  const now = new Date();
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PAY-${datePart}-${rand}`;
}

export function isValidLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function verifySandboxCard(rawCardNumber: string, rawExpiry: string, rawCvv: string): {
  ok: boolean;
  reason?: string;
  last4?: string;
} {
  const digits = String(rawCardNumber ?? '').replace(/\D+/g, '');
  if (!isValidLuhn(digits)) {
    return { ok: false, reason: 'رقم البطاقة غير صالح. تأكد من إدخال الأرقام بشكل صحيح.' };
  }

  const expiry = String(rawExpiry ?? '').trim();
  const expMatch = /^(\d{2})\/(\d{2,4})$/.exec(expiry);
  if (!expMatch) {
    return { ok: false, reason: 'صيغة تاريخ الانتهاء غير صالحة (MM/YY).' };
  }
  const month = Number(expMatch[1]);
  const rawYear = Number(expMatch[2]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  if (month < 1 || month > 12) {
    return { ok: false, reason: 'شهر انتهاء البطاقة غير صالح.' };
  }
  const now = new Date();
  const expEnd = new Date(year, month, 0, 23, 59, 59);
  if (expEnd < now) {
    return { ok: false, reason: 'البطاقة منتهية الصلاحية.' };
  }

  const cvv = String(rawCvv ?? '').replace(/\D+/g, '');
  if (cvv.length < 3 || cvv.length > 4) {
    return { ok: false, reason: 'رمز الأمان (CVV) يجب أن يتكون من 3 أو 4 أرقام.' };
  }

  const last4 = digits.slice(-4);
  if (last4 === '0002' || last4 === '0069') {
    return { ok: false, reason: 'تم رفض العملية من طرف البنك (بطاقة اختبار مرفوضة).', last4 };
  }

  return { ok: true, last4 };
}

export async function createStripeCheckoutSession(params: {
  orderNumber: string;
  totalAmountMad: number;
  customerPhone?: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; url: string }> {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('Stripe غير مهيأ حالياً (STRIPE_SECRET_KEY غير موجود)');
  }

  const currency = (process.env.STRIPE_CURRENCY || 'mad').toLowerCase();
  const unitAmount = Math.round(params.totalAmountMad * 100);

  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', params.successUrl);
  form.set('cancel_url', params.cancelUrl);
  form.set('client_reference_id', params.orderNumber);
  form.set('metadata[order_number]', params.orderNumber);
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', currency);
  form.set('line_items[0][price_data][unit_amount]', String(unitAmount));
  form.set(
    'line_items[0][price_data][product_data][name]',
    `طلب دار الأصالة #${params.orderNumber}`,
  );

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });

  const data = (await res.json()) as {
    id?: string;
    url?: string;
    error?: { message?: string };
  };

  if (!res.ok || !data.id || !data.url) {
    throw new Error(data.error?.message || 'تعذر إنشاء جلسة الدفع عبر Stripe');
  }

  return { id: data.id, url: data.url };
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => {
      const idx = kv.indexOf('=');
      return idx === -1 ? [kv, ''] : [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()];
    }),
  );
  const timestamp = parts.t;
  const sig = parts.v1;
  if (!timestamp || !sig) return false;

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');

  const sigBuf = Buffer.from(sig, 'hex');
  const expBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length === 0 || sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}
