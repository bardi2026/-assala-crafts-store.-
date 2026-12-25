import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  FREE_SHIPPING_THRESHOLD,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentStatus,
} from '../db.js';
import {
  createStripeCheckoutSession,
  generateSandboxReference,
  getPaymentMode,
  resolvePaymentProvider,
  verifySandboxCard,
  verifyStripeWebhookSignature,
} from '../payments.js';
import {
  CUSTOMER_COOKIE_NAME,
  createCustomerSessionToken,
  hashPassword,
  verifyCustomerSession,
  verifyPassword,
} from '../auth.js';

const ADMIN_COOKIE_NAME = 'assala_admin';
const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function getAdminPassword(): string {
  return process.env.ADMIN_PASSWORD || 'Assala@2026';
}

function createSessionToken(): string {
  const payload = Buffer.from(
    JSON.stringify({ role: 'owner', exp: Date.now() + 1000 * 60 * 60 * 12 }),
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function verifyAdminSession(req: Request): boolean {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[ADMIN_COOKIE_NAME];
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as { role?: string; exp?: number };
    return decoded.role === 'owner' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!verifyAdminSession(req)) {
    res.status(401).json({ error: 'يلزم تسجيل دخول صاحب المتجر أولاً' });
    return;
  }
  next();
}

interface OrderItemInput {
  productId: number;
  quantity: number;
}

function slugify(input: string): string {
  const base = input
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base || 'craft'}-${suffix}`;
}

interface CouponRow {
  id: number;
  code: string;
  discount_type: 'percent' | 'fixed';
  discount_value: number;
  min_order: number;
  active: number;
}

function evaluateCoupon(
  db: DatabaseSync,
  rawCode: unknown,
  subtotal: number,
): { coupon: CouponRow; discountAmount: number } {
  const code = String(rawCode ?? '').trim().toUpperCase();
  if (!code) {
    throw new Error('يرجى إدخال رمز الخصم');
  }
  const coupon = db
    .prepare('SELECT * FROM coupons WHERE code = ? AND active = 1')
    .get(code) as CouponRow | undefined;
  if (!coupon) {
    throw new Error('كود الخصم غير صالح أو منتهي الصلاحية');
  }
  if (subtotal < coupon.min_order) {
    throw new Error(
      `الحد الأدنى لاستخدام هذا الكود هو ${coupon.min_order} درهم`,
    );
  }
  const rawDiscount =
    coupon.discount_type === 'percent'
      ? Math.round((subtotal * coupon.discount_value) / 100)
      : coupon.discount_value;
  const discountAmount = Math.min(subtotal, Math.max(0, rawDiscount));
  return { coupon, discountAmount };
}

function generateOrderNumber(): string {
  const now = new Date();
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const randPart = Math.floor(1000 + Math.random() * 9000);
  return `ASS-${datePart}-${randPart}`;
}

export function createApiRouter(db: DatabaseSync): Router {
  const router = Router();

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'assala-crafts-store' });
  });

  router.get('/admin/me', (req: Request, res: Response) => {
    res.json({ authenticated: verifyAdminSession(req) });
  });

  router.post('/admin/login', (req: Request, res: Response) => {
    const password = String(req.body?.password ?? '');
    const expected = getAdminPassword();
    const passBuf = Buffer.from(password);
    const expBuf = Buffer.from(expected);

    if (
      passBuf.length !== expBuf.length ||
      !crypto.timingSafeEqual(passBuf, expBuf)
    ) {
      res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
      return;
    }

    const token = createSessionToken();
    res.setHeader(
      'Set-Cookie',
      `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200`,
    );
    res.json({ authenticated: true });
  });

  router.post('/admin/logout', (_req: Request, res: Response) => {
    res.setHeader(
      'Set-Cookie',
      `${ADMIN_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
    );
    res.json({ authenticated: false });
  });

  router.get('/categories', (_req: Request, res: Response) => {
    const rows = db
      .prepare(`
        SELECT c.*, COUNT(p.id) AS product_count
        FROM categories c
        LEFT JOIN products p ON p.category_id = c.id
        GROUP BY c.id
        ORDER BY c.sort_order ASC, c.id ASC
      `)
      .all();
    res.json({ categories: rows });
  });

  router.get('/countries', (req: Request, res: Response) => {
    const includeAll = req.query.all === '1' && verifyAdminSession(req);
    const sql = includeAll
      ? 'SELECT * FROM countries ORDER BY sort_order ASC, id ASC'
      : 'SELECT * FROM countries WHERE active = 1 ORDER BY sort_order ASC, id ASC';
    const countries = db.prepare(sql).all();
    res.json({ countries });
  });

  router.post('/countries', requireAdmin, (req: Request, res: Response) => {
    const {
      code,
      name_ar,
      name_en,
      shipping_cost = 35,
      sort_order = 99,
    } = req.body ?? {};
    const normalizedCode = String(code ?? '').trim().toUpperCase();
    const trimmedAr = String(name_ar ?? '').trim();
    const trimmedEn = String(name_en ?? '').trim();
    const numericCost = Number(shipping_cost);
    const numericSort = Number(sort_order);

    if (!normalizedCode || normalizedCode.length < 2 || normalizedCode.length > 5) {
      res.status(400).json({ error: 'رمز الدولة يجب أن يتكون من 2 إلى 5 أحرف' });
      return;
    }
    if (!trimmedAr || !trimmedEn) {
      res.status(400).json({ error: 'يرجى إدخال اسم الدولة بالعربية والإنجليزية' });
      return;
    }
    if (!Number.isFinite(numericCost) || numericCost < 0) {
      res.status(400).json({ error: 'تكلفة الشحن غير صالحة' });
      return;
    }

    try {
      const info = db
        .prepare(`
          INSERT INTO countries (code, name_ar, name_en, shipping_cost, active, sort_order)
          VALUES (?, ?, ?, ?, 1, ?)
        `)
        .run(
          normalizedCode,
          trimmedAr,
          trimmedEn,
          numericCost,
          Number.isFinite(numericSort) ? Math.trunc(numericSort) : 99,
        );
      const country = db
        .prepare('SELECT * FROM countries WHERE id = ?')
        .get(Number(info.lastInsertRowid));
      res.status(201).json({ country });
    } catch {
      res.status(400).json({ error: 'رمز الدولة موجود مسبقاً' });
    }
  });

  router.put('/countries/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف الدولة غير صالح' });
      return;
    }
    const existing = db
      .prepare('SELECT * FROM countries WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'الدولة غير موجودة' });
      return;
    }

    const body = req.body ?? {};
    const nameAr =
      typeof body.name_ar === 'string' && body.name_ar.trim()
        ? body.name_ar.trim()
        : String(existing.name_ar);
    const nameEn =
      typeof body.name_en === 'string' && body.name_en.trim()
        ? body.name_en.trim()
        : String(existing.name_en);
    const shippingCost =
      body.shipping_cost !== undefined && Number.isFinite(Number(body.shipping_cost))
        ? Number(body.shipping_cost)
        : Number(existing.shipping_cost);
    const sortOrder =
      body.sort_order !== undefined && Number.isFinite(Number(body.sort_order))
        ? Math.trunc(Number(body.sort_order))
        : Number(existing.sort_order);

    if (shippingCost < 0) {
      res.status(400).json({ error: 'تكلفة الشحن لا يمكن أن تكون سالبة' });
      return;
    }

    db.prepare(`
      UPDATE countries
      SET name_ar = ?, name_en = ?, shipping_cost = ?, sort_order = ?
      WHERE id = ?
    `).run(nameAr, nameEn, shippingCost, sortOrder, id);

    const country = db.prepare('SELECT * FROM countries WHERE id = ?').get(id);
    res.json({ country });
  });

  router.patch('/countries/:id/toggle', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف الدولة غير صالح' });
      return;
    }
    const existing = db
      .prepare('SELECT id, active FROM countries WHERE id = ?')
      .get(id) as { id: number; active: number } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'الدولة غير موجودة' });
      return;
    }
    if (existing.active) {
      const activeCount = db
        .prepare('SELECT COUNT(*) AS count FROM countries WHERE active = 1')
        .get() as { count: number };
      if (activeCount.count <= 1) {
        res.status(400).json({ error: 'يجب إبقاء دولة شحن واحدة مفعلة على الأقل' });
        return;
      }
    }
    const nextActive = existing.active ? 0 : 1;
    db.prepare('UPDATE countries SET active = ? WHERE id = ?').run(nextActive, id);
    const country = db.prepare('SELECT * FROM countries WHERE id = ?').get(id);
    res.json({ country });
  });

  router.get('/products', (req: Request, res: Response) => {
    const {
      category,
      search,
      city,
      country,
      featured,
      sort = 'featured',
      minPrice,
      maxPrice,
    } = req.query as Record<string, string | undefined>;

    const where: string[] = [];
    const params: (string | number)[] = [];

    if (category && category !== 'all') {
      where.push('c.slug = ?');
      params.push(category);
    }

    if (city && city !== 'all') {
      where.push('p.artisan_city = ?');
      params.push(city);
    }

    if (country && country !== 'all') {
      where.push('p.artisan_country = ?');
      params.push(country);
    }

    if (featured === '1' || featured === 'true') {
      where.push('p.featured = 1');
    }

    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      where.push(
        '(p.name LIKE ? OR p.description LIKE ? OR p.artisan_city LIKE ? OR p.artisan_country LIKE ? OR p.material LIKE ? OR c.name_ar LIKE ?)',
      );
      params.push(q, q, q, q, q, q);
    }

    if (minPrice && !Number.isNaN(Number(minPrice))) {
      where.push('p.price >= ?');
      params.push(Number(minPrice));
    }

    if (maxPrice && !Number.isNaN(Number(maxPrice))) {
      where.push('p.price <= ?');
      params.push(Number(maxPrice));
    }

    let orderBy = 'p.featured DESC, p.id DESC';
    if (sort === 'price_asc') orderBy = 'p.price ASC';
    else if (sort === 'price_desc') orderBy = 'p.price DESC';
    else if (sort === 'newest') orderBy = 'p.id DESC';

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `
      SELECT p.*, c.name_ar AS category_name, c.slug AS category_slug
      FROM products p
      JOIN categories c ON c.id = p.category_id
      ${whereSql}
      ORDER BY ${orderBy}
    `;

    const products = db.prepare(sql).all(...params);
    const cities = db
      .prepare('SELECT DISTINCT artisan_city FROM products ORDER BY artisan_city ASC')
      .all() as { artisan_city: string }[];
    const countries = db
      .prepare('SELECT DISTINCT artisan_country FROM products ORDER BY artisan_country ASC')
      .all() as { artisan_country: string }[];

    res.json({
      products,
      cities: cities.map((r) => r.artisan_city),
      countries: countries.map((r) => r.artisan_country),
    });
  });

  router.get('/products/:id', (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف المنتج غير صالح' });
      return;
    }

    const product = db
      .prepare(`
        SELECT p.*, c.name_ar AS category_name, c.slug AS category_slug
        FROM products p
        JOIN categories c ON c.id = p.category_id
        WHERE p.id = ?
      `)
      .get(id) as { id: number; name: string } | undefined;

    if (!product) {
      res.status(404).json({ error: 'المنتج غير موجود' });
      return;
    }

    const reviews = db
      .prepare(
        'SELECT * FROM reviews WHERE product_id = ? OR product_name = ? ORDER BY id DESC LIMIT 20',
      )
      .all(product.id, product.name);

    res.json({ product, reviews });
  });

  router.post('/products', requireAdmin, (req: Request, res: Response) => {
    const {
      name,
      category_id,
      price,
      old_price = null,
      stock = 1,
      artisan_city,
      artisan_country = 'المغرب',
      artisan_name = 'ورشة الحرفيين',
      material = 'صناعة يدوية تقليدية',
      dimensions = '',
      description,
      image_url = '/images/ceramic-fez.jpg',
      featured = 0,
      badge = null,
    } = req.body ?? {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'اسم المنتج مطلوب' });
      return;
    }
    const numericPrice = Number(price);
    const numericCategoryId = Number(category_id);
    const numericStock = Number(stock);

    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      res.status(400).json({ error: 'السعر يجب أن يكون أكبر من صفر' });
      return;
    }
    if (!Number.isInteger(numericCategoryId)) {
      res.status(400).json({ error: 'يرجى اختيار الفئة' });
      return;
    }
    if (!Number.isInteger(numericStock) || numericStock < 0) {
      res.status(400).json({ error: 'الكمية المتوفرة غير صالحة' });
      return;
    }
    if (!artisan_city || typeof artisan_city !== 'string' || !artisan_city.trim()) {
      res.status(400).json({ error: 'مدينة الصنع مطلوبة' });
      return;
    }

    const catExists = db
      .prepare('SELECT id FROM categories WHERE id = ?')
      .get(numericCategoryId);
    if (!catExists) {
      res.status(400).json({ error: 'الفئة المختارة غير موجودة' });
      return;
    }

    const numericOldPrice =
      old_price !== null && old_price !== '' && Number.isFinite(Number(old_price))
        ? Number(old_price)
        : null;

    const info = db
      .prepare(`
        INSERT INTO products (
          slug, name, category_id, price, old_price, stock,
          artisan_city, artisan_country, artisan_name, material, dimensions,
          description, image_url, featured, badge
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        slugify(name),
        name.trim(),
        numericCategoryId,
        numericPrice,
        numericOldPrice,
        numericStock,
        artisan_city.trim(),
        String(artisan_country).trim() || 'المغرب',
        String(artisan_name).trim() || 'ورشة الحرفيين',
        String(material).trim() || 'صناعة يدوية تقليدية',
        String(dimensions).trim(),
        String(description ?? 'منتج تقليدي مصنوع يدوياً بعناية وإتقان.').trim(),
        String(image_url).trim() || '/images/ceramic-fez.jpg',
        featured ? 1 : 0,
        badge ? String(badge).trim() : null,
      );

    const created = db
      .prepare(`
        SELECT p.*, c.name_ar AS category_name, c.slug AS category_slug
        FROM products p
        JOIN categories c ON c.id = p.category_id
        WHERE p.id = ?
      `)
      .get(Number(info.lastInsertRowid));

    res.status(201).json({ product: created });
  });

  router.put('/products/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف المنتج غير صالح' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM products WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'المنتج غير موجود' });
      return;
    }

    const body = req.body ?? {};
    const name =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : String(existing.name);
    const categoryId =
      body.category_id !== undefined && Number.isInteger(Number(body.category_id))
        ? Number(body.category_id)
        : Number(existing.category_id);
    const price =
      body.price !== undefined && Number.isFinite(Number(body.price))
        ? Number(body.price)
        : Number(existing.price);
    const oldPrice =
      body.old_price !== undefined
        ? body.old_price !== null &&
          body.old_price !== '' &&
          Number.isFinite(Number(body.old_price))
          ? Number(body.old_price)
          : null
        : (existing.old_price as number | null);
    const stock =
      body.stock !== undefined && Number.isInteger(Number(body.stock))
        ? Number(body.stock)
        : Number(existing.stock);
    const artisanCity =
      typeof body.artisan_city === 'string' && body.artisan_city.trim()
        ? body.artisan_city.trim()
        : String(existing.artisan_city);
    const artisanCountry =
      typeof body.artisan_country === 'string' && body.artisan_country.trim()
        ? body.artisan_country.trim()
        : String(existing.artisan_country || 'المغرب');
    const artisanName =
      typeof body.artisan_name === 'string' && body.artisan_name.trim()
        ? body.artisan_name.trim()
        : String(existing.artisan_name);
    const material =
      typeof body.material === 'string' && body.material.trim()
        ? body.material.trim()
        : String(existing.material);
    const dimensions =
      body.dimensions !== undefined
        ? String(body.dimensions ?? '').trim()
        : String(existing.dimensions ?? '');
    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : String(existing.description);
    const imageUrl =
      typeof body.image_url === 'string' && body.image_url.trim()
        ? body.image_url.trim()
        : String(existing.image_url);
    const featured =
      body.featured !== undefined
        ? body.featured
          ? 1
          : 0
        : Number(existing.featured);
    const badge =
      body.badge !== undefined
        ? body.badge
          ? String(body.badge).trim()
          : null
        : (existing.badge as string | null);

    if (price <= 0 || stock < 0) {
      res.status(400).json({ error: 'بيانات السعر أو المخزون غير صالحة' });
      return;
    }

    const catExists = db
      .prepare('SELECT id FROM categories WHERE id = ?')
      .get(categoryId);
    if (!catExists) {
      res.status(400).json({ error: 'الفئة المختارة غير موجودة' });
      return;
    }

    db.prepare(`
      UPDATE products
      SET name = ?, category_id = ?, price = ?, old_price = ?, stock = ?,
          artisan_city = ?, artisan_country = ?, artisan_name = ?, material = ?, dimensions = ?,
          description = ?, image_url = ?, featured = ?, badge = ?
      WHERE id = ?
    `).run(
      name,
      categoryId,
      price,
      oldPrice,
      stock,
      artisanCity,
      artisanCountry,
      artisanName,
      material,
      dimensions,
      description,
      imageUrl,
      featured,
      badge,
      id,
    );

    const updated = db
      .prepare(`
        SELECT p.*, c.name_ar AS category_name, c.slug AS category_slug
        FROM products p
        JOIN categories c ON c.id = p.category_id
        WHERE p.id = ?
      `)
      .get(id);

    res.json({ product: updated });
  });

  router.delete('/products/:id', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف المنتج غير صالح' });
      return;
    }

    const result = db.prepare('DELETE FROM products WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'المنتج غير موجود' });
      return;
    }
    res.json({ deleted: true });
  });

  router.post('/coupons/validate', (req: Request, res: Response) => {
    const { code, subtotal } = req.body ?? {};
    const numericSubtotal = Number(subtotal);
    if (!Number.isFinite(numericSubtotal) || numericSubtotal < 0) {
      res.status(400).json({ error: 'المبلغ الإجمالي غير صالح' });
      return;
    }
    try {
      const { coupon, discountAmount } = evaluateCoupon(db, code, numericSubtotal);
      res.json({
        coupon: {
          code: coupon.code,
          discount_type: coupon.discount_type,
          discount_value: coupon.discount_value,
          min_order: coupon.min_order,
        },
        discount_amount: discountAmount,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'كود الخصم غير صالح';
      res.status(400).json({ error: message });
    }
  });

  router.get('/coupons', requireAdmin, (_req: Request, res: Response) => {
    const coupons = db.prepare('SELECT * FROM coupons ORDER BY id DESC').all();
    res.json({ coupons });
  });

  router.post('/coupons', requireAdmin, (req: Request, res: Response) => {
    const { code, discount_type, discount_value, min_order = 0 } = req.body ?? {};
    const normalizedCode = String(code ?? '').trim().toUpperCase();
    const numericValue = Number(discount_value);
    const numericMin = Number(min_order);

    if (!normalizedCode || normalizedCode.length < 3) {
      res.status(400).json({ error: 'رمز الكوبون يجب أن لا يقل عن 3 أحرف' });
      return;
    }
    if (discount_type !== 'percent' && discount_type !== 'fixed') {
      res.status(400).json({ error: 'نوع الخصم غير صالح' });
      return;
    }
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
      res.status(400).json({ error: 'قيمة الخصم يجب أن تكون أكبر من صفر' });
      return;
    }
    if (discount_type === 'percent' && numericValue > 90) {
      res.status(400).json({ error: 'نسبة الخصم لا يمكن أن تتجاوز 90%' });
      return;
    }
    if (!Number.isFinite(numericMin) || numericMin < 0) {
      res.status(400).json({ error: 'الحد الأدنى للطلب غير صالح' });
      return;
    }

    try {
      const info = db
        .prepare(`
          INSERT INTO coupons (code, discount_type, discount_value, min_order, active)
          VALUES (?, ?, ?, ?, 1)
        `)
        .run(normalizedCode, discount_type, numericValue, numericMin);
      const coupon = db
        .prepare('SELECT * FROM coupons WHERE id = ?')
        .get(Number(info.lastInsertRowid));
      res.status(201).json({ coupon });
    } catch {
      res.status(400).json({ error: 'رمز الكوبون موجود مسبقاً' });
    }
  });

  router.patch('/coupons/:id/toggle', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف الكوبون غير صالح' });
      return;
    }
    const existing = db
      .prepare('SELECT id, active FROM coupons WHERE id = ?')
      .get(id) as { id: number; active: number } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'الكوبون غير موجود' });
      return;
    }
    const nextActive = existing.active ? 0 : 1;
    db.prepare('UPDATE coupons SET active = ? WHERE id = ?').run(nextActive, id);
    const coupon = db.prepare('SELECT * FROM coupons WHERE id = ?').get(id);
    res.json({ coupon });
  });

  router.post('/orders', (req: Request, res: Response) => {
    const {
      customer_name,
      phone,
      country = 'المغرب',
      city,
      address,
      notes = '',
      payment_method = 'الدفع عند الاستلام',
      coupon_code = '',
      items,
    } = req.body ?? {};

    if (!customer_name || !String(customer_name).trim()) {
      res.status(400).json({ error: 'يرجى إدخال الاسم الكامل' });
      return;
    }
    if (!phone || !String(phone).trim()) {
      res.status(400).json({ error: 'يرجى إدخال رقم الهاتف' });
      return;
    }
    if (!city || !String(city).trim()) {
      res.status(400).json({ error: 'يرجى اختيار المدينة' });
      return;
    }
    if (!address || !String(address).trim()) {
      res.status(400).json({ error: 'يرجى إدخال عنوان التوصيل' });
      return;
    }
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'سلة التسوق فارغة' });
      return;
    }

    const countryInput = String(country || 'المغرب').trim();
    const matchedCountry = db
      .prepare(
        'SELECT * FROM countries WHERE active = 1 AND (UPPER(code) = UPPER(?) OR name_ar = ? OR LOWER(name_en) = LOWER(?))',
      )
      .get(countryInput, countryInput, countryInput) as
      | { code: string; name_ar: string; name_en: string; shipping_cost: number }
      | undefined;

    if (!matchedCountry) {
      res.status(400).json({ error: 'الدولة المختارة غير مدعومة حالياً للشحن' });
      return;
    }

    const normalizedItems: OrderItemInput[] = items.map((it: Record<string, unknown>) => ({
      productId: Number(it.productId),
      quantity: Number(it.quantity),
    }));

    for (const item of normalizedItems) {
      if (!Number.isInteger(item.productId) || !Number.isInteger(item.quantity) || item.quantity <= 0) {
        res.status(400).json({ error: 'تفاصيل المنتجات في السلة غير صالحة' });
        return;
      }
    }

    try {
      db.exec('BEGIN IMMEDIATE;');

      let subtotal = 0;
      const verifiedItems: {
        productId: number;
        name: string;
        price: number;
        quantity: number;
      }[] = [];

      for (const item of normalizedItems) {
        const product = db
          .prepare('SELECT id, name, price, stock FROM products WHERE id = ?')
          .get(item.productId) as
          | { id: number; name: string; price: number; stock: number }
          | undefined;

        if (!product) {
          throw new Error(`المنتج رقم ${item.productId} غير موجود`);
        }
        if (product.stock < item.quantity) {
          throw new Error(
            `الكمية المطلوبة من "${product.name}" غير متوفرة حالياً (المتوفر: ${product.stock})`,
          );
        }

        subtotal += product.price * item.quantity;
        verifiedItems.push({
          productId: product.id,
          name: product.name,
          price: product.price,
          quantity: item.quantity,
        });
      }

      let appliedCouponCode: string | null = null;
      let discountAmount = 0;
      if (coupon_code && String(coupon_code).trim()) {
        const evaluated = evaluateCoupon(db, coupon_code, subtotal);
        appliedCouponCode = evaluated.coupon.code;
        discountAmount = evaluated.discountAmount;
      }

      const discountedSubtotal = Math.max(0, subtotal - discountAmount);
      const isDomestic = matchedCountry.code.toUpperCase() === 'MA';
      const shippingCost = isDomestic
        ? subtotal >= FREE_SHIPPING_THRESHOLD
          ? 0
          : matchedCountry.shipping_cost
        : matchedCountry.shipping_cost;
      const total = discountedSubtotal + shippingCost;
      const orderNumber = generateOrderNumber();
      const paymentMethodStr = String(payment_method).trim() || 'الدفع عند الاستلام';
      const paymentProvider = resolvePaymentProvider(paymentMethodStr);
      const signedInCustomerId = verifyCustomerSession(req);

      const orderRes = db
        .prepare(`
          INSERT INTO orders (
            order_number, customer_id, customer_name, phone, country, city, address, notes,
            payment_method, payment_status, payment_provider,
            coupon_code, discount_amount, subtotal, shipping_cost, total, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, 'جديد')
        `)
        .run(
          orderNumber,
          signedInCustomerId,
          String(customer_name).trim(),
          String(phone).trim(),
          matchedCountry.name_ar,
          String(city).trim(),
          String(address).trim(),
          String(notes).trim(),
          paymentMethodStr,
          paymentProvider,
          appliedCouponCode,
          discountAmount,
          subtotal,
          shippingCost,
          total,
        );

      const orderId = Number(orderRes.lastInsertRowid);
      const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity)
        VALUES (?, ?, ?, ?, ?)
      `);
      const decrementStock = db.prepare(`
        UPDATE products SET stock = stock - ? WHERE id = ?
      `);

      for (const vItem of verifiedItems) {
        insertItem.run(orderId, vItem.productId, vItem.name, vItem.price, vItem.quantity);
        decrementStock.run(vItem.quantity, vItem.productId);
      }

      db.exec('COMMIT;');

      const createdOrder = db
        .prepare('SELECT * FROM orders WHERE id = ?')
        .get(orderId);
      const createdItems = db
        .prepare('SELECT * FROM order_items WHERE order_id = ?')
        .all(orderId);

      res.status(201).json({
        order: createdOrder,
        items: createdItems,
      });
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      const message = err instanceof Error ? err.message : 'تعذر إتمام الطلب';
      res.status(400).json({ error: message });
    }
  });

  router.get('/orders', (req: Request, res: Response) => {
    const { orderNumber } = req.query as { orderNumber?: string };

    if (orderNumber && orderNumber.trim()) {
      const order = db
        .prepare('SELECT * FROM orders WHERE order_number = ?')
        .get(orderNumber.trim().toUpperCase());
      if (!order) {
        res.status(404).json({ error: 'لم يتم العثور على طلب بهذا الرقم' });
        return;
      }
      const items = db
        .prepare('SELECT * FROM order_items WHERE order_id = ?')
        .all((order as { id: number }).id);
      res.json({ order, items });
      return;
    }

    if (!verifyAdminSession(req)) {
      res.status(401).json({ error: 'يلزم تسجيل دخول صاحب المتجر أولاً' });
      return;
    }

    const orders = db
      .prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 100')
      .all() as { id: number }[];
    const getItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?');

    const enriched = orders.map((o) => ({
      ...o,
      items: getItems.all(o.id),
    }));

    res.json({ orders: enriched });
  });

  router.patch('/orders/:id/status', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const { status } = req.body ?? {};

    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف الطلب غير صالح' });
      return;
    }

    if (!ORDER_STATUSES.includes(status as OrderStatus)) {
      res.status(400).json({ error: 'حالة الطلب غير صالحة' });
      return;
    }

    try {
      db.exec('BEGIN IMMEDIATE;');
      const existing = db
        .prepare('SELECT id, status FROM orders WHERE id = ?')
        .get(id) as { id: number; status: OrderStatus } | undefined;

      if (!existing) {
        db.exec('ROLLBACK;');
        res.status(404).json({ error: 'الطلب غير موجود' });
        return;
      }

      if (existing.status !== status) {
        const orderItems = db
          .prepare('SELECT product_id, product_name, quantity FROM order_items WHERE order_id = ?')
          .all(id) as { product_id: number | null; product_name: string; quantity: number }[];

        if (existing.status !== 'ملغي' && status === 'ملغي') {
          const restoreStock = db.prepare(
            'UPDATE products SET stock = stock + ? WHERE id = ?',
          );
          for (const item of orderItems) {
            if (item.product_id !== null) {
              restoreStock.run(item.quantity, item.product_id);
            }
          }
        } else if (existing.status === 'ملغي' && status !== 'ملغي') {
          const getProd = db.prepare('SELECT id, name, stock FROM products WHERE id = ?');
          const decStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
          for (const item of orderItems) {
            if (item.product_id !== null) {
              const prod = getProd.get(item.product_id) as
                | { id: number; name: string; stock: number }
                | undefined;
              if (!prod || prod.stock < item.quantity) {
                throw new Error(
                  `لا يمكن إعادة تفعيل الطلب لعدم توفر مخزون كافٍ من "${item.product_name}"`,
                );
              }
              decStock.run(item.quantity, item.product_id);
            }
          }
        }
      }

      db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, id);
      db.exec('COMMIT;');

      const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      res.json({ order: updated });
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      const message = err instanceof Error ? err.message : 'تعذر تحديث حالة الطلب';
      res.status(400).json({ error: message });
    }
  });

  router.get('/stats', requireAdmin, (_req: Request, res: Response) => {
    const totals = db
      .prepare(`
        SELECT
          COUNT(*) AS total_orders,
          COALESCE(SUM(CASE WHEN status != 'ملغي' THEN total ELSE 0 END), 0) AS total_revenue,
          COALESCE(SUM(CASE WHEN status IN ('جديد', 'قيد التحضير') THEN 1 ELSE 0 END), 0) AS active_orders
        FROM orders
      `)
      .get();

    const inventory = db
      .prepare(`
        SELECT
          COUNT(*) AS total_products,
          COALESCE(SUM(CASE WHEN stock <= 5 THEN 1 ELSE 0 END), 0) AS low_stock_count
        FROM products
      `)
      .get();

    res.json({
      stats: {
        ...(totals as Record<string, unknown>),
        ...(inventory as Record<string, unknown>),
      },
    });
  });

  router.get('/reviews', (_req: Request, res: Response) => {
    const reviews = db
      .prepare('SELECT * FROM reviews ORDER BY id DESC LIMIT 50')
      .all();
    const summary = db
      .prepare(`
        SELECT
          COUNT(*) AS total_reviews,
          COALESCE(ROUND(AVG(rating), 1), 0) AS average_rating
        FROM reviews
      `)
      .get();

    res.json({ reviews, summary });
  });

  router.post('/reviews', (req: Request, res: Response) => {
    const {
      product_id = null,
      customer_name,
      city,
      product_name = 'منتج من دار الأصالة',
      rating,
      comment,
    } = req.body ?? {};

    if (!customer_name || !String(customer_name).trim()) {
      res.status(400).json({ error: 'يرجى إدخال اسمك' });
      return;
    }
    if (!city || !String(city).trim()) {
      res.status(400).json({ error: 'يرجى إدخال المدينة' });
      return;
    }
    const numericRating = Number(rating);
    if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
      res.status(400).json({ error: 'التقييم يجب أن يكون بين 1 و 5 نجوم' });
      return;
    }
    if (!comment || String(comment).trim().length < 5) {
      res.status(400).json({ error: 'يرجى كتابة تعليق لا يقل عن 5 أحرف' });
      return;
    }

    let resolvedProductId: number | null = null;
    let resolvedProductName = String(product_name).trim() || 'منتج من دار الأصالة';
    if (product_id !== null && product_id !== '' && Number.isInteger(Number(product_id))) {
      const prod = db
        .prepare('SELECT id, name FROM products WHERE id = ?')
        .get(Number(product_id)) as { id: number; name: string } | undefined;
      if (prod) {
        resolvedProductId = prod.id;
        if (!product_name || product_name === 'منتج من دار الأصالة') {
          resolvedProductName = prod.name;
        }
      }
    }

    const info = db
      .prepare(`
        INSERT INTO reviews (product_id, customer_name, city, product_name, rating, comment)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        resolvedProductId,
        String(customer_name).trim(),
        String(city).trim(),
        resolvedProductName,
        numericRating,
        String(comment).trim(),
      );

    const review = db
      .prepare('SELECT * FROM reviews WHERE id = ?')
      .get(Number(info.lastInsertRowid));
    const summary = db
      .prepare(`
        SELECT
          COUNT(*) AS total_reviews,
          COALESCE(ROUND(AVG(rating), 1), 0) AS average_rating
        FROM reviews
      `)
      .get();

    res.status(201).json({ review, summary });
  });

  router.get('/payments/config', (_req: Request, res: Response) => {
    const mode = getPaymentMode();
    res.json({
      mode,
      currency: (process.env.STRIPE_CURRENCY || 'MAD').toUpperCase(),
      sandbox_enabled: mode === 'sandbox',
    });
  });

  router.post('/payments/sandbox/confirm', (req: Request, res: Response) => {
    if (getPaymentMode() !== 'sandbox') {
      res.status(403).json({ error: 'الدفع التجريبي غير متاح عند تفعيل بوابة Stripe الحقيقية' });
      return;
    }

    const { order_number, card_number, expiry, cvv } = req.body ?? {};
    const normalizedOrderNumber = String(order_number ?? '').trim().toUpperCase();
    if (!normalizedOrderNumber) {
      res.status(400).json({ error: 'رقم الطلب مطلوب' });
      return;
    }

    const order = db
      .prepare('SELECT * FROM orders WHERE order_number = ?')
      .get(normalizedOrderNumber) as Record<string, unknown> | undefined;
    if (!order) {
      res.status(404).json({ error: 'لم يتم العثور على الطلب' });
      return;
    }
    if (order.status === 'ملغي') {
      res.status(400).json({ error: 'لا يمكن دفع طلب ملغي' });
      return;
    }
    if (order.payment_status === 'paid') {
      res.json({
        order,
        payment_reference: order.payment_reference,
        already_paid: true,
      });
      return;
    }

    const check = verifySandboxCard(
      String(card_number ?? ''),
      String(expiry ?? ''),
      String(cvv ?? ''),
    );
    if (!check.ok) {
      if (check.last4 === '0002' || check.last4 === '0069') {
        db.prepare(
          "UPDATE orders SET payment_status = 'failed', payment_provider = 'sandbox' WHERE id = ?",
        ).run(Number(order.id));
        res.status(402).json({ error: check.reason });
        return;
      }
      res.status(400).json({ error: check.reason });
      return;
    }

    const ref = generateSandboxReference();
    db.prepare(`
      UPDATE orders
      SET payment_status = 'paid',
          payment_provider = 'sandbox',
          payment_reference = ?,
          paid_at = datetime('now')
      WHERE id = ?
    `).run(ref, Number(order.id));

    const updated = db
      .prepare('SELECT * FROM orders WHERE id = ?')
      .get(Number(order.id));
    res.json({
      order: updated,
      payment_reference: ref,
      card_last4: check.last4,
    });
  });

  router.post('/payments/stripe/session', async (req: Request, res: Response) => {
    if (getPaymentMode() !== 'stripe') {
      res.status(400).json({
        error: 'بوابة Stripe غير مفعلة حالياً — أضف متغير البيئة STRIPE_SECRET_KEY لتفعيلها',
      });
      return;
    }

    const { order_number } = req.body ?? {};
    const normalizedOrderNumber = String(order_number ?? '').trim().toUpperCase();
    const order = db
      .prepare('SELECT * FROM orders WHERE order_number = ?')
      .get(normalizedOrderNumber) as Record<string, unknown> | undefined;
    if (!order) {
      res.status(404).json({ error: 'لم يتم العثور على الطلب' });
      return;
    }
    if (order.payment_status === 'paid') {
      res.status(400).json({ error: 'تم دفع هذا الطلب مسبقاً' });
      return;
    }

    const origin =
      req.headers.origin || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    try {
      const session = await createStripeCheckoutSession({
        orderNumber: String(order.order_number),
        totalAmountMad: Number(order.total),
        customerPhone: String(order.phone || ''),
        successUrl: `${origin}/?payment=success&order=${encodeURIComponent(String(order.order_number))}`,
        cancelUrl: `${origin}/?payment=cancelled&order=${encodeURIComponent(String(order.order_number))}`,
      });

      db.prepare(`
        UPDATE orders
        SET payment_provider = 'stripe',
            payment_reference = ?
        WHERE id = ?
      `).run(session.id, Number(order.id));

      res.json({ checkout_url: session.url, session_id: session.id });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر بدء جلسة الدفع';
      res.status(502).json({ error: message });
    }
  });

  router.post('/payments/stripe/webhook', (req: Request, res: Response) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
    const rawBody = (req as Request & { rawBody?: string }).rawBody || '';
    const signature = req.headers['stripe-signature'];
    const sigStr = Array.isArray(signature) ? signature[0] : signature;

    if (!verifyStripeWebhookSignature(rawBody, sigStr, webhookSecret)) {
      res.status(400).json({ error: 'توقيع Webhook غير صالح' });
      return;
    }

    const event = req.body as {
      type?: string;
      data?: {
        object?: {
          id?: string;
          client_reference_id?: string;
          metadata?: { order_number?: string };
        };
      };
    };
    const obj = event.data?.object;
    const orderNumber = obj?.metadata?.order_number || obj?.client_reference_id;

    if (orderNumber && event.type === 'checkout.session.completed') {
      db.prepare(`
        UPDATE orders
        SET payment_status = 'paid',
            payment_provider = 'stripe',
            payment_reference = COALESCE(?, payment_reference),
            paid_at = datetime('now')
        WHERE order_number = ?
      `).run(obj?.id ?? null, orderNumber);
    } else if (orderNumber && event.type === 'checkout.session.expired') {
      db.prepare(`
        UPDATE orders
        SET payment_status = 'failed'
        WHERE order_number = ? AND payment_status != 'paid'
      `).run(orderNumber);
    }

    res.json({ received: true });
  });

  router.post('/orders/:orderNumber/switch-cod', (req: Request, res: Response) => {
    const orderNumber = String(req.params.orderNumber ?? '').trim().toUpperCase();
    const order = db
      .prepare('SELECT * FROM orders WHERE order_number = ?')
      .get(orderNumber) as Record<string, unknown> | undefined;
    if (!order) {
      res.status(404).json({ error: 'لم يتم العثور على الطلب' });
      return;
    }
    if (order.payment_status === 'paid') {
      res.status(400).json({ error: 'تم دفع هذا الطلب إلكترونياً ولا يمكن تغييره' });
      return;
    }

    db.prepare(`
      UPDATE orders
      SET payment_method = 'الدفع عند الاستلام',
          payment_provider = 'cod',
          payment_status = 'pending'
      WHERE id = ?
    `).run(Number(order.id));

    const updated = db
      .prepare('SELECT * FROM orders WHERE id = ?')
      .get(Number(order.id));
    res.json({ order: updated });
  });

  router.patch('/orders/:id/payment-status', requireAdmin, (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const { payment_status } = req.body ?? {};
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'معرف الطلب غير صالح' });
      return;
    }
    if (!PAYMENT_STATUSES.includes(payment_status as PaymentStatus)) {
      res.status(400).json({ error: 'حالة الدفع غير صالحة' });
      return;
    }
    const existing = db.prepare('SELECT id FROM orders WHERE id = ?').get(id);
    if (!existing) {
      res.status(404).json({ error: 'الطلب غير موجود' });
      return;
    }
    if (payment_status === 'paid') {
      db.prepare(`
        UPDATE orders
        SET payment_status = 'paid', paid_at = COALESCE(paid_at, datetime('now'))
        WHERE id = ?
      `).run(id);
    } else {
      db.prepare('UPDATE orders SET payment_status = ?, paid_at = NULL WHERE id = ?').run(
        payment_status,
        id,
      );
    }
    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    res.json({ order: updated });
  });

  function formatSafeCustomer(row: Record<string, unknown> | undefined) {
    if (!row) return null;
    let wishlist: number[] = [];
    try {
      const parsed = JSON.parse(String(row.wishlist_json || '[]'));
      if (Array.isArray(parsed)) {
        wishlist = parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0);
      }
    } catch {
      wishlist = [];
    }
    return {
      id: Number(row.id),
      full_name: String(row.full_name),
      email: String(row.email),
      phone: String(row.phone || ''),
      country: String(row.country || 'المغرب'),
      city: String(row.city || ''),
      address: String(row.address || ''),
      wishlist,
      created_at: String(row.created_at || ''),
    };
  }

  function requireCustomer(req: Request, res: Response, next: NextFunction): void {
    const customerId = verifyCustomerSession(req);
    if (!customerId) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول إلى حسابك أولاً' });
      return;
    }
    (req as Request & { customerId?: number }).customerId = customerId;
    next();
  }

  router.get('/customers/me', (req: Request, res: Response) => {
    const customerId = verifyCustomerSession(req);
    if (!customerId) {
      res.json({ customer: null });
      return;
    }
    const row = db
      .prepare('SELECT * FROM customers WHERE id = ?')
      .get(customerId) as Record<string, unknown> | undefined;
    res.json({ customer: formatSafeCustomer(row) });
  });

  router.post('/customers/register', (req: Request, res: Response) => {
    const {
      full_name,
      email,
      password,
      phone = '',
      country = 'المغرب',
      city = '',
      address = '',
    } = req.body ?? {};

    const trimmedName = String(full_name ?? '').trim();
    const normalizedEmail = String(email ?? '').trim().toLowerCase();
    const passStr = String(password ?? '');

    if (!trimmedName || trimmedName.length < 2) {
      res.status(400).json({ error: 'يرجى إدخال الاسم الكامل' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح' });
      return;
    }
    if (passStr.length < 6) {
      res.status(400).json({ error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف' });
      return;
    }

    const exists = db
      .prepare('SELECT id FROM customers WHERE email = ?')
      .get(normalizedEmail);
    if (exists) {
      res.status(409).json({ error: 'هذا البريد الإلكتروني مسجل مسبقاً' });
      return;
    }

    const passwordHash = hashPassword(passStr);
    const info = db
      .prepare(`
        INSERT INTO customers (full_name, email, phone, country, city, address, password_hash, wishlist_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, '[]')
      `)
      .run(
        trimmedName,
        normalizedEmail,
        String(phone).trim(),
        String(country).trim() || 'المغرب',
        String(city).trim(),
        String(address).trim(),
        passwordHash,
      );

    const customerId = Number(info.lastInsertRowid);
    const token = createCustomerSessionToken(customerId);
    res.setHeader(
      'Set-Cookie',
      `${CUSTOMER_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`,
    );

    const created = db
      .prepare('SELECT * FROM customers WHERE id = ?')
      .get(customerId) as Record<string, unknown> | undefined;
    res.status(201).json({ customer: formatSafeCustomer(created) });
  });

  router.post('/customers/login', (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};
    const normalizedEmail = String(email ?? '').trim().toLowerCase();
    const passStr = String(password ?? '');

    if (!normalizedEmail || !passStr) {
      res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM customers WHERE email = ?')
      .get(normalizedEmail) as Record<string, unknown> | undefined;
    if (!row || !verifyPassword(passStr, String(row.password_hash || ''))) {
      res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' });
      return;
    }

    const customerId = Number(row.id);
    const token = createCustomerSessionToken(customerId);
    res.setHeader(
      'Set-Cookie',
      `${CUSTOMER_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`,
    );
    res.json({ customer: formatSafeCustomer(row) });
  });

  router.post('/customers/logout', (_req: Request, res: Response) => {
    res.setHeader(
      'Set-Cookie',
      `${CUSTOMER_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
    );
    res.json({ customer: null });
  });

  router.put('/customers/me', requireCustomer, (req: Request, res: Response) => {
    const customerId = (req as Request & { customerId?: number }).customerId!;
    const existing = db
      .prepare('SELECT * FROM customers WHERE id = ?')
      .get(customerId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'الحساب غير موجود' });
      return;
    }

    const body = req.body ?? {};
    const fullName =
      typeof body.full_name === 'string' && body.full_name.trim().length >= 2
        ? body.full_name.trim()
        : String(existing.full_name);
    const phone =
      body.phone !== undefined ? String(body.phone ?? '').trim() : String(existing.phone || '');
    const country =
      body.country !== undefined && String(body.country).trim()
        ? String(body.country).trim()
        : String(existing.country || 'المغرب');
    const city =
      body.city !== undefined ? String(body.city ?? '').trim() : String(existing.city || '');
    const address =
      body.address !== undefined
        ? String(body.address ?? '').trim()
        : String(existing.address || '');

    db.prepare(`
      UPDATE customers
      SET full_name = ?, phone = ?, country = ?, city = ?, address = ?
      WHERE id = ?
    `).run(fullName, phone, country, city, address, customerId);

    const updated = db
      .prepare('SELECT * FROM customers WHERE id = ?')
      .get(customerId) as Record<string, unknown> | undefined;
    res.json({ customer: formatSafeCustomer(updated) });
  });

  router.put(
    '/customers/me/wishlist',
    requireCustomer,
    (req: Request, res: Response) => {
      const customerId = (req as Request & { customerId?: number }).customerId!;
      const rawIds = req.body?.productIds;
      if (!Array.isArray(rawIds)) {
        res.status(400).json({ error: 'قائمة المفضلة غير صالحة' });
        return;
      }
      const cleaned = Array.from(
        new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
      );
      db.prepare('UPDATE customers SET wishlist_json = ? WHERE id = ?').run(
        JSON.stringify(cleaned),
        customerId,
      );
      res.json({ wishlist: cleaned });
    },
  );

  router.get(
    '/customers/me/orders',
    requireCustomer,
    (req: Request, res: Response) => {
      const customerId = (req as Request & { customerId?: number }).customerId!;
      const orders = db
        .prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 50')
        .all(customerId) as { id: number }[];
      const getItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?');
      const enriched = orders.map((o) => ({
        ...o,
        items: getItems.all(o.id),
      }));
      res.json({ orders: enriched });
    },
  );

  const ALLOWED_IMAGE_TYPES: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
  };
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  function matchesMagicBytes(buf: Buffer, mime: string): boolean {
    if (buf.length < 12) return false;
    if (mime === 'image/jpeg') {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mime === 'image/png') {
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47
      );
    }
    if (mime === 'image/gif') {
      const header = buf.subarray(0, 6).toString('ascii');
      return header === 'GIF87a' || header === 'GIF89a';
    }
    if (mime === 'image/webp') {
      return (
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    }
    return false;
  }

  router.post('/uploads/image', requireAdmin, (req: Request, res: Response) => {
    const { dataUrl } = req.body ?? {};
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
      res.status(400).json({ error: 'بيانات الصورة غير صالحة' });
      return;
    }

    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'صيغة رفع الصورة غير مدعومة' });
      return;
    }

    const mime = match[1].toLowerCase();
    const ext = ALLOWED_IMAGE_TYPES[mime];
    if (!ext) {
      res.status(400).json({
        error: 'نوع الصورة غير مسموح به. استخدم JPG أو PNG أو WEBP أو GIF فقط.',
      });
      return;
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      res.status(400).json({
        error: 'حجم الصورة يجب أن يكون أقل من 5 ميجابايت',
      });
      return;
    }

    if (!matchesMagicBytes(buffer, mime)) {
      res.status(400).json({
        error: 'محتوى الملف لا يطابق صيغة صورة صالحة',
      });
      return;
    }

    const uploadsDir = path.join(process.cwd(), 'public', 'images', 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const filename = `craft-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
    const targetPath = path.join(uploadsDir, filename);
    fs.writeFileSync(targetPath, buffer);

    res.status(201).json({
      url: `/images/uploads/${filename}`,
      filename,
      size: buffer.length,
    });
  });

  return router;
}
