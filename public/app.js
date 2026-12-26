const FREE_SHIPPING_THRESHOLD = 600;
const STANDARD_SHIPPING_COST = 35;

const state = {
  lang: localStorage.getItem('assala_lang') === 'en' ? 'en' : 'ar',
  categories: [],
  products: [],
  allProducts: [],
  cities: [],
  productCountries: [],
  countries: [],
  reviews: [],
  reviewsSummary: { average_rating: 0, total_reviews: 0 },
  selectedCategory: 'all',
  selectedCity: 'all',
  selectedCountry: 'all',
  checkoutCountry: 'MA',
  paymentMode: 'sandbox',
  customer: null,
  priceRange: 'all',
  sort: 'featured',
  search: '',
  featuredOnly: false,
  favoritesOnly: false,
  wishlist: loadWishlist(),
  appliedCoupon: null,
  cart: loadCart(),
};

function dict() {
  return window.ASSALA_I18N[state.lang] || window.ASSALA_I18N.ar;
}

function t(key, ...args) {
  const val = dict()[key];
  return typeof val === 'function' ? val(...args) : val ?? key;
}

function translateCity(city) {
  if (state.lang !== 'en') return city;
  return window.ASSALA_TRANSLATIONS_MAP.cities[city] || city;
}

function translateCountryName(nameAr) {
  if (!nameAr) return '';
  if (state.lang !== 'en') return nameAr;
  const matched = state.countries.find((c) => c.name_ar === nameAr || c.code === nameAr);
  if (matched) return matched.name_en;
  return window.ASSALA_TRANSLATIONS_MAP.countries?.[nameAr] || nameAr;
}

function getSelectedShippingCountry() {
  return (
    state.countries.find((c) => c.code === state.checkoutCountry) ||
    state.countries.find((c) => c.code === 'MA') ||
    state.countries[0] ||
    { code: 'MA', name_ar: 'المغرب', name_en: 'Morocco', shipping_cost: STANDARD_SHIPPING_COST }
  );
}

function getShippingCostForSubtotal(subtotal, countryObj) {
  if (subtotal <= 0) return 0;
  const target = countryObj || getSelectedShippingCountry();
  if (String(target.code).toUpperCase() === 'MA') {
    return subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : Number(target.shipping_cost);
  }
  return Number(target.shipping_cost);
}

function translateCategory(cat) {
  if (state.lang !== 'en') return cat.name_ar;
  return window.ASSALA_TRANSLATIONS_MAP.categories[cat.slug] || cat.name_ar;
}

function translateBadge(badge) {
  if (!badge || state.lang !== 'en') return badge;
  return window.ASSALA_TRANSLATIONS_MAP.badges[badge] || badge;
}

function translateProduct(p) {
  if (state.lang !== 'en') return p;
  const tr = window.ASSALA_TRANSLATIONS_MAP.products[p.slug];
  return {
    ...p,
    name: tr?.name || p.name,
    description: tr?.description || p.description,
    category_name: window.ASSALA_TRANSLATIONS_MAP.categories[p.category_slug] || p.category_name,
    artisan_city_display: translateCity(p.artisan_city),
    artisan_country_display: translateCountryName(p.artisan_country || 'المغرب'),
  };
}

function applyLanguage() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === 'en' ? 'ltr' : 'rtl';
  document.title = t('pageTitle');

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    const text = t(key);
    if (typeof text === 'string') el.textContent = text;
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });

  document.querySelectorAll('[data-i18n-alt]').forEach((el) => {
    el.alt = t(el.dataset.i18nAlt);
  });

  const langBtn = document.getElementById('langToggleBtn');
  if (langBtn) langBtn.textContent = t('langToggle');

  renderCategories();
  renderCountryFilter();
  renderCities();
  renderCheckoutCountryOptions();
  renderProducts();
  updateResetButton();
  renderCart();
  updateAccountButtonUI();
  renderReviews(state.reviews, state.reviewsSummary);
  renderReviewProductOptions();
}

function loadWishlist() {
  try {
    const raw = localStorage.getItem('assala_wishlist');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(Number) : [];
  } catch {
    return [];
  }
}

function saveWishlist(syncServer = true) {
  localStorage.setItem('assala_wishlist', JSON.stringify(state.wishlist));
  updateWishlistUI();
  if (syncServer && state.customer) {
    apiFetch('/api/customers/me/wishlist', {
      method: 'PUT',
      body: JSON.stringify({ productIds: state.wishlist }),
    }).catch(() => {});
  }
}

function updateWishlistUI() {
  const countEl = document.getElementById('favCount');
  const btnEl = document.getElementById('favFilterBtn');
  if (countEl) countEl.textContent = String(state.wishlist.length);
  if (btnEl) btnEl.classList.toggle('active', state.favoritesOnly);
}

function toggleWishlist(productId) {
  const exists = state.wishlist.includes(productId);
  if (exists) {
    state.wishlist = state.wishlist.filter((id) => id !== productId);
    showToast(state.lang === 'en' ? 'Removed from favorites' : 'تمت الإزالة من المفضلة');
  } else {
    state.wishlist = [...state.wishlist, productId];
    showToast(state.lang === 'en' ? 'Saved to favorites' : 'تم الحفظ في المفضلة');
  }
  saveWishlist();
  renderProducts();
}

function loadCart() {
  try {
    const raw = localStorage.getItem('assala_cart');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCart() {
  localStorage.setItem('assala_cart', JSON.stringify(state.cart));
  renderCart();
}

function formatPrice(value) {
  const locale = state.lang === 'en' ? 'en-US' : 'ar-MA';
  return `${Number(value).toLocaleString(locale)} ${t('currency')}`;
}

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add('hidden'), 2800);
}

async function apiFetch(url, options) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'حدث خطأ في الاتصال بالخادم');
  }
  return data;
}

async function loadCategories() {
  const { categories } = await apiFetch('/api/categories');
  state.categories = categories;
  renderCategories();
  renderAdminCategoryOptions();
}

function formatPaymentStatusBadge(status) {
  const key =
    status === 'paid' ? 'payPaid' : status === 'failed' ? 'payFailed' : 'payPending';
  const cls =
    status === 'paid' ? 'paid' : status === 'failed' ? 'failed' : 'pending';
  return `<span class="pay-status-pill ${cls}">${escapeHtml(t(key))}</span>`;
}

async function loadPaymentConfig() {
  try {
    const cfg = await apiFetch('/api/payments/config');
    state.paymentMode = cfg.mode || 'sandbox';
  } catch {
    state.paymentMode = 'sandbox';
  }
}

async function loadCountries() {
  const { countries } = await apiFetch('/api/countries');
  state.countries = countries;
  if (
    countries.length > 0 &&
    !countries.some((c) => c.code === state.checkoutCountry)
  ) {
    state.checkoutCountry = countries.find((c) => c.code === 'MA')?.code || countries[0].code;
  }
  renderCheckoutCountryOptions();
  renderCart();
}

async function loadProducts() {
  const params = new URLSearchParams();
  if (state.selectedCategory !== 'all') params.set('category', state.selectedCategory);
  if (state.selectedCity !== 'all') params.set('city', state.selectedCity);
  if (state.selectedCountry !== 'all') params.set('country', state.selectedCountry);
  if (state.priceRange === 'under400') params.set('maxPrice', '399');
  else if (state.priceRange === '400to800') {
    params.set('minPrice', '400');
    params.set('maxPrice', '800');
  } else if (state.priceRange === 'over800') params.set('minPrice', '801');
  if (state.sort) params.set('sort', state.sort);
  if (state.search.trim()) params.set('search', state.search.trim());
  if (state.featuredOnly) params.set('featured', '1');

  const { products, cities, countries = [] } = await apiFetch(`/api/products?${params.toString()}`);
  state.products = products;
  if (
    state.selectedCategory === 'all' &&
    state.selectedCity === 'all' &&
    state.selectedCountry === 'all' &&
    state.priceRange === 'all' &&
    !state.search.trim() &&
    !state.featuredOnly
  ) {
    state.allProducts = products;
    renderReviewProductOptions();
  }
  state.cities = cities;
  state.productCountries = countries;
  renderCountryFilter();
  renderCities();
  renderProducts();
  updateResetButton();
}

function renderCategories() {
  const grid = document.getElementById('categoriesGrid');
  const pills = document.getElementById('categoryPills');

  grid.innerHTML = state.categories
    .map(
      (cat) => `
      <button type="button" class="category-card ${state.selectedCategory === cat.slug ? 'active' : ''}" data-cat="${cat.slug}">
        <span class="cat-icon">${cat.icon}</span>
        <strong>${translateCategory(cat)}</strong>
        <span>${t('craftProductCount', cat.product_count)}</span>
      </button>
    `,
    )
    .join('');

  pills.innerHTML = [
    `<button type="button" class="pill ${state.selectedCategory === 'all' ? 'active' : ''}" data-cat="all">${t('allFilter')}</button>`,
    ...state.categories.map(
      (cat) => `
      <button type="button" class="pill ${state.selectedCategory === cat.slug ? 'active' : ''}" data-cat="${cat.slug}">
        ${cat.icon} ${translateCategory(cat)}
      </button>
    `,
    ),
  ].join('');

  document.querySelectorAll('[data-cat]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedCategory = el.dataset.cat;
      state.featuredOnly = false;
      renderCategories();
      loadProducts();
      document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
    });
  });
}

