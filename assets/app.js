/* Storefront */
(function () {
  const { fmt, esc, store, toast, ICONS, onlyDigits, DEFAULT_CONFIG } = window.Shop;
  const $ = id => document.getElementById(id);

  let config = { ...DEFAULT_CONFIG };
  let products = [];
  let state = { cat: 'Todos', q: '', sort: 'recent' };
  let cart = store('cart') || {};
  let current = null;
  let gIndex = 0;

  async function loadJSON(path, fallback) {
    try {
      const r = await fetch(path + '?v=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { return fallback; }
  }

  function skeleton() {
    $('grid').innerHTML = Array.from({ length: 8 }, () => '<div class="skeleton"><div></div><p></p></div>').join('');
  }

  async function init() {
    $('year').textContent = new Date().getFullYear();
    skeleton();
    const [c, p] = await Promise.all([loadJSON('config.json', {}), loadJSON('products.json', [])]);
    config = { ...DEFAULT_CONFIG, ...c };
    products = Array.isArray(p) ? p : [];
    applyConfig();
    renderChips();
    render();
    renderCart();
    openFromHash();
    Shop.analytics.track(config);
  }

  function applyConfig() {
    document.title = config.name;
    $('storeName').textContent = config.name;
    $('footName').textContent = config.name;
    $('heroEyebrow').textContent = config.eyebrow;
    $('heroTitle').textContent = config.heroTitle;
    $('heroSub').textContent = config.heroSubtitle;
    const links = [];
    if (config.instagram) links.push(`<a href="https://instagram.com/${esc(config.instagram.replace(/^@/, ''))}" target="_blank" rel="noopener">Instagram</a>`);
    if (config.whatsapp) links.push(`<a href="https://wa.me/${onlyDigits(config.whatsapp)}" target="_blank" rel="noopener">WhatsApp</a>`);
    if (config.email) links.push(`<a href="mailto:${esc(config.email)}">E-mail</a>`);
    $('footLinks').innerHTML = links.join('');
  }

  function categories() {
    const set = new Set(products.map(p => (p.category || '').trim()).filter(Boolean));
    return ['Todos', ...[...set].sort((a, b) => a.localeCompare(b, 'pt-BR'))];
  }

  function renderChips() {
    const cats = categories();
    $('chips').hidden = cats.length < 3;
    $('chips').innerHTML = cats.map(c =>
      `<button class="chip" role="tab" aria-selected="${c === state.cat}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  }

  function visible() {
    const q = state.q.trim().toLowerCase();
    let list = products.filter(p =>
      (state.cat === 'Todos' || (p.category || '').trim() === state.cat) &&
      (!q || [p.name, p.description, p.category].join(' ').toLowerCase().includes(q)));
    const byAvail = (a, b) => (a.sold ? 1 : 0) - (b.sold ? 1 : 0);
    const sorters = {
      recent: (a, b) => byAvail(a, b) || (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0),
      low: (a, b) => byAvail(a, b) || a.price - b.price,
      high: (a, b) => byAvail(a, b) || b.price - a.price,
      name: (a, b) => a.name.localeCompare(b.name, 'pt-BR')
    };
    return list.sort(sorters[state.sort]);
  }

  function cardHTML(p, i) {
    const imgs = p.images || [];
    const media = imgs.length
      ? `<img src="${esc(imgs[0])}" alt="${esc(p.name)}" loading="lazy">${imgs[1] ? `<img class="alt" src="${esc(imgs[1])}" alt="" loading="lazy">` : ''}`
      : `<div class="placeholder">${ICONS.image}</div>`;
    const tag = p.sold ? '<span class="tag">Vendido</span>' : p.featured ? '<span class="tag tag-hot">Destaque</span>' : '';
    return `<article class="card${p.sold ? ' sold' : ''}" tabindex="0" data-id="${esc(p.id)}" style="animation-delay:${Math.min(i, 12) * 40}ms">
      <div class="card-media">${tag}${media}
        ${p.sold ? '' : `<button class="quick-add" data-add="${esc(p.id)}" aria-label="Adicionar ${esc(p.name)} ao carrinho">${ICONS.plus}</button>`}
      </div>
      <div class="card-body">
        ${p.category ? `<span class="card-cat">${esc(p.category)}</span>` : ''}
        <h3 class="card-title">${esc(p.name)}</h3>
        <span class="card-price">${fmt(p.price)}</span>
      </div>
    </article>`;
  }

  function render() {
    const list = visible();
    $('grid').innerHTML = list.map(cardHTML).join('');
    const empty = $('empty');
    if (list.length) { empty.hidden = true; return; }
    empty.hidden = false;
    empty.innerHTML = products.length
      ? `<div class="empty-icon">${ICONS.search}</div><h3>Nada encontrado</h3><p>Tente outra busca ou categoria.</p>`
      : `<div class="empty-icon">${ICONS.bag}</div><h3>Em breve, novidades por aqui</h3><p>Os produtos ainda estão sendo cadastrados. Volte logo!</p>`;
  }

  /* ---------- Product modal ---------- */
  function openProduct(id) {
    const p = products.find(x => x.id === id);
    if (!p) return;
    current = p; gIndex = 0;
    Shop.analytics.productView(config, p.id);
    $('mCat').textContent = p.category || '';
    $('mTitle').textContent = p.name;
    $('mPrice').textContent = p.sold ? 'Vendido' : fmt(p.price);
    $('mDesc').textContent = p.description || '';
    $('mAdd').disabled = !!p.sold;
    $('mAdd').textContent = p.sold ? 'Item vendido' : 'Adicionar ao carrinho';
    const ask = contactLink(`Olá! Tenho interesse no item "${p.name}" (${fmt(p.price)}). Ainda está disponível?\n${location.href.split('#')[0]}#p=${p.id}`);
    $('mAsk').hidden = !ask;
    if (ask) $('mAsk').href = ask;
    renderGallery();
    $('modal').hidden = false;
    document.body.style.overflow = 'hidden';
    history.replaceState(null, '', '#p=' + p.id);
  }

  function renderGallery() {
    const imgs = current.images || [];
    const main = $('gMain');
    if (!imgs.length) { main.innerHTML = `<div class="placeholder">${ICONS.image}</div>`; $('gThumbs').innerHTML = ''; return; }
    main.innerHTML = `<img src="${esc(imgs[gIndex])}" alt="${esc(current.name)}">` + (imgs.length > 1
      ? `<button class="icon-btn gallery-nav prev" data-g="-1" aria-label="Foto anterior">${ICONS.left}</button>
         <button class="icon-btn gallery-nav next" data-g="1" aria-label="Próxima foto">${ICONS.right}</button>` : '');
    $('gThumbs').hidden = imgs.length < 2;
    $('gThumbs').innerHTML = imgs.map((src, i) =>
      `<button data-gi="${i}" aria-current="${i === gIndex}" aria-label="Foto ${i + 1}"><img src="${esc(src)}" alt=""></button>`).join('');
  }

  function step(d) {
    const n = (current.images || []).length;
    if (n < 2) return;
    gIndex = (gIndex + d + n) % n;
    renderGallery();
  }

  function closeModal() {
    $('modal').hidden = true;
    document.body.style.overflow = '';
    current = null;
    history.replaceState(null, '', location.pathname + location.search);
  }

  function openFromHash() {
    const m = location.hash.match(/^#p=(.+)$/);
    if (m) openProduct(decodeURIComponent(m[1]));
  }

  /* ---------- Cart ---------- */
  function contactLink(text) {
    if (config.whatsapp) return `https://wa.me/${onlyDigits(config.whatsapp)}?text=${encodeURIComponent(text)}`;
    if (config.email) return `mailto:${config.email}?subject=${encodeURIComponent('Pedido - ' + config.name)}&body=${encodeURIComponent(text)}`;
    return '';
  }

  function cartItems() {
    return Object.entries(cart)
      .map(([id, qty]) => ({ p: products.find(x => x.id === id), qty }))
      .filter(x => x.p && !x.p.sold);
  }

  function saveCart() { store('cart', cart); renderCart(); }

  function addToCart(id) {
    const p = products.find(x => x.id === id);
    if (!p || p.sold) return;
    cart[id] = (cart[id] || 0) + 1;
    saveCart();
    const b = $('cartCount');
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    toast(`“${p.name}” adicionado ao carrinho`);
  }

  function renderCart() {
    const items = cartItems();
    const count = items.reduce((s, x) => s + x.qty, 0);
    const total = items.reduce((s, x) => s + x.qty * x.p.price, 0);
    $('cartCount').hidden = !count;
    $('cartCount').textContent = count;
    $('cartTotal').textContent = fmt(total);
    $('cartList').innerHTML = items.length ? items.map(({ p, qty }) => `
      <div class="line-item">
        ${p.images && p.images[0] ? `<img src="${esc(p.images[0])}" alt="">` : '<div class="li-ph"></div>'}
        <div>
          <h4>${esc(p.name)}</h4>
          <div class="li-price">${fmt(p.price)}</div>
          <div class="qty"><button data-q="-1" data-id="${esc(p.id)}" aria-label="Diminuir">−</button><span>${qty}</span><button data-q="1" data-id="${esc(p.id)}" aria-label="Aumentar">+</button></div>
        </div>
        <button class="li-remove" data-rm="${esc(p.id)}" aria-label="Remover">${ICONS.trash}</button>
      </div>`).join('') : `<div class="cart-empty">${ICONS.bag}<p>Seu carrinho está vazio.</p></div>`;

    const lines = items.map(({ p, qty }) => `• ${qty}x ${p.name} — ${fmt(p.price * qty)}`).join('\n');
    const link = contactLink(`Olá! Gostaria de fazer um pedido:\n\n${lines}\n\nTotal: ${fmt(total)}`);
    const co = $('checkout');
    co.href = link || '#';
    co.textContent = config.whatsapp ? 'Finalizar pelo WhatsApp' : 'Finalizar pedido por e-mail';
    co.style.pointerEvents = items.length && link ? '' : 'none';
    co.style.opacity = items.length && link ? '' : '.45';
    $('checkoutHint').textContent = link ? 'Você será direcionado para combinar pagamento e entrega.' : 'Contato da loja ainda não configurado.';
  }

  function openCart() { $('drawer').hidden = false; document.body.style.overflow = 'hidden'; }
  function closeCart() { $('drawer').hidden = true; if ($('modal').hidden) document.body.style.overflow = ''; }

  /* ---------- Events ---------- */
  $('grid').addEventListener('click', e => {
    const add = e.target.closest('[data-add]');
    if (add) { e.stopPropagation(); addToCart(add.dataset.add); return; }
    const card = e.target.closest('.card');
    if (card) openProduct(card.dataset.id);
  });
  $('grid').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.classList.contains('card')) openProduct(e.target.dataset.id);
  });
  $('chips').addEventListener('click', e => {
    const c = e.target.closest('[data-cat]');
    if (!c) return;
    state.cat = c.dataset.cat; renderChips(); render();
  });
  let t;
  $('search').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; render(); }, 120); });
  $('sort').addEventListener('change', e => { state.sort = e.target.value; render(); });

  $('modal').addEventListener('click', e => {
    if (e.target.closest('[data-close]')) return closeModal();
    const g = e.target.closest('[data-g]'); if (g) return step(+g.dataset.g);
    const gi = e.target.closest('[data-gi]'); if (gi) { gIndex = +gi.dataset.gi; renderGallery(); }
  });
  $('mAdd').addEventListener('click', () => { if (current) { addToCart(current.id); closeModal(); openCart(); } });

  let touchX = null;
  $('gMain').addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, { passive: true });
  $('gMain').addEventListener('touchend', e => {
    if (touchX == null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
    touchX = null;
  });

  $('openCart').addEventListener('click', openCart);
  $('drawer').addEventListener('click', e => {
    if (e.target.closest('[data-close-cart]')) return closeCart();
    const q = e.target.closest('[data-q]');
    if (q) {
      const id = q.dataset.id;
      cart[id] = (cart[id] || 0) + +q.dataset.q;
      if (cart[id] <= 0) delete cart[id];
      return saveCart();
    }
    const rm = e.target.closest('[data-rm]');
    if (rm) { delete cart[rm.dataset.rm]; saveCart(); }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { if (!$('drawer').hidden) closeCart(); else if (!$('modal').hidden) closeModal(); }
    if (!$('modal').hidden && current) { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); }
  });
  window.addEventListener('hashchange', openFromHash);

  init();
})();
