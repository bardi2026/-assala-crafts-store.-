import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface Category {
  id: number;
  slug: string;
  name_ar: string;
  description: string;
  icon: string;
  sort_order: number;
}

export interface Country {
  id: number;
  code: string;
  name_ar: string;
  name_en: string;
  shipping_cost: number;
  active: number;
  sort_order: number;
}

export interface Product {
  id: number;
  slug: string;
  name: string;
  category_id: number;
  category_name?: string;
  category_slug?: string;
  price: number;
  old_price: number | null;
  stock: number;
  artisan_city: string;
  artisan_country?: string;
  artisan_name: string;
  material: string;
  dimensions: string;
  description: string;
  image_url: string;
  featured: number;
  badge: string | null;
  created_at: string;
}

export const FREE_SHIPPING_THRESHOLD = 600;
export const STANDARD_SHIPPING_COST = 35;

export const ORDER_STATUSES = [
  'جديد',
  'قيد التحضير',
  'في الطريق',
  'تم التسليم',
  'ملغي',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export function createDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath =
    dbPath ?? path.join(process.cwd(), 'data', 'store.db');

  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  initializeSchema(db);
  seedInitialData(db);

  return db;
}

function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name_ar TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '🏺',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      price REAL NOT NULL CHECK (price >= 0),
      old_price REAL,
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      artisan_city TEXT NOT NULL,
      artisan_name TEXT NOT NULL,
      material TEXT NOT NULL,
      dimensions TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      image_url TEXT NOT NULL,
      featured INTEGER NOT NULL DEFAULT 0,
      badge TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT 'المغرب',
      city TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      wishlist_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      city TEXT NOT NULL,
      address TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT 'الدفع عند الاستلام',
      payment_status TEXT NOT NULL DEFAULT 'pending',
      payment_provider TEXT NOT NULL DEFAULT 'cod',
      payment_reference TEXT,
      paid_at TEXT,
      coupon_code TEXT,
      discount_amount REAL NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL,
      shipping_cost REAL NOT NULL,
      total REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'جديد',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER,
      product_name TEXT NOT NULL,
      unit_price REAL NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER,
      customer_name TEXT NOT NULL,
      city TEXT NOT NULL,
      product_name TEXT NOT NULL DEFAULT 'منتج من دار الأصالة',
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
      discount_value REAL NOT NULL CHECK (discount_value > 0),
      min_order REAL NOT NULL DEFAULT 0 CHECK (min_order >= 0),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS countries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name_ar TEXT NOT NULL,
      name_en TEXT NOT NULL,
      shipping_cost REAL NOT NULL DEFAULT 35 CHECK (shipping_cost >= 0),
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
  `);

  ensureColumn(db, 'orders', 'coupon_code', 'TEXT');
  ensureColumn(db, 'orders', 'customer_id', 'INTEGER');
  ensureColumn(db, 'orders', 'discount_amount', 'REAL NOT NULL DEFAULT 0');
  ensureColumn(db, 'orders', 'country', "TEXT NOT NULL DEFAULT 'المغرب'");
  ensureColumn(db, 'orders', 'payment_status', "TEXT NOT NULL DEFAULT 'pending'");
  ensureColumn(db, 'orders', 'payment_provider', "TEXT NOT NULL DEFAULT 'cod'");
  ensureColumn(db, 'orders', 'payment_reference', 'TEXT');
  ensureColumn(db, 'orders', 'paid_at', 'TEXT');
  ensureColumn(db, 'products', 'artisan_country', "TEXT NOT NULL DEFAULT 'المغرب'");
  ensureColumn(db, 'reviews', 'product_id', 'INTEGER');
}

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function seedCoupons(db: DatabaseSync): void {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM coupons')
    .get() as { count: number };
  if (row.count > 0) return;

  const insertCoupon = db.prepare(`
    INSERT INTO coupons (code, discount_type, discount_value, min_order, active)
    VALUES (?, ?, ?, ?, 1)
  `);
  insertCoupon.run('ASSALA10', 'percent', 10, 0);
  insertCoupon.run('MARHABA50', 'fixed', 50, 300);
}

function seedCountries(db: DatabaseSync): void {
  const initialCountries = [
    // المغرب
    { code: 'MA', name_ar: 'المغرب', name_en: 'Morocco', shipping_cost: 35, sort_order: 1 },
    // الخليج والدول العربية
    { code: 'SA', name_ar: 'المملكة العربية السعودية', name_en: 'Saudi Arabia', shipping_cost: 120, sort_order: 2 },
    { code: 'AE', name_ar: 'الإمارات العربية المتحدة', name_en: 'United Arab Emirates', shipping_cost: 120, sort_order: 3 },
    { code: 'QA', name_ar: 'قطر', name_en: 'Qatar', shipping_cost: 120, sort_order: 4 },
    { code: 'KW', name_ar: 'الكويت', name_en: 'Kuwait', shipping_cost: 120, sort_order: 5 },
    { code: 'BH', name_ar: 'البحرين', name_en: 'Bahrain', shipping_cost: 120, sort_order: 6 },
    { code: 'OM', name_ar: 'عُمان', name_en: 'Oman', shipping_cost: 125, sort_order: 7 },
    { code: 'JO', name_ar: 'الأردن', name_en: 'Jordan', shipping_cost: 110, sort_order: 8 },
    { code: 'EG', name_ar: 'مصر', name_en: 'Egypt', shipping_cost: 95, sort_order: 9 },
    { code: 'TN', name_ar: 'تونس', name_en: 'Tunisia', shipping_cost: 85, sort_order: 10 },
    { code: 'DZ', name_ar: 'الجزائر', name_en: 'Algeria', shipping_cost: 90, sort_order: 11 },
    { code: 'LB', name_ar: 'لبنان', name_en: 'Lebanon', shipping_cost: 115, sort_order: 12 },
    // أمريكا الشمالية
    { code: 'US', name_ar: 'الولايات المتحدة الأمريكية', name_en: 'United States', shipping_cost: 190, sort_order: 13 },
    { code: 'CA', name_ar: 'كندا', name_en: 'Canada', shipping_cost: 195, sort_order: 14 },
    // دول الاتحاد الأوروبي وأوروبا
    { code: 'FR', name_ar: 'فرنسا', name_en: 'France', shipping_cost: 140, sort_order: 15 },
    { code: 'ES', name_ar: 'إسبانيا', name_en: 'Spain', shipping_cost: 130, sort_order: 16 },
    { code: 'DE', name_ar: 'ألمانيا', name_en: 'Germany', shipping_cost: 145, sort_order: 17 },
    { code: 'IT', name_ar: 'إيطاليا', name_en: 'Italy', shipping_cost: 145, sort_order: 18 },
    { code: 'BE', name_ar: 'بلجيكا', name_en: 'Belgium', shipping_cost: 145, sort_order: 19 },
    { code: 'NL', name_ar: 'هولندا', name_en: 'Netherlands', shipping_cost: 145, sort_order: 20 },
    { code: 'PT', name_ar: 'البرتغال', name_en: 'Portugal', shipping_cost: 135, sort_order: 21 },
    { code: 'GB', name_ar: 'المملكة المتحدة', name_en: 'United Kingdom', shipping_cost: 160, sort_order: 22 },
    { code: 'CH', name_ar: 'سويسرا', name_en: 'Switzerland', shipping_cost: 165, sort_order: 23 },
    { code: 'AT', name_ar: 'النمسا', name_en: 'Austria', shipping_cost: 150, sort_order: 24 },
    { code: 'SE', name_ar: 'السويد', name_en: 'Sweden', shipping_cost: 160, sort_order: 25 },
    { code: 'DK', name_ar: 'الدنمارك', name_en: 'Denmark', shipping_cost: 155, sort_order: 26 },
    { code: 'FI', name_ar: 'فنلندا', name_en: 'Finland', shipping_cost: 165, sort_order: 27 },
    { code: 'NO', name_ar: 'النرويج', name_en: 'Norway', shipping_cost: 170, sort_order: 28 },
    { code: 'IE', name_ar: 'أيرلندا', name_en: 'Ireland', shipping_cost: 155, sort_order: 29 },
    { code: 'LU', name_ar: 'لوكسمبورغ', name_en: 'Luxembourg', shipping_cost: 150, sort_order: 30 },
    { code: 'PL', name_ar: 'بولندا', name_en: 'Poland', shipping_cost: 155, sort_order: 31 },
    { code: 'GR', name_ar: 'اليونان', name_en: 'Greece', shipping_cost: 150, sort_order: 32 },
    { code: 'CZ', name_ar: 'التشيك', name_en: 'Czechia', shipping_cost: 155, sort_order: 33 },
    { code: 'HU', name_ar: 'المجر', name_en: 'Hungary', shipping_cost: 155, sort_order: 34 },
    { code: 'RO', name_ar: 'رومانيا', name_en: 'Romania', shipping_cost: 160, sort_order: 35 },
    { code: 'BG', name_ar: 'بلغاريا', name_en: 'Bulgaria', shipping_cost: 160, sort_order: 36 },
    { code: 'HR', name_ar: 'كرواتيا', name_en: 'Croatia', shipping_cost: 155, sort_order: 37 },
    { code: 'SK', name_ar: 'سلوفاكيا', name_en: 'Slovakia', shipping_cost: 155, sort_order: 38 },
    { code: 'SI', name_ar: 'سلوفينيا', name_en: 'Slovenia', shipping_cost: 155, sort_order: 39 },
    { code: 'EE', name_ar: 'إستونيا', name_en: 'Estonia', shipping_cost: 165, sort_order: 40 },
    { code: 'LV', name_ar: 'لاتفيا', name_en: 'Latvia', shipping_cost: 165, sort_order: 41 },
    { code: 'LT', name_ar: 'ليتوانيا', name_en: 'Lithuania', shipping_cost: 165, sort_order: 42 },
    { code: 'MT', name_ar: 'مالطا', name_en: 'Malta', shipping_cost: 155, sort_order: 43 },
    { code: 'CY', name_ar: 'قبرص', name_en: 'Cyprus', shipping_cost: 155, sort_order: 44 },
    { code: 'TR', name_ar: 'تركيا', name_en: 'Turkey', shipping_cost: 135, sort_order: 45 },
    // آسيا وأوقيانوسيا
    { code: 'AU', name_ar: 'أستراليا', name_en: 'Australia', shipping_cost: 220, sort_order: 46 },
    { code: 'JP', name_ar: 'اليابان', name_en: 'Japan', shipping_cost: 210, sort_order: 47 },
    { code: 'SG', name_ar: 'سنغافورة', name_en: 'Singapore', shipping_cost: 200, sort_order: 48 },
    { code: 'MY', name_ar: 'ماليزيا', name_en: 'Malaysia', shipping_cost: 200, sort_order: 49 },
  ];

  const insertCountry = db.prepare(`
    INSERT OR IGNORE INTO countries (code, name_ar, name_en, shipping_cost, active, sort_order)
    VALUES (?, ?, ?, ?, 1, ?)
  `);
  for (const c of initialCountries) {
    insertCountry.run(c.code, c.name_ar, c.name_en, c.shipping_cost, c.sort_order);
  }
}

function seedReviews(db: DatabaseSync): void {
  const reviewCount = db
    .prepare('SELECT COUNT(*) AS count FROM reviews')
    .get() as { count: number };

  if (reviewCount.count > 0) {
    return;
  }

  const initialReviews = [
    {
      customer_name: 'خديجة العلوي',
      city: 'الرباط',
      product_name: 'طاجين وزبدية الخزف الفاسي الملكي',
      rating: 5,
      comment:
        'جودة الخزف والرسم اليدوي تفوق التوقعات! وصلني الطاجين مغلفاً بعناية فائقة دون أي خدش، وأضاف لمسة ملكية لمائدة الضيافة.',
    },
    {
      customer_name: 'يوسف بناني',
      city: 'الدار البيضاء',
      product_name: 'فانوس مراكشي نحاسي مخرم وبراد منقوش',
      rating: 5,
      comment:
        'تفاصيل النقش على النحاس مذهلة وإضاءة الفانوس في المساء تمنح البيت جواً تراثياً دافئاً. التوصيل كان سريعاً في أقل من 48 ساعة.',
    },
    {
      customer_name: 'نادية التازي',
      city: 'طنجة',
      product_name: 'صندوق مجوهرات من خشب العرعار المطعم بالصدف',
      rating: 5,
      comment:
        'اشتريته كهدية لوالدتي وأعجبتها رائحة خشب العرعار الزكية ودقة تطعيم الصدف. متجر يستحق الثقة والدعم.',
    },
    {
      customer_name: 'عمر أيت الحسن',
      city: 'أكادير',
      product_name: 'زربية الأطلس الأمازيغية المنسوجة يدوياً',
      rating: 4,
      comment:
        'صوف طبيعي دافئ وألوان هادئة متناسقة مع الصالون. التواصل مع خدمة الزبائن كان احترافياً جداً.',
    },
  ];

  const insertReview = db.prepare(`
    INSERT INTO reviews (customer_name, city, product_name, rating, comment)
    VALUES (?, ?, ?, ?, ?)
  `);

  for (const r of initialReviews) {
    insertReview.run(r.customer_name, r.city, r.product_name, r.rating, r.comment);
  }
}

function seedInitialData(db: DatabaseSync): void {
  seedReviews(db);
  seedCoupons(db);
  seedCountries(db);

  const countRow = db
    .prepare('SELECT COUNT(*) AS count FROM categories')
    .get() as { count: number };

  if (countRow.count > 0) {
    return;
  }

  const categories = [
    {
      slug: 'ceramics',
      name_ar: 'الفخار والخزف',
      description: 'خزف فاسي أزرق وطواجن فخارية منقوشة ومزججة باليد',
      icon: '🏺',
      sort_order: 1,
    },
    {
      slug: 'textiles',
      name_ar: 'النسيج والزرابي',
      description: 'زرابي أمازيغية منسوجة بالصوف الطبيعي ومنسوجات تراثية',
      icon: '🧶',
      sort_order: 2,
    },
    {
      slug: 'copperware',
      name_ar: 'النحاسيات والفوانيس',
      description: 'أباريق وفوانيس وصوانٍ نحاسية منقوشة يدوياً بالمطرقة والإزميل',
      icon: '🪔',
      sort_order: 3,
    },
    {
      slug: 'leather',
      name_ar: 'المصنوعات الجلدية',
      description: 'بوفات وحقائب وبلغة من الجلد الطبيعي المدبوغ تقليدياً',
      icon: '👜',
      sort_order: 4,
    },
    {
      slug: 'woodwork',
      name_ar: 'فن الخشب والعرعار',
      description: 'صناديق وتحف من خشب العرعار المطعم بالصدف وعرق اللؤلؤ',
      icon: '🌲',
      sort_order: 5,
    },
    {
      slug: 'jewelry',
      name_ar: 'الحلي والفضيات',
      description: 'مجوهرات فضية أمازيغية أصيلة مرصعة بالعنبر والمرجان',
      icon: '📿',
      sort_order: 6,
    },
  ];

  const insertCat = db.prepare(`
    INSERT INTO categories (slug, name_ar, description, icon, sort_order)
    VALUES (?, ?, ?, ?, ?)
  `);

  const categoryIds = new Map<string, number>();
  for (const cat of categories) {
    const res = insertCat.run(
      cat.slug,
      cat.name_ar,
      cat.description,
      cat.icon,
      cat.sort_order,
    );
    categoryIds.set(cat.slug, Number(res.lastInsertRowid));
  }

  const products = [
    {
      slug: 'fez-royal-ceramic-tagine',
      name: 'طاجين وزبدية الخزف الفاسي الملكي',
      categorySlug: 'ceramics',
      price: 380,
      old_price: 450,
      stock: 14,
      artisan_city: 'فاس',
      artisan_name: 'المعلم عبد السلام بنجلون',
      material: 'طين أبيض مزجج بأكسيد الكوبالت الطبيعي',
      dimensions: 'قطر 30 سم × ارتفاع 22 سم',
      description:
        'قطعة خزفية فاسية أصيلة مرسومة باليد بالكامل بنقوش هندسية ونباتية دقيقة بدرجات الأزرق الكوبالتي، مثالية للتقديم الفاخر أو التزيين.',
      image_url: '/images/ceramic-fez.jpg',
      featured: 1,
      badge: 'الأكثر طلباً',
    },
    {
      slug: 'safi-emerald-vase',
      name: 'مزهرية وطبق خزف آسفي الزمردي',
      categorySlug: 'ceramics',
      price: 290,
      old_price: 340,
      stock: 9,
      artisan_city: 'آسفي',
      artisan_name: 'ورشة أولاد التهامي للفخار',
      material: 'فخار طبيعي مزجج باللون الأخضر الزمردي',
      dimensions: 'ارتفاع 34 سم × قطر 18 سم',
      description:
        'إبداع فخاري من مدينة آسفي يجمع بين دفء التراب ولمعان الطلاء الزمردي العتيق مع زخارف عربية متقنة.',
      image_url: '/images/pottery-safi.jpg',
      featured: 1,
      badge: 'جديد',
    },
    {
      slug: 'atlas-berber-wool-rug',
      name: 'زربية الأطلس الأمازيغية المنسوجة يدوياً',
      categorySlug: 'textiles',
      price: 1450,
      old_price: 1750,
      stock: 5,
      artisan_city: 'ورزازات',
      artisan_name: 'تعاونية نساء الأطلس',
      material: 'صوف غنم طبيعي 100% مصبوغ بأصباغ نباتية',
      dimensions: '200 سم × 140 سم',
      description:
        'زربية تقليدية منسوجة على النول الخشبي على مدار أسابيع بأيدي حرفيات الأطلس، تمنح دفئاً وأصالة استثنائية لغرفة المعيشة.',
      image_url: '/images/berber-rug.jpg',
      featured: 1,
      badge: 'قطعة نادرة',
    },
    {
      slug: 'marrakech-pierced-brass-lantern',
      name: 'فانوس مراكشي نحاسي مخرم وبراد منقوش',
      categorySlug: 'copperware',
      price: 520,
      old_price: 620,
      stock: 11,
      artisan_city: 'مراكش',
      artisan_name: 'المعلم رشيد النحاس',
      material: 'نحاس أصفر نقي منقوش ومخرم يدوياً',
      dimensions: 'ارتفاع 42 سم × عرض 20 سم',
      description:
        'تحفة من سوق الصفارين تجمع بين الدقة الهندسية في التخريم اليدوي وانعكاسات الضوء الساحرة على الجدران.',
      image_url: '/images/brass-lantern.jpg',
      featured: 1,
      badge: 'الأكثر طلباً',
    },
    {
      slug: 'fez-leather-pouf-babouche',
      name: 'بوف جلدي مطرز وبلغة تقليدية فاخرة',
      categorySlug: 'leather',
      price: 680,
      old_price: 790,
      stock: 8,
      artisan_city: 'فاس',
      artisan_name: 'دار الدباغة التقليدية',
      material: 'جلد ماعز طبيعي مدبوغ تقليدياً ومطرز بخيوط الحرير',
      dimensions: 'قطر 52 سم × ارتفاع 32 سم',
      description:
        'مقعد أرضي مريح من الجلد الطبيعي الفاخر مطرز باليد بنجمة ثمانية تقليدية، متناسق مع بلغة مغربية أصيلة.',
      image_url: '/images/leather-pouf.jpg',
      featured: 1,
      badge: 'شحن مجاني',
    },
    {
      slug: 'essaouira-thuya-jewelry-box',
      name: 'صندوق مجوهرات من خشب العرعار المطعم بالصدف',
      categorySlug: 'woodwork',
      price: 420,
      old_price: null,
      stock: 16,
      artisan_city: 'الصويرة',
      artisan_name: 'المعلم لحسن الصويري',
      material: 'خشب عرعار عطري مطعم بالصدف الطبيعي والليمون',
      dimensions: '24 سم × 16 سم × 10 سم',
      description:
        'صندوق فاخر برائحة خشب العرعار العطرية الزكية، مبطن بالمخمل الناعم من الداخل ومزخرف بالفسيفساء الخشبية.',
      image_url: '/images/thuya-box.jpg',
      featured: 1,
      badge: 'هدية مثالية',
    },
    {
      slug: 'tiznit-amazigh-silver-necklace',
      name: 'عقد فضي أمازيغي عتيق مرصع بالعنبر',
      categorySlug: 'jewelry',
      price: 890,
      old_price: 1050,
      stock: 4,
      artisan_city: 'تزنيت',
      artisan_name: 'ورشة الفضة الأصيلة بتزنيت',
      material: 'فضة خالصة عيار 925 مع حجر العنبر والمرجان',
      dimensions: 'طول السلسلة 46 سم',
      description:
        'قطعة تراثية من صياغة الفضة في الجنوب، مصاغة يدوياً بتقنية التخريم الفضي الدقيق وتفاصيل المينا التقليدية.',
      image_url: '/images/silver-jewelry.jpg',
      featured: 1,
      badge: 'قطعة نادرة',
    },
    {
      slug: 'fez-engraved-tea-tray',
      name: 'صينية شاي نحاسية فاسية منقوشة باليد',
      categorySlug: 'copperware',
      price: 340,
      old_price: 390,
      stock: 12,
      artisan_city: 'فاس',
      artisan_name: 'المعلم إدريس الصفار',
      material: 'نحاس مطلي بالفضة ومطروق يدوياً',
      dimensions: 'قطر 45 سم',
      description:
        'صينية تقديم دائرية بحواف مزخرفة ونقوش أندلسية دقيقة تبرز جمال ضيافة الشاي المغربي والعربي الأصيل.',
      image_url: '/images/fez-tea-tray.jpg',
      featured: 0,
      badge: null,
    },
    {
      slug: 'tetouan-handwoven-throw',
      name: 'غطاء صوفي ووسائد تقليدية منسوجة',
      categorySlug: 'textiles',
      price: 310,
      old_price: null,
      stock: 15,
      artisan_city: 'تطوان',
      artisan_name: 'تعاونية النول التطواني',
      material: 'قطن وصوف ناعم مغزول يدوياً',
      dimensions: '180 سم × 130 سم',
      description:
        'نسيج ناعم بألوان دافئة وشرابات مضفرة يدوياً يضفي لمسة تراثية مريحة على الأرائك والأسرة.',
      image_url: '/images/tetouan-throw.jpg',
      featured: 0,
      badge: null,
    },
  ];

  const insertProd = db.prepare(`
    INSERT INTO products (
      slug, name, category_id, price, old_price, stock,
      artisan_city, artisan_name, material, dimensions,
      description, image_url, featured, badge
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of products) {
    const catId = categoryIds.get(p.categorySlug);
    if (!catId) continue;
    insertProd.run(
      p.slug,
      p.name,
      catId,
      p.price,
      p.old_price,
      p.stock,
      p.artisan_city,
      p.artisan_name,
      p.material,
      p.dimensions,
      p.description,
      p.image_url,
      p.featured,
      p.badge,
    );
  }
}