function renderCountryFilter() {
  const select = document.getElementById('countryFilter');
  if (!select) return;
  const current = state.selectedCountry;
  const uniqueCountries = Array.from(
    new Set(state.productCountries.filter(Boolean)),
  );
  select.innerHTML =
    `<option value="all">${t('allCountries')}</option>` +
    uniqueCountries
      .map(
        (country) =>
          `<option value="${escapeHtml(country)}" ${country === current ? 'selected' : ''}>${escapeHtml(translateCountryName(country))}</option>`,
      )
      .join('');
}

function renderCheckoutCountryOptions() {
  const select = document.getElementById('checkoutCountrySelect');
  if (!select) return;
  if (state.countries.length === 0) return;
  select.innerHTML = state.countries
    .map((c) => {
      const label = state.lang === 'en' ? c.name_en : c.name_ar;
      const feeText =
        c.code === 'MA'
          ? state.lang === 'en'
            ? `${formatPrice(c.shipping_cost)} / free ≥ ${FREE_SHIPPING_THRESHOLD}`
            : `${formatPrice(c.shipping_cost)} / مجاني من ${FREE_SHIPPING_THRESHOLD}`
          : formatPrice(c.shipping_cost);
      return `<option value="${escapeHtml(c.code)}" ${c.code === state.checkoutCountry ? 'selected' : ''}>${escapeHtml(label)} (${feeText})</option>`;
    })
    .join('');
  updateCheckoutShippingNote();

  const countryNameOptions = state.countries
    .map((c) => {
      const label = state.lang === 'en' ? c.name_en : c.name_ar;
      return `<option value="${escapeHtml(c.name_ar)}">${escapeHtml(label)}</option>`;
    })
    .join('');
  ['registerCountrySelect', 'profileCountrySelect'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = countryNameOptions;
    if (prev) el.value = prev;
  });
}

function updateCheckoutShippingNote() {
  const noteEl = document.getElementById('checkoutShippingNote');
  if (!noteEl || state.countries.length === 0) return;
  const target = getSelectedShippingCountry();
  if (String(target.code).toUpperCase() === 'MA') {
    noteEl.textContent = t(
      'domesticShippingNote',
      formatPrice(target.shipping_cost),
      formatPrice(FREE_SHIPPING_THRESHOLD),
    );
  } else {
    noteEl.textContent = t('intlShippingNote', formatPrice(target.shipping_cost));
  }
}

function renderCities() {
  const select = document.getElementById('cityFilter');
  const current = state.selectedCity;
  select.innerHTML =
    `<option value="all">${t('allCities')}</option>` +
    state.cities
      .map((city) => `<option value="${city}" ${city === current ? 'selected' : ''}>${t('madeInPrefix')}${translateCity(city)}</option>`)
      .join('');
}

