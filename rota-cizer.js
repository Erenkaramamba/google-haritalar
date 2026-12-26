/*
 * Rota Çizer: Google Haritalar üzerinde elle rota çizip mesafe ve süre ölçer.
 * Kullanım: google.com/maps açıkken F12 > Console'a tamamını yapıştır, Enter'a bas.
 */
(() => {
  'use strict';

  // Tekrar yapıştırılırsa eskisini kapat
  window.__rotaCizer?.kapat();

  const HIZ_KAYDI = 'rotaCizerHiz';
  const MODLAR = [['Yürüyüş', 5], ['Koşu', 9], ['Bisiklet', 16]];
  const BIRLESTIRME_PX = 30; // yeni çizgi son noktaya bu kadar yakın başlarsa birleşir
  const TITREME_PX = 2;      // el titremesini temizleme toleransı
  const DUNYA_YARICAPI = 6371008.8;

  // ---------- Harita görünümü (adres çubuğundan okunur) ----------

  const dunyaBoyu = (zoom) => 256 * 2 ** zoom;

  function gorunumOku() {
    const m = location.href.match(/@(-?[\d.]+),(-?[\d.]+),([\d.]+)([zma])([^/?]*)/);
    if (!m) return null;
    const lat = +m[1], lng = +m[2], deger = +m[3];
    // Eğik ya da döndürülmüş 3B görünüm ve Street View düz harita değildir
    if (m[4] === 'a' || /[\d.]+[yht]/.test(m[5])) return null;
    let zoom = deger;
    if (m[4] === 'm') {
      // Uydu görünümünde değer, ekran yüksekliğinin metre karşılığıdır
      const metrePx = deger / innerHeight;
      zoom = Math.log2(2 * Math.PI * 6378137 * Math.cos(lat * Math.PI / 180) / (256 * metrePx));
    }
    return { lat, lng, zoom };
  }

  function dunyaya([lat, lng], zoom) {
    const s = Math.sin(lat * Math.PI / 180);
    return [
      (lng / 360 + 0.5) * dunyaBoyu(zoom),
      (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * dunyaBoyu(zoom),
    ];
  }

  function ekrana(nokta, g) {
    const [x, y] = dunyaya(nokta, g.zoom);
    const [mx, my] = dunyaya([g.lat, g.lng], g.zoom);
    return [x - mx + innerWidth / 2, y - my + innerHeight / 2];
  }

  function konuma([x, y], g) {
    const [mx, my] = dunyaya([g.lat, g.lng], g.zoom);
    const b = dunyaBoyu(g.zoom);
    const wx = (x - innerWidth / 2 + mx) / b;
    const wy = (y - innerHeight / 2 + my) / b;
    return [
      Math.atan(Math.sinh(Math.PI * (1 - 2 * wy))) * 180 / Math.PI,
      (wx - 0.5) * 360,
    ];
  }

  // ---------- Hesap ----------

  function metre([lat1, lng1], [lat2, lng2]) {
    const r = Math.PI / 180;
    const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
      Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lng2 - lng1) * r / 2) ** 2;
    return 2 * DUNYA_YARICAPI * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  // Douglas-Peucker: titremeyi atar, dönüşleri korur
  function sadelestir(p, tol) {
    if (p.length < 3) return p.slice();
    const kalsin = new Set([0, p.length - 1]);
    const yigin = [[0, p.length - 1]];
    while (yigin.length) {
      const [a, b] = yigin.pop();
      const dx = p[b][0] - p[a][0], dy = p[b][1] - p[a][1];
      const boy2 = dx * dx + dy * dy;
      let enUzak = 0, sira = -1;
      for (let i = a + 1; i < b; i++) {
        const t = boy2 ? Math.max(0, Math.min(1,
          ((p[i][0] - p[a][0]) * dx + (p[i][1] - p[a][1]) * dy) / boy2)) : 0;
        const d = Math.hypot(p[i][0] - p[a][0] - t * dx, p[i][1] - p[a][1] - t * dy);
        if (d > enUzak) { enUzak = d; sira = i; }
      }
      if (enUzak > tol) {
        kalsin.add(sira);
        yigin.push([a, sira], [sira, b]);
      }
    }
    return p.filter((_, i) => kalsin.has(i));
  }

  function toplamMetre(liste) {
    let toplam = 0, son = null;
    for (const c of liste) {
      c.noktalar.forEach((n, i) => {
        if (son && (i > 0 || c.bagli)) toplam += metre(son, n);
        son = n;
      });
    }
    return toplam;
  }

  function sureYaz(saat) {
    const sn = Math.round(saat * 3600);
    if (sn < 60) return `${sn} sn`;
    const dk = Math.round(sn / 60);
    return dk < 60 ? `${dk} dk` : `${Math.floor(dk / 60)} sa ${dk % 60} dk`;
  }

  const sayi = (n, hane) => n.toLocaleString('tr-TR',
    { minimumFractionDigits: hane, maximumFractionDigits: hane });

  // ---------- Durum ----------

  const cizgiler = [];   // { noktalar: [[lat, lng]], bagli: bool }
  let taslak = null;     // çizilmekte olan çizgi: { px, bagli, g }
  let cizimAcik = true;
  let bosluk = false;    // Boşluk basılıyken harita kaydırılır
  let hiz = MODLAR[0][1];
  try { hiz = +localStorage.getItem(HIZ_KAYDI) || hiz; } catch { /* kayıt kapalı */ }

  // ---------- Arayüz (Trusted Types yüzünden innerHTML kullanılmaz) ----------

  const el = (etiket, ozellik = {}, ...cocuk) => {
    const e = Object.assign(document.createElement(etiket), ozellik);
    e.append(...cocuk);
    return e;
  };

  const kok = el('div', { id: 'rota-cizer' });
  const golge = kok.attachShadow({ mode: 'open' });
  const stil = el('style');
  stil.textContent = `
    canvas { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 2147483000;
      touch-action: none; transition: opacity .12s; }
    .panel { position: fixed; top: 84px; right: 16px; width: 232px; z-index: 2147483001;
      box-sizing: border-box; padding: 12px 14px 14px; border-radius: 12px; background: #fff; color: #202124;
      box-shadow: 0 2px 10px rgba(0,0,0,.3); font: 13px/1.4 Roboto, Arial, sans-serif; user-select: none; }
    .ust { display: flex; justify-content: space-between; align-items: center; cursor: move;
      font-weight: 600; touch-action: none; }
    .km { font-size: 32px; font-weight: 700; line-height: 1.2; margin-top: 6px; }
    .sure { font-size: 17px; color: #0b57d0; font-weight: 600; }
    .sira { display: flex; gap: 6px; margin-top: 10px; }
    button { flex: 1; padding: 7px 4px; border: 1px solid #c4c7c5; border-radius: 8px; background: #fff;
      color: #202124; font: inherit; cursor: pointer; }
    button:hover { background: #f1f3f4; }
    button:focus-visible, input:focus-visible { outline: 2px solid #0b57d0; outline-offset: 1px; }
    button.secili { background: #0b57d0; border-color: #0b57d0; color: #fff; }
    button.x { flex: none; border: 0; padding: 2px 8px; font-size: 16px; }
    label { display: flex; align-items: center; gap: 6px; margin-top: 10px; }
    input { width: 58px; padding: 4px 6px; border: 1px solid #c4c7c5; border-radius: 6px; font: inherit;
      background: #fff; color: #202124; }
    .not { margin-top: 10px; font-size: 12px; color: #5f6368; }
    .not.uyari { color: #b3261e; font-weight: 600; }
  `;

  const tuval = el('canvas');
  const ctx = tuval.getContext('2d');
  const kmYazi = el('div', { className: 'km' });
  const sureYazi = el('div', { className: 'sure' });
  const notYazi = el('div', { className: 'not' });
  const kapatDugme = el('button', { className: 'x', textContent: '×', title: 'Kapat', onclick: () => kapat() });
  kapatDugme.setAttribute('aria-label', 'Kapat');
  const ust = el('div', { className: 'ust' }, el('span', { textContent: 'Rota Çizer' }), kapatDugme);
  const cizDugme = el('button', { textContent: 'Çiz', onclick: () => modSec(true) });
  const gezDugme = el('button', { textContent: 'Haritayı kaydır', onclick: () => modSec(false) });
  const hizGiris = el('input', { type: 'number', min: '0.5', max: '60', step: '0.5', value: hiz });
  hizGiris.oninput = () => { if (+hizGiris.value > 0) hizSec(+hizGiris.value); };
  const modDugmeler = MODLAR.map(([ad, kmh]) => el('button', {
    textContent: ad,
    onclick: () => { hizGiris.value = kmh; hizSec(kmh); },
  }));
  const panel = el('div', { className: 'panel' },
    ust, kmYazi, sureYazi,
    el('div', { className: 'sira' }, cizDugme, gezDugme),
    el('div', { className: 'sira' }, ...modDugmeler),
    el('label', {}, 'Hız', hizGiris, 'km/sa'),
    el('div', { className: 'sira' },
      el('button', { textContent: 'Geri al', onclick: () => geriAl() }),
      el('button', { textContent: 'Temizle', onclick: () => { cizgiler.length = 0; yenile(); } })),
    notYazi);
  golge.append(stil, tuval, panel);
  document.body.append(kok);

  // ---------- Çizim ----------

  function yenile() {
    const g = gorunumOku();
    const oran = devicePixelRatio || 1;
    const en = Math.round(innerWidth * oran), boy = Math.round(innerHeight * oran);
    if (tuval.width !== en || tuval.height !== boy) { tuval.width = en; tuval.height = boy; }
    ctx.setTransform(oran, 0, 0, oran, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);

    const hepsi = taslak ? [...cizgiler, taslakCizgi()] : cizgiler;
    if (g && hepsi.length) {
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const c of hepsi) {
        c.noktalar.forEach((n, i) => {
          const [x, y] = ekrana(n, g);
          if (i === 0 && !c.bagli) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
      }
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 8; ctx.stroke();
      ctx.strokeStyle = '#e8341c'; ctx.lineWidth = 4.5; ctx.stroke();
      const uc = (n, renk) => {
        const [x, y] = ekrana(n, g);
        ctx.beginPath(); ctx.arc(x, y, 6.5, 0, 2 * Math.PI);
        ctx.fillStyle = renk; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
      };
      uc(hepsi.at(-1).noktalar.at(-1), '#e8341c');
      uc(hepsi[0].noktalar[0], '#188038');
    }

    const m = toplamMetre(hepsi);
    kmYazi.textContent = m < 1000 ? `${Math.round(m)} m` : `${sayi(m / 1000, 2)} km`;
    sureYazi.textContent = `Ortalama ${sureYaz(m / 1000 / hiz)}`;

    const ciziyor = cizimAcik && !bosluk;
    tuval.style.pointerEvents = ciziyor && g ? 'auto' : 'none';
    tuval.style.cursor = 'crosshair';
    cizDugme.classList.toggle('secili', cizimAcik);
    gezDugme.classList.toggle('secili', !cizimAcik);
    modDugmeler.forEach((d, i) => d.classList.toggle('secili', MODLAR[i][1] === hiz));
    notYazi.classList.toggle('uyari', !g);
    notYazi.textContent = !g
      ? 'Bu görünümde çizilmiyor. 3B ya da Street View açıksa kapat, 2B haritaya dön.'
      : cizimAcik
        ? 'Basılı tutup çiz ya da tek tek tıkla. Tekerlek yakınlaştırır, Boşluk basılıyken harita kayar.'
        : 'Haritayı kaydır, sonra Çiz ile devam et.';
  }

  function taslakCizgi() {
    return {
      bagli: taslak.bagli,
      noktalar: sadelestir(taslak.px, TITREME_PX).map((p) => konuma(p, taslak.g)),
    };
  }

  function modSec(acik) { cizimAcik = acik; yenile(); }
  function hizSec(v) {
    hiz = v;
    try { localStorage.setItem(HIZ_KAYDI, v); } catch { /* kayıt kapalı */ }
    yenile();
  }
  function geriAl() { if (taslak) taslak = null; else cizgiler.pop(); yenile(); }

  // ---------- Harita hareketi: adres çubuğu gecikmeli güncellenir ----------

  let sonAdres = location.href;
  let sonHareket = 0;       // haritaya son dokunma ya da adres değişimi
  let hareketli = false;    // true iken konum güvenilmez, çizim beklenir
  let basili = false;

  function hareketBasladi() {
    hareketli = true;
    sonHareket = performance.now();
    tuval.style.opacity = '0';
  }

  const sayac = setInterval(() => {
    const simdi = performance.now();
    if (location.href !== sonAdres) {
      sonAdres = location.href;
      if (!taslak) hareketli = true;
      sonHareket = simdi;
      yenile();
    }
    if (hareketli && !basili && simdi - sonHareket > 700) {
      hareketli = false;
      tuval.style.opacity = '1';
      yenile();
    }
  }, 100);

  // ---------- Olaylar ----------

  const birak = new AbortController();
  const dinle = (hedef, ad, fn, ek = {}) =>
    hedef.addEventListener(ad, fn, { signal: birak.signal, ...ek });

  dinle(tuval, 'pointerdown', (e) => {
    if (e.button !== 0 || taslak || hareketli) return;
    const g = gorunumOku();
    if (!g) return;
    e.preventDefault();
    tuval.setPointerCapture(e.pointerId);
    const p = [e.clientX, e.clientY];
    const son = cizgiler.at(-1)?.noktalar.at(-1);
    const s = son && ekrana(son, g);
    taslak = {
      g, px: [p], id: e.pointerId,
      bagli: !!s && Math.hypot(s[0] - p[0], s[1] - p[1]) <= BIRLESTIRME_PX,
    };
    yenile();
  });

  dinle(tuval, 'pointermove', (e) => {
    if (!taslak || e.pointerId !== taslak.id) return;
    const olaylar = e.getCoalescedEvents?.() ?? [];
    for (const o of olaylar.length ? olaylar : [e]) {
      const [x, y] = taslak.px.at(-1);
      if (Math.hypot(o.clientX - x, o.clientY - y) >= 2) taslak.px.push([o.clientX, o.clientY]);
    }
    yenile();
  });

  const bitir = (e) => {
    if (!taslak || e.pointerId !== taslak.id) return;
    // Sürüklemeden tıklama: son noktadan buraya düz çizgi
    if (taslak.px.length === 1 && cizgiler.length) taslak.bagli = true;
    cizgiler.push(taslakCizgi());
    taslak = null;
    yenile();
  };
  dinle(tuval, 'pointerup', bitir);
  dinle(tuval, 'pointercancel', bitir);

  // Tekerlek: tuvali kısa süre geçirgen yap, sonraki tekerlek olayları haritaya düşsün
  let tekerSayac;
  dinle(tuval, 'wheel', (e) => {
    e.preventDefault();
    if (taslak) return;
    hareketBasladi();
    tuval.style.pointerEvents = 'none';
    // İlk adım boşa gitmesin diye haritaya da ilet
    document.elementFromPoint(e.clientX, e.clientY)?.dispatchEvent(new WheelEvent('wheel', e));
    clearTimeout(tekerSayac);
    tekerSayac = setTimeout(yenile, 500);
  }, { passive: false });

  const panelde = (e) => e.composedPath().includes(panel);
  dinle(window, 'wheel', (e) => {
    if (e.composedPath().includes(kok) || taslak) return;
    hareketBasladi();
  }, { capture: true, passive: true });
  dinle(window, 'pointerdown', (e) => {
    if (e.composedPath().includes(kok)) return;
    basili = true;
    hareketBasladi();
  }, { capture: true });
  for (const ad of ['pointerup', 'pointercancel']) {
    dinle(window, ad, () => {
      if (basili) { basili = false; sonHareket = performance.now(); }
    }, { capture: true });
  }

  const yaziyor = (e) => {
    const h = e.composedPath()[0];
    return h?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(h?.tagName);
  };
  dinle(window, 'keydown', (e) => {
    if (yaziyor(e)) return;
    if (e.code === 'Space' && cizimAcik && !panelde(e)) {
      e.preventDefault(); e.stopPropagation();
      if (!bosluk && !taslak) { bosluk = true; yenile(); }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault(); e.stopPropagation();
      geriAl();
    }
  }, { capture: true });
  const boslukBirak = () => { if (bosluk) { bosluk = false; yenile(); } };
  dinle(window, 'keyup', (e) => { if (e.code === 'Space') boslukBirak(); }, { capture: true });
  dinle(window, 'blur', () => { basili = false; boslukBirak(); });
  dinle(window, 'resize', () => { hareketBasladi(); yenile(); });

  // Paneldeki tuş ve tıklamalar haritanın kısayollarını tetiklemesin
  for (const ad of ['keydown', 'keyup', 'keypress', 'pointerdown', 'mousedown', 'click', 'dblclick', 'wheel']) {
    dinle(kok, ad, (e) => e.stopPropagation());
  }

  // Paneli başlığından taşı
  let tasima = null;
  dinle(ust, 'pointerdown', (e) => {
    if (e.target === kapatDugme) return;
    const r = panel.getBoundingClientRect();
    tasima = [e.clientX - r.left, e.clientY - r.top];
    ust.setPointerCapture(e.pointerId);
  });
  dinle(ust, 'pointermove', (e) => {
    if (!tasima) return;
    const sinir = (v, enCok) => Math.max(0, Math.min(v, Math.max(0, enCok)));
    panel.style.left = `${sinir(e.clientX - tasima[0], innerWidth - panel.offsetWidth)}px`;
    panel.style.top = `${sinir(e.clientY - tasima[1], innerHeight - panel.offsetHeight)}px`;
    panel.style.right = 'auto';
  });
  for (const ad of ['pointerup', 'pointercancel']) dinle(ust, ad, () => { tasima = null; });

  function kapat() {
    birak.abort();
    clearInterval(sayac);
    clearTimeout(tekerSayac);
    kok.remove();
    delete window.__rotaCizer;
  }

  window.__rotaCizer = { kapat };
  yenile();
  return 'Rota Çizer hazır, haritada çizmeye başla';
})();
