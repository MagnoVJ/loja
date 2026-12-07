/* Visitor analytics on Firebase Realtime Database (free tier).
   Active only when config.json has "firebaseUrl".
   Data written (no IPs, no personal data):
     presence/{id}            one entry per open tab, removed on disconnect
     stats/{YYYY-MM-DD}       { views, visitors } counters per day
     products/{productId}     product page view counters
     visits/{pushId}          { t, page, ref, device, isNew } access log */
(function () {
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
  let dbPromise = null;

  function load(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Não foi possível carregar o Firebase.'));
      document.head.appendChild(s);
    });
  }

  function cleanUrl(url) { return String(url || '').trim().replace(/\/+$/, ''); }

  function connect(cfg) {
    const url = cleanUrl(cfg && cfg.firebaseUrl);
    if (!url) return null;
    if (!dbPromise) {
      dbPromise = load(SDK + 'firebase-app-compat.js')
        .then(() => load(SDK + 'firebase-database-compat.js'))
        .then(() => window.firebase.initializeApp({ databaseURL: url }).database());
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  function dayKey(d) {
    d = d || new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function device() {
    const ua = navigator.userAgent;
    if (/iPad|Tablet/i.test(ua)) return 'Tablet';
    if (/Mobi|Android|iPhone/i.test(ua)) return 'Celular';
    return 'Computador';
  }

  function referrer() {
    try {
      if (!document.referrer) return '';
      const host = new URL(document.referrer).hostname;
      return host === location.hostname ? '' : host.slice(0, 100);
    } catch (e) { return ''; }
  }

  /* Storefront: count the visit and stay in the "online now" list. */
  async function track(cfg) {
    const p = connect(cfg);
    if (!p) return;
    try {
      const db = await p;
      const SV = window.firebase.database.ServerValue;

      const me = db.ref('presence').push();
      db.ref('.info/connected').on('value', snap => {
        if (snap.val() !== true) return;
        me.onDisconnect().remove().then(() => me.set({ t: SV.TIMESTAMP }));
      });

      const day = dayKey();
      const isNew = Shop.store('visitDay') !== day;
      const upd = { [`stats/${day}/views`]: SV.increment(1) };
      if (isNew) upd[`stats/${day}/visitors`] = SV.increment(1);
      await db.ref().update(upd);
      if (isNew) Shop.store('visitDay', day);

      await db.ref('visits').push({
        t: SV.TIMESTAMP,
        page: location.hash.startsWith('#p=') ? 'produto' : 'vitrine',
        ref: referrer(),
        device: device(),
        isNew
      });
    } catch (e) { console.warn('Analytics:', e.message); }
  }

  /* Storefront: a product was opened. */
  async function productView(cfg, id) {
    const p = connect(cfg);
    if (!p || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) return;
    try {
      const db = await p;
      await db.ref('products/' + id).set(window.firebase.database.ServerValue.increment(1));
    } catch (e) { console.warn('Analytics:', e.message); }
  }

  window.Shop = window.Shop || {};
  window.Shop.analytics = { connect, track, productView, dayKey, cleanUrl };
})();