function renderProducts() {
  const grid = document.getElementById('productsGrid');
  const visibleProducts = state.favoritesOnly
    ? state.products.filter((p) => state.wishlist.includes(p.id))
    : state.products;

  if (visibleProducts.length === 0) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <h3>${t('noResultsTitle')}</h3>
        <p>${state.favoritesOnly ? t('noFavsSub') : t('noResultsSub')}</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = visibleProducts
    .map((raw) => {
      const p = translateProduct(raw);
      const inStock = p.stock > 0;
      const badgeText = translateBadge(p.badge);
      const isFav = state.wishlist.includes(p.id);
      return `
        <article class="product-card">
          <div class="product-media" data-view="${p.id}">
            <img src="${p.image_url}" alt="${escapeHtml(p.name)}" loading="lazy" />
            <button type="button" class="fav-btn ${isFav ? 'active' : ''}" data-fav="${p.id}" aria-label="حفظ في المفضلة">
              ${isFav ? '♥' : '♡'}
            </button>
            ${badgeText ? `<span class="product-badge">${escapeHtml(badgeText)}</span>` : ''}
            <span class="origin-chip">📍 ${escapeHtml(p.artisan_city_display || p.artisan_city)}${p.artisan_country && p.artisan_country !== 'المغرب' ? ` • ${escapeHtml(p.artisan_country_display || translateCountryName(p.artisan_country))}` : ''}</span>
          </div>
          <div class="product-body">
            <span class="product-cat">${escapeHtml(p.category_name || '')}</span>
            <h3 class="product-title" data-view="${p.id}">${escapeHtml(p.name)}</h3>
            <p class="product-desc">${escapeHtml(p.description)}</p>
            <div class="stock-note ${inStock ? '' : 'out'}">
              ${inStock ? t('inStockFmt', p.stock) : t('soldOut')}
            </div>
            <div class="product-footer">
              <div class="price-box">
                <strong>${formatPrice(p.price)}</strong>
                ${p.old_price ? `<del>${formatPrice(p.old_price)}</del>` : ''}
              </div>
              <button
                type="button"
                class="btn btn-primary btn-sm"
                data-add="${p.id}"
                ${inStock ? '' : 'disabled'}
              >
                ${inStock ? t('addToCart') : t('outOfStock')}
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-fav]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleWishlist(Number(el.dataset.fav));
    });
  });

  grid.querySelectorAll('[data-view]').forEach((el) => {
    el.addEventListener('click', () => openProductModal(Number(el.dataset.view)));
  });

  grid.querySelectorAll('[data-add]').forEach((el) => {
    el.addEventListener('click', () => addToCart(Number(el.dataset.add), 1));
  });
}

function updateResetButton() {
  const btn = document.getElementById('resetFiltersBtn');
  const title = document.getElementById('catalogTitle');
  const hasFilter =
    state.selectedCategory !== 'all' ||
    state.selectedCity !== 'all' ||
    state.selectedCountry !== 'all' ||
    state.priceRange !== 'all' ||
    state.search.trim() !== '' ||
    state.featuredOnly ||
    state.favoritesOnly;

  btn.classList.toggle('hidden', !hasFilter);
  title.textContent = state.favoritesOnly
    ? t('catalogTitleFavorites')
    : state.featuredOnly
      ? t('catalogTitleFeatured')
      : t('catalogTitleAll');
}

function addToCart(productId, qty = 1) {
  const product = state.products.find((p) => p.id === productId);
  if (!product) return;

  const existing = state.cart.find((item) => item.productId === productId);
  const currentQty = existing ? existing.quantity : 0;
  if (currentQty + qty > product.stock) {
    showToast(`الحد الأقصى المتوفر هو ${product.stock} قطعة`);
    return;
  }

  if (existing) {
    existing.quantity += qty;
  } else {
    state.cart.push({
      productId: product.id,
      name: product.name,
      price: product.price,
      image_url: product.image_url,
      artisan_city: product.artisan_city,
      stock: product.stock,
      quantity: qty,
    });
  }

  saveCart();
  showToast(`تمت إضافة "${product.name}" إلى السلة`);
}

function updateCartQty(productId, delta) {
  const item = state.cart.find((i) => i.productId === productId);
  if (!item) return;

  const nextQty = item.quantity + delta;
  if (nextQty <= 0) {
    state.cart = state.cart.filter((i) => i.productId !== productId);
  } else if (nextQty > item.stock) {
    showToast(`المتوفر في المخزون ${item.stock} قطعة فقط`);
    return;
  } else {
    item.quantity = nextQty;
  }
  saveCart();
}

function getCartTotals() {
  const subtotal = state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const countryObj = getSelectedShippingCountry();
  const shipping = getShippingCostForSubtotal(subtotal, countryObj);
  return { subtotal, shipping, total: subtotal + shipping, country: countryObj };
}

function renderCart() {
  const countEl = document.getElementById('cartCount');
  const itemsEl = document.getElementById('cartItems');
  const progressEl = document.getElementById('shippingProgress');

  const totalCount = state.cart.reduce((s, i) => s + i.quantity, 0);
  countEl.textContent = String(totalCount);

  const { subtotal, shipping, total, country } = getCartTotals();
  const isDomestic = String(country.code).toUpperCase() === 'MA';

  const remaining = Math.max(0, FREE_SHIPPING_THRESHOLD - subtotal);
  const pct = Math.min(100, Math.round((subtotal / FREE_SHIPPING_THRESHOLD) * 100));
  progressEl.innerHTML = !isDomestic
    ? `<span>${t('intlShippingNote', formatPrice(country.shipping_cost))}</span>`
    : subtotal === 0
      ? `<span>${t('freeShipEmpty', formatPrice(FREE_SHIPPING_THRESHOLD))}</span>`
      : remaining === 0
        ? `<span>${t('freeShipUnlocked')}</span><div class="progress-bar"><div class="progress-fill" style="width:100%"></div></div>`
        : `<span>${t('freeShipNeed', formatPrice(remaining))}</span><div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>`;

  if (state.cart.length === 0) {
    itemsEl.innerHTML = `
      <div class="empty-state">
        <p>${t('emptyCart')}</p>
        <small>${t('emptyCartSub')}</small>
      </div>
    `;
  } else {
    itemsEl.innerHTML = state.cart
      .map(
        (item) => `
        <div class="cart-item">
          <img src="${item.image_url}" alt="${item.name}" />
          <div>
            <strong>${item.name}</strong>
            <div class="muted" style="font-size:0.84rem;">${formatPrice(item.price)} • ${item.artisan_city}</div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
              <div class="qty-controls">
                <button type="button" data-qty-minus="${item.productId}">-</button>
                <span>${item.quantity}</span>
                <button type="button" data-qty-plus="${item.productId}">+</button>
              </div>
              <strong>${formatPrice(item.price * item.quantity)}</strong>
            </div>
          </div>
        </div>
      `,
      )
      .join('');

    itemsEl.querySelectorAll('[data-qty-minus]').forEach((btn) => {
      btn.addEventListener('click', () => updateCartQty(Number(btn.dataset.qtyMinus), -1));
    });
    itemsEl.querySelectorAll('[data-qty-plus]').forEach((btn) => {
      btn.addEventListener('click', () => updateCartQty(Number(btn.dataset.qtyPlus), 1));
    });
  }

  document.getElementById('cartSubtotal').textContent = formatPrice(subtotal);
  document.getElementById('cartShipping').textContent =
    subtotal > 0 && shipping === 0 ? t('free') : formatPrice(shipping);
  document.getElementById('cartTotal').textContent = formatPrice(total);
  document.getElementById('goCheckoutBtn').disabled = state.cart.length === 0;
}

function openCart() {
  const drawer = document.getElementById('cartDrawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  document.getElementById('cartBackdrop').classList.remove('hidden');
}

function closeCart() {
  const drawer = document.getElementById('cartDrawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  document.getElementById('cartBackdrop').classList.add('hidden');
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function closeAllModals() {
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  closeCart();
}

async function openProductModal(productId) {
  const { product: raw, reviews = [] } = await apiFetch(`/api/products/${productId}`);
  const product = translateProduct(raw);
  const body = document.getElementById('productModalBody');
  const inStock = product.stock > 0;

  body.innerHTML = `
    <div class="detail-grid">
      <img src="${product.image_url}" alt="${escapeHtml(product.name)}" />
      <div>
        <span class="section-tag">${escapeHtml(product.category_name)} • ${t('madeInPrefix')}${escapeHtml(product.artisan_city_display || product.artisan_city)}${product.artisan_country ? `، ${escapeHtml(product.artisan_country_display || translateCountryName(product.artisan_country))}` : ''}</span>
        <h2 style="margin:4px 0 10px; font-family:'Amiri', serif;">${escapeHtml(product.name)}</h2>
        <div style="display:flex; align-items:center; gap:12px; margin-bottom:12px;">
          <strong style="font-size:1.35rem; color:var(--primary);">${formatPrice(product.price)}</strong>
          ${product.old_price ? `<del class="muted">${formatPrice(product.old_price)}</del>` : ''}
        </div>
        <p>${escapeHtml(product.description)}</p>
        <ul class="specs-list">
          <li><strong>الحرفي / الورشة:</strong> ${escapeHtml(product.artisan_name)}</li>
          <li><strong>المدينة / البلد:</strong> ${escapeHtml(product.artisan_city_display || product.artisan_city)} — ${escapeHtml(product.artisan_country_display || translateCountryName(product.artisan_country || 'المغرب'))}</li>
          <li><strong>المادة الأولية:</strong> ${escapeHtml(product.material)}</li>
          ${product.dimensions ? `<li><strong>الأبعاد:</strong> ${escapeHtml(product.dimensions)}</li>` : ''}
          <li><strong>التوفر:</strong> ${inStock ? t('inStockFmt', product.stock) : t('soldOut')}</li>
        </ul>
        <button type="button" class="btn btn-primary btn-full" id="modalAddBtn" ${inStock ? '' : 'disabled'}>
          ${inStock ? t('addToCart') : t('outOfStock')}
        </button>

        <div class="product-reviews-box">
          <strong>${t('productReviewsTitle')} (${reviews.length})</strong>
          ${
            reviews.length === 0
              ? `<p class="muted" style="margin:6px 0 0; font-size:0.86rem;">${t('noProductReviews')}</p>`
              : reviews
                  .slice(0, 3)
                  .map(
                    (r) => `
                  <div class="mini-review">
                    <div style="display:flex; justify-content:space-between;">
                      <strong>${escapeHtml(r.customer_name)} — ${escapeHtml(r.city)}</strong>
                      <span class="review-stars" style="font-size:0.88rem;">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span>
                    </div>
                    <p style="margin:4px 0 0;" dir="auto">«${escapeHtml(r.comment)}»</p>
                  </div>
                `,
                  )
                  .join('')
          }
        </div>
      </div>
    </div>
  `;

  document.getElementById('modalAddBtn').addEventListener('click', () => {
    addToCart(product.id, 1);
    closeModal('productModal');
    openCart();
  });

  openModal('productModal');
}

function renderCheckoutSummary() {
  const { subtotal, shipping, country } = getCartTotals();
  const discount = state.appliedCoupon ? state.appliedCoupon.discount_amount : 0;
  const total = Math.max(0, subtotal - discount) + shipping;
  const countryLabel = state.lang === 'en' ? country.name_en : country.name_ar;
  document.getElementById('checkoutSummaryBox').innerHTML = `
    <div class="summary-line"><span>عدد القطع:</span><strong>${state.cart.reduce((s, i) => s + i.quantity, 0)}</strong></div>
    <div class="summary-line"><span>وجهة الشحن:</span><strong>${escapeHtml(countryLabel)}</strong></div>
    <div class="summary-line"><span>${t('subtotal')}:</span><strong>${formatPrice(subtotal)}</strong></div>
    ${
      discount > 0
        ? `<div class="summary-line" style="color:var(--success);"><span>${t('discountLine')} (${state.appliedCoupon.coupon.code}):</span><strong>- ${formatPrice(discount)}</strong></div>`
        : ''
    }
    <div class="summary-line"><span>${t('shipping')}:</span><strong>${shipping === 0 ? t('free') : formatPrice(shipping)}</strong></div>
    <div class="summary-line total-line"><span>${t('total')}:</span><strong>${formatPrice(total)}</strong></div>
  `;
  updateCheckoutShippingNote();

  const countryNameOptions = state.countries
    .map((c) => {
      const label = state.lang === 'en' ? c.name_en : c.name_ar;
      return `<option value="${escapeHtml(c.name_ar)}">${escapeHtml(label)}</option>`;
    })
    .join('');
  ['registerCountrySelect', 'profileCountrySelect'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = countryNameOptions;
    if (prev) el.value = prev;
  });
}

function openCheckoutModal() {
  if (state.cart.length === 0) return;
  closeCart();
  document.getElementById('checkoutFormView').classList.remove('hidden');
  document.getElementById('checkoutPaymentView').classList.add('hidden');
  document.getElementById('checkoutReceiptView').classList.add('hidden');
  renderCheckoutCountryOptions();
  if (state.customer) {
    const form = document.getElementById('checkoutForm');
    if (form) {
      if (!form.elements.customer_name.value) form.elements.customer_name.value = state.customer.full_name || '';
      if (!form.elements.phone.value) form.elements.phone.value = state.customer.phone || '';
      if (!form.elements.city.value) form.elements.city.value = state.customer.city || '';
      if (!form.elements.address.value) form.elements.address.value = state.customer.address || '';
      const matched = state.countries.find(
        (c) => c.name_ar === state.customer.country || c.code === state.customer.country,
      );
      if (matched) state.checkoutCountry = matched.code;
    }
    renderCheckoutCountryOptions();
  }
  renderCheckoutSummary();
  openModal('checkoutModal');
}

function renderOrderReceipt(order, items) {
  document.getElementById('checkoutFormView').classList.add('hidden');
  document.getElementById('checkoutPaymentView').classList.add('hidden');
  const receiptView = document.getElementById('checkoutReceiptView');
  receiptView.classList.remove('hidden');
  receiptView.innerHTML = `
    <div class="receipt-box">
      <h3>${t('orderConfirmedTitle')}</h3>
      <p>${t('orderConfirmedSub')}</p>
      <div class="summary-line"><span>رقم تتبع الطلب:</span><code dir="ltr"><strong>${order.order_number}</strong></code></div>
      <div class="summary-line"><span>العميل:</span><strong>${escapeHtml(order.customer_name)} — ${escapeHtml(order.city)}${order.country ? `، ${escapeHtml(translateCountryName(order.country))}` : ''}</strong></div>
      <div class="summary-line"><span>حالة الدفع:</span><span>${formatPaymentStatusBadge(order.payment_status)}</span></div>
      ${order.payment_reference ? `<div class="summary-line"><span>المرجع:</span><code dir="ltr">${escapeHtml(order.payment_reference)}</code></div>` : ''}
      <div class="summary-line"><span>${t('shipping')}:</span><strong>${order.shipping_cost === 0 ? t('free') : formatPrice(order.shipping_cost)}</strong></div>
      ${order.discount_amount > 0 ? `<div class="summary-line" style="color:var(--success);"><span>${t('discountLine')} (${order.coupon_code}):</span><strong>- ${formatPrice(order.discount_amount)}</strong></div>` : ''}
      <div class="summary-line total-line"><span>${t('total')}:</span><strong>${formatPrice(order.total)} (${escapeHtml(order.payment_method)})</strong></div>
      <ul style="margin:8px 0 0; padding-inline-start:18px; font-size:0.88rem;">
        ${items.map((it) => `<li>${escapeHtml(it.product_name)} × ${it.quantity} — ${formatPrice(it.unit_price * it.quantity)}</li>`).join('')}
      </ul>
      <div class="receipt-actions">
        <button type="button" class="btn btn-outline btn-sm" id="printReceiptBtn">${t('printReceipt')}</button>
        <button type="button" class="btn btn-outline btn-sm" id="trackNewOrderBtn">${t('trackThisOrder')}</button>
        <button type="button" class="btn btn-primary btn-sm" id="doneReceiptBtn">${t('backToStore')}</button>
      </div>
    </div>
  `;
  document.getElementById('printReceiptBtn').addEventListener('click', () => window.print());
  document.getElementById('trackNewOrderBtn').addEventListener('click', () => {
    closeModal('checkoutModal');
    document.getElementById('trackOrderInput').value = order.order_number;
    openModal('trackModal');
    document.getElementById('trackForm').dispatchEvent(new Event('submit'));
  });
  document.getElementById('doneReceiptBtn').addEventListener('click', () => {
    closeModal('checkoutModal');
  });
}

async function openOnlinePaymentView(order, items) {
  document.getElementById('checkoutFormView').classList.add('hidden');
  document.getElementById('checkoutReceiptView').classList.add('hidden');
  const payView = document.getElementById('checkoutPaymentView');
  payView.classList.remove('hidden');

  if (order.payment_provider === 'stripe' || state.paymentMode === 'stripe') {
    payView.innerHTML = `
      <div class="payment-panel">
        <span class="payment-badge stripe">${t('payStripeBadge')}</span>
        <h3>${t('payOnlineTitle')}</h3>
        <p class="muted">جاري تحويلك إلى صفحة الدفع الآمنة عبر Stripe لإتمام مبلغ <strong>${formatPrice(order.total)}</strong>...</p>
        <div id="stripePayError" style="color:var(--danger); margin-top:10px;"></div>
        <div class="receipt-actions">
          <button type="button" class="btn btn-outline btn-sm" id="switchCodBtn">${t('paySwitchCod')}</button>
        </div>
      </div>
    `;
    document.getElementById('switchCodBtn').addEventListener('click', async () => {
      try {
        const { order: updated } = await apiFetch(
          `/api/orders/${encodeURIComponent(order.order_number)}/switch-cod`,
          { method: 'POST' },
        );
        renderOrderReceipt(updated, items);
      } catch (err) {
        showToast(err.message);
      }
    });
    try {
      const { checkout_url } = await apiFetch('/api/payments/stripe/session', {
        method: 'POST',
        body: JSON.stringify({ order_number: order.order_number }),
      });
      window.location.href = checkout_url;
    } catch (err) {
      document.getElementById('stripePayError').textContent = err.message;
    }
    return;
  }

  payView.innerHTML = `
    <div class="payment-panel">
      <span class="payment-badge sandbox">${t('paySandboxBadge')}</span>
      <h3 style="margin:0 0 6px;">${t('payOnlineTitle')}</h3>
      <p class="muted" style="margin:0 0 10px;">رقم الطلب: <code dir="ltr"><strong>${escapeHtml(order.order_number)}</strong></code> • المبلغ: <strong>${formatPrice(order.total)}</strong></p>
      <div class="test-cards-hint">
        <strong>بطاقات اختبار جاهزة (لا يُخصم أي مبلغ حقيقي):</strong><br />
        • للنجاح: <code dir="ltr">4242 4242 4242 4242</code> | <code dir="ltr">12/28</code> | <code dir="ltr">123</code><br />
        • لمحاكاة الرفض: <code dir="ltr">4000 0000 0000 0002</code> | <code dir="ltr">12/28</code> | <code dir="ltr">123</code>
      </div>
      <form id="sandboxCardForm" class="stack-form">
        <label>رقم البطاقة البنكية *
          <input type="text" name="card_number" required placeholder="4242 4242 4242 4242" maxlength="23" dir="ltr" autocomplete="off" />
        </label>
        <div class="form-row">
          <label>تاريخ الانتهاء (MM/YY) *
            <input type="text" name="expiry" required placeholder="12/28" maxlength="7" dir="ltr" autocomplete="off" />
          </label>
          <label>رمز الأمان (CVV) *
            <input type="text" name="cvv" required placeholder="123" maxlength="4" dir="ltr" autocomplete="off" />
          </label>
        </div>
        <div id="sandboxPayError" style="color:var(--danger); font-size:0.88rem;"></div>
        <button type="submit" class="btn btn-primary btn-full" id="sandboxPaySubmitBtn">${t('payNowBtn')} (${formatPrice(order.total)})</button>
      </form>
      <div class="receipt-actions">
        <button type="button" class="btn btn-outline btn-sm" id="switchCodBtn">${t('paySwitchCod')}</button>
      </div>
    </div>
  `;

  document.getElementById('sandboxCardForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('sandboxPaySubmitBtn');
    const errEl = document.getElementById('sandboxPayError');
    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'جاري التحقق من الدفع...';
    const fd = new FormData(e.target);
    try {
      const { order: paidOrder } = await apiFetch('/api/payments/sandbox/confirm', {
        method: 'POST',
        body: JSON.stringify({
          order_number: order.order_number,
          card_number: fd.get('card_number'),
          expiry: fd.get('expiry'),
          cvv: fd.get('cvv'),
        }),
      });
      showToast('تم الدفع الإلكتروني وتأكيد الطلب بنجاح');
      renderOrderReceipt(paidOrder, items);
    } catch (err) {
      errEl.textContent = err.message;
      btn.disabled = false;
      btn.textContent = `${t('payNowBtn')} (${formatPrice(order.total)})`;
    }
  });

  document.getElementById('switchCodBtn').addEventListener('click', async () => {
    try {
      const { order: updated } = await apiFetch(
        `/api/orders/${encodeURIComponent(order.order_number)}/switch-cod`,
        { method: 'POST' },
      );
      showToast('تم تحويل الطلب إلى الدفع عند الاستلام');
      renderOrderReceipt(updated, items);
    } catch (err) {
      showToast(err.message);
    }
  });
}

async function handleApplyCoupon() {
  const input = document.getElementById('couponCodeInput');
  const feedback = document.getElementById('couponFeedback');
  const removeBtn = document.getElementById('removeCouponBtn');
  const code = input.value.trim();
  const { subtotal } = getCartTotals();
  try {
    const res = await apiFetch('/api/coupons/validate', {
      method: 'POST',
      body: JSON.stringify({ code, subtotal }),
    });
    state.appliedCoupon = res;
    feedback.style.color = 'var(--success)';
    feedback.textContent = `✓ تم تطبيق الكود ${res.coupon.code} (-${formatPrice(res.discount_amount)})`;
    removeBtn.classList.remove('hidden');
    input.disabled = true;
    renderCheckoutSummary();
  } catch (err) {
    state.appliedCoupon = null;
    feedback.style.color = 'var(--danger)';
    feedback.textContent = err.message;
    removeBtn.classList.add('hidden');
    renderCheckoutSummary();
  }
}

function handleRemoveCoupon() {
  state.appliedCoupon = null;
  const input = document.getElementById('couponCodeInput');
  input.value = '';
  input.disabled = false;
  document.getElementById('couponFeedback').textContent = '';
  document.getElementById('removeCouponBtn').classList.add('hidden');
  renderCheckoutSummary();
}

async function handleCheckoutSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const submitBtn = document.getElementById('submitOrderBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'جاري تأكيد الطلب...';

  const formData = new FormData(form);
  const payload = {
    customer_name: formData.get('customer_name'),
    phone: formData.get('phone'),
    country: formData.get('country') || state.checkoutCountry || 'MA',
    city: formData.get('city'),
    address: formData.get('address'),
    notes: formData.get('notes'),
    payment_method: formData.get('payment_method'),
    coupon_code: state.appliedCoupon ? state.appliedCoupon.coupon.code : '',
    items: state.cart.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    })),
  };

  try {
    const { order, items } = await apiFetch('/api/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    state.cart = [];
    handleRemoveCoupon();
    saveCart();
    form.reset();
    await loadProducts();

    if (order.payment_provider === 'sandbox' || order.payment_provider === 'stripe') {
      await openOnlinePaymentView(order, items);
    } else {
      renderOrderReceipt(order, items);
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = t('checkoutSubmit');
  }
}

async function handleTrackOrder(event) {
  event.preventDefault();
  const code = document.getElementById('trackOrderInput').value.trim();
  const resultEl = document.getElementById('trackResult');
  try {
    const { order, items } = await apiFetch(
      `/api/orders?orderNumber=${encodeURIComponent(code)}`,
    );
    const steps = ['جديد', 'قيد التحضير', 'في الطريق', 'تم التسليم'];
    const currentIdx = steps.indexOf(order.status);
    const statusBanner =
      order.status === 'ملغي'
        ? `<div class="order-cancelled-banner">✕ هذا الطلب ملغي</div>`
        : `<div class="order-stepper">
            ${steps
              .map((st, idx) => {
                const cls = idx < currentIdx ? 'done' : idx === currentIdx ? 'active' : '';
                const label = state.lang === 'en' ? window.ASSALA_TRANSLATIONS_MAP.statuses[st] || st : st;
                return `<div class="order-step ${cls}">${idx < currentIdx ? '✓ ' : ''}${label}</div>`;
              })
              .join('')}
          </div>`;

    resultEl.innerHTML = `
      <div class="track-card">
        <div class="summary-line"><span>رقم الطلب:</span><strong dir="ltr">${order.order_number}</strong></div>
        <div class="summary-line"><span>الحالة الحالية:</span><strong style="color:var(--primary);">${state.lang === 'en' ? window.ASSALA_TRANSLATIONS_MAP.statuses[order.status] || order.status : order.status}</strong></div>
        <div class="summary-line"><span>الزبون:</span><strong>${escapeHtml(order.customer_name)} — ${escapeHtml(order.city)}${order.country ? `، ${escapeHtml(translateCountryName(order.country))}` : ''}</strong></div>
        <div class="summary-line"><span>طريقة / حالة الدفع:</span><span>${escapeHtml(order.payment_method)} ${formatPaymentStatusBadge(order.payment_status)}</span></div>
        ${order.payment_reference ? `<div class="summary-line"><span>مرجع الدفع:</span><code dir="ltr">${escapeHtml(order.payment_reference)}</code></div>` : ''}
        <div class="summary-line"><span>${t('shipping')}:</span><strong>${order.shipping_cost === 0 ? t('free') : formatPrice(order.shipping_cost)}</strong></div>
        ${order.discount_amount > 0 ? `<div class="summary-line" style="color:var(--success);"><span>الخصم (${order.coupon_code}):</span><strong>- ${formatPrice(order.discount_amount)}</strong></div>` : ''}
        <div class="summary-line"><span>الإجمالي:</span><strong>${formatPrice(order.total)}</strong></div>
        ${statusBanner}
        <hr style="border:none; border-top:1px solid var(--border); margin:10px 0;" />
        <strong>القطع المطلوبة:</strong>
        <ul>
          ${items.map((it) => `<li>${escapeHtml(it.product_name)} × ${it.quantity} (${formatPrice(it.unit_price)})</li>`).join('')}
        </ul>
      </div>
    `;
  } catch (err) {
    resultEl.innerHTML = `<p style="color:var(--danger);">${err.message}</p>`;
  }
}

function renderAdminCategoryOptions() {
  const optionsHtml = state.categories
    .map((c) => `<option value="${c.id}">${c.icon} ${c.name_ar}</option>`)
    .join('');
  const select = document.getElementById('adminCategorySelect');
  if (select) select.innerHTML = optionsHtml;
  const editSelect = document.getElementById('editCategorySelect');
  if (editSelect) editSelect.innerHTML = optionsHtml;
}

async function openAdminModal() {
  closeAllModals();
  const loginView = document.getElementById('adminLoginView');
  const dashView = document.getElementById('adminDashboardView');

  let authenticated = false;
  try {
    const res = await apiFetch('/api/admin/me');
    authenticated = Boolean(res.authenticated);
  } catch (err) {
    if (window.location.protocol === 'file:') {
      showToast(
        state.lang === 'en'
          ? 'Please open the store via http://localhost:3000 instead of file://'
          : 'يرجى فتح المتجر عبر الرابط http://localhost:3000 وليس كملف مباشر',
      );
    }
    authenticated = false;
  }

  if (!authenticated) {
    loginView.classList.remove('hidden');
    dashView.classList.add('hidden');
    openModal('adminModal');
    return;
  }

  loginView.classList.add('hidden');
  dashView.classList.remove('hidden');
  openModal('adminModal');
  try {
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message);
  }
}

async function handleAdminLogin(event) {
  event.preventDefault();
  const password = document.getElementById('adminPasswordInput').value;
  try {
    await apiFetch('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    document.getElementById('adminLoginForm').reset();
    showToast(state.lang === 'en' ? 'Owner login successful' : 'تم تسجيل دخول صاحب المتجر بنجاح');
    await openAdminModal();
  } catch (err) {
    showToast(err.message);
  }
}

async function handleAdminLogout() {
  await apiFetch('/api/admin/logout', { method: 'POST' });
  document.getElementById('adminDashboardView').classList.add('hidden');
  document.getElementById('adminLoginView').classList.remove('hidden');
  showToast(state.lang === 'en' ? 'Signed out' : 'تم تسجيل الخروج من لوحة التاجر');
}

async function loadAdminDashboard() {
  const [{ stats }, { orders }, { products }, { coupons }, { countries: adminCountries }] = await Promise.all([
    apiFetch('/api/stats'),
    apiFetch('/api/orders'),
    apiFetch('/api/products'),
    apiFetch('/api/coupons'),
    apiFetch('/api/countries?all=1'),
  ]);

  document.getElementById('adminStats').innerHTML = `
    <div class="stat-card"><span>${t('statRevenue')}</span><strong>${formatPrice(stats.total_revenue)}</strong></div>
    <div class="stat-card"><span>${t('statOrders')}</span><strong>${stats.total_orders}</strong></div>
    <div class="stat-card"><span>${t('statActive')}</span><strong>${stats.active_orders}</strong></div>
    <div class="stat-card"><span>${t('statProducts')}</span><strong>${stats.total_products}</strong></div>
  `;

  const ordersTab = document.getElementById('ordersTab');
  if (orders.length === 0) {
    ordersTab.innerHTML = '<div class="empty-state">لا توجد طلبات مسجلة بعد.</div>';
  } else {
    const statuses = ['جديد', 'قيد التحضير', 'في الطريق', 'تم التسليم', 'ملغي'];
    ordersTab.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>رقم الطلب</th>
            <th>الزبون</th>
            <th>المدينة</th>
            <th>القطع</th>
            <th>الإجمالي / الدفع</th>
            <th>الحالة</th>
          </tr>
        </thead>
        <tbody>
          ${orders
            .map(
              (o) => `
              <tr>
                <td dir="ltr"><code>${o.order_number}</code></td>
                <td>${escapeHtml(o.customer_name)}<br><small class="muted">${escapeHtml(o.phone)}</small></td>
                <td>${escapeHtml(o.city)}${o.country ? `<br><small class="muted">${escapeHtml(o.country)}</small>` : ''}</td>
                <td>${o.items.map((i) => `${escapeHtml(i.product_name)} (${i.quantity})`).join('، ')}</td>
                <td>
                  <strong>${formatPrice(o.total)}</strong>
                  ${o.coupon_code ? `<br><small class="muted">${o.coupon_code} (-${formatPrice(o.discount_amount)})</small>` : ''}
                  <br><small class="muted">${escapeHtml(o.payment_method)}</small>
                  ${o.payment_reference ? `<br><code style="font-size:0.72rem;" dir="ltr">${escapeHtml(o.payment_reference)}</code>` : ''}
                  <div style="margin-top:4px;">
                    <select class="status-select" data-pay-order-id="${o.id}">
                      <option value="pending" ${o.payment_status === 'pending' ? 'selected' : ''}>${t('payPending')}</option>
                      <option value="paid" ${o.payment_status === 'paid' ? 'selected' : ''}>${t('payPaid')}</option>
                      <option value="failed" ${o.payment_status === 'failed' ? 'selected' : ''}>${t('payFailed')}</option>
                    </select>
                  </div>
                </td>
                <td>
                  <select class="status-select" data-order-id="${o.id}">
                    ${statuses.map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                  </select>
                </td>
              </tr>
            `,
            )
            .join('')}
        </tbody>
      </table>
    `;

    ordersTab.querySelectorAll('[data-pay-order-id]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        try {
          await apiFetch(`/api/orders/${sel.dataset.payOrderId}/payment-status`, {
            method: 'PATCH',
            body: JSON.stringify({ payment_status: sel.value }),
          });
          showToast('تم تحديث حالة الدفع');
          await loadAdminDashboard();
        } catch (err) {
          showToast(err.message);
          loadAdminDashboard();
        }
      });
    });

    ordersTab.querySelectorAll('.status-select[data-order-id]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        try {
          await apiFetch(`/api/orders/${sel.dataset.orderId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: sel.value }),
          });
          showToast('تم تحديث حالة الطلب');
          await Promise.all([loadProducts(), loadAdminDashboard()]);
        } catch (err) {
          showToast(err.message);
          loadAdminDashboard();
        }
      });
    });
  }

  const productsTab = document.getElementById('productsTab');
  productsTab.innerHTML = `
    <table class="admin-table">
      <thead>
        <tr>
          <th>المنتج</th>
          <th>المدينة</th>
          <th>السعر</th>
          <th>المخزون</th>
          <th>إجراءات</th>
        </tr>
      </thead>
      <tbody>
        ${products
          .map(
            (p) => `
            <tr>
              <td><strong>${escapeHtml(p.name)}</strong><br><small class="muted">${escapeHtml(p.category_name)}</small></td>
              <td>${escapeHtml(p.artisan_city)}<br><small class="muted">${escapeHtml(p.artisan_country || 'المغرب')}</small></td>
              <td>${formatPrice(p.price)}</td>
              <td>${p.stock}</td>
              <td>
                <div class="admin-actions-cell">
                  <button type="button" class="btn btn-outline btn-sm" data-edit-prod="${p.id}">✏️ تعديل</button>
                  <button type="button" class="btn btn-outline btn-sm" data-restock="${p.id}" data-stock="${p.stock}">+5 مخزون</button>
                  <button type="button" class="btn btn-danger" data-delete-prod="${p.id}">حذف</button>
                </div>
              </td>
            </tr>
          `,
          )
          .join('')}
      </tbody>
    </table>
  `;

  productsTab.querySelectorAll('[data-edit-prod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = products.find((p) => p.id === Number(btn.dataset.editProd));
      if (target) openEditProductModal(target);
    });
  });

  productsTab.querySelectorAll('[data-restock]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextStock = Number(btn.dataset.stock) + 5;
      await apiFetch(`/api/products/${btn.dataset.restock}`, {
        method: 'PUT',
        body: JSON.stringify({ stock: nextStock }),
      });
      showToast('تم تزويد المخزون بنجاح');
      await Promise.all([loadProducts(), loadAdminDashboard()]);
    });
  });

  productsTab.querySelectorAll('[data-delete-prod]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await apiFetch(`/api/products/${btn.dataset.deleteProd}`, {
        method: 'DELETE',
      });
      showToast('تم حذف المنتج');
      await Promise.all([loadCategories(), loadProducts(), loadAdminDashboard()]);
    });
  });

  renderCouponsTab(coupons);
  renderCountriesTab(adminCountries);
}

function openEditProductModal(product) {
  const form = document.getElementById('editProductForm');
  form.elements.id.value = product.id;
  form.elements.name.value = product.name;
  form.elements.category_id.value = product.category_id;
  form.elements.price.value = product.price;
  form.elements.old_price.value = product.old_price ?? '';
  form.elements.stock.value = product.stock;
  form.elements.artisan_city.value = product.artisan_city;
  form.elements.artisan_country.value = product.artisan_country || 'المغرب';
  form.elements.artisan_name.value = product.artisan_name || '';
  form.elements.material.value = product.material || '';
  form.elements.dimensions.value = product.dimensions || '';
  form.elements.image_url.value = product.image_url || '';
  form.elements.badge.value = product.badge || '';
  form.elements.featured.checked = Boolean(product.featured);
  form.elements.description.value = product.description || '';
  const previewEl = document.getElementById('editProductImagePreview');
  const statusEl = document.getElementById('editProductUploadStatus');
  const fileEl = document.getElementById('editProductImageFile');
  if (previewEl) {
    previewEl.src = product.image_url || '';
    previewEl.classList.toggle('hidden', !product.image_url);
  }
  if (statusEl) statusEl.textContent = '';
  if (fileEl) fileEl.value = '';
  openModal('editProductModal');
}

async function handleEditProduct(event) {
  event.preventDefault();
  const form = event.target;
  const fd = new FormData(form);
  const id = Number(fd.get('id'));
  const payload = {
    name: fd.get('name'),
    category_id: Number(fd.get('category_id')),
    price: Number(fd.get('price')),
    old_price: fd.get('old_price') ? Number(fd.get('old_price')) : null,
    stock: Number(fd.get('stock')),
    artisan_city: fd.get('artisan_city'),
    artisan_country: fd.get('artisan_country') || 'المغرب',
    artisan_name: fd.get('artisan_name'),
    material: fd.get('material'),
    dimensions: fd.get('dimensions'),
    image_url: fd.get('image_url'),
    badge: fd.get('badge') || null,
    featured: fd.get('featured') ? 1 : 0,
    description: fd.get('description'),
  };

  try {
    await apiFetch(`/api/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    closeModal('editProductModal');
    showToast('تم حفظ تعديلات المنتج بنجاح');
    await Promise.all([loadCategories(), loadProducts(), loadAdminDashboard()]);
  } catch (err) {
    showToast(err.message);
  }
}

