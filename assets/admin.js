/* Admin panel: reads and writes products.json, config.json and images/ in the
   GitHub repository through the GitHub REST API. Every save is one commit;
   GitHub Pages republishes the site automatically (usually within a minute). */
(function () {
  const { fmt, esc, store, toast, ICONS, DEFAULT_CONFIG } = window.Shop;
  const $ = id => document.getElementById(id);
  const API = 'https://api.github.com';

  let auth = store('adminAuth');
  let products = [];
  let config = { ...DEFAULT_CONFIG };
  let editing = null;   // product being edited (null = new)
  let photos = [];      // [{ src, path } | { src, base64, isNew: true }]
  let busy = false;

  /* ---------- GitHub API ---------- */
  async function gh(path, opts = {}) {
    const r = await fetch(API + path, {
      method: opts.method || 'GET',
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + auth.token,
        Accept: opts.accept || 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
    if (!r.ok) {
      let msg = r.status + '';
      try { msg = (await r.json()).message || msg; } catch (e) { /* ignore */ }
      const err = new Error(msg); err.status = r.status; throw err;
    }
    if (opts.accept === 'application/vnd.github.raw+json') return r.text();
    return r.status === 204 ? null : r.json();
  }
  const repoPath = () => `/repos/${encodeURIComponent(auth.owner)}/${encodeURIComponent(auth.repo)}`;

  async function readJSON(path, fallback) {
    try {
      const txt = await gh(`${repoPath()}/contents/${path}?ref=${encodeURIComponent(auth.branch)}&t=${Date.now()}`, { accept: 'application/vnd.github.raw+json' });
      return JSON.parse(txt);
    } catch (e) {
      if (e.status === 404) return fallback;
      throw e;
    }
  }

  /* files: [{ path, text } | { path, base64 }], removals: [path] */
  async function commit(message, files, removals = []) {
    const base = repoPath() + '/git';
    const ref = await gh(`${base}/ref/heads/${encodeURIComponent(auth.branch)}`);
    const parent = await gh(`${base}/commits/${ref.object.sha}`);
    const tree = [];
    for (const f of files) {
      if (f.base64 != null) {
        const blob = await gh(`${base}/blobs`, { method: 'POST', body: { content: f.base64, encoding: 'base64' } });
        tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
      } else {
        tree.push({ path: f.path, mode: '100644', type: 'blob', content: f.text });
      }
    }
    removals.forEach(p => tree.push({ path: p, mode: '100644', type: 'blob', sha: null }));
    const newTree = await gh(`${base}/trees`, { method: 'POST', body: { base_tree: parent.tree.sha, tree } });
    const c = await gh(`${base}/commits`, { method: 'POST', body: { message, tree: newTree.sha, parents: [ref.object.sha] } });
    await gh(`${base}/refs/heads/${encodeURIComponent(auth.branch)}`, { method: 'PATCH', body: { sha: c.sha } });
  }

  async function existingPaths(paths) {
    // Only delete files that really exist, or the tree API rejects the commit.
    const out = [];
    for (const p of paths) {
      try { await gh(`${repoPath()}/contents/${p}?ref=${encodeURIComponent(auth.branch)}`); out.push(p); }
      catch (e) { if (e.status !== 404) throw e; }
    }
    return out;
  }

  /* ---------- Login ---------- */
  function guessRepo() {
    const host = location.hostname;
    if (host.endsWith('.github.io')) {
      const owner = host.split('.')[0];
      const seg = location.pathname.split('/').filter(Boolean)[0];
      return { owner, repo: seg && !seg.endsWith('.html') ? seg : `${owner}.github.io` };
    }
    return { owner: 'MagnoVJ', repo: 'loja' };
  }

  function showLogin() {
    const g = guessRepo();
    $('owner').value = (auth && auth.owner) || g.owner;
    $('repo').value = (auth && auth.repo) || g.repo;
    $('branch').value = (auth && auth.branch) || 'main';
    $('loginView').hidden = false;
    $('appView').hidden = true;
    setTimeout(() => $('token').focus(), 50);
  }

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('loginBtn');
    auth = { token: $('token').value.trim(), owner: $('owner').value.trim(), repo: $('repo').value.trim(), branch: $('branch').value.trim() || 'main' };
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Verificando…';
    try {
      const info = await gh(repoPath());
      if (info.permissions && !info.permissions.push) throw new Error('Este token não tem permissão de escrita no repositório.');
      store('adminAuth', auth);
      $('token').value = '';
      await boot();
    } catch (err) {
      auth = null;
      toast(err.status === 401 ? 'Token inválido ou expirado.' : err.status === 404 ? 'Repositório não encontrado para este token.' : err.message, true);
    } finally {
      btn.disabled = false; btn.textContent = 'Entrar no painel';
    }
  });

  $('logout').addEventListener('click', () => {
    if (!confirm('Sair do painel? O token será apagado deste navegador.')) return;
    store('adminAuth', { owner: auth.owner, repo: auth.repo, branch: auth.branch });
    auth = store('adminAuth');
    showLogin();
  });

  async function boot() {
    $('loginView').hidden = true;
    $('appView').hidden = false;
    $('plist').innerHTML = '<div class="skeleton" style="height:84px"></div>'.repeat(3);
    try {
      const [p, c] = await Promise.all([readJSON('products.json', []), readJSON('config.json', {})]);
      products = Array.isArray(p) ? p : [];
      config = { ...DEFAULT_CONFIG, ...c };
      $('aStoreName').textContent = config.name;
      fillSettings();
      renderList();
    } catch (err) {
      if (err.status === 401) { toast('Sessão expirada. Entre novamente.', true); auth.token = ''; showLogin(); return; }
      toast('Erro ao carregar dados: ' + err.message, true);
    }
  }

  /* ---------- Images ---------- */
  function imgURL(path) { return path; }
  function rawURL(path) { return `https://raw.githubusercontent.com/${auth.owner}/${auth.repo}/${auth.branch}/${path}`; }
  // Newly published images may not be on Pages yet; fall back to the raw file.
  document.addEventListener('error', e => {
    const img = e.target;
    if (img.tagName === 'IMG' && img.dataset.path && !img.dataset.fallback) {
      img.dataset.fallback = '1';
      img.src = rawURL(img.dataset.path);
    }
  }, true);
  const thumb = (path, cls = '') => `<img class="${cls}" src="${esc(imgURL(path))}" data-path="${esc(path)}" alt="" loading="lazy">`;

  function compress(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 1600;
        const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.round(img.naturalWidth * s), h = Math.round(img.naturalHeight * s);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Não foi possível ler “${file.name}”. Use JPG, PNG ou WebP.`)); };
      img.src = url;
    });
  }

  async function addFiles(files) {
    const list = [...files].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(f.name));
    if (!list.length) return;
    toast(`Processando ${list.length} foto${list.length > 1 ? 's' : ''}…`);
    for (const f of list) {
      try {
        const dataUrl = await compress(f);
        photos.push({ src: dataUrl, base64: dataUrl.split(',')[1], isNew: true });
        renderPhotos();
      } catch (err) { toast(err.message, true); }
    }
  }

  function renderPhotos() {
    $('photos').innerHTML = photos.map((ph, i) => `
      <div class="photo">
        ${ph.isNew ? `<img src="${ph.src}" alt="">` : thumb(ph.path)}
        ${i === 0 ? '<span class="cover">Capa</span>' : ''}
        <div class="ph-actions">
          <span style="display:flex;gap:4px">
            ${i > 0 ? `<button type="button" data-mv="${i}" data-d="-1" aria-label="Mover para a esquerda">${ICONS.left}</button>` : ''}
            ${i < photos.length - 1 ? `<button type="button" data-mv="${i}" data-d="1" aria-label="Mover para a direita">${ICONS.right}</button>` : ''}
          </span>
          <button type="button" data-rmph="${i}" aria-label="Remover foto">${ICONS.trash}</button>
        </div>
      </div>`).join('');
    renderPreview();
  }

  $('fileInput').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
  $('photos').addEventListener('click', e => {
    const mv = e.target.closest('[data-mv]');
    if (mv) {
      const i = +mv.dataset.mv, j = i + +mv.dataset.d;
      [photos[i], photos[j]] = [photos[j], photos[i]];
      return renderPhotos();
    }
    const rm = e.target.closest('[data-rmph]');
    if (rm) { photos.splice(+rm.dataset.rmph, 1); renderPhotos(); }
  });

  /* ---------- List ---------- */
  function renderList() {
    const q = $('aSearch').value.trim().toLowerCase();
    const sorted = [...products].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const list = sorted.filter(p => !q || [p.name, p.category].join(' ').toLowerCase().includes(q));
    const avail = products.filter(p => !p.sold);
    $('stAvail').textContent = avail.length;
    $('stSold').textContent = products.length - avail.length;
    $('stValue').textContent = fmt(avail.reduce((s, p) => s + (Number(p.price) || 0), 0));

    $('plist').innerHTML = list.map((p, i) => `
      <div class="prow" style="animation-delay:${Math.min(i, 10) * 30}ms">
        ${p.images && p.images[0] ? thumb(p.images[0]) : `<div class="ph placeholder">${ICONS.image}</div>`}
        <div class="prow-info">
          <h4>${esc(p.name)}</h4>
          <div class="meta"><b>${fmt(p.price)}</b>${p.category ? `<span>${esc(p.category)}</span>` : ''}
            ${p.sold ? '<span class="pill pill-sold">Vendido</span>' : '<span class="pill pill-ok">À venda</span>'}
            ${p.featured ? '<span class="pill pill-hot">Destaque</span>' : ''}
          </div>
        </div>
        <div class="prow-actions">
          <button class="btn btn-ghost btn-sm" data-sold="${esc(p.id)}">${p.sold ? 'Voltar à venda' : 'Marcar vendido'}</button>
          <button class="icon-btn" data-edit="${esc(p.id)}" aria-label="Editar">${ICONS.edit}</button>
        </div>
      </div>`).join('');

    const empty = $('aEmpty');
    empty.hidden = list.length > 0;
    empty.innerHTML = products.length
      ? `<div class="empty-icon">${ICONS.search}</div><h3>Nenhum resultado</h3>`
      : `<div class="empty-icon">${ICONS.bag}</div><h3>Sua vitrine está vazia</h3><p>Clique em <b>Novo produto</b> para cadastrar o primeiro item.</p>`;
    $('catList').innerHTML = [...new Set(products.map(p => p.category).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join('');
  }

  $('aSearch').addEventListener('input', renderList);
  $('plist').addEventListener('click', async e => {
    const ed = e.target.closest('[data-edit]');
    if (ed) return openEditor(products.find(p => p.id === ed.dataset.edit));
    const sd = e.target.closest('[data-sold]');
    if (sd && !busy) {
      const p = products.find(x => x.id === sd.dataset.sold);
      sd.disabled = true; sd.innerHTML = '<span class="spinner"></span>';
      await saveProducts(list => list.map(x => x.id === p.id ? { ...x, sold: !x.sold, updatedAt: Date.now() } : x),
        `${p.sold ? 'Disponível' : 'Vendido'}: ${p.name}`, [], []);
    }
  });

  /* ---------- Editor ---------- */
  function parsePrice(s) {
    s = String(s || '').replace(/[^\d.,]/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
    const n = parseFloat(s);
    return isFinite(n) ? Math.round(n * 100) / 100 : NaN;
  }

  function openEditor(p) {
    editing = p || null;
    $('editTitle').textContent = p ? 'Editar produto' : 'Novo produto';
    $('fName').value = p ? p.name : '';
    $('fPrice').value = p ? Number(p.price).toFixed(2).replace('.', ',') : '';
    $('fCat').value = p ? p.category || '' : '';
    $('fDesc').value = p ? p.description || '' : '';
    $('fFeat').checked = !!(p && p.featured);
    $('fSold').checked = !!(p && p.sold);
    photos = p ? (p.images || []).map(path => ({ path })) : [];
    $('delBtn').hidden = !p;
    renderPhotos();
    show('edit');
    window.scrollTo({ top: 0 });
    if (!p) setTimeout(() => $('fName').focus(), 50);
  }

  function renderPreview() {
    const price = parsePrice($('fPrice').value);
    const ph = photos[0];
    const img = ph ? (ph.isNew ? `<img src="${ph.src}" alt="">` : thumb(ph.path)) : `<div class="placeholder">${ICONS.image}</div>`;
    const sold = $('fSold').checked, feat = $('fFeat').checked;
    $('preview').innerHTML = `<article class="card${sold ? ' sold' : ''}" style="animation:none">
      <div class="card-media">${sold ? '<span class="tag">Vendido</span>' : feat ? '<span class="tag tag-hot">Destaque</span>' : ''}${img}</div>
      <div class="card-body">${$('fCat').value ? `<span class="card-cat">${esc($('fCat').value)}</span>` : ''}
        <h3 class="card-title">${esc($('fName').value || 'Nome do produto')}</h3>
        <span class="card-price">${fmt(isNaN(price) ? 0 : price)}</span></div></article>`;
  }
  ['fName', 'fPrice', 'fCat', 'fFeat', 'fSold'].forEach(id => $(id).addEventListener('input', renderPreview));
  $('fPrice').addEventListener('blur', () => { const n = parsePrice($('fPrice').value); if (!isNaN(n)) $('fPrice').value = n.toFixed(2).replace('.', ','); });

  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  /* Reloads the latest products.json, applies `change`, and commits it with any new images. */
  async function saveProducts(change, message, newFiles, removals) {
    busy = true;
    try {
      const latest = await readJSON('products.json', []);
      const next = change(Array.isArray(latest) ? latest : []);
      const toRemove = await existingPaths(removals);
      await commit(message, [...newFiles, { path: 'products.json', text: JSON.stringify(next, null, 2) + '\n' }], toRemove);
      products = next;
      renderList();
      toast('Publicado! A loja atualiza em cerca de 1 minuto.');
      return true;
    } catch (err) {
      toast(err.status === 401 ? 'Token inválido ou expirado.' : 'Erro ao salvar: ' + err.message, true);
      if (err.status === 401) showLogin();
      return false;
    } finally { busy = false; }
  }

  $('saveBtn').addEventListener('click', async () => {
    if (busy) return;
    const name = $('fName').value.trim();
    const price = parsePrice($('fPrice').value);
    if (!name) { $('fName').focus(); return toast('Informe o nome do produto.', true); }
    if (isNaN(price) || price < 0) { $('fPrice').focus(); return toast('Informe um preço válido.', true); }

    const id = editing ? editing.id : newId();
    const newFiles = [];
    const images = photos.map(ph => {
      if (!ph.isNew) return ph.path;
      const path = `images/${id}/${newId()}.jpg`;
      newFiles.push({ path, base64: ph.base64 });
      return path;
    });
    const removals = editing ? (editing.images || []).filter(p => !images.includes(p)) : [];
    const now = Date.now();
    const product = {
      id, name, price,
      category: $('fCat').value.trim(),
      description: $('fDesc').value.trim(),
      images,
      featured: $('fFeat').checked,
      sold: $('fSold').checked,
      createdAt: editing ? editing.createdAt || now : now,
      updatedAt: now
    };

    const btn = $('saveBtn');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Publicando…';
    const ok = await saveProducts(
      list => list.some(p => p.id === id) ? list.map(p => p.id === id ? product : p) : [product, ...list],
      `${editing ? 'Atualiza' : 'Adiciona'} produto: ${name}`, newFiles, removals);
    btn.disabled = false; btn.textContent = 'Salvar e publicar';
    if (ok) show('products');
  });

  $('delBtn').addEventListener('click', async () => {
    if (busy || !editing) return;
    if (!confirm(`Excluir “${editing.name}”? Essa ação não pode ser desfeita.`)) return;
    const p = editing;
    const btn = $('delBtn');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
    const ok = await saveProducts(list => list.filter(x => x.id !== p.id), `Remove produto: ${p.name}`, [], p.images || []);
    btn.disabled = false; btn.textContent = 'Excluir';
    if (ok) show('products');
  });

  /* ---------- Settings ---------- */
  const S = { sName: 'name', sEyebrow: 'eyebrow', sTitle: 'heroTitle', sSub: 'heroSubtitle', sWhats: 'whatsapp', sEmail: 'email', sInsta: 'instagram' };
  function fillSettings() { Object.entries(S).forEach(([id, k]) => { $(id).value = config[k] || ''; }); }
  $('saveSettings').addEventListener('click', async () => {
    if (busy) return;
    const next = { ...config };
    Object.entries(S).forEach(([id, k]) => { next[k] = $(id).value.trim(); });
    if (!next.name) return toast('Informe o nome da loja.', true);
    const btn = $('saveSettings');
    busy = true; btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Publicando…';
    try {
      await commit('Atualiza configurações da loja', [{ path: 'config.json', text: JSON.stringify(next, null, 2) + '\n' }]);
      config = next;
      $('aStoreName').textContent = config.name;
      toast('Publicado! A loja atualiza em cerca de 1 minuto.');
    } catch (err) {
      toast('Erro ao salvar: ' + err.message, true);
    } finally { busy = false; btn.disabled = false; btn.textContent = 'Salvar e publicar'; }
  });

  /* ---------- Navigation ---------- */
  function show(view) {
    $('listView').hidden = view !== 'products';
    $('editView').hidden = view !== 'edit';
    $('settingsView').hidden = view !== 'settings';
    document.querySelectorAll('[data-tab]').forEach(b =>
      b.setAttribute('aria-selected', String(b.dataset.tab === (view === 'edit' ? 'products' : view))));
  }
  document.querySelector('.tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-tab]');
    if (b) show(b.dataset.tab);
  });
  $('newBtn').addEventListener('click', () => openEditor(null));
  $('backBtn').addEventListener('click', () => show('products'));

  if (auth && auth.token) boot(); else showLogin();
})();
