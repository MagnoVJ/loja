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
      if (r.status === 403 && /personal access token|not accessible/i.test(msg))
        msg = 'o token não tem permissão de escrita. No GitHub, edite o token e coloque Contents como "Read and write" para o repositório da loja.';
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
      if (T.started) renderTop();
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

  /* ---------- Acessos (analytics) ---------- */
  const A = window.Shop.analytics;
  const RULES = {
    rules: {
      presence: {
        '.read': true,
        $id: {
          '.write': true,
          '.validate': "newData.hasChildren(['t'])",
          t: { '.validate': 'newData.val() == now' },
          $other: { '.validate': false }
        }
      },
      stats: {
        '.read': true,
        $day: {
          '.validate': '$day.matches(/^20[0-9][0-9]-[01][0-9]-[0-3][0-9]$/)',
          views: { '.write': true, '.validate': 'newData.isNumber() && ((!data.exists() && newData.val() == 1) || (data.exists() && newData.val() == data.val() + 1))' },
          visitors: { '.write': true, '.validate': 'newData.isNumber() && ((!data.exists() && newData.val() == 1) || (data.exists() && newData.val() == data.val() + 1))' },
          $other: { '.validate': false }
        }
      },
      products: {
        '.read': true,
        $pid: { '.write': true, '.validate': '$pid.length <= 40 && newData.isNumber() && ((!data.exists() && newData.val() == 1) || (data.exists() && newData.val() == data.val() + 1))' }
      },
      visits: {
        '.read': true,
        $id: {
          '.write': '!data.exists()',
          '.validate': "newData.hasChildren(['t', 'page', 'device'])",
          t: { '.validate': 'newData.val() == now' },
          page: { '.validate': 'newData.isString() && newData.val().length <= 20' },
          ref: { '.validate': 'newData.isString() && newData.val().length <= 100' },
          device: { '.validate': 'newData.isString() && newData.val().length <= 20' },
          isNew: { '.validate': 'newData.isBoolean()' },
          $other: { '.validate': false }
        }
      }
    }
  };
  $('rulesText').textContent = JSON.stringify(RULES, null, 2);
  $('copyRules').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(RULES, null, 2)); toast('Regras copiadas.'); }
    catch (e) { toast('Selecione o texto e copie manualmente.', true); }
  });

  const T = { started: false, days: 30, stats: {}, presence: 0, visits: [], top: {} };
  const num = new Intl.NumberFormat('pt-BR');
  const dayFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short' });
  const longDay = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
  const timeFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  function daysBack(n) {
    const out = [];
    const d = new Date(); d.setHours(12, 0, 0, 0);
    for (let i = n - 1; i >= 0; i--) { const x = new Date(d); x.setDate(d.getDate() - i); out.push(x); }
    return out;
  }

  function ago(t) {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'agora';
    if (s < 3600) return `há ${Math.floor(s / 60)} min`;
    if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
    return timeFmt.format(new Date(t));
  }

  function openTraffic() {
    const url = A.cleanUrl(config.firebaseUrl);
    $('trafficSetup').hidden = !!url;
    $('trafficData').hidden = !url;
    $('fbUrl2').value = url;
    if (url && !T.started) startTraffic();
  }

  async function startTraffic() {
    T.started = true;
    let db;
    try { db = await A.connect(config); }
    catch (e) { T.started = false; return toast(e.message, true); }
    const fail = e => {
      $('liveBadge').hidden = true;
      toast(/permission/i.test(e.message) ? 'O banco recusou a leitura. Confira se as regras foram publicadas.' : 'Erro nas estatísticas: ' + e.message, true);
    };
    db.ref('.info/connected').on('value', s => { $('liveBadge').hidden = s.val() !== true; });
    db.ref('presence').on('value', snap => {
      const cutoff = Date.now() - 12 * 3600e3;   // ignore ghost sessions
      let n = 0;
      snap.forEach(c => { if ((c.val() || {}).t > cutoff) n++; });
      $('tNow').textContent = num.format(n);
    }, fail);
    const from = A.dayKey(daysBack(90)[0]);
    db.ref('stats').orderByKey().startAt(from).on('value', snap => { T.stats = snap.val() || {}; renderStats(); }, fail);
    db.ref('visits').limitToLast(50).on('value', snap => {
      const list = [];
      snap.forEach(c => { list.push(c.val()); });
      T.visits = list.reverse();
      renderVisits();
    }, fail);
    db.ref('products').on('value', snap => { T.top = snap.val() || {}; renderTop(); }, fail);
    setInterval(renderVisits, 60e3);   // refresh "há X min"
  }

  function renderStats() {
    const today = T.stats[A.dayKey()] || {};
    $('tToday').textContent = num.format(today.views || 0);
    $('tTodayU').textContent = num.format(today.visitors || 0);
    const days = daysBack(T.days).map(d => ({ d, ...(T.stats[A.dayKey(d)] || {}) }));
    const total = days.reduce((s, x) => s + (x.views || 0), 0);
    $('tRangeLabel').textContent = `Visitas em ${T.days} dias`;
    $('tRange').textContent = num.format(total);
    renderChart(days, total);
  }

  function niceMax(v) {
    if (v <= 4) return 4;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const m = [1, 2, 2.5, 5, 10].find(k => k * p >= v);
    return m * p;
  }

  function renderChart(days, total) {
    const el = $('tChart');
    if (!total) {
      el.innerHTML = '<div class="chart-empty">Ainda não há visitas neste período.</div>';
      return;
    }
    const max = niceMax(Math.max(...days.map(x => x.views || 0)));
    const ticks = [max, max * 3 / 4, max / 2, max / 4, 0].map(v => Number.isInteger(v) ? num.format(v) : '');
    const mid = days[Math.floor(days.length / 2)].d;
    el.innerHTML = `
      <div class="chart-y">${ticks.map(t => `<span>${t}</span>`).join('')}</div>
      <div class="chart-plot" id="tPlot">
        <div class="chart-grid"><i></i><i></i><i></i><i></i><i></i></div>
        ${days.map((x, i) => {
          const v = x.views || 0;
          return `<button type="button" class="chart-col${v ? '' : ' zero'}" data-i="${i}" aria-label="${esc(longDay.format(x.d))}: ${v} visitas, ${x.visitors || 0} visitantes"><b style="height:${(v / max) * 100}%"></b></button>`;
        }).join('')}
      </div>
      <div class="chart-x"><span>${dayFmt.format(days[0].d)}</span><span>${dayFmt.format(mid)}</span><span>Hoje</span></div>`;
    const plot = $('tPlot');
    const tip = document.createElement('div');
    tip.className = 'chart-tip'; tip.hidden = true;
    el.appendChild(tip);
    const showTip = col => {
      const x = days[+col.dataset.i];
      tip.innerHTML = `<b>${esc(longDay.format(x.d))}</b>${num.format(x.views || 0)} visitas · ${num.format(x.visitors || 0)} visitantes`;
      const r = col.getBoundingClientRect(), base = el.getBoundingClientRect();
      const bar = col.querySelector('b').getBoundingClientRect();
      const left = Math.min(Math.max(r.left + r.width / 2 - base.left, 90), base.width - 90);
      tip.style.left = left + 'px';
      tip.style.top = (Math.min(bar.top, r.bottom - 2) - base.top) + 'px';
      tip.hidden = false;
    };
    plot.addEventListener('pointerover', e => { const c = e.target.closest('.chart-col'); if (c) showTip(c); });
    plot.addEventListener('focusin', e => { const c = e.target.closest('.chart-col'); if (c) showTip(c); });
    plot.addEventListener('pointerleave', () => { tip.hidden = true; });
    plot.addEventListener('focusout', () => { tip.hidden = true; });
  }

  function renderVisits() {
    if (!T.started) return;
    $('tVisits').innerHTML = T.visits.length ? T.visits.map(v => `
      <tr>
        <td>${esc(ago(v.t))}<small>${esc(timeFmt.format(new Date(v.t)))}</small></td>
        <td>${v.page === 'produto' ? 'Link de produto' : 'Vitrine'}${v.isNew ? '<span class="new-tag">novo</span>' : ''}</td>
        <td>${esc(v.ref || 'Direto')}</td>
        <td>${esc(v.device || '')}</td>
      </tr>`).join('') : '<tr><td colspan="4" class="mini-empty">Nenhum acesso registrado ainda.</td></tr>';
  }

  function renderTop() {
    const rows = Object.entries(T.top).sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!rows.length) { $('tTop').innerHTML = '<p class="mini-empty">Nenhum produto foi aberto ainda.</p>'; return; }
    const max = rows[0][1];
    $('tTop').innerHTML = rows.map(([id, n], i) => {
      const p = products.find(x => x.id === id);
      const img = p && p.images && p.images[0] ? thumb(p.images[0]) : `<div class="ph"></div>`;
      return `<div class="top-row"><span class="rank">${i + 1}</span>${img}
        <div style="min-width:0"><div class="name">${esc(p ? p.name : 'Produto removido')}</div><div class="bar"><i style="width:${(n / max) * 100}%"></i></div></div>
        <strong>${num.format(n)}</strong></div>`;
    }).join('');
  }

  $('tDays').addEventListener('click', e => {
    const b = e.target.closest('[data-days]');
    if (!b) return;
    T.days = +b.dataset.days;
    $('tDays').querySelectorAll('button').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    renderStats();
  });

  async function saveFirebaseUrl(raw, btn) {
    if (busy) return;
    const url = A.cleanUrl(raw);
    if (!url && btn.id === 'fbSave') return toast('Cole o endereço do banco antes de salvar.', true);
    if (url && !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(firebaseio\.com|firebasedatabase\.app)$/i.test(url))
      return toast('Endereço inválido. Ele termina em firebaseio.com ou firebasedatabase.app.', true);
    const label = btn.textContent;
    busy = true; btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Salvando…';
    try {
      const latest = await readJSON('config.json', {});
      const next = { ...latest, firebaseUrl: url };
      await commit(url ? 'Ativa estatísticas de acesso' : 'Desativa estatísticas de acesso', [{ path: 'config.json', text: JSON.stringify(next, null, 2) + '\n' }]);
      const changed = A.cleanUrl(config.firebaseUrl) !== url;
      config = { ...config, firebaseUrl: url };
      toast(url ? 'Ativado! A loja começa a contar visitas em cerca de 1 minuto.' : 'Estatísticas desativadas.');
      if (changed && T.started) { location.reload(); return; }
      openTraffic();
    } catch (err) {
      toast('Erro ao salvar: ' + err.message, true);
    } finally { busy = false; btn.disabled = false; btn.textContent = label; }
  }
  $('fbSave').addEventListener('click', e => saveFirebaseUrl($('fbUrl').value, e.currentTarget));
  $('fbSave2').addEventListener('click', e => saveFirebaseUrl($('fbUrl2').value, e.currentTarget));

  /* ---------- Navigation ---------- */
  function show(view) {
    $('listView').hidden = view !== 'products';
    $('editView').hidden = view !== 'edit';
    $('settingsView').hidden = view !== 'settings';
    $('trafficView').hidden = view !== 'traffic';
    if (view === 'traffic') openTraffic();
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