function renderCouponsTab(coupons) {
  const tab = document.getElementById('couponsTab');
  tab.innerHTML = `
    <form id="addCouponForm" class="stack-form coupon-row-form">
      <div class="form-row three">
        <label>رمز الكوبون *
          <input type="text" name="code" required placeholder="EID20" dir="ltr" />
        </label>
        <label>نوع الخصم *
          <select name="discount_type">
            <option value="percent">نسبة مئوية (%)</option>
            <option value="fixed">مبلغ ثابت (درهم)</option>
          </select>
        </label>
        <label>القيمة *
          <input type="number" name="discount_value" min="1" step="1" required placeholder="15" />
        </label>
      </div>
      <div class="form-row">
        <label>الحد الأدنى للطلب (درهم)
          <input type="number" name="min_order" min="0" step="1" value="0" />
        </label>
        <div style="display:flex; align-items:flex-end;">
          <button type="submit" class="btn btn-primary btn-full">+ إضافة كوبون خصم</button>
        </div>
      </div>
    </form>

    <table class="admin-table">
      <thead>
        <tr>
          <th>الكود</th>
          <th>الخصم</th>
          <th>الحد الأدنى</th>
          <th>الحالة</th>
          <th>إجراء</th>
        </tr>
      </thead>
      <tbody>
        ${coupons
          .map(
            (c) => `
            <tr>
              <td dir="ltr"><code><strong>${escapeHtml(c.code)}</strong></code></td>
              <td>${c.discount_type === 'percent' ? `${c.discount_value}%` : formatPrice(c.discount_value)}</td>
              <td>${formatPrice(c.min_order)}</td>
              <td>${c.active ? '✅ مفعل' : '⏸️ متوقف'}</td>
              <td>
                <button type="button" class="btn btn-outline btn-sm" data-toggle-coupon="${c.id}">
                  ${c.active ? 'إيقاف' : 'تفعيل'}
                </button>
              </td>
            </tr>
          `,
          )
          .join('')}
      </tbody>
    </table>
  `;

  document.getElementById('addCouponForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await apiFetch('/api/coupons', {
        method: 'POST',
        body: JSON.stringify({
          code: fd.get('code'),
          discount_type: fd.get('discount_type'),
          discount_value: Number(fd.get('discount_value')),
          min_order: Number(fd.get('min_order') || 0),
        }),
      });
      showToast('تم إنشاء كوبون الخصم بنجاح');
      loadAdminDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  tab.querySelectorAll('[data-toggle-coupon]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await apiFetch(`/api/coupons/${btn.dataset.toggleCoupon}/toggle`, {
        method: 'PATCH',
      });
      showToast('تم تحديث حالة الكوبون');
      loadAdminDashboard();
    });
  });
}

