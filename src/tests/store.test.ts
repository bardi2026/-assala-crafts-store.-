import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server.js';

let server: http.Server;
let baseUrl = '';

async function request(path: string, options?: RequestInit) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
  });
  const data = await res.json();
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
}

async function loginAsOwner(): Promise<string> {
  const res = await request('/api/admin/login', {
    method: 'POST',
    body: JSON.stringify({ password: process.env.ADMIN_PASSWORD || 'Assala@2026' }),
  });
  assert.equal(res.status, 200);
  assert.ok(res.setCookie);
  return res.setCookie.split(';')[0];
}

describe('Dar Al-Assala Traditional Crafts Store API', () => {
  before(async () => {
    const { app } = createApp(':memory:');
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('seeds categories and traditional craft products', async () => {
    const catRes = await request('/api/categories');
    assert.equal(catRes.status, 200);
    assert.equal(catRes.data.categories.length, 6);

    const prodRes = await request('/api/products');
    assert.equal(prodRes.status, 200);
    assert.ok(prodRes.data.products.length >= 9);

    const unauthStats = await request('/api/stats');
    assert.equal(unauthStats.status, 401);

    const cookie = await loginAsOwner();
    const statsRes = await request('/api/stats', {
      headers: { Cookie: cookie },
    });
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.data.stats.active_orders, 0);
    assert.equal(statsRes.data.stats.total_orders, 0);
  });

  it('filters products by category and search query', async () => {
    const res = await request('/api/products?category=ceramics&search=فاس');
    assert.equal(res.status, 200);
    assert.ok(res.data.products.length >= 1);
    assert.equal(res.data.products[0].category_slug, 'ceramics');
  });

  it('creates an order, applies free shipping above 600 DH, and decrements stock', async () => {
    const prodList = await request('/api/products');
    const target = prodList.data.products.find((p: { stock: number }) => p.stock >= 3);
    assert.ok(target);
    const initialStock = target.stock;

    const orderRes = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'محمد الإدريسي',
        phone: '0612345678',
        city: 'فاس',
        address: 'حي البطحاء زنقة 12',
        payment_method: 'الدفع عند الاستلام',
        items: [{ productId: target.id, quantity: 2 }],
      }),
    });

    assert.equal(orderRes.status, 201);
    assert.ok(orderRes.data.order.order_number.startsWith('ASS-'));
    const expectedSubtotal = target.price * 2;
    const expectedShipping = expectedSubtotal >= 600 ? 0 : 35;
    assert.equal(orderRes.data.order.subtotal, expectedSubtotal);
    assert.equal(orderRes.data.order.shipping_cost, expectedShipping);

    const updatedProd = await request(`/api/products/${target.id}`);
    assert.equal(updatedProd.data.product.stock, initialStock - 2);

    const trackRes = await request(
      `/api/orders?orderNumber=${orderRes.data.order.order_number}`,
    );
    assert.equal(trackRes.status, 200);
    assert.equal(trackRes.data.order.customer_name, 'محمد الإدريسي');
  });

  it('rejects orders exceeding available stock', async () => {
    const prodList = await request('/api/products');
    const target = prodList.data.products.find((p: { stock: number }) => p.stock >= 3);
    assert.ok(target);

    const res = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'أحمد',
        phone: '0600000000',
        city: 'الرباط',
        address: 'شارع محمد الخامس',
        items: [{ productId: target.id, quantity: 9999 }],
      }),
    });

    assert.equal(res.status, 400);
    assert.ok(res.data.error);
  });

  it('supports admin product CRUD and order status updates only when authenticated', async () => {
    const catRes = await request('/api/categories');
    const catId = catRes.data.categories[0].id;

    const unauthCreate = await request('/api/products', {
      method: 'POST',
      body: JSON.stringify({
        name: 'منتج غير مصرح',
        category_id: catId,
        price: 100,
        stock: 1,
        artisan_city: 'فاس',
      }),
    });
    assert.equal(unauthCreate.status, 401);

    const wrongLogin = await request('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    assert.equal(wrongLogin.status, 401);

    const cookie = await loginAsOwner();

    const createRes = await request('/api/products', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        name: 'إبريق خزفي تقليدي خاص',
        category_id: catId,
        price: 250,
        stock: 7,
        artisan_city: 'مكناس',
        artisan_name: 'المعلم كريم',
        material: 'طين مزجج',
        description: 'إبريق مصنوع يدوياً',
      }),
    });

    assert.equal(createRes.status, 201);
    const createdId = createRes.data.product.id;

    const updateRes = await request(`/api/products/${createdId}`, {
      method: 'PUT',
      headers: { Cookie: cookie },
      body: JSON.stringify({ price: 275, stock: 10 }),
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.product.price, 275);
    assert.equal(updateRes.data.product.stock, 10);

    const fullUpdateRes = await request(`/api/products/${createdId}`, {
      method: 'PUT',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        artisan_city: 'مراكش',
        description: 'وصف محدث بالكامل',
        featured: 0,
      }),
    });
    assert.equal(fullUpdateRes.status, 200);
    assert.equal(fullUpdateRes.data.product.artisan_city, 'مراكش');
    assert.equal(fullUpdateRes.data.product.description, 'وصف محدث بالكامل');
    assert.equal(fullUpdateRes.data.product.featured, 0);

    const delRes = await request(`/api/products/${createdId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deleted, true);
  });

  it('validates and applies coupons, restores stock on cancel, and links product reviews', async () => {
    const prodList = await request('/api/products');
    const target = prodList.data.products.find((p: { stock: number }) => p.stock >= 3);
    assert.ok(target);
    const startStock = target.stock;

    const validateRes = await request('/api/coupons/validate', {
      method: 'POST',
      body: JSON.stringify({ code: 'assala10', subtotal: target.price }),
    });
    assert.equal(validateRes.status, 200);
    assert.equal(validateRes.data.coupon.code, 'ASSALA10');
    assert.equal(validateRes.data.discount_amount, Math.round(target.price * 0.1));

    const orderRes = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'ليلى العلمي',
        phone: '0661223344',
        city: 'الرباط',
        address: 'أكدال زنقة 5',
        coupon_code: 'ASSALA10',
        items: [{ productId: target.id, quantity: 1 }],
      }),
    });
    assert.equal(orderRes.status, 201);
    assert.equal(orderRes.data.order.coupon_code, 'ASSALA10');
    assert.equal(orderRes.data.order.discount_amount, Math.round(target.price * 0.1));

    const afterOrderProd = await request(`/api/products/${target.id}`);
    assert.equal(afterOrderProd.data.product.stock, startStock - 1);

    const cookie = await loginAsOwner();
    const cancelRes = await request(`/api/orders/${orderRes.data.order.id}/status`, {
      method: 'PATCH',
      headers: { Cookie: cookie },
      body: JSON.stringify({ status: 'ملغي' }),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.order.status, 'ملغي');

    const afterCancelProd = await request(`/api/products/${target.id}`);
    assert.equal(afterCancelProd.data.product.stock, startStock);

    const createCouponRes = await request('/api/coupons', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        code: 'EID20',
        discount_type: 'percent',
        discount_value: 20,
        min_order: 200,
      }),
    });
    assert.equal(createCouponRes.status, 201);
    assert.equal(createCouponRes.data.coupon.code, 'EID20');

    const reviewRes = await request('/api/reviews', {
      method: 'POST',
      body: JSON.stringify({
        product_id: target.id,
        customer_name: 'سعيد العمراني',
        city: 'طنجة',
        rating: 5,
        comment: 'تفاصيل رائعة وجودة عالية جداً',
      }),
    });
    assert.equal(reviewRes.status, 201);

    const prodWithReviews = await request(`/api/products/${target.id}`);
    assert.equal(prodWithReviews.status, 200);
    assert.ok(
      prodWithReviews.data.reviews.some(
        (r: { customer_name: string }) => r.customer_name === 'سعيد العمراني',
      ),
    );
  });

  it('lists seeded customer reviews and creates a new review', async () => {
    const initialRes = await request('/api/reviews');
    assert.equal(initialRes.status, 200);
    assert.ok(initialRes.data.reviews.length >= 4);
    const beforeCount = initialRes.data.summary.total_reviews;

    const createRes = await request('/api/reviews', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'حسناء الفاسي',
        city: 'مكناس',
        product_name: 'مزهرية وطبق خزف آسفي الزمردي',
        rating: 5,
        comment: 'تحفة فنية حقيقية وجودة ممتازة جداً',
      }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.data.review.customer_name, 'حسناء الفاسي');
    assert.equal(createRes.data.summary.total_reviews, beforeCount + 1);
  });

  it('supports countries list, international shipping calculation, artisan_country filter, and admin country CRUD', async () => {
    const countriesRes = await request('/api/countries');
    assert.equal(countriesRes.status, 200);
    assert.ok(countriesRes.data.countries.length >= 49);
    for (const code of ['MA', 'US', 'CA', 'FR', 'DE', 'IT', 'ES']) {
      assert.ok(countriesRes.data.countries.some((c: { code: string }) => c.code === code));
    }
    const fr = countriesRes.data.countries.find((c: { code: string }) => c.code === 'FR');
    assert.ok(fr);
    assert.equal(fr.shipping_cost, 140);

    const prodList = await request('/api/products');
    assert.ok(Array.isArray(prodList.data.countries));
    assert.ok(prodList.data.countries.includes('المغرب'));
    const target = prodList.data.products[0];

    const intlOrder = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'سارة المرابط',
        phone: '+33612345678',
        country: 'FR',
        city: 'باريس',
        address: '10 Rue de Rivoli',
        items: [{ productId: target.id, quantity: 2 }],
      }),
    });
    assert.equal(intlOrder.status, 201);
    assert.equal(intlOrder.data.order.country, 'فرنسا');
    assert.equal(intlOrder.data.order.shipping_cost, 140);

    const badCountryOrder = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'خالد',
        phone: '0600000001',
        country: 'ZZ',
        city: 'غير معروف',
        address: 'شارع 1',
        items: [{ productId: target.id, quantity: 1 }],
      }),
    });
    assert.equal(badCountryOrder.status, 400);

    const unauthAdd = await request('/api/countries', {
      method: 'POST',
      body: JSON.stringify({
        code: 'NZ',
        name_ar: 'نيوزيلندا',
        name_en: 'New Zealand',
        shipping_cost: 240,
      }),
    });
    assert.equal(unauthAdd.status, 401);

    const cookie = await loginAsOwner();
    const addRes = await request('/api/countries', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        code: 'NZ',
        name_ar: 'نيوزيلندا',
        name_en: 'New Zealand',
        shipping_cost: 240,
      }),
    });
    assert.equal(addRes.status, 201);
    const nzId = addRes.data.country.id;

    const updateRes = await request(`/api/countries/${nzId}`, {
      method: 'PUT',
      headers: { Cookie: cookie },
      body: JSON.stringify({ shipping_cost: 255 }),
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.country.shipping_cost, 255);

    const toggleRes = await request(`/api/countries/${nzId}/toggle`, {
      method: 'PATCH',
      headers: { Cookie: cookie },
    });
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.data.country.active, 0);

    const activeAfterToggle = await request('/api/countries');
    assert.ok(!activeAfterToggle.data.countries.some((c: { code: string }) => c.code === 'NZ'));

    const allAsAdmin = await request('/api/countries?all=1', {
      headers: { Cookie: cookie },
    });
    assert.ok(allAsAdmin.data.countries.some((c: { code: string }) => c.code === 'NZ'));

    const catRes = await request('/api/categories');
    const tunisianProd = await request('/api/products', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        name: 'خزف نابل التونسي التقليدي',
        category_id: catRes.data.categories[0].id,
        price: 320,
        stock: 6,
        artisan_city: 'نابل',
        artisan_country: 'تونس',
        description: 'قطعة فخارية مرسومة يدوياً من مدينة نابل.',
      }),
    });
    assert.equal(tunisianProd.status, 201);
    assert.equal(tunisianProd.data.product.artisan_country, 'تونس');

    const filterRes = await request(
      `/api/products?country=${encodeURIComponent('تونس')}`,
    );
    assert.equal(filterRes.status, 200);
    assert.equal(filterRes.data.products.length, 1);
    assert.equal(filterRes.data.products[0].artisan_country, 'تونس');
  });

  it('handles online payment gateway config, sandbox card confirmation/decline, switch to COD, and admin payment status updates', async () => {
    const cfgRes = await request('/api/payments/config');
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.mode, 'sandbox');
    assert.equal(cfgRes.data.sandbox_enabled, true);

    const prodList = await request('/api/products');
    const target = prodList.data.products.find((p: { stock: number }) => p.stock >= 3);
    assert.ok(target);

    const onlineOrder = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'ياسين التازي',
        phone: '0611223344',
        country: 'MA',
        city: 'الدار البيضاء',
        address: 'المعاريف زنقة 8',
        payment_method: 'بطاقة بنكية (دفع إلكتروني)',
        items: [{ productId: target.id, quantity: 1 }],
      }),
    });
    assert.equal(onlineOrder.status, 201);
    assert.equal(onlineOrder.data.order.payment_provider, 'sandbox');
    assert.equal(onlineOrder.data.order.payment_status, 'pending');
    const orderNumber = onlineOrder.data.order.order_number;

    const badFormat = await request('/api/payments/sandbox/confirm', {
      method: 'POST',
      body: JSON.stringify({
        order_number: orderNumber,
        card_number: '1234',
        expiry: '12/28',
        cvv: '123',
      }),
    });
    assert.equal(badFormat.status, 400);

    const declined = await request('/api/payments/sandbox/confirm', {
      method: 'POST',
      body: JSON.stringify({
        order_number: orderNumber,
        card_number: '4000000000000002',
        expiry: '12/28',
        cvv: '123',
      }),
    });
    assert.equal(declined.status, 402);

    const afterDecline = await request(`/api/orders?orderNumber=${orderNumber}`);
    assert.equal(afterDecline.data.order.payment_status, 'failed');

    const paidRes = await request('/api/payments/sandbox/confirm', {
      method: 'POST',
      body: JSON.stringify({
        order_number: orderNumber,
        card_number: '4242 4242 4242 4242',
        expiry: '12/28',
        cvv: '123',
      }),
    });
    assert.equal(paidRes.status, 200);
    assert.equal(paidRes.data.order.payment_status, 'paid');
    assert.ok(String(paidRes.data.payment_reference).startsWith('PAY-'));
    assert.equal(paidRes.data.card_last4, '4242');

    const switchPaidBlocked = await request(`/api/orders/${orderNumber}/switch-cod`, {
      method: 'POST',
    });
    assert.equal(switchPaidBlocked.status, 400);

    const pendingOrder = await request('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: 'ندى بنجلون',
        phone: '0655443322',
        country: 'MA',
        city: 'فاس',
        address: 'المدينة الجديدة',
        payment_method: 'بطاقة بنكية (دفع إلكتروني)',
        items: [{ productId: target.id, quantity: 1 }],
      }),
    });
    const switchOk = await request(
      `/api/orders/${pendingOrder.data.order.order_number}/switch-cod`,
      { method: 'POST' },
    );
    assert.equal(switchOk.status, 200);
    assert.equal(switchOk.data.order.payment_provider, 'cod');
    assert.equal(switchOk.data.order.payment_status, 'pending');

    const unauthPatch = await request(
      `/api/orders/${pendingOrder.data.order.id}/payment-status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ payment_status: 'paid' }),
      },
    );
    assert.equal(unauthPatch.status, 401);

    const cookie = await loginAsOwner();
    const adminPaid = await request(
      `/api/orders/${pendingOrder.data.order.id}/payment-status`,
      {
        method: 'PATCH',
        headers: { Cookie: cookie },
        body: JSON.stringify({ payment_status: 'paid' }),
      },
    );
    assert.equal(adminPaid.status, 200);
    assert.equal(adminPaid.data.order.payment_status, 'paid');
    assert.ok(adminPaid.data.order.paid_at);
  });

  it('supports customer registration, login, profile updates, wishlist sync, linked orders, and blocks admin access', async () => {
    const regRes = await request('/api/customers/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'مريم بنعلي',
        email: 'maryam@example.com',
        password: 'StrongPassword123',
        phone: '0612000011',
        country: 'المغرب',
        city: 'الرباط',
        address: 'أكدال شارع فال ولد عمير',
      }),
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.customer.email, 'maryam@example.com');
    assert.equal(regRes.data.customer.password_hash, undefined);
    assert.ok(regRes.setCookie);
    const customerCookie = regRes.setCookie.split(';')[0];

    const dupRes = await request('/api/customers/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: 'مريم أخرى',
        email: 'MARYAM@example.com',
        password: 'AnotherPassword123',
      }),
    });
    assert.equal(dupRes.status, 409);

    const wrongLogin = await request('/api/customers/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'maryam@example.com',
        password: 'wrong-password',
      }),
    });
    assert.equal(wrongLogin.status, 401);

    const customerOnAdmin = await request('/api/stats', {
      headers: { Cookie: customerCookie },
    });
    assert.equal(customerOnAdmin.status, 401);

    const updateRes = await request('/api/customers/me', {
      method: 'PUT',
      headers: { Cookie: customerCookie },
      body: JSON.stringify({
        city: 'طنجة',
        address: 'شارع محمد السادس رقم 20',
      }),
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.customer.city, 'طنجة');

    const wishRes = await request('/api/customers/me/wishlist', {
      method: 'PUT',
      headers: { Cookie: customerCookie },
      body: JSON.stringify({ productIds: [1, 3, 1] }),
    });
    assert.equal(wishRes.status, 200);
    assert.deepEqual(wishRes.data.wishlist, [1, 3]);

    const prodList = await request('/api/products');
    const target = prodList.data.products.find((p: { stock: number }) => p.stock >= 2);
    assert.ok(target);

    const orderRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: customerCookie },
      body: JSON.stringify({
        customer_name: 'مريم بنعلي',
        phone: '0612000011',
        country: 'MA',
        city: 'طنجة',
        address: 'شارع محمد السادس رقم 20',
        items: [{ productId: target.id, quantity: 1 }],
      }),
    });
    assert.equal(orderRes.status, 201);

    const myOrdersRes = await request('/api/customers/me/orders', {
      headers: { Cookie: customerCookie },
    });
    assert.equal(myOrdersRes.status, 200);
    assert.equal(myOrdersRes.data.orders.length, 1);
    assert.equal(myOrdersRes.data.orders[0].order_number, orderRes.data.order.order_number);
  });

  it('allows authenticated admin to upload valid PNG images and rejects unauthorized or invalid uploads', async () => {
    const validPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const validDataUrl = `data:image/png;base64,${validPngBase64}`;

    const unauthRes = await request('/api/uploads/image', {
      method: 'POST',
      body: JSON.stringify({ filename: 'test.png', dataUrl: validDataUrl }),
    });
    assert.equal(unauthRes.status, 401);

    const cookie = await loginAsOwner();

    const svgRes = await request('/api/uploads/image', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        filename: 'bad.svg',
        dataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
      }),
    });
    assert.equal(svgRes.status, 400);

    const fakePngRes = await request('/api/uploads/image', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        filename: 'fake.png',
        dataUrl: `data:image/png;base64,${Buffer.from('not-actually-a-png-file').toString('base64')}`,
      }),
    });
    assert.equal(fakePngRes.status, 400);

    const uploadRes = await request('/api/uploads/image', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({ filename: 'craft.png', dataUrl: validDataUrl }),
    });
    assert.equal(uploadRes.status, 201);
    assert.ok(String(uploadRes.data.url).startsWith('/images/uploads/craft-'));
    assert.ok(String(uploadRes.data.url).endsWith('.png'));

    const savedPath = path.join(
      process.cwd(),
      'public',
      'images',
      'uploads',
      uploadRes.data.filename,
    );
    try {
      const fetchImg = await fetch(`${baseUrl}${uploadRes.data.url}`);
      assert.equal(fetchImg.status, 200);
      assert.ok(fs.existsSync(savedPath));
    } finally {
      if (fs.existsSync(savedPath)) {
        fs.unlinkSync(savedPath);
      }
    }
  });
});
