/* =============================================================================
   onnexa-app.js — conecta la maqueta aprobada (index.html) con la tienda real.
   Usa lo que la maqueta ya expone (deals, state, renderDeals, go, toast…) y
   reemplaza solo: la lista de ofertas, abrir una oferta, "nueva oferta" y Publish.
   ========================================================================== */
(function () {
  'use strict';
  var API = '2025-01';
  // dentro del admin: Direct API access de App Bridge; en local: proxy del dev-server
  ONB.gql = function (query, variables) {
    var url = window.shopify ? 'shopify:admin/api/' + API + '/graphql.json' : '/__gql';
    var pide = fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: query, variables: variables }) })
      .then(function (r) { if (!r.ok) throw new Error('Shopify respondió ' + r.status); return r.json(); });
    // sin límite, una petición colgada dejaba "Cargando pedidos…" para siempre
    var espera = new Promise(function (_, no) { setTimeout(function () { no(new Error('la tienda no respondió en 30 s')); }, 30000); });
    return Promise.race([pide, espera]);
  };
  // error que se queda en pantalla (el toast se borraba y quedaban los datos de ejemplo)
  ONB.fallo = function (donde, msg) {
    var nota = document.getElementById('mockNote');
    if (nota) nota.innerHTML = '⚠️ <div><b>No pude leer ' + donde + ' de la tienda:</b> ' + String(msg).replace(/</g, '&lt;') + '. Cierra y vuelve a abrir la app; si sigue, manda captura de este aviso.</div>';
  };

  var actual = null;                                  // producto abierto en el editor
  var plantilla = JSON.parse(JSON.stringify(state));  // estado de la maqueta = plantilla para ofertas nuevas
  // sin los regalos de ejemplo de la maqueta (guías y camión de PLEENA): una oferta guardada sin regalos los heredaba
  // y al publicarla metía productos de Pleena en Vive Wivi. Los regalos se eligen de la tienda con "Cambiar producto".
  plantilla.gifts.items = []; plantilla.on.gifts = false;
  Object.keys(state).forEach(function (k) { delete state[k]; }); Object.assign(state, JSON.parse(JSON.stringify(plantilla)));
  var fecha = function (iso) { return new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }); };
  var corto = function (t) { return t.length > 32 ? t.slice(0, 31) + '…' : t; };

  function cargarOfertas() {
    return ONB.listDeals().then(function (lista) {
      deals.length = 0;
      lista.forEach(function (x) {
        var c = x.config, bars = c.bars || [];
        deals.push({
          name: c.name || x.product.title, prod: corto(x.product.title), created: fecha(x.product.metafield.updatedAt),
          status: x.product.status === 'ACTIVE' ? 'active' : 'inactive',
          // métricas reales: Fase 3 (pedidos marcados con _pb_bar)
          visitors: null, cr: 0, rpv: 0, aov: 0, added: 0, total: 0, atcRate: 0, cost: 0, share: bars.map(function () { return 0; }),
          prices: bars.map(function (b) { return b.price; }),
          _product: x.product, _config: c, _stats: (function () { try { return JSON.parse(x.product.stats.value); } catch (e) { return null; } })(),
          _ab: (function () { try { return JSON.parse(x.product.ab.value) || []; } catch (e) { return []; } })()
        });
      });
      if (pedidos.length && typeof metricasOfertas === 'function') metricasOfertas(); // tras Publicar no quedan en "—"
      renderDeals(); if (typeof renderKpis === 'function') renderKpis();
    }).catch(function (e) { ONB.fallo('las ofertas', e.message); });
  }

  var distintos = function (product) { var ps = product.variants.nodes.map(function (v) { return Number(v.price); }); return ps.some(function (x) { return x !== ps[0]; }); };
  var abModo = null, abAbriendo = false; // { d, t, baseA } mientras el editor edita la variante B de una prueba (t = null: prueba nueva)
  function abrir(product, cfg) {
    if (!abAbriendo) { abModo = null; if (typeof pintarBarraAB === 'function') pintarBarraAB(); }
    actual = product;
    var v1 = product.variants.nodes[0];
    UNIT_PRICE = Number(v1.price); UNIT_COMPARE = Number(v1.compareAtPrice || v1.price);
    // el producto de ESTA oferta en todo el panel (la maqueta traía el Reedle Shot fijo)
    var img = product.featuredMedia && product.featuredMedia.preview && product.featuredMedia.preview.image ? product.featuredMedia.preview.image.url : '';
    window.__prodTitulo = product.title; window.__prodImg = img;
    // sus variantes (modelos) para verlas en el editor; la vista previa vuelve al país principal
    window.__variantes = product.variants.nodes.map(function (v) { return { titulo: v.title, precio: Number(v.price), img: v.image ? v.image.url : '' }; });
    window.__tasa = 1; window.__monedaPrev = null;
    // Edit image: las fotos del producto; Variants: el nombre de su opción ("Cantidad de piezas")
    window.__fotos = (product.media ? product.media.nodes : []).map(function (m) { return m.preview && m.preview.image && m.preview.image.url; }).filter(Boolean);
    window.__opcion = product.options && product.options[0] && product.options[0].name !== 'Title' ? product.options[0].name : '';
    window.__thumb = (cfg && cfg.thumb) || img;
    var pp = document.getElementById('prevPais'); if (pp) pp.selectedIndex = 0;
    var po = document.querySelector('#prevProd option'); if (po) po.textContent = product.title;
    var si = document.getElementById('storeImg'); if (si) { si.src = img; si.style.display = img ? '' : 'none'; }
    var stt = document.getElementById('storeTitle'); if (stt) stt.textContent = product.title;
    var nuevo = JSON.parse(JSON.stringify(plantilla));
    Object.keys(state).forEach(function (k) { delete state[k]; });
    Object.assign(state, nuevo);
    state.mixLabel = '';
    if (cfg && cfg.bars) ONB.applyConfig(state, cfg, product);
    else {
      // oferta nueva: nada del Reedle Shot de la maqueta (fotos, precios ni regalos de Pleena, que en otras tiendas no existen)
      state.name = 'Oferta · ' + product.title.slice(0, 40);
      state.bars.forEach(function (b, i) {
        b.img = img; b.title = 'Compra ' + b.qty; b.label = '';
        b.value = Math.round(UNIT_PRICE * b.qty * [1, .9, .85][Math.min(i, 2)]); // 1 pieza a precio normal, 10 % y 15 % de ahorro
        // piezas de precios distintos: el paquete resta un monto (la clienta elige cada pieza en la caja)
        if (distintos(product) && b.qty > 1) { b.priceType = 'amount'; b.value = Math.round(UNIT_PRICE * b.qty * [0, .1, .15][Math.min(i, 2)]); }
      });
      state.gifts.items = []; state.on.gifts = false;
      Object.assign(state.gifts, { subtitle: '', hideLocked: false, lockedLabels: true, lockedImage: true, inCompare: false });
      state.badges.forEach(function (bd) { bd.text = 'Mejor precio'; });
    }
    go('editor');
  }

  // Mercados de Shopify: moneda del panel, países de "Country previewing" y opciones de "Markets"
  ONB.mercados().then(function (ms) {
    window.__mercados = ms;
    var principal = ms.filter(function (m) { return m.principal; })[0] || ms[0];
    window.__simbolo = principal && principal.moneda === 'USD' ? 'US$' : 'MX$';
    var pp = document.getElementById('prevPais');
    if (pp) {
      var ord = [principal].concat(ms.filter(function (m) { return m !== principal; }));
      pp.innerHTML = ord.map(function (m) { return m.paises.map(function (x) { return '<option value="' + x.code + '">' + x.nombre + ' · ' + m.moneda + '</option>'; }).join(''); }).join('');
      pp.onchange = function () {
        if (!actual) return;
        if (pp.selectedIndex === 0) { window.__tasa = 1; window.__monedaPrev = null; renderPreview(); return; }
        ONB.precioLocal(actual.variants.nodes[0].id, pp.value).then(function (x) {
          window.__tasa = x.base ? x.local / x.base : 1; window.__monedaPrev = x.moneda; renderPreview();
        }).catch(function (e) { toast('No se pudo leer el precio de ese país: ' + e.message); });
      };
    }
    if (actual && !document.getElementById('v-editor').classList.contains('hide')) renderEditor();
  });

  // abrir una oferta de la tabla (clic en la fila, no en sus botones)
  document.getElementById('dealRows').addEventListener('click', function (e) {
    if (e.target.closest('button, input, .menu, [data-abchip]')) return;
    var tr = e.target.closest('[data-edit]'); if (!tr) return;
    var d = deals[Number(tr.getAttribute('data-edit'))]; if (!d || !d._product) return;
    e.stopImmediatePropagation(); e.preventDefault();
    abrir(d._product, d._config);
  }, true);

  // nueva oferta: elegir el producto con el selector de Shopify
  document.getElementById('newDeal').onclick = function () {
    var elegir = window.shopify && shopify.resourcePicker
      ? shopify.resourcePicker({ type: 'product', multiple: false }).then(function (sel) { return sel && sel[0] && sel[0].id; })
      : Promise.resolve(window.prompt('ID del producto (en local no hay selector de Shopify):'));
    elegir.then(function (id) { if (id) return ONB.getProduct(id).then(function (p) { abrir(p, null); }); })
      .catch(function (e) { toast(e.message); });
  };

  // Edit image de cada barra: una foto del producto, o ninguna (la tienda repite la foto del producto según las piezas)
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-barimg]'); if (!b) return;
    e.stopPropagation(); e.preventDefault();
    var bar = state.bars[Number(b.getAttribute('data-barimg'))]; if (!bar) return;
    var fotos = window.__fotos || [], caja = document.createElement('div');
    caja.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
    caja.innerHTML = '<div style="background:#fff;border-radius:12px;max-width:560px;width:100%;max-height:80vh;overflow:auto;padding:16px">' +
      '<b style="display:block;margin-bottom:10px">Imagen de "' + (bar.title || 'la barra') + '"</b>' +
      '<button data-foto="" class="btn" style="margin-bottom:10px">Sin imagen propia: foto del producto × piezas</button>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:8px">' +
      fotos.map(function (u) { return '<button data-foto="' + u + '" style="padding:0;border:2px solid ' + (bar.img && bar.img.split('?')[0] === u.split('?')[0] ? '#111' : '#e3e3e3') + ';border-radius:8px;background:#fff;cursor:pointer"><img src="' + u + (u.indexOf('?') > -1 ? '&' : '?') + 'width=200" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:6px;display:block" alt=""></button>'; }).join('') +
      '</div>' + (fotos.length ? '' : '<p>Este producto no tiene fotos.</p>') +
      '<div style="text-align:right;margin-top:12px"><button data-cerrar class="btn">Cancelar</button></div></div>';
    caja.addEventListener('click', function (ev) {
      var f = ev.target.closest('[data-foto]');
      if (f) { var u = f.getAttribute('data-foto'); bar.img = u ? u + (u.indexOf('?') > -1 ? '&' : '?') + 'width=300' : ''; }
      if (f || ev.target === caja || ev.target.closest('[data-cerrar]')) { caja.remove(); renderEditor(); renderPreview(); }
    });
    document.body.appendChild(caja);
  }, true);

  // Free gift: el regalo es un producto de la tienda (p. ej. el ebook que creamos), elegido con el selector de Shopify como en Kaching
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-giftpick]'); if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    var g = state.gifts.items[Number(b.getAttribute('data-giftpick'))]; if (!g) return;
    var elegir = window.shopify && shopify.resourcePicker
      ? shopify.resourcePicker({ type: 'product', multiple: false }).then(function (sel) { return sel && sel[0] && sel[0].id; })
      : Promise.resolve(window.prompt('ID del producto regalo (en local no hay selector de Shopify):'));
    elegir.then(function (id) {
      if (!id) return;
      return ONB.getProduct(id).then(function (p) {
        var v = p.variants.nodes[0] || {};
        g.type = 'product'; g.product = p.title; g.variant = Number(String(v.id).split('/').pop());
        g.value = Number(v.compareAtPrice || v.price) || 0; // lo que se tacha: "Gratis ~~$150~~"
        g.img = (v.image && v.image.url) || (p.featuredMedia && p.featuredMedia.preview && p.featuredMedia.preview.image && p.featuredMedia.preview.image.url) || '';
        if (Number(v.price) > 0) toast('Ojo: "' + p.title + '" cuesta $' + v.price + '. Para regalarlo gratis su precio debe ser $0.');
        renderEditor(); renderPreview();
      });
    }).catch(function (err) { toast(err.message); });
  }, true);

  // Publish = escribir en Shopify
  var pub = document.getElementById('publishBtn');
  pub.onclick = function () {
    if (abModo) { guardarB(); return; }
    if (!actual) { toast('Abre o crea una oferta primero'); return; }
    // Publish ya no crea variantes: guarda la caja de ofertas y rehace los descuentos de los paquetes
    var aviso = '¿Publicar la oferta de "' + actual.title + '"?\n\nSe actualizan la caja de ofertas y los descuentos de los paquetes' +
      (actual.variants.nodes.length > 1 ? ' (valen para cualquier modelo)' : '') + '. El producto y sus variantes no se tocan.' +
      (distintos(actual) ? '\n\nSus piezas cuestan distinto: en la tienda la clienta elige las piezas de cada paquete y se le resta el descuento de ese paquete ("Amount off" o "Percentage off").' : '');
    // Visibility → Markets: guarda los países del mercado elegido (All markets = en todos)
    var mk = (window.__mercados || []).filter(function (m) { return m.nombre === state.market; })[0];
    state.paises = mk ? mk.paises.map(function (x) { return x.code; }) : null;
    pub.disabled = true; pub.textContent = 'Revisando precios…';
    // primero la vista previa (no escribe nada): lo que pagará la clienta por pack, antes → después
    ONB.revisarPublicacion(actual.id, state).then(function (r) {
      var $f = function (n) { return '$' + Number(n).toLocaleString('es-MX', { maximumFractionDigits: 2 }); };
      var tabla = r.filas.map(function (f) {
        return (f.qty === 1 ? '1 pieza' : 'Pack de ' + f.qty) + ': ' + (f.antes != null && f.antes !== f.total ? $f(f.antes) + ' → ' : '') + $f(f.total) +
          (f.qty > 1 ? '  (' + $f(f.porPieza) + ' c/u' + (f.ahorro > 0 ? ', ahorra ' + $f(f.ahorro) : '') + ')' : '');
      }).join('\n');
      if (r.errores.length) { toast('No se publicó: ' + r.errores.join(' · ')); window.alert('No se puede publicar todavía:\n\n• ' + r.errores.join('\n• ')); return false; }
      var texto = r.fijos
        ? '¿Publicar la oferta de "' + actual.title + '"?\n\nAsí quedará en la tienda (cada pack es su propio artículo, con este precio):\n\n' + tabla +
          '\n\nSe actualizan la caja de ofertas y el precio de cada "Pack de N". Los packs nunca se juntan en el carrito.'
        : aviso + '\n\n' + tabla;
      if (r.avisos.length) texto += '\n\n⚠ Revisa:\n• ' + r.avisos.join('\n• ');
      return window.confirm(texto);
    }).then(function (ok) {
      if (!ok) { pub.disabled = false; pub.textContent = 'Publish'; return; }
      pub.textContent = 'Publicando…';
      return publicar();
    }).catch(function (e) { pub.disabled = false; pub.textContent = 'Publish'; toast('No se pudo revisar: ' + e.message); });
  };
  function publicar() {
    return ONB.publish(actual.id, state, function (m) { pub.textContent = m; })
      .then(function (r) { actual = r.product; pub.textContent = '✓ Publicado'; toast('Oferta publicada en tu tienda'); return cargarOfertas(); })
      .catch(function (e) { pub.textContent = 'Publish'; toast('No se pudo publicar: ' + e.message); })
      .finally(function () { pub.disabled = false; setTimeout(function () { pub.textContent = 'Publish'; }, 2500); });
  };
  document.getElementById('draftBtn').onclick = function () { toast('Los borradores llegan después: por ahora Publish guarda y aplica'); };

  /* ------------------------------------------------ métricas reales (pedidos) */
  var pedidos = [];
  Object.keys(overview).forEach(function (k) { delete overview[k]; }); // fuera los números de ejemplo de la maqueta
  var DIAS = { '24h': 1, '7d': 7, '30d': 30, all: 60 };
  var ETQ = { '24h': 'Today', '7d': '7 days', '30d': '30 days', all: '60 days (Shopify max)' };
  // Períodos = N días de calendario de la TIENDA (hoy desde las 00:00 de la tienda), iguales para pedidos y visitas:
  // las visitas de Shopify vienen por día, así que una ventana móvil de 24 h no se puede cruzar con ellas.
  var OFF = function () { return (ONB.offsetMin != null ? ONB.offsetMin : -300) * 6e4; };
  function inicioDias(n) { var hoy = Math.floor((Date.now() + OFF()) / 864e5) * 864e5; return hoy - (n - 1) * 864e5 - OFF(); }
  var diaDe = function (t) { return new Date(t + OFF()).toISOString().slice(0, 10); };
  var medianoche = function (dia) { return Date.parse(dia + 'T00:00:00Z') - OFF(); };
  var b24 = document.querySelector('#ovSeg [data-p="24h"]'); if (b24) b24.textContent = 'Today';
  function medir(lista) {
    var packs = lista.filter(function (o) { return o.pack; });
    var ventas = packs.reduce(function (a, o) { return a + o.lineas.reduce(function (b, l) { return b + (l.pack ? l.total : 0); }, 0); }, 0);
    var total = lista.reduce(function (a, o) { return a + o.total; }, 0);
    return [ventas, lista.length ? total / lista.length : 0, lista.length ? packs.length / lista.length * 100 : 0, packs.length];
  }
  function calcularResumen() {
    var ahora = Date.now();
    Object.keys(DIAS).forEach(function (p) {
      var ms = DIAS[p] * 864e5, ini = inicioDias(DIAS[p]), en = function (a, b) { return pedidos.filter(function (o) { return o.t >= a && o.t < b; }); };
      var cur = medir(en(ini, ahora + 1)), prev = p === 'all' ? null : medir(en(ini - ms, ini));
      var pts = [0, 1, 2, 3].map(function () { return []; }), paso = (ahora - ini) / 7;
      for (var i = 0; i < 7; i++) { var m = medir(en(ini + i * paso, ini + (i + 1) * paso)); m.forEach(function (v, j) { pts[j].push(v); }); }
      var fmt = [function (v) { return mx(v); }, function (v) { return mx(v, 2); }, function (v) { return pct(v); }, function (v) { return String(v); }];
      overview[p] = { label: ETQ[p], pts: pts, k: cur.map(function (v, j) {
        if (!prev || !prev[j]) return [fmt[j](v), '—', 'up'];
        var d = (v - prev[j]) / prev[j] * 100;
        return [fmt[j](v), Math.abs(d).toFixed(2) + '%', d >= 0 ? 'up' : 'down'];
      }) };
    });
  }
  renderKpis = function () {
    var t = ['Bundle revenue', 'Average order value', 'Orders with bundles', 'Bundle orders'], o = overview[ovPeriod];
    document.getElementById('kpis').innerHTML = o ? t.map(function (x, i) {
      var k = o.k[i];
      return '<div class="kpi"><div class="t"><i></i>' + x + '</div><div class="row between nowrap"><div><div class="v">' + k[0] + '</div>' +
        (k[1] === '—' ? '<div class="delta">—</div>' : '<div class="delta ' + k[2] + '">' + (k[2] === 'up' ? '↗' : '↘') + ' ' + k[1] + '</div>') + '</div>' + spark(o.pts[i]) + '</div><div class="d">' + o.label + '</div></div>';
    }).join('') : '<p style="color:var(--muted)">Cargando pedidos…</p>';
  };
  // al cambiar 24 h / 7 / 30 días / todo, la tabla de ofertas también se recalcula (la maqueta solo redibujaba los KPIs)
  document.getElementById('ovSeg').addEventListener('click', function (e) {
    if (e.target.closest('[data-p]') && pedidos.length) { metricasOfertas(); renderDeals(); }
  });
  // visitas y conversión necesitan el píxel de la Fase 3: mientras, "—" en vez de ceros falsos
  COLS.forEach(function (c) {
    if (['visitors', 'cr', 'rpv', 'atc', 'atcr', 'ppv'].indexOf(c.k) < 0) return;
    var v = c.v; c.v = function (d) { return d.visitors == null ? '—' : v(d); };
  });
  // Visitas, elecciones y "al carrito" por paquete entre desde y hasta (ms), del metafield onnexa.bundle_stats.
  // inicio = primer día con datos: la conversión solo se calcula sobre los días que sí tienen visitas medidas.
  function visitas(d, desde, hasta) {
    var s = d._stats; if (!s) return null;
    var r = { inicio: null, v: 0, e: {}, c: {}, atc: 0 }, d0 = diaDe(desde), d1 = diaDe(hasta), en = function (dia) { return dia >= d0 && dia <= d1; };
    // con historial de Shopify (sesiones que aterrizan en el producto, días completos): visitas y "al carrito" salen de ahí
    if (s.s && Object.keys(s.s).length) {
      Object.keys(s.s).forEach(function (dia) { if (!en(dia)) return; r.v += s.s[dia]; r.atc += (s.sc && s.sc[dia]) || 0;
        var t = medianoche(dia); if (r.inicio == null || t < r.inicio) r.inicio = t; });
      ['e', 'c'].forEach(function (k) { Object.keys(s[k] || {}).forEach(function (dia) { if (en(dia)) Object.keys(s[k][dia]).forEach(function (q) { r[k][q] = (r[k][q] || 0) + s[k][dia][q]; }); }); });
      if (r.inicio == null) return null;
      r.inicio = Math.max(r.inicio, desde); return r;
    }
    var marca = function (dia) { var t = medianoche(dia); if (r.inicio == null || t < r.inicio) r.inicio = t; };
    Object.keys(s.v || {}).forEach(function (dia) { if (en(dia)) { r.v += s.v[dia]; marca(dia); } });
    ['e', 'c'].forEach(function (k) { Object.keys(s[k] || {}).forEach(function (dia) { if (!en(dia)) return; marca(dia);
      Object.keys(s[k][dia]).forEach(function (q) { r[k][q] = (r[k][q] || 0) + s[k][dia][q]; }); }); });
    if (r.inicio == null) return null;
    // el primer día medido empieza a la hora del primer evento, no a medianoche (si no, el CR de ese día se infla)
    r.inicio = Math.max(r.inicio, desde, s.desde ? Date.parse(s.desde) : 0); return r;
  }
  var suma = function (o) { return Object.keys(o).reduce(function (a, k) { return a + o[k]; }, 0); };
  // Métricas como Kaching, para la oferta y para cada barra (paquete):
  //   Total revenue = total de los pedidos · AOV = total / pedidos · Added revenue = lo que el paquete suma sobre
  //   comprar 1 pieza (0 en la de 1) · CR y Revenue per visitor = sobre las visitas medidas, con los pedidos de esos días.
  function metricasOfertas() {
    var ahora = Date.now();
    deals.forEach(function (d) {
      if (!d._product) return;
      // mismo período que el Overview (24 h / 7 / 30 días / todo = 60 días de Shopify)
      var ini = inicioDias(DIAS[ovPeriod] || 60);
      var todo = porPaquete(d, ini, ahora), vs = visitas(d, ini, ahora);
      var med = vs && vs.v ? porPaquete(d, vs.inicio, ahora) : null;
      var tot = function (fs, k) { return fs.reduce(function (a, f) { return a + f[k]; }, 0); };
      d.visitors = med ? vs.v : null;
      d.total = tot(todo.filas, 'totalPedidos'); d.added = tot(todo.filas, 'extra');
      d.aov = todo.pedidos ? d.total / todo.pedidos : 0;
      if (med) { d.cr = med.pedidos / vs.v * 100; d.rpv = tot(med.filas, 'totalPedidos') / vs.v; d.atcRate = (vs.atc || suma(vs.c)) / vs.v * 100; }
      var bars = d._config.bars || [];
      d.share = bars.map(function (b) { var f = todo.filas.filter(function (x) { return x.u === b.qty; })[0]; return f && todo.pedidos ? f.pedidos / todo.pedidos : 0; });
      var extras = todo.filas.filter(function (f) { return !bars.some(function (b) { return b.qty === f.u; }); }).map(function (f) { return { qty: f.u, title: f.u + ' piezas (fuera de la oferta)' }; });
      d._barras = bars.concat(extras).map(function (b) {
        var f = todo.filas.filter(function (x) { return x.u === b.qty; })[0] || { pedidos: 0, totalPedidos: 0, extra: 0 };
        var m = med && med.filas.filter(function (x) { return x.u === b.qty; })[0];
        return { name: nombreBarra(b), visitors: d.visitors, cost: d.cost, share: [1],
          cr: m ? m.pedidos / vs.v * 100 : 0, rpv: m ? m.totalPedidos / vs.v : 0, atcRate: med ? (vs.c[b.qty] || 0) / vs.v * 100 : 0,
          aov: f.pedidos ? f.totalPedidos / f.pedidos : 0, added: f.extra, total: f.totalPedidos };
      });
    });
  }
  /* ------------------------------------- qué paquete compra cada clienta (1U, 2U, 3U…) */
  // El paquete = unidades del producto de la oferta en el pedido. No depende de que la línea venga marcada como pack
  // (Kaching, Onnexa o nada): regalos a $0, guías, protección y otros productos no cuentan porque son otro producto.
  var nombreBarra = function (b) { return (b.title || (b.qty === 1 ? '1 pieza' : b.qty + ' piezas')) + (b.label ? ' · ' + b.label : ''); };
  // filtroLinea (opcional): solo las líneas que cumplan, p. ej. las de una variante de una prueba A/B
  function porPaquete(d, desde, hasta, filtroLinea) {
    var grupos = {}, n = 0;
    // precio de 1 pieza (la barra de 1): base del "Added revenue"
    var uno = ((d._config && d._config.bars) || []).filter(function (b) { return b.qty === 1; })[0];
    pedidos.forEach(function (o) {
      if (o.t < desde || o.t > hasta) return;
      var ls = o.lineas.filter(function (l) { return l.product === d._product.id && !l.gift && l.total > 0 && (!filtroLinea || filtroLinea(l)); });
      var u = ls.reduce(function (a, l) { return a + l.piezas; }, 0); if (!u) return;
      var g = grupos[u] || (grupos[u] = { u: u, pedidos: 0, unidades: 0, ingresos: 0, totalPedidos: 0, extra: 0 });
      var lin = ls.reduce(function (a, l) { return a + l.total; }, 0);
      g.pedidos++; g.unidades += u; g.ingresos += lin; g.totalPedidos += o.total; n++;
      if (u > 1 && uno) g.extra += Math.max(0, lin - Number(uno.price));
    });
    var filas = Object.keys(grupos).map(Number).sort(function (a, b) { return a - b; }).map(function (u) {
      var g = grupos[u]; g.pct = g.pedidos / n * 100; g.ticket = g.ingresos / g.pedidos; return g;
    });
    return { pedidos: n, filas: filas };
  }
  var mostrar = { u: function (u) { return u + (u === 1 ? ' unidad' : ' unidades'); }, delta: function (a, b) {
    if (!b) return '<span style="color:var(--muted)">—</span>';
    var d = (a - b) / b * 100; return '<span class="delta ' + (d >= 0 ? 'up' : 'down') + '">' + (d >= 0 ? '↗ ' : '↘ ') + Math.abs(d).toFixed(0) + '%</span>';
  } };
  function tablaPaquetes(d, dias, conPrevio) {
    var ahora = Date.now(), ms = dias * 864e5, ini = inicioDias(dias), cur = porPaquete(d, ini, ahora), prev = porPaquete(d, ini - ms, ini);
    if (!cur.pedidos) return '<p style="color:var(--muted);margin:6px 0">Sin pedidos de este producto en los últimos ' + dias + ' días.</p>';
    var top = cur.filas.slice().sort(function (a, b) { return b.pedidos - a.pedidos; })[0];
    var ant = {}; prev.filas.forEach(function (f) { ant[f.u] = f; });
    // visitas medidas: conversión = pedidos del paquete / visitas, ambos desde el primer día medido
    var vs = visitas(d, ini, ahora), med = {};
    if (vs) porPaquete(d, vs.inicio, ahora).filas.forEach(function (f) { med[f.u] = f; });
    var conv = vs && vs.v ? ' Visitas a la página: <b>' + vs.v.toLocaleString('es-MX') + '</b> desde el ' + fecha(vs.inicio) + ' · conversión total <b>' + pct(suma(Object.keys(med).reduce(function (o, u) { o[u] = med[u].pedidos; return o; }, {})) / vs.v * 100) + '</b>.' : '';
    return '<p style="margin:4px 0 10px">El que más se vende: <b>' + mostrar.u(top.u) + '</b> — ' + pct(top.pct) + ' de ' + cur.pedidos + ' pedidos.' + conv + '</p>' +
      '<table class="subtbl"><thead><tr><th>Paquete</th><th class="num">Pedidos</th><th class="num">% de pedidos</th><th class="num">Unidades</th><th class="num">Ingresos</th><th class="num">Ticket promedio</th>' +
      (vs && vs.v ? '<th class="num">Lo eligieron</th><th class="num">Al carrito</th><th class="num">Conversión</th>' : '') +
      (conPrevio ? '<th class="num">Pedidos vs ' + dias + ' días antes</th>' : '') + '</tr></thead><tbody>' +
      cur.filas.map(function (f) {
        return '<tr><td><b>' + f.u + 'U</b> · ' + mostrar.u(f.u) + '</td><td class="num">' + f.pedidos + '</td><td class="num">' + pct(f.pct) + '</td><td class="num">' + f.unidades + '</td><td class="num">' + mx(f.ingresos) + '</td><td class="num">' + mx(f.ticket, 2) + '</td>' +
          (vs && vs.v ? '<td class="num">' + (vs.e[f.u] || 0) + '</td><td class="num">' + (vs.c[f.u] || 0) + '</td><td class="num">' + pct((med[f.u] ? med[f.u].pedidos : 0) / vs.v * 100) + '</td>' : '') +
          (conPrevio ? '<td class="num">' + (ant[f.u] ? ant[f.u].pedidos : 0) + ' → ' + f.pedidos + ' ' + (ant[f.u] ? mostrar.delta(f.pedidos, ant[f.u].pedidos) : '<span class="delta up">nuevo</span>') + '</td>' : '') + '</tr>';
      }).join('') + '</tbody></table>';
  }
  // Pedido por pedido: qué paquete llevó cada clienta (mismo criterio que porPaquete), con enlace al pedido en Shopify
  function listaPedidos(d, desde, hasta) {
    var filas = [];
    pedidos.forEach(function (o) {
      if (o.t < desde || o.t > hasta) return;
      var ls = o.lineas.filter(function (l) { return l.product === d._product.id && !l.gift && l.total > 0; });
      var u = ls.reduce(function (a, l) { return a + l.piezas; }, 0); if (!u) return;
      filas.push({ o: o, u: u, lin: ls.reduce(function (a, l) { return a + l.total; }, 0) });
    });
    if (!filas.length) return '';
    filas.sort(function (a, b) { return b.o.t - a.o.t; });
    var hora = function (t) { return new Date(t).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
    var PAGO = { PAID: 'Pagado', PENDING: 'Pendiente', PARTIALLY_REFUNDED: 'Reembolso parcial', REFUNDED: 'Reembolsado', AUTHORIZED: 'Autorizado', PARTIALLY_PAID: 'Pago parcial', VOIDED: 'Anulado' };
    return '<details style="margin-top:8px"><summary style="cursor:pointer;font-weight:600">Ver los ' + filas.length + ' pedidos uno por uno</summary>' +
      '<table class="subtbl" style="margin-top:8px"><thead><tr><th>Pedido</th><th>Fecha</th><th>Paquete</th><th class="num">Ingreso del producto</th><th class="num">Total del pedido</th><th>Código</th><th>Pago</th></tr></thead><tbody>' +
      filas.map(function (f) {
        var id = String(f.o.id || '').split('/').pop();
        return '<tr><td><a href="shopify://admin/orders/' + id + '" target="_top">' + esc(f.o.name) + '</a></td><td style="white-space:nowrap">' + hora(f.o.t) + '</td><td><b>' + f.u + 'U</b></td>' +
          '<td class="num">' + mx(f.lin, 2) + '</td><td class="num">' + mx(f.o.total, 2) + '</td><td>' + esc((f.o.codigos || []).join(', ') || '—') + '</td><td>' + esc(PAGO[f.o.pago] || f.o.pago || '') + '</td></tr>';
      }).join('') + '</tbody></table></details>';
  }
  // Analytics: tarjeta real arriba de las de ejemplo
  var diasPaq = 7;
  var tarjeta = document.createElement('div'); tarjeta.className = 'card'; tarjeta.id = 'paquetes';
  var analytics = document.getElementById('v-analytics'); analytics.insertBefore(tarjeta, analytics.querySelector('.card'));
  function renderPaquetes() {
    var ahora = Date.now(), ini = inicioDias(diasPaq), con = function (d) { return porPaquete(d, ini, ahora).pedidos > 0; };
    var todas = deals.filter(function (d) { return d._product; }), lista = todas.filter(con), sin = todas.filter(function (d) { return !con(d); });
    tarjeta.innerHTML = '<div class="row between"><h2>Qué paquete compran tus clientas</h2><div class="seg" id="paqSeg">' +
      [7, 14, 30].map(function (n) { return '<button data-d="' + n + '"' + (n === diasPaq ? ' class="on"' : '') + '>' + n + ' días</button>'; }).join('') + '</div></div>' +
      '<p style="color:var(--muted);margin:6px 0 4px">Pedidos reales de Shopify, sin cancelados. El paquete es cuántas unidades del producto llevó la clienta; los regalos a $0, guías y protección no cuentan. Ingresos netos de descuentos.</p>' +
      (!pedidos.length ? '<p style="color:var(--muted)">Cargando pedidos…</p>' : lista.length ? lista.map(function (d) {
        return '<div style="margin-top:16px" data-paq="' + esc(d._product.id) + '"><b>' + esc(d._product.title) + '</b>' + tablaPaquetes(d, diasPaq, true) + listaPedidos(d, ini, ahora) + '</div>';
      }).join('') : '<p style="color:var(--muted)">' + (todas.length ? 'Ninguna oferta tuvo pedidos en los últimos ' + diasPaq + ' días.' : 'Todavía no hay ofertas publicadas.') + '</p>') +
      (pedidos.length && lista.length && sin.length ? '<p style="color:var(--muted);margin-top:14px">Sin pedidos en estos ' + diasPaq + ' días: ' + sin.map(function (d) { return esc(corto(d._product.title)); }).join(' · ') + '</p>' : '');
  }
  tarjeta.addEventListener('click', function (e) { var b = e.target.closest('[data-d]'); if (b) { diasPaq = Number(b.getAttribute('data-d')); renderPaquetes(); } });
  /* ------------------------------------------------ pruebas A/B (como Kaching) */
  // Cada oferta guarda sus pruebas en el metafield onnexa.bundle_ab. A = la oferta publicada. B = una copia completa
  // que se edita en el editor de siempre (v.config); la tienda la mezcla con ONB.varianteAB (precios y piezas de A).
  // Los pedidos de una variante traen en la línea _pb_ab = "<id de la prueba>:<letra>".
  var igual = function (a, b) { return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b); };
  var cfgDe = function (d, v) { return ONB.varianteAB(d._config, v && v.config, true); }; // true: en el panel el precio de B se ve aunque su código aún no exista
  // dibuja el bundle de una configuración (el mismo dibujo del editor), sin tocar lo que esté abierto en el editor
  function dibujar(el, d, cfg) {
    var guarda = JSON.parse(JSON.stringify(state)), up = UNIT_PRICE, uc = UNIT_COMPARE, v1 = d._product.variants.nodes[0];
    try {
      UNIT_PRICE = Number(v1.price); UNIT_COMPARE = Number(v1.compareAtPrice || v1.price);
      Object.keys(state).forEach(function (k) { delete state[k]; }); Object.assign(state, JSON.parse(JSON.stringify(plantilla)));
      ONB.applyConfig(state, cfg); mountWidget(el, state.preselected);
    } finally { Object.keys(state).forEach(function (k) { delete state[k]; }); Object.assign(state, guarda); UNIT_PRICE = up; UNIT_COMPARE = uc; }
  }
  var fechaCorta = function (t) { var d = new Date(t); return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ", '" + String(d.getFullYear()).slice(2); };
  function metricasAB(d, t, letra, cfg) {
    var ini = Date.parse(t.inicio), fin = t.fin ? Date.parse(t.fin) : Date.now();
    var tag = t.id + ':', filtro = function (l) { return String(l.ab).split(',').some(function (x) { return letra ? x === tag + letra : x.indexOf(tag) === 0; }); };
    var p = porPaquete(d, ini, fin, filtro), tot = function (k) { return p.filas.reduce(function (a, f) { return a + f[k]; }, 0); };
    // visitantes únicos por variante: los cuenta el dashboard (bundle_stats.ab); si no hay, los de la prueba guardada
    var vs = (t.variantes || []).filter(function (v) { return !letra || v.letra === letra; }), cuenta = (d._stats && d._stats.ab) || {};
    var visDe = function (v) { var n = cuenta[t.id + ':' + v.letra]; return n != null ? n : v.visitas; };
    var vis = vs.some(function (v) { return visDe(v) != null; }) ? vs.reduce(function (a, v) { return a + (visDe(v) || 0); }, 0) : null;
    var total = tot('totalPedidos'), r = { visitors: vis, pedidos: p.pedidos, cost: d.cost, share: [1], atcRate: 0, total: total, added: tot('extra'), aov: p.pedidos ? total / p.pedidos : 0,
      cr: vis ? p.pedidos / vis * 100 : 0, rpv: vis ? total / vis : 0 };
    var bars = ONB.varianteAB(d._config, cfg, true).bars || [];
    r._barras = bars.map(function (b) {
      var f = p.filas.filter(function (x) { return x.u === b.qty; })[0] || { pedidos: 0, totalPedidos: 0, extra: 0 };
      return { name: nombreBarra(b), visitors: vis, cost: d.cost, share: [1], atcRate: 0, cr: vis ? f.pedidos / vis * 100 : 0, rpv: vis ? f.totalPedidos / vis : 0,
        aov: f.pedidos ? f.totalPedidos / f.pedidos : 0, added: f.extra, total: f.totalPedidos };
    });
    return r;
  }
  // probabilidad de que B convierta mejor que A (dos proporciones, aproximación normal)
  function probB(vA, oA, vB, oB) {
    if (!vA || !vB || (!oA && !oB)) return null;
    var pA = oA / vA, pB = oB / vB, se = Math.sqrt(pA * (1 - pA) / vA + pB * (1 - pB) / vB); if (!se) return null;
    var z = (pB - pA) / se, k = 1 / (1 + 0.2316419 * Math.abs(z));
    var cola = 0.3989423 * Math.exp(-z * z / 2) * k * (0.3193815 + k * (-0.3565638 + k * (1.781478 + k * (-1.821256 + k * 1.330274))));
    return z > 0 ? 1 - cola : cola;
  }
  ONB.probB = probB;
  // ¿la variante B de esta prueba trae precio propio en algún pack?
  var propioB = function (t) { return ((((t.variantes || [])[1] || {}).config || {}).bars || []).some(function (b) { return b.off != null || b.pct != null; }); };
  var codigosDe = function (t) { return ((((t.variantes || [])[1] || {}).config || {}).bars || []).map(function (b) { return b.codeId; }).filter(Boolean); };
  function veredicto(d, t) {
    if (t.borrador) return 'Ejemplo guardado, todavía no corre. "▶ Empezar prueba" lo pone en marcha; "Edit B" lo abre en el editor para ajustarlo.';
    var a = metricasAB(d, t, 'A'), b = metricasAB(d, t, 'B', t.variantes[1] && t.variantes[1].config);
    if (a.visitors == null || b.visitors == null) return 'Las visitas de cada variante se actualizan cada hora: todavía no llegan las de esta prueba.';
    var p = probB(a.visitors, a.pedidos, b.visitors, b.pedidos), dias = ((t.fin ? Date.parse(t.fin) : Date.now()) - Date.parse(t.inicio)) / 864e5;
    var falta = dias < 7 || a.pedidos < 25 || b.pedidos < 25 ? ' Aún es pronto para decidir: conviene esperar 7 días y 25 pedidos por variante (van ' + a.pedidos + ' en A y ' + b.pedidos + ' en B).' : '';
    // con precio distinto no gana la que más convierte sino la que más deja por visita
    var dinero = propioB(t) ? ' Ingreso por visita: A ' + mx(a.rpv) + ' · B ' + mx(b.rpv) + ' (B cobra menos: esto pesa más que la conversión).' : '';
    if (p == null) return 'Todavía no hay pedidos para comparar.' + falta;
    return (p >= 0.5 ? 'B' : 'A') + ' convierte mejor con ' + Math.round((p >= 0.5 ? p : 1 - p) * 100) + '% de probabilidad.' + dinero + falta;
  }
  var LUPA = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="M13 13l4.5 4.5"/></svg>';
  function renderArchivoAB() {
    var cols = TABLE_ORDER.map(function (k) { return COLS.filter(function (c) { return c.k === k; })[0]; }).filter(function (c) { return c && c.on; });
    var span = cols.length + 5, celdas = function (m) { return cols.map(function (c) { return '<td class="num">' + c.v(m) + '</td>'; }).join(''); };
    var barras = function (m) { return m._barras.map(function (b) { return '<tr class="subv"><td class="cb"></td><td></td><td style="padding-left:44px;white-space:nowrap">' + esc(b.name) + '</td><td></td>' +
      cols.map(function (c) { return '<td class="num">' + (c.k === 'visitors' ? '' : c.v(b)) + '</td>'; }).join('') + '<td></td></tr>'; }).join(''); };
    $('dealHead').innerHTML = '<tr><th class="cb"></th><th style="width:24px"></th><th>Name</th><th>Period/Date</th>' + cols.map(function (c) { return '<th class="num"><u>' + c.l + '</u></th>'; }).join('') + '<th>Actions</th></tr>';
    var pruebas = []; deals.forEach(function (d, i) { (d._ab || []).forEach(function (t, k) { pruebas.push({ d: d, t: t, key: 'ab' + i + '_' + k }); }); });
    pruebas.sort(function (a, b) { return Date.parse(b.t.inicio) - Date.parse(a.t.inicio); });
    $('dealRows').innerHTML = pruebas.length ? pruebas.map(function (x) {
      var t = x.t, ini = Date.parse(t.inicio), fin = t.fin ? Date.parse(t.fin) : Date.now(), dias = Math.max(1, Math.round((fin - ini) / 864e5));
      var abierta = openRows.has(x.key) || !t.fin || t.borrador, m = metricasAB(x.d, t, null), pctB = 100 - (t.split || 50);
      var h = '<tr><td class="cb"></td><td><button class="chevbtn ' + (abierta ? 'open' : '') + '" data-expand="' + x.key + '" aria-label="Ver variantes">›</button></td>' +
        '<td style="white-space:nowrap"><b>' + esc(t.nombre || x.d.name) + '</b>' + (t.borrador ? '<span class="chip">Sin empezar</span>' : t.fin ? '' : '<span class="chip">En curso</span>') + '<span class="sub" style="display:block">' + esc(x.d.name) + '</span></td>' +
        '<td style="white-space:nowrap">' + (t.borrador ? '—' : dias + (dias === 1 ? ' day' : ' days') + ' (' + fechaCorta(ini) + '-' + fechaCorta(fin) + ')') + '</td>' + celdas(m) +
        '<td style="white-space:nowrap">' + (!t.fin ? '<button class="btn sm" data-editarb="' + x.key + '">Edit B</button> <button class="btn sm dark" data-terminar="' + x.key + '">End A/B test</button>'
          : t.borrador ? '<button class="btn sm" data-editarb="' + x.key + '">Edit B</button> ' + (enCurso(x.d) ? '' : '<button class="btn sm dark" data-reiniciar="' + x.key + '">▶ Empezar prueba</button> ') + '<button class="btn sm" data-borrarab="' + x.key + '">Borrar</button>'
          : !enCurso(x.d) ? '<button class="btn sm" data-reiniciar="' + x.key + '">⟲ Start over</button>' : '') + '</td></tr>';
      if (abierta) {
        (t.variantes || []).forEach(function (v, j) {
          var kv = x.key + '_' + j, vab = openRows.has(kv), mv = metricasAB(x.d, t, v.letra, v.config);
          h += '<tr class="subv"><td class="cb"></td><td></td><td><div class="row nowrap" style="gap:6px"><button class="chevbtn ' + (vab ? 'open' : '') + '" data-expand="' + kv + '" aria-label="Ver paquetes">›</button>' +
            '<span style="white-space:nowrap">' + esc(v.nombre || (v.letra + ' variant')) + ' · ' + (j ? pctB : 100 - pctB) + '%</span><button class="eye" data-abprev="' + x.key + '|' + j + '" title="Ver cómo se ve este bundle">' + LUPA + '</button>' +
            (t.ganador === v.letra ? '<span class="chip" style="background:#cdfee1;color:#0c5132">Winner</span>' : '') + '</div>' +
            (v.nota ? '<span class="sub" style="display:block;margin-left:30px;white-space:normal;max-width:340px">' + esc(v.nota) + '</span>' : '') + '</td><td></td>' + celdas(mv) + '<td></td></tr>';
          if (vab) h += barras(mv);
        });
        h += '<tr class="subv"><td class="cb"></td><td></td><td colspan="' + (span - 2) + '" style="color:var(--muted);padding-left:30px;white-space:normal">' + esc(veredicto(x.d, t)) + '</td></tr>';
      }
      return h;
    }).join('') : '<tr><td colspan="' + span + '" style="text-align:center;color:var(--muted);padding:28px">Todavía no hay pruebas A/B. Abre una oferta publicada y pulsa "Setup A/B test": se clona en una variante B que editas completa; aquí verás los números de cada una.</td></tr>';
    $('bulkbar').classList.add('hide');
    return pruebas;
  }
  // lupa: vista previa del bundle de una variante (el mismo dibujo del editor, con la configuración de la variante)
  var pop = document.createElement('div');
  pop.style.cssText = 'position:fixed;z-index:60;display:none;width:min(430px,92vw);max-height:80vh;overflow:auto;background:#fff;border-radius:14px;box-shadow:0 18px 50px -12px rgba(0,0,0,.35);padding:14px 16px';
  document.body.appendChild(pop);
  function verCfg(btn, titulo, d, cfg) {
    pop.innerHTML = '<div class="row between" style="margin-bottom:10px"><b>Preview · ' + esc(titulo) + '</b><button class="btn sm" data-cerrar>Close</button></div><div class="pb" id="abPrevW"></div>';
    dibujar(document.getElementById('abPrevW'), d, cfg);
    var r = btn.getBoundingClientRect();
    pop.style.display = 'block';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8)) + 'px';
  }
  function verVariante(btn) {
    var p = btn.getAttribute('data-abprev').split('|'), x = deClave(p[0]), v = x.t.variantes[Number(p[1])];
    verCfg(btn, v.nombre || v.letra, x.d, cfgDe(x.d, v));
  }
  var enCurso = function (d) { return (d._ab || []).filter(function (t) { return !t.fin; })[0]; };
  var deClave = function (k) { var m = k.match(/^ab(\d+)_(\d+)$/), d = deals[Number(m[1])]; return { d: d, t: d._ab[Number(m[2])] }; };
  function guardarPruebas(d, pruebas, aviso) {
    return ONB.guardarAB(d._product.id, pruebas).then(function () { d._ab = pruebas; toast(aviso); renderDeals(); return true; })
      .catch(function (e) { toast('No se pudo guardar la prueba: ' + e.message); return false; });
  }
  var verArchivo = function () { dealFilter = 'archived'; document.querySelectorAll('[data-f]').forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-f') === 'archived'); }); renderDeals(); };

  /* "End A/B test" como Kaching: Choose A / Choose B / End without a winner. La elegida queda como la oferta establecida. */
  var modal = document.createElement('div'); modal.className = 'modal'; modal.id = 'nuevaAB';
  document.body.appendChild(modal);
  var estilo = document.createElement('style');
  estilo.textContent = '#nuevaAB .box{background:#fff}#nuevaAB table{width:100%;border-collapse:collapse;margin:12px 0}#nuevaAB td,#nuevaAB th{padding:8px 6px;border-bottom:1px solid #eee;text-align:left}#nuevaAB .num{text-align:right}' +
    '#abBarra .input{border:1px solid #8a8a8a55;border-radius:8px;padding:7px 9px;background:#fff;outline:none;min-width:0;margin-top:3px}#abBarra .input:focus{border-color:#303030;box-shadow:0 0 0 1px #303030}' +
    '#abBarra label.hint{font-size:12px;font-weight:500;color:var(--ink)}' +
    '#dealRows .menu{position:fixed;right:auto;min-width:214px;padding:6px;border-radius:12px;box-shadow:0 10px 32px rgba(0,0,0,.18),0 0 0 1px rgba(0,0,0,.06)}' +
    '#dealRows .menu button{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;font-size:13px;line-height:18px;color:#303030;cursor:pointer;white-space:nowrap}' +
    '#dealRows .menu button svg{flex:none;color:#4a4a4a}#dealRows .menu button:hover{background:#f1f1f1}' +
    '#dealRows .menu hr{border:0;border-top:1px solid #e3e3e3;margin:6px 4px}' +
    '#dealRows .menu button.danger,#dealRows .menu button.danger svg{color:#d72c0d}#dealRows .menu button.danger:hover{background:#fdeeea}';
  document.head.appendChild(estilo);
  function abrirFin(clave) {
    var x = deClave(clave), t = x.t;
    var fila = function (v) {
      var m = metricasAB(x.d, t, v.letra, v.config);
      return '<tr><td><b>' + esc(v.nombre || v.letra) + '</b>' + (v.nota ? '<span class="sub" style="display:block;white-space:normal">' + esc(v.nota) + '</span>' : '') + '</td>' +
        '<td class="num">' + (m.visitors == null ? '—' : m.visitors) + '</td><td class="num">' + m.pedidos + '</td><td class="num">' + (m.visitors ? m.cr.toFixed(1) + '%' : '—') + '</td>' +
        '<td class="num">' + mx(m.aov) + '</td><td class="num">' + mx(m.total) + '</td><td class="num"><button class="btn sm dark" data-elegir="' + v.letra + '">Choose ' + v.letra + '</button></td></tr>';
    };
    modal.innerHTML = '<div class="box" style="max-width:780px;width:94vw;max-height:92vh;overflow:auto"><div class="row between"><h2 style="font-size:18px">End A/B test · ' + esc(t.nombre || x.d.name) + '</h2><button class="btn sm" data-x>Cancelar</button></div>' +
      '<div class="hint">La variante que elijas queda como tu oferta para todas las clientas. La otra se guarda en "A/B test archive".' +
        (propioB(t) ? ' <b>Esta prueba cambia precios:</b> si eliges B, sus precios pasan a ser los de tu oferta (se rehacen los descuentos de los packs); con A o sin ganadora todo vuelve al precio de tu oferta.' : '') + '</div>' +
      '<table><tr><th>Variante</th><th class="num">Visitors</th><th class="num">Orders</th><th class="num">CR</th><th class="num">AOV</th><th class="num">Revenue</th><th></th></tr>' + t.variantes.map(fila).join('') + '</table>' +
      '<p class="hint" style="background:#f6f6f7;border-radius:8px;padding:8px 10px">' + esc(veredicto(x.d, t)) + '</p>' +
      '<div class="row" style="justify-content:flex-end;gap:8px;margin-top:14px"><button class="btn" data-elegir="">End without a winner</button></div></div>';
    modal.oninput = modal.onchange = null;
    modal.onclick = function (e) {
      if (e.target === modal || e.target.closest('[data-x]')) { modal.classList.remove('open'); return; }
      var b = e.target.closest('[data-elegir]'); if (!b) return;
      modal.classList.remove('open'); terminar(x, b.getAttribute('data-elegir'));
    };
    modal.classList.add('open');
  }
  function terminar(x, letra) {
    var v = letra && x.t.variantes.filter(function (y) { return y.letra === letra; })[0];
    var cfg = v && v.config ? cfgDe(x.d, v) : null; // B gana: su caja pasa a ser la oferta
    var ids = codigosDe(x.t), precio = cfg && propioB(x.t);
    if (cfg) cfg.bars.forEach(function (b) { delete b.code; delete b.codeId; });
    var pruebas = x.d._ab.map(function (t) { return t === x.t ? Object.assign({}, t, { fin: new Date().toISOString(), ganador: letra || '' }) : t; });
    // B gana con precio propio: los descuentos automáticos de la oferta se rehacen con los precios de B
    var paso = !cfg ? Promise.resolve() : (precio ? ONB.descuentosDe(x.d._product, cfg).then(function (ds) { cfg.discounts = ds; }) : Promise.resolve())
      .then(function () { return ONB.guardarConfig(x.d._product.id, cfg, x.d._config); }).then(function () { x.d._config = cfg; });
    return paso.then(function () { return guardarPruebas(x.d, pruebas, letra ? 'Variante ' + letra + ' elegida: ya es tu oferta para todas' : 'Prueba terminada sin ganadora: se queda tu oferta como estaba'); })
      .then(function (ok) { if (ok) return ONB.borrarCodigos(ids); }) // los códigos de B ya no hacen falta
      .catch(function (e) { toast('No se pudo terminar la prueba: ' + e.message); });
  }
  // empezar un ejemplo guardado, o volver a correr una prueba terminada con la misma variante B
  function reiniciar(clave) {
    var x = deClave(clave), vB = x.t.variantes[1];
    if (enCurso(x.d)) { toast('Esta oferta ya tiene una prueba en curso'); return; }
    return ONB.codigosAB(x.d._product, vB.config.bars).then(function (bars) { // los códigos de la corrida anterior se borraron al terminarla
      var nueva = { id: 't' + Date.now().toString(36), nombre: x.t.nombre, inicio: new Date().toISOString(), split: x.t.split || 50,
        variantes: [x.t.variantes[0], Object.assign({}, vB, { config: Object.assign({}, vB.config, { bars: bars }) })] };
      var lista = x.d._ab.filter(function (t) { return !(t === x.t && t.borrador); }).concat(nueva); // el ejemplo pasa a ser la prueba
      return guardarPruebas(x.d, lista, x.t.borrador ? 'Prueba A/B en marcha: ' + (100 - nueva.split) + '% de las visitantes ve B' : 'Prueba reiniciada con la misma variante B')
        .then(function (ok) { if (!ok) return ONB.borrarCodigos(codigosDe(nueva)); });
    }).catch(function (e) { toast('No se pudo empezar la prueba: ' + e.message); });
  }
  function borrarEjemplo(clave) {
    var x = deClave(clave);
    if (!x.t.borrador || !window.confirm('¿Borrar el ejemplo "' + (x.t.nombre || '') + '"? Tu oferta no cambia.')) return;
    guardarPruebas(x.d, x.d._ab.filter(function (t) { return t !== x.t; }), 'Ejemplo borrado');
  }
  // Analytics: la tarjeta real "Qué paquete compran tus clientas", en esta oferta
  function verAnalytics(d) {
    if (!d || !d._product) return;
    go('analytics'); renderPaquetes();
    var el = tarjeta.querySelector('[data-paq="' + d._product.id + '"]') || tarjeta;
    el.scrollIntoView({ block: 'start' });
    if (el === tarjeta) toast('"' + corto(d._product.title) + '" no tuvo pedidos en estos ' + diasPaq + ' días');
  }
  // Duplicate: la misma oferta en OTRO producto. Se abre en el editor para revisarla; nada se guarda hasta Publish.
  function duplicar(d) {
    if (!d || !d._product) return;
    var elegir = window.shopify && shopify.resourcePicker
      ? shopify.resourcePicker({ type: 'product', multiple: false }).then(function (sel) { return sel && sel[0] && sel[0].id; })
      : Promise.resolve(window.prompt('ID del producto que recibe la copia (en local no hay selector de Shopify):'));
    elegir.then(function (id) { if (id) return ONB.getProduct(id).then(function (p) {
      if (p.id === d._product.id) { toast('Elige otro producto: este ya tiene esta oferta'); return; }
      var c = JSON.parse(JSON.stringify(d._config));
      ['dealId', 'discounts', 'thumb', 'variantId', 'start', 'end'].forEach(function (k) { delete c[k]; }); // lo que es del producto original
      c.bars.forEach(function (b) { delete b.variantId; delete b.image; delete b.compareAt; });
      c.name = 'Oferta · ' + p.title.slice(0, 40);
      abrir(p, c);
      toast(deals.some(function (x) { return x._product && x._product.id === p.id; }) ? 'Ojo: "' + corto(p.title) + '" ya tiene una oferta. Si pulsas Publish, se reemplaza por esta copia.'
        : 'Copia lista en "' + corto(p.title) + '": revisa los precios y pulsa Publish');
    }); }).catch(function (e) { toast('No se pudo duplicar: ' + e.message); });
  }
  // Delete: quita la oferta de la tienda (queda respaldo en el producto)
  function borrarOferta(d) {
    if (!d || !d._product) return;
    if (enCurso(d)) { toast('Esta oferta tiene una prueba A/B en curso: termínala antes de borrarla'); return; }
    if (!window.confirm('¿Borrar la oferta de "' + d._product.title + '"?\n\nLa caja de packs desaparece de la página del producto y se borran sus descuentos por cantidad. El producto y sus precios no se tocan.')) return;
    toast('Borrando la oferta…');
    ONB.borrarOferta(d._product.id, d._config).then(function () { toast('Oferta borrada'); return cargarOfertas(); })
      .catch(function (e) { toast('No se pudo borrar: ' + e.message); });
  }
  document.getElementById('dealRows').addEventListener('click', function (e) {
    var b = e.target.closest('[data-abprev], [data-terminar], [data-editarb], [data-reiniciar], [data-borrarab], [data-smart], [data-verab], [data-act]'); if (!b) return;
    e.stopImmediatePropagation(); e.preventDefault();
    var fila = b.closest('tr[data-edit]'), d = b.hasAttribute('data-smart') ? deals[Number(b.getAttribute('data-smart'))] : fila && deals[Number(fila.getAttribute('data-edit'))];
    if (b.hasAttribute('data-act')) menuFor = null; // cierra el menú ⋮ de la fila
    if (b.hasAttribute('data-verab')) verArchivo();
    else if (b.hasAttribute('data-smart') || b.getAttribute('data-act') === 'ab') {
      if (!d || !d._product) return;
      if (enCurso(d)) { verArchivo(); return; } // ya hay una en curso: ahí están sus números, Edit B y End A/B test
      try { editarB(d, null); } catch (err) { abModo = null; pintarBarraAB(); toast('No se pudo abrir la prueba A/B: ' + err.message); }
    }
    else if (b.getAttribute('data-act') === 'analytics') verAnalytics(d);
    else if (b.getAttribute('data-act') === 'dup') duplicar(d);
    else if (b.getAttribute('data-act') === 'delete') borrarOferta(d);
    else if (b.hasAttribute('data-act')) { if (d && d._product) abrir(d._product, d._config); } // Edit: abre ESTA oferta
    else if (b.hasAttribute('data-abprev')) verVariante(b);
    else if (b.hasAttribute('data-terminar')) abrirFin(b.getAttribute('data-terminar'));
    else if (b.hasAttribute('data-editarb')) { var x = deClave(b.getAttribute('data-editarb')); editarB(x.d, x.t); }
    else if (b.hasAttribute('data-borrarab')) borrarEjemplo(b.getAttribute('data-borrarab'));
    else reiniciar(b.getAttribute('data-reiniciar'));
  }, true);

  /* Variante B en el editor de siempre: se abre con una copia de la oferta, se cambia lo que sea y "Empezar prueba" la guarda. */
  var PRES = ['title', 'subtitle', 'label', 'image', 'badge', 'soldOut'];
  var barra = document.createElement('div'); barra.id = 'abBarra';
  barra.style.cssText = 'display:none;background:#f3eeff;border:1px solid #cdbcff;border-radius:12px;padding:12px 14px;margin:0 0 12px;font-size:13px';
  var vEd = document.getElementById('v-editor'); vEd.insertBefore(barra, vEd.firstChild);
  // lo que una variante B puede traer, tal como lo arma el editor: presentación + precio de los packs de 2+ piezas
  // (con las mismas cuentas de Publish). Piezas, variante, fechas y mercados son de A.
  function bDeEstado(p) {
    var pr = ONB.preciosDe(p);
    var c = ONB.configFromState(state, { dealId: '', unitCompare: 0, unitPrice: pr.unitPrice, porPiezas: pr.porPiezas, discounts: {}, priceOf: pr.priceOf, variantOf: function () { return null; } }), o = {};
    ONB.AB_B.forEach(function (k) { if (c[k] !== undefined) o[k] = c[k]; });
    o.bars = c.bars.map(function (b) { var n = { qty: b.qty }; PRES.concat(b.qty > 1 ? ONB.AB_PRECIO : []).forEach(function (f) { if (b[f] !== undefined) n[f] = b[f]; }); return n; });
    return JSON.parse(JSON.stringify(o));
  }
  // lo que no se tocó en el editor se guarda tal cual está en la oferta: así B solo difiere en lo que se cambió a propósito
  function limpiaB(base, n, A) {
    var o = { v: 2 };
    ONB.AB_B.forEach(function (k) { var val = k !== 'preselected' && igual(base[k], n[k]) ? A[k] : n[k]; if (val !== undefined) o[k] = val; });
    o.bars = n.bars.map(function (b) {
      var bb = base.bars.filter(function (y) { return y.qty === b.qty; })[0], a = A.bars.filter(function (y) { return y.qty === b.qty; })[0], r = { qty: b.qty };
      PRES.forEach(function (f) { var val = bb && a && igual(bb[f], b[f]) ? a[f] : b[f]; if (val !== undefined) r[f] = val; });
      // precio: solo si se cambió en el editor (si no, B cobra lo de A)
      var pv = function (y) { return ONB.AB_PRECIO.map(function (k) { return y[k]; }); };
      if (bb && !igual(pv(bb), pv(b))) ONB.AB_PRECIO.forEach(function (k) { if (b[k] != null) r[k] = b[k]; });
      return r;
    });
    // umbral de cada regalo en piezas: si no se tocaron los regalos, el de la oferta; si se editaron, el del pack elegido en el editor
    var deA = igual(base.gifts, n.gifts);
    if (o.gifts && o.gifts.items) o.gifts = Object.assign({}, o.gifts, { items: o.gifts.items.map(function (g) {
      return Object.assign({}, g, { unlockQty: ((deA ? A : n).bars[(g.unlockAt || 1) - 1] || {}).qty || 1 });
    }) });
    return o;
  }
  // en qué se diferencia B de A, en palabras (la nota que se ve en el archivo)
  function resumenAB(A, B) {
    var m = ONB.varianteAB(A, B, true), r = [], q = function (b) { return b.qty; }, nom = function (b) { return 'pack de ' + b.qty; };
    var de = function (c, qty) { return c.bars.filter(function (b) { return b.qty === qty; })[0]; };
    if ((m.title || '') !== (A.title || '')) r.push('título del bloque');
    var qa = A.bars.map(q), qm = m.bars.map(q);
    A.bars.forEach(function (b) { if (qm.indexOf(b.qty) < 0) r.push('sin el ' + nom(b)); });
    if (qm.join() !== qa.filter(function (y) { return qm.indexOf(y) >= 0; }).join()) r.push('otro orden de packs');
    if (qm[m.preselected || 0] !== qa[A.preselected || 0]) r.push('marcado el ' + nom(m.bars[m.preselected || 0]));
    m.bars.forEach(function (b) {
      var a = de(A, b.qty), c = [], pt = function (y) { return y.pct != null ? '−' + y.pct + '%' : '$' + Number(y.price).toLocaleString('en-US'); };
      if (b.price !== a.price || (b.pct || 0) !== (a.pct || 0) || (b.off || 0) !== (a.off || 0)) c.push('precio ' + pt(b) + ' (en A ' + pt(a) + ')');
      [['title', 'título'], ['subtitle', 'subtítulo'], ['label', 'etiqueta'], ['badge', 'badge'], ['image', 'imagen'], ['soldOut', 'agotado']].forEach(function (f) { if (!igual(a[f[0]] || '', b[f[0]] || '')) c.push(f[1]); });
      if (c.length) r.push(nom(b) + ': ' + c.join(', '));
    });
    var reg = function (c) { return c.gifts && Object.assign({}, c.gifts, { items: (c.gifts.items || []).map(function (g) { return Object.assign({}, g, { unlockAt: (c.bars[(g.unlockAt || 1) - 1] || {}).qty }); }) }); };
    if (!igual(reg(A), reg(m))) r.push('regalos'); // por piezas: reordenar packs no cuenta como cambiar los regalos
    if (!igual(A.style, m.style)) r.push('colores y estilo');
    if (!igual([!!A.perItem, !!A.noCompare, A.mixLabel || ''], [!!m.perItem, !!m.noCompare, m.mixLabel || ''])) r.push('cómo se muestran los precios');
    return r;
  }
  ONB.resumenAB = resumenAB; ONB.limpiaB = limpiaB;
  function pintarBarraAB() {
    barra.style.display = abModo ? '' : 'none';
    pub.textContent = abModo ? (abModo.t ? 'Guardar variante B' : 'Empezar prueba') : 'Publish'; pub.disabled = false;
    document.getElementById('draftBtn').style.display = abModo ? 'none' : '';
    var s = document.getElementById('setupAB'); if (s) s.style.display = abModo ? 'none' : '';
    if (!abModo) return;
    var d = abModo.d, t = abModo.t, pctB = t ? 100 - (t.split || 50) : 50;
    var nombre = t ? t.nombre : d.name.replace(/ · packs$/, '') + ' — ' + new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
    barra.innerHTML = '<div class="row between" style="gap:12px;flex-wrap:wrap;align-items:flex-start"><div style="flex:1;min-width:260px"><b>⚗ Prueba A/B · ' + esc(d.name) + ' · estás editando la variante B</b>' +
      '<div class="hint" style="margin-top:4px">B empezó como una copia de tu oferta. Cambia lo que quieras: textos, etiquetas, badges, imágenes, pack marcado, orden, quitar un pack, regalos, colores y estilo. ' +
      '<b>Precio:</b> en los packs de 2 o más piezas B puede costar igual o menos que tu oferta (la tienda le pone sola un código de descuento a quien ve B). ' +
      'Las piezas de cada pack y el precio de 1 pieza son los de tu oferta.</div></div>' +
      '<div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end"><label class="hint">Nombre de la prueba<br><input class="input" data-abnombre value="' + esc(nombre) + '" style="width:220px"></label>' +
      '<label class="hint">% que ve B<br><input class="input" data-abpct type="number" min="5" max="95" value="' + pctB + '" style="width:74px"></label>' +
      '<button class="btn sm" data-abvera>Ver A</button>' + (t ? '' : '<button class="btn sm" data-abdespues title="Guarda la variante B en el archivo sin ponerla en marcha">Guardar sin empezar</button>') + '<button class="btn sm" data-absalir>Salir sin guardar</button></div></div>';
  }
  barra.addEventListener('click', function (e) {
    if (!abModo) return;
    if (e.target.closest('[data-abvera]')) { e.stopPropagation(); verCfg(e.target.closest('[data-abvera]'), 'A · tu oferta actual', abModo.d, abModo.d._config); }
    else if (e.target.closest('[data-abdespues]')) guardarB(true);
    else if (e.target.closest('[data-absalir]')) { abModo = null; pintarBarraAB(); go('deals'); renderDeals(); }
  });
  function editarB(d, t) {
    abAbriendo = true;
    try {
      abrir(d._product, d._config); // A pasada por el editor: la referencia para saber qué se cambió
      abModo = { d: d, t: t || null, baseA: bDeEstado(d._product) };
      if (t && t.variantes[1] && t.variantes[1].config) abrir(d._product, cfgDe(d, t.variantes[1]));
    } finally { abAbriendo = false; }
    pintarBarraAB(); renderEditor(); renderPreview();
  }
  // despues = "Guardar sin empezar": queda en el archivo como ejemplo, sin códigos y sin que nadie la vea
  function guardarB(despues) {
    var d = abModo.d, t = abModo.t, A = d._config, qA = A.bars.map(function (b) { return b.qty; }), qs = state.bars.map(function (b) { return Number(b.qty); });
    if (!qs.length || qs.some(function (q, i) { return qA.indexOf(q) < 0 || qs.indexOf(q) !== i; })) {
      toast('En la variante B cada pack debe ser uno de tu oferta (' + qA.join(', ') + ' piezas), sin repetir. Puedes quitar packs, reordenarlos y cambiar todo lo demás.'); return;
    }
    var pr = ONB.preciosDe(d._product);
    if (pr.porPiezas && state.bars.some(function (b) { return b.qty > 1 && b.priceType === 'fixed'; })) {
      toast('Las piezas de este producto cuestan distinto: en cada pack elige Price → "Amount off" o "Percentage off", no "Fixed price".'); return;
    }
    var B = limpiaB(abModo.baseA, bDeEstado(d._product), A), caro = null;
    // Precio propio: solo igual o más barato. El descuento de la oferta vale para todas las visitantes; a B solo se le puede sumar.
    B.bars.forEach(function (b) {
      if (b.off == null && b.pct == null) return;
      var a = A.bars.filter(function (y) { return y.qty === b.qty; })[0], tipo = (b.pct != null) === (a.pct != null);
      var igualA = pr.porPiezas ? tipo && (b.pct != null ? b.pct === a.pct : b.off === (a.off || 0)) : b.price === a.price;
      var menor = pr.porPiezas ? tipo && (b.pct != null ? b.pct > a.pct && b.pct <= 100 : b.off > (a.off || 0)) : b.price > 0 && b.price < a.price;
      if (igualA) ONB.AB_PRECIO.forEach(function (k) { delete b[k]; });
      else if (!menor) caro = caro || { b: b, a: a };
    });
    if (caro) {
      toast('En la variante B el pack de ' + caro.b.qty + ' solo puede costar igual o menos que en tu oferta' + (pr.porPiezas ? ' (mismo tipo de descuento, igual o mayor)' : ' (' + mx(caro.a.price) + ')') +
        '. Para probar un precio más alto: súbelo en tu oferta y deja el precio de hoy en B.'); return;
    }
    var nota = resumenAB(A, B);
    if (!nota.length) { toast('B es igual a A: cambia algo antes de ' + (t ? 'guardar' : 'empezar la prueba')); return; }
    var nombre = barra.querySelector('[data-abnombre]').value.trim() || d.name, pctB = Math.max(5, Math.min(95, Math.round(Number(barra.querySelector('[data-abpct]').value)) || 50));
    var quieta = despues || !!(t && t.fin), viejos = t ? codigosDe(t) : [], nuevos = [], ahora = new Date().toISOString();
    // un regalo nuevo en B también tiene que costar $0 (la caja lo agrega al carrito al desbloquearlo)
    var regalos = ((B.gifts || {}).items || []).filter(function (g) { return g.type === 'product' && g.variantId; }).map(function (g) { return { variant: g.variantId, value: g.value }; });
    pub.disabled = true; pub.textContent = 'Guardando…';
    // en marcha: cada pack con precio propio estrena su código de descuento (los de antes se borran al final)
    return (quieta ? Promise.resolve(B.bars) : ONB.codigosAB(d._product, B.bars)).then(function (bars) {
      B.bars = bars; nuevos = bars.map(function (b) { return b.codeId; }).filter(Boolean);
      var vB = { letra: 'B', nombre: 'B variant', nota: nota.slice(0, 4).join(' · ') + (nota.length > 4 ? '…' : ''), config: B };
      var prueba = t ? Object.assign({}, t, { nombre: nombre, split: 100 - pctB, variantes: [t.variantes[0], vB] })
        : Object.assign({ id: 't' + Date.now().toString(36), nombre: nombre, inicio: ahora, split: 100 - pctB, variantes: [{ letra: 'A', nombre: 'A variant', nota: 'Tu oferta actual' }, vB] }, despues ? { fin: ahora, ganador: '', borrador: true } : {});
      var lista = t ? d._ab.map(function (y) { return y === t ? prueba : y; }) : (d._ab || []).concat(prueba);
      return (regalos.length ? ONB.regalarGratis(regalos) : Promise.resolve()).then(function () { return ONB.guardarAB(d._product.id, lista); }).then(function () {
        d._ab = lista; abModo = null; pintarBarraAB(); go('deals'); verArchivo();
        toast(quieta ? 'Variante B guardada sin empezar: está en "A/B test archive"' : t ? 'Variante B guardada' : 'Prueba A/B en marcha: ' + pctB + '% de las visitantes ve B');
        return ONB.borrarCodigos(viejos);
      }, function (e) { return ONB.borrarCodigos(nuevos).then(function () { throw e; }); });
    }).catch(function (e) { toast('No se pudo guardar la prueba: ' + e.message); pintarBarraAB(); }).then(function () { pub.disabled = false; });
  }
  // el botón del editor (como en Kaching): la prueba parte de la oferta publicada
  document.getElementById('setupAB').onclick = function () {
    var d = actual && deals.filter(function (y) { return y._product && y._product.id === actual.id; })[0];
    if (!d) { toast('Publica la oferta primero: la prueba A/B parte de la oferta publicada'); return; }
    editarB(d, enCurso(d) || null);
  };
  // en la variante B no se editan piezas, precio de 1 pieza, nombre, fechas ni mercados: son de la oferta
  var renderEditorOrig = renderEditor;
  renderEditor = function () {
    renderEditorOrig.apply(this, arguments);
    if (!abModo) return;
    document.querySelectorAll('#v-editor [data-p]').forEach(function (i) {
      var k = i.getAttribute('data-p');
      var m = k.match(/^bars\.(\d+)\.(qty|priceType|value)$/), precio1 = m && m[2] !== 'qty' && Number((state.bars[m[1]] || {}).qty) < 2;
      if (m ? m[2] === 'qty' || precio1 : /^(name|discountName|market|settings\.(startDate|startTime|hasEnd|endDate|noDecimals))$/.test(k)) {
        i.disabled = true; i.title = precio1 ? 'El precio de 1 pieza es el del producto. En la prueba se cambia el de los packs de 2 o más.' : 'En una prueba A/B esto es lo de tu oferta (A)';
      }
    });
  };
  // Escalera de precios (como Kaching): total, precio por pieza, ahorro y "antes → ahora" de cada pack mientras se edita
  function pintarEscalera() {
    var add = document.getElementById('addBar'), caja = document.getElementById('onxEscalera');
    if (!add || !actual || distintos(actual)) { if (caja) caja.remove(); return; }
    if (!caja) { caja = document.createElement('div'); caja.id = 'onxEscalera'; add.parentNode.parentNode.insertBefore(caja, add.parentNode); }
    var cfgOld = {}; try { cfgOld = JSON.parse((actual.metafield || {}).value || '{}'); } catch (e) {}
    var pr = ONB.priceOf(UNIT_PRICE), reg = ONB.registroFijos(actual);
    var r = ONB.revisarPrecios(state.bars.map(function (b) { return { qty: Number(b.qty), price: pr(b) }; }), { unitPrice: UNIT_PRICE, reg: reg, anterior: cfgOld });
    var $f = function (n) { return '$' + Number(n).toLocaleString('es-MX', { maximumFractionDigits: 2 }); };
    var td = 'padding:5px 6px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap';
    caja.innerHTML = '<div style="margin:10px 0;padding:10px;border:1px solid #e3e3e3;border-radius:10px;background:#fafafa;font-size:12px;overflow-x:auto">' +
      '<b style="font-size:13px">Así cobra la tienda</b>' + (reg && reg.activo ? ' <span style="color:#2e7d32">· cada pack es su propio artículo</span>' : '') +
      '<table style="width:100%;border-collapse:collapse;margin-top:6px"><tr style="color:#777"><th style="text-align:left">Pack</th><th style="' + td + '">Total</th><th style="' + td + '">c/u</th><th style="' + td + '">Ahorro</th></tr>' +
      r.filas.map(function (f) {
        return '<tr><td style="padding:5px 6px;border-bottom:1px solid #eee">' + (f.qty === 1 ? '1 pieza' : 'Pack de ' + f.qty) + '</td>' +
          '<td style="' + td + '">' + (f.antes != null && Math.abs(f.antes - f.total) > 0.005 ? '<s style="color:#999">' + $f(f.antes) + '</s> ' : '') + '<b>' + $f(f.total) + '</b></td>' +
          '<td style="' + td + '">' + $f(f.porPieza) + '</td><td style="' + td + '">' + (f.ahorro > 0 ? $f(f.ahorro) + ' (' + Math.round(f.ahorro / (f.total + f.ahorro) * 100) + '%)' : '—') + '</td></tr>';
      }).join('') + '</table>' +
      r.errores.map(function (x) { return '<p style="margin:6px 0 0;color:#c62828">✖ ' + esc(x) + '</p>'; }).join('') +
      r.avisos.map(function (x) { return '<p style="margin:6px 0 0;color:#b26a00">⚠ ' + esc(x) + '</p>'; }).join('') + '</div>';
  }
  var renderPreviewOrig = renderPreview;
  renderPreview = function () { renderPreviewOrig.apply(this, arguments); try { pintarEscalera(); } catch (e) { /* la escalera nunca debe tumbar el editor */ } };
  var ins = document.getElementById('abInsights'); if (ins && ins.closest('label')) ins.closest('label').style.display = 'none'; // interruptor de muestra
  document.addEventListener('click', function (e) { if (pop.style.display === 'block' && (e.target.closest('[data-cerrar]') || (!pop.contains(e.target) && !e.target.closest('[data-abprev], [data-abvera]')))) pop.style.display = 'none'; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') pop.style.display = 'none'; });

  // tabla de ofertas: la flecha de una oferta sin A/B muestra una fila por barra en las mismas columnas, como Kaching
  var renderDealsOrig = renderDeals;
  renderDeals = function () {
    renderDealsOrig();
    if (dealFilter === 'archived') { renderArchivoAB(); return; }
    var cols = TABLE_ORDER.map(function (k) { return COLS.filter(function (c) { return c.k === k; })[0]; }).filter(function (c) { return c && c.on; });
    document.querySelectorAll('#dealRows .notest').forEach(function (n) {
      var tr = n.closest('tr'), fila = tr.previousElementSibling, d = fila && deals[Number(fila.getAttribute('data-edit'))];
      if (!d || !d._barras) return;
      tr.outerHTML = d._barras.map(function (b) {
        return '<tr class="subv"><td class="cb"></td><td></td><td><b>' + esc(b.name) + '</b></td><td></td>' +
          cols.map(function (c) { return '<td class="num">' + (c.k === 'visitors' ? '' : c.v(b)) + '</td>'; }).join('') + '<td></td></tr>';
      }).join('');
    });
    // Acciones de la fila. Las de la maqueta (Duplicate, Schedule, Archive, Delete, el interruptor y la selección en
    // bloque) solo cambiaban la pantalla, no la tienda: se quitan. Quedan Edit y la prueba A/B, que sí son reales.
    document.querySelectorAll('#dealRows tr[data-edit]').forEach(function (tr) {
      var i = tr.getAttribute('data-edit'), d = deals[Number(i)]; if (!d || !d._product) return;
      var corre = enCurso(d), sw = tr.querySelector('[data-toggle]'), sm = tr.querySelector('[data-smart]'), menu = tr.querySelector('.menu'), keb = tr.querySelector('[data-menu]');
      var boton = corre ? '<button class="btn sm" data-verab="' + i + '" title="Ver los números de la prueba en curso">⚗ A/B en curso</button>'
        : '<button class="btn sm" data-smart="' + i + '" title="Clona esta oferta en una variante B y la abre en el editor">⚗ A/B test</button>';
      if (sm) sm.outerHTML = boton; else if (keb) keb.insertAdjacentHTML('afterend', boton);
      if (sw) { sw.disabled = true; sw.style.cursor = 'default'; sw.title = 'Encendido = el producto está activo en Shopify. Se cambia desde Productos.'; }
      // menú ⋮ como el de Kaching, solo con lo que de verdad hace algo en la tienda
      if (menu) menu.innerHTML = '<button data-act="edit"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 16l.8-3.6L13.6 3.6a1.4 1.4 0 012 0l.8.8a1.4 1.4 0 010 2L7.6 15.2 4 16z"/><path d="M12 5.2l2.8 2.8"/></svg>Edit</button>' +
        '<button data-act="ab"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3h4M8.6 3v5L4.4 15a1.4 1.4 0 001.2 2h8.8a1.4 1.4 0 001.2-2l-4.2-7V3"/><path d="M6.6 12h6.8"/></svg>' + (corre ? 'Ver prueba A/B' : 'Set up A/B test') + '</button>' +
        '<button data-act="analytics"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 16V11M8.2 16V4M12.4 16V8M16.6 16v-3"/></svg>Analytics</button>' +
        '<button data-act="dup"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="9" height="9" rx="2"/><path d="M13 7V5.6A1.6 1.6 0 0011.4 4H5.6A1.6 1.6 0 004 5.6v5.8A1.6 1.6 0 005.6 13H7"/></svg>Duplicate</button><hr>' +
        '<button data-act="delete" class="danger"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h12M8 6V4.4h4V6M6 6l.7 9.2a1.2 1.2 0 001.2 1.1h4.2a1.2 1.2 0 001.2-1.1L14 6M8.6 9v4.4M11.4 9v4.4"/></svg>Delete</button>';
    });
    // el menú abierto va debajo de sus tres puntos (o encima si no cabe), siempre dentro de la pantalla
    var abierto = document.querySelector('#dealRows .menu'), k = abierto && abierto.closest('td').querySelector('[data-menu]');
    if (k) { var r = k.getBoundingClientRect(), alto = abierto.offsetHeight;
      var vv = window.visualViewport, tope = vv ? vv.offsetLeft + vv.width : innerWidth, w = abierto.offsetWidth; // lo que se ve (en celular la página es más ancha que la pantalla)
      abierto.style.left = Math.max(8, Math.min(r.left + w + 8 <= tope ? r.left : r.right - w, tope - w - 8)) + 'px';
      abierto.style.top = (r.bottom + alto + 8 > innerHeight ? Math.max(8, r.top - alto - 4) : r.bottom + 4) + 'px'; }
    document.querySelectorAll('#dealRows [data-sel], #selAll').forEach(function (x) { x.style.display = 'none'; });
    $('bulkbar').classList.add('hide');
  };
  // una imagen que no carga (regalo sin foto guardada) deja su recuadro vacío en vez del icono de imagen rota
  document.addEventListener('error', function (e) { if (e.target && e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
  // con el menú abierto, mover la página o la tabla lo cierra (está fijo a la pantalla)
  window.addEventListener('scroll', function (e) { if (menuFor !== null && !(e.target.closest && e.target.closest('.menu'))) { menuFor = null; renderDeals(); } }, true);

  deals.length = 0; renderDeals();
  ONB.loadOrders(60).then(function (o) {
    pedidos = o; calcularResumen(); renderKpis(); metricasOfertas(); renderDeals(); renderPaquetes();
  }).catch(function (e) {
    ONB.fallo('los pedidos', e.message);
    document.getElementById('kpis').innerHTML = '<p style="color:var(--muted)">No se pudieron leer los pedidos.</p>';
  });
  renderPaquetes();
  renderKpis();

  // el menú de Shopify abre ./?v=analytics, etc.
  var v = new URLSearchParams(location.search).get('v');
  if (v && document.getElementById('v-' + v)) go(v);

  var cargadas = cargarOfertas();
  cargadas.then(function () { if (pedidos.length) { metricasOfertas(); renderDeals(); } renderPaquetes(); });
})();