function renderCountriesTab(countries) {
  const tab = document.getElementById('countriesTab');
  if (!tab) return;
  tab.innerHTML = `
    <form id="addCountryForm" class="stack-form coupon-row-form">
      <div class="form-row three">
        <label>رمز الدولة (ISO) *
          <input type="text" name="code" required maxlength="5" placeholder="DE" dir="ltr" />
        </label>
        <label>الاسم بالعربية *
          <input type="text" name="name_ar" required placeholder="ألمانيا" />
        </label>
        <label>الاسم بالإنجليزية *
          <input type="text" name="name_en" required placeholder="Germany" dir="ltr" />
        </label>
      </div>
      <div class="form-row">
        <label>تكلفة الشحن (درهم) *
          <input type="number" name="shipping_cost" min="0" step="1" value="120" required />
        </label>
        <div style="display:flex; align-items:flex-end;">
          <button type="submit" class="btn btn-primary btn-full">+ إضافة دولة شحن</button>
        </div>
      </div>
    </form>

    <table class="admin-table">
      <thead>
        <tr>
          <th>الرمز</th>
          <th>الدولة</th>
          <th>تكلفة الشحن</th>
          <th>الحالة</th>
          <th>إجراء</th>
        </tr>
      </thead>
      <tbody>
        ${countries
          .map(
            (c) => `
            <tr>
              <td dir="ltr"><code><strong>${escapeHtml(c.code)}</strong></code></td>
              <td>${escapeHtml(c.name_ar)}<br><small class="muted">${escapeHtml(c.name_en)}</small></td>
              <td>
                <div class="inline-form" style="margin:0; gap:6px;">
                  <input type="number" min="0" step="1" value="${c.shipping_cost}" data-country-cost="${c.id}" style="width:90px;" />
                  <button type="button" class="btn btn-outline btn-sm" data-save-country="${c.id}">حفظ</button>
                </div>
              </td>
              <td>${c.active ? '✅ مفعلة' : '⏸️ متوقفة'}</td>
              <td>
                <button type="button" class="btn btn-outline btn-sm" data-toggle-country="${c.id}">
                  ${c.active ? 'إيقاف' : 'تفعيل'}
                </button>
              </td>
            </tr>
          `,
          )
          .join('')}
      </tbody>
    </table>
  `;

  document.getElementById('addCountryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await apiFetch('/api/countries', {
        method: 'POST',
        body: JSON.stringify({
          code: fd.get('code'),
          name_ar: fd.get('name_ar'),
          name_en: fd.get('name_en'),
          shipping_cost: Number(fd.get('shipping_cost')),
        }),
      });
      showToast('تمت إضافة دولة الشحن بنجاح');
      await Promise.all([loadCountries(), loadAdminDashboard()]);
    } catch (err) {
      showToast(err.message);
    }
  });

  tab.querySelectorAll('[data-save-country]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.saveCountry;
      const input = tab.querySelector(`[data-country-cost="${id}"]`);
      try {
        await apiFetch(`/api/countries/${id}`, {
          method: 'PUT',
          body: JSON.stringify({ shipping_cost: Number(input.value) }),
        });
        showToast('تم تحديث تكلفة الشحن');
        await Promise.all([loadCountries(), loadAdminDashboard()]);
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  tab.querySelectorAll('[data-toggle-country]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/countries/${btn.dataset.toggleCountry}/toggle`, {
          method: 'PATCH',
        });
        showToast('تم تحديث حالة الدولة');
        await Promise.all([loadCountries(), loadAdminDashboard()]);
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.readAsDataURL(file);
  });
}

async function handleImageFileUpload(file, statusEl, previewEl, targetInputEl) {
  if (!file) return;
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) {
    const msg = 'يرجى اختيار صورة بصيغة JPG أو PNG أو WEBP أو GIF';
    if (statusEl) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = msg;
    }
    showToast(msg);
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    const msg = 'حجم الصورة يتجاوز الحد المسموح (5 ميجابايت)';
    if (statusEl) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = msg;
    }
    showToast(msg);
    return;
  }
  if (statusEl) {
    statusEl.style.color = 'var(--muted)';
    statusEl.textContent = 'جاري رفع الصورة...';
  }
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const { url } = await apiFetch('/api/uploads/image', {
      method: 'POST',
      body: JSON.stringify({ filename: file.name, dataUrl }),
    });
    if (targetInputEl) targetInputEl.value = url;
    if (previewEl) {
      previewEl.src = url;
      previewEl.classList.remove('hidden');
    }
    if (statusEl) {
      statusEl.style.color = 'var(--success)';
      statusEl.textContent = '✓ تم رفع الصورة بنجاح';
    }
    showToast('تم رفع الصورة بنجاح');
  } catch (err) {
    if (statusEl) {
      statusEl.style.color = 'var(--danger)';
      statusEl.textContent = err.message;
    }
    showToast(err.message);
  }
}

async function handleAddProduct(event) {
  event.preventDefault();
  const form = event.target;
  const fd = new FormData(form);
  const uploadedImage = String(fd.get('uploaded_image_url') || '').trim();
  const customImage = String(fd.get('custom_image_url') || '').trim();
  const payload = {
    name: fd.get('name'),
    category_id: Number(fd.get('category_id')),
    price: Number(fd.get('price')),
    old_price: fd.get('old_price') ? Number(fd.get('old_price')) : null,
    stock: Number(fd.get('stock')),
    artisan_city: fd.get('artisan_city'),
    artisan_country: fd.get('artisan_country') || 'المغرب',
    artisan_name: fd.get('artisan_name'),
    material: fd.get('material'),
    dimensions: fd.get('dimensions'),
    image_url: uploadedImage || customImage || fd.get('image_url'),
    badge: fd.get('badge') || null,
    featured: fd.get('featured') ? 1 : 0,
    description: fd.get('description'),
  };

  try {
    await apiFetch('/api/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    form.reset();
    const hiddenUpload = document.getElementById('addUploadedImageUrl');
    const previewEl = document.getElementById('addProductImagePreview');
    const statusEl = document.getElementById('addProductUploadStatus');
    if (hiddenUpload) hiddenUpload.value = '';
    if (previewEl) {
      previewEl.src = '';
      previewEl.classList.add('hidden');
    }
    if (statusEl) statusEl.textContent = '';
    showToast('تمت إضافة القطعة الحرفية للمتجر بنجاح');
    await Promise.all([loadCategories(), loadProducts(), loadAdminDashboard()]);
    document.querySelector('[data-tab="productsTab"]').click();
  } catch (err) {
    showToast(err.message);
  }
}

async function loadReviews() {
  const { reviews, summary } = await apiFetch('/api/reviews');
  state.reviews = reviews;
  state.reviewsSummary = summary;
  renderReviews(reviews, summary);
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderReviews(reviews, summary) {
  const summaryEl = document.getElementById('reviewsSummary');
  const gridEl = document.getElementById('reviewsGrid');

  summaryEl.textContent = t('reviewsCount', summary.average_rating, summary.total_reviews);

  if (reviews.length === 0) {
    gridEl.innerHTML = '<div class="empty-state">كن أول من يشاركنا رأيه في منتجاتنا.</div>';
    return;
  }

  gridEl.innerHTML = reviews
    .map((r) => {
      const stars = '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
      return `
        <article class="review-card">
          <div class="review-stars" aria-label="${state.lang === 'en' ? `Rated ${r.rating} out of 5` : `التقييم ${r.rating} من 5`}">${stars}</div>
          <p class="review-comment" dir="auto">«${escapeHtml(r.comment)}»</p>
          <div class="review-meta">
            <strong dir="auto">${escapeHtml(r.customer_name)} — ${escapeHtml(r.city)}</strong>
            <span dir="auto">${escapeHtml(r.product_name)}</span>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderReviewProductOptions() {
  const select = document.getElementById('reviewProductSelect');
  if (!select) return;
  const current = select.value;
  const list = state.allProducts.length ? state.allProducts : state.products;
  select.innerHTML =
    `<option value="">${t('reviewAnyProduct')}</option>` +
    list
      .map((raw) => {
        const p = translateProduct(raw);
        return `<option value="${p.id}" ${String(p.id) === current ? 'selected' : ''}>${escapeHtml(p.name)}</option>`;
      })
      .join('');
}

async function handleReviewSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const submitBtn = document.getElementById('submitReviewBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'جاري النشر...';

  const fd = new FormData(form);
  const selectedProdId = fd.get('product_id');
  const selectedProd = state.allProducts.find((p) => p.id === Number(selectedProdId));
  const payload = {
    product_id: selectedProdId ? Number(selectedProdId) : null,
    customer_name: fd.get('customer_name'),
    city: fd.get('city'),
    rating: Number(fd.get('rating')),
    product_name: selectedProd ? selectedProd.name : 'منتج من دار الأصالة',
    comment: fd.get('comment'),
  };

  try {
    await apiFetch('/api/reviews', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    form.reset();
    showToast('شكراً لك! تم نشر تقييمك بنجاح');
    await loadReviews();
  } catch (err) {
    showToast(err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = t('reviewSubmit');
  }
}

function updateAccountButtonUI() {
  const label = document.getElementById('accountBtnLabel');
  if (!label) return;
  if (state.customer) {
    const first = state.customer.full_name.trim().split(/\s+/)[0] || state.customer.full_name;
    label.textContent = `👤 ${first}`;
  } else {
    label.textContent = t('accountBtn');
  }
}

async function mergeAndSyncWishlist(serverWishlist) {
  const merged = Array.from(
    new Set([...(Array.isArray(serverWishlist) ? serverWishlist : []), ...state.wishlist].map(Number)),
  ).filter((n) => Number.isInteger(n) && n > 0);
  state.wishlist = merged;
  saveWishlist(false);
  renderProducts();
  try {
    await apiFetch('/api/customers/me/wishlist', {
      method: 'PUT',
      body: JSON.stringify({ productIds: merged }),
    });
  } catch {
    // ignore sync error
  }
}

async function loadCurrentCustomer() {
  try {
    const { customer } = await apiFetch('/api/customers/me');
    state.customer = customer;
    updateAccountButtonUI();
    if (customer) {
      await mergeAndSyncWishlist(customer.wishlist || []);
    }
  } catch {
    state.customer = null;
    updateAccountButtonUI();
  }
}

async function loadCustomerOrders() {
  const panel = document.getElementById('accountOrdersPanel');
  if (!panel) return;
  try {
    const { orders } = await apiFetch('/api/customers/me/orders');
    if (orders.length === 0) {
      panel.innerHTML = `<div class="empty-state">${t('accountNoOrders')}</div>`;
      return;
    }
    panel.innerHTML = `
      <table class="admin-table">
        <thead>
          <tr>
            <th>رقم الطلب</th>
            <th>القطع</th>
            <th>الإجمالي</th>
            <th>الدفع</th>
            <th>الحالة</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${orders
            .map(
              (o) => `
              <tr>
                <td dir="ltr"><code>${escapeHtml(o.order_number)}</code></td>
                <td>${o.items.map((i) => `${escapeHtml(i.product_name)} (${i.quantity})`).join('، ')}</td>
                <td><strong>${formatPrice(o.total)}</strong></td>
                <td>${formatPaymentStatusBadge(o.payment_status)}</td>
                <td>${escapeHtml(state.lang === 'en' ? window.ASSALA_TRANSLATIONS_MAP.statuses[o.status] || o.status : o.status)}</td>
                <td><button type="button" class="btn btn-outline btn-sm" data-acc-track="${escapeHtml(o.order_number)}">تتبع</button></td>
              </tr>
            `,
            )
            .join('')}
        </tbody>
      </table>
    `;
    panel.querySelectorAll('[data-acc-track]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeModal('accountModal');
        document.getElementById('trackOrderInput').value = btn.dataset.accTrack;
        openModal('trackModal');
        document.getElementById('trackForm').dispatchEvent(new Event('submit'));
      });
    });
  } catch (err) {
    panel.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
  }
}

function populateCustomerProfileForm() {
  const form = document.getElementById('customerProfileForm');
  if (!form || !state.customer) return;
  form.elements.full_name.value = state.customer.full_name || '';
  form.elements.phone.value = state.customer.phone || '';
  form.elements.country.value = state.customer.country || 'المغرب';
  form.elements.city.value = state.customer.city || '';
  form.elements.address.value = state.customer.address || '';
}

async function openAccountModal() {
  const authView = document.getElementById('accountAuthView');
  const dashView = document.getElementById('accountDashboardView');
  renderCheckoutCountryOptions();
  if (!state.customer) {
    authView.classList.remove('hidden');
    dashView.classList.add('hidden');
    openModal('accountModal');
    return;
  }
  authView.classList.add('hidden');
  dashView.classList.remove('hidden');
  document.getElementById('accountWelcomeName').textContent = `مرحباً، ${state.customer.full_name}`;
  document.getElementById('accountEmailSubtitle').textContent = state.customer.email;
  populateCustomerProfileForm();
  openModal('accountModal');
  await loadCustomerOrders();
}

async function handleCustomerLogin(event) {
  event.preventDefault();
  const fd = new FormData(event.target);
  try {
    const { customer } = await apiFetch('/api/customers/login', {
      method: 'POST',
      body: JSON.stringify({
        email: fd.get('email'),
        password: fd.get('password'),
      }),
    });
    state.customer = customer;
    event.target.reset();
    updateAccountButtonUI();
    await mergeAndSyncWishlist(customer.wishlist || []);
    showToast('تم تسجيل الدخول بنجاح');
    await openAccountModal();
  } catch (err) {
    showToast(err.message);
  }
}

async function handleCustomerRegister(event) {
  event.preventDefault();
  const fd = new FormData(event.target);
  try {
    const { customer } = await apiFetch('/api/customers/register', {
      method: 'POST',
      body: JSON.stringify({
        full_name: fd.get('full_name'),
        email: fd.get('email'),
        password: fd.get('password'),
        phone: fd.get('phone'),
        country: fd.get('country') || 'المغرب',
        city: fd.get('city'),
        address: fd.get('address'),
      }),
    });
    state.customer = customer;
    event.target.reset();
    updateAccountButtonUI();
    await mergeAndSyncWishlist(customer.wishlist || []);
    showToast('تم إنشاء حسابك بنجاح');
    await openAccountModal();
  } catch (err) {
    showToast(err.message);
  }
}

async function handleCustomerLogout() {
  try {
    await apiFetch('/api/customers/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  state.customer = null;
  updateAccountButtonUI();
  document.getElementById('accountDashboardView').classList.add('hidden');
  document.getElementById('accountAuthView').classList.remove('hidden');
  showToast('تم تسجيل الخروج بنجاح');
}

async function handleCustomerProfileSave(event) {
  event.preventDefault();
  const fd = new FormData(event.target);
  try {
    const { customer } = await apiFetch('/api/customers/me', {
      method: 'PUT',
      body: JSON.stringify({
        full_name: fd.get('full_name'),
        phone: fd.get('phone'),
        country: fd.get('country') || 'المغرب',
        city: fd.get('city'),
        address: fd.get('address'),
      }),
    });
    state.customer = customer;
    updateAccountButtonUI();
    document.getElementById('accountWelcomeName').textContent = `مرحباً، ${customer.full_name}`;
    showToast('تم حفظ بياناتك وعنوان التوصيل بنجاح');
  } catch (err) {
    showToast(err.message);
  }
}

function bindEvents() {
  document.getElementById('openAccountBtn').addEventListener('click', openAccountModal);
  document.getElementById('customerLoginForm').addEventListener('submit', handleCustomerLogin);
  document.getElementById('customerRegisterForm').addEventListener('submit', handleCustomerRegister);
  document.getElementById('customerLogoutBtn').addEventListener('click', handleCustomerLogout);
  document.getElementById('customerProfileForm').addEventListener('submit', handleCustomerProfileSave);

  document.querySelectorAll('[data-acc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-acc-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('customerLoginFormWrap').classList.toggle('hidden', btn.dataset.accTab !== 'customerLoginFormWrap');
      document.getElementById('customerRegisterFormWrap').classList.toggle('hidden', btn.dataset.accTab !== 'customerRegisterFormWrap');
    });
  });

  document.querySelectorAll('[data-acc-dash-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-acc-dash-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('accountOrdersPanel').classList.toggle('hidden', btn.dataset.accDashTab !== 'accountOrdersPanel');
      document.getElementById('accountProfilePanel').classList.toggle('hidden', btn.dataset.accDashTab !== 'accountProfilePanel');
      if (btn.dataset.accDashTab === 'accountOrdersPanel') {
        loadCustomerOrders();
      }
    });
  });
  document.getElementById('openCartBtn').addEventListener('click', openCart);
  document.getElementById('closeCartBtn').addEventListener('click', closeCart);
  document.getElementById('cartBackdrop').addEventListener('click', closeCart);
  document.getElementById('goCheckoutBtn').addEventListener('click', openCheckoutModal);
  document.getElementById('applyCouponBtn').addEventListener('click', handleApplyCoupon);
  document.getElementById('removeCouponBtn').addEventListener('click', handleRemoveCoupon);

  document.getElementById('favFilterBtn').addEventListener('click', () => {
    state.favoritesOnly = !state.favoritesOnly;
    updateWishlistUI();
    renderProducts();
    updateResetButton();
    document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
  });

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal:not(.hidden)').forEach((m) => m.classList.add('hidden'));
      closeCart();
    }
  });

  document.getElementById('openTrackBtn').addEventListener('click', () => openModal('trackModal'));
  document.getElementById('footerTrackBtn').addEventListener('click', () => openModal('trackModal'));

  document.getElementById('footerAdminBtn').addEventListener('click', openAdminModal);
  document.getElementById('adminLoginForm').addEventListener('submit', handleAdminLogin);
  document.getElementById('adminLogoutBtn').addEventListener('click', handleAdminLogout);

  document.getElementById('langToggleBtn').addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : 'ar';
    localStorage.setItem('assala_lang', state.lang);
    applyLanguage();
  });

  window.addEventListener('hashchange', () => {
    if (window.location.hash === '#admin') {
      openAdminModal();
    }
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.admin-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.remove('hidden');
    });
  });

  let searchTimer;
  document.getElementById('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = e.target.value;
      loadProducts();
    }, 220);
  });

  document.getElementById('countryFilter').addEventListener('change', (e) => {
    state.selectedCountry = e.target.value;
    loadProducts();
  });

  document.getElementById('checkoutCountrySelect').addEventListener('change', (e) => {
    state.checkoutCountry = e.target.value;
    renderCart();
    renderCheckoutSummary();
  });

  document.getElementById('cityFilter').addEventListener('change', (e) => {
    state.selectedCity = e.target.value;
    loadProducts();
  });

  document.getElementById('priceFilter').addEventListener('change', (e) => {
    state.priceRange = e.target.value;
    loadProducts();
  });

  document.getElementById('sortFilter').addEventListener('change', (e) => {
    state.sort = e.target.value;
    loadProducts();
  });

  document.getElementById('heroFeaturedBtn').addEventListener('click', () => {
    state.featuredOnly = true;
    state.favoritesOnly = false;
    state.selectedCategory = 'all';
    updateWishlistUI();
    renderCategories();
    loadProducts();
    document.getElementById('catalog').scrollIntoView({ behavior: 'smooth' });
  });

  document.getElementById('resetFiltersBtn').addEventListener('click', () => {
    state.selectedCategory = 'all';
    state.selectedCity = 'all';
    state.selectedCountry = 'all';
    state.priceRange = 'all';
    state.search = '';
    state.featuredOnly = false;
    state.favoritesOnly = false;
    document.getElementById('searchInput').value = '';
    document.getElementById('countryFilter').value = 'all';
    document.getElementById('cityFilter').value = 'all';
    document.getElementById('priceFilter').value = 'all';
    updateWishlistUI();
    renderCategories();
    loadProducts();
  });

  document.getElementById('checkoutForm').addEventListener('submit', handleCheckoutSubmit);
  document.getElementById('trackForm').addEventListener('submit', handleTrackOrder);
  document.getElementById('addProductForm').addEventListener('submit', handleAddProduct);
  document.getElementById('editProductForm').addEventListener('submit', handleEditProduct);
  document.getElementById('addProductImageFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    handleImageFileUpload(
      file,
      document.getElementById('addProductUploadStatus'),
      document.getElementById('addProductImagePreview'),
      document.getElementById('addUploadedImageUrl'),
    );
  });
  document.getElementById('editProductImageFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    const form = document.getElementById('editProductForm');
    handleImageFileUpload(
      file,
      document.getElementById('editProductUploadStatus'),
      document.getElementById('editProductImagePreview'),
      form?.elements?.image_url,
    );
  });
  document.getElementById('reviewForm').addEventListener('submit', handleReviewSubmit);
}

async function init() {
  bindEvents();
  updateWishlistUI();
  applyLanguage();
  await Promise.all([
    loadCategories(),
    loadCountries(),
    loadPaymentConfig(),
    loadCurrentCustomer(),
    loadProducts(),
    loadReviews(),
  ]);
  applyLanguage();

  const urlParams = new URLSearchParams(window.location.search);
  const paymentParam = urlParams.get('payment');
  const orderParam = urlParams.get('order');
  if (paymentParam && orderParam) {
    try {
      const { order, items } = await apiFetch(
        `/api/orders?orderNumber=${encodeURIComponent(orderParam)}`,
      );
      openModal('checkoutModal');
      if (paymentParam === 'success') {
        renderOrderReceipt(order, items);
      } else {
        await openOnlinePaymentView(order, items);
      }
      window.history.replaceState({}, '', window.location.pathname + window.location.hash);
    } catch {
      // ignore invalid return URL params
    }
  }

  if (window.location.hash === '#admin') {
    await openAdminModal();
  }
}

init();
