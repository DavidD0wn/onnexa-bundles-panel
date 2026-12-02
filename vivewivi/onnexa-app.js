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
      renderDeals(); if (typeof renderKpis === 'function') renderKpis();
    }).catch(function (e) { ONB.fallo('las ofertas', e.message); });
  }

  var distintos = function (product) { var ps = product.variants.nodes.map(function (v) { return Number(v.price); }); return ps.some(function (x) { return x !== ps[0]; }); };
  function abrir(product, cfg) {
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
    if (!actual) { toast('Abre o crea una oferta primero'); return; }
    // Publish ya no crea variantes: guarda la caja de ofertas y rehace los descuentos de los paquetes
    var aviso = '¿Publicar la oferta de "' + actual.title + '"?\n\nSe actualizan la caja de ofertas y los descuentos de los paquetes' +
      (actual.variants.nodes.length > 1 ? ' (valen para cualquier modelo)' : '') + '. El producto y sus variantes no se tocan.' +
      (distintos(actual) ? '\n\nSus piezas cuestan distinto: en la tienda la clienta elige las piezas de cada paquete y se le resta el descuento de ese paquete ("Amount off" o "Percentage off").' : '');
    if (!window.confirm(aviso)) return;
    // Visibility → Markets: guarda los países del mercado elegido (All markets = en todos)
    var mk = (window.__mercados || []).filter(function (m) { return m.nombre === state.market; })[0];
    state.paises = mk ? mk.paises.map(function (x) { return x.code; }) : null;
    pub.disabled = true; pub.textContent = 'Publicando…';
    ONB.publish(actual.id, state, function (m) { pub.textContent = m; })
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
        return '<div style="margin-top:16px"><b>' + esc(d._product.title) + '</b>' + tablaPaquetes(d, diasPaq, true) + listaPedidos(d, ini, ahora) + '</div>';
      }).join('') : '<p style="color:var(--muted)">' + (todas.length ? 'Ninguna oferta tuvo pedidos en los últimos ' + diasPaq + ' días.' : 'Todavía no hay ofertas publicadas.') + '</p>') +
      (pedidos.length && lista.length && sin.length ? '<p style="color:var(--muted);margin-top:14px">Sin pedidos en estos ' + diasPaq + ' días: ' + sin.map(function (d) { return esc(corto(d._product.title)); }).join(' · ') + '</p>' : '');
  }
  tarjeta.addEventListener('click', function (e) { var b = e.target.closest('[data-d]'); if (b) { diasPaq = Number(b.getAttribute('data-d')); renderPaquetes(); } });
  /* ------------------------------------------------ pruebas A/B (archivo como Kaching) */
  // Cada oferta guarda sus pruebas en el metafield onnexa.bundle_ab. Los pedidos de una variante traen en la línea
  // _pb_ab = "<id de la prueba>:<letra>"; las visitas de cada variante vienen en variantes[].visitas.
  // Oferta + cambios de la variante B (lo mismo que hace pl-bundle.js en la tienda): solo presentación, nunca precios.
  var CAMPOS_B = ['title', 'subtitle', 'label', 'image', 'badge'];
  function mezclarCfg(base, cambios) {
    var c = JSON.parse(JSON.stringify(base || {}));
    if (!cambios) return c;
    ['title', 'preselected', 'style'].forEach(function (k) { if (cambios[k] != null) c[k] = cambios[k]; });
    (cambios.bars || []).forEach(function (b, i) { var a = (c.bars || [])[i]; if (a) CAMPOS_B.forEach(function (k) { if (k in b) a[k] = b[k]; }); });
    return c;
  }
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
    var tag = t.id + ':', filtro = function (l) { return letra ? l.ab === tag + letra : l.ab.indexOf(tag) === 0; };
    var p = porPaquete(d, ini, fin, filtro), tot = function (k) { return p.filas.reduce(function (a, f) { return a + f[k]; }, 0); };
    // visitantes únicos por variante: los cuenta el dashboard (bundle_stats.ab); si no hay, los de la prueba guardada
    var vs = (t.variantes || []).filter(function (v) { return !letra || v.letra === letra; }), cuenta = (d._stats && d._stats.ab) || {};
    var visDe = function (v) { var n = cuenta[t.id + ':' + v.letra]; return n != null ? n : v.visitas; };
    var vis = vs.some(function (v) { return visDe(v) != null; }) ? vs.reduce(function (a, v) { return a + (visDe(v) || 0); }, 0) : null;
    var total = tot('totalPedidos'), r = { visitors: vis, cost: d.cost, share: [1], atcRate: 0, total: total, added: tot('extra'), aov: p.pedidos ? total / p.pedidos : 0,
      cr: vis ? p.pedidos / vis * 100 : 0, rpv: vis ? total / vis : 0 };
    var bars = mezclarCfg(d._config, cfg).bars || [];
    r._barras = bars.map(function (b) {
      var f = p.filas.filter(function (x) { return x.u === b.qty; })[0] || { pedidos: 0, totalPedidos: 0, extra: 0 };
      return { name: nombreBarra(b), visitors: vis, cost: d.cost, share: [1], atcRate: 0, cr: vis ? f.pedidos / vis * 100 : 0, rpv: vis ? f.totalPedidos / vis : 0,
        aov: f.pedidos ? f.totalPedidos / f.pedidos : 0, added: f.extra, total: f.totalPedidos };
    });
    return r;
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
      var abierta = openRows.has(x.key), m = metricasAB(x.d, t, null);
      var h = '<tr><td class="cb"></td><td><button class="chevbtn ' + (abierta ? 'open' : '') + '" data-expand="' + x.key + '" aria-label="Ver variantes">›</button></td>' +
        '<td style="white-space:nowrap"><b>' + esc(t.nombre || x.d.name) + '</b>' + (t.fin ? '' : '<span class="chip">En curso</span>') + '</td>' +
        '<td style="white-space:nowrap">' + dias + (dias === 1 ? ' day' : ' days') + ' (' + fechaCorta(ini) + '-' + fechaCorta(fin) + ')</td>' + celdas(m) +
        '<td>' + (t.fin && !enCurso(x.d) ? '<button class="btn sm" data-reiniciar="' + x.key + '" style="white-space:nowrap">⟲ Start over</button>' : '') + '</td></tr>';
      if (abierta) (t.variantes || []).forEach(function (v, j) {
        var kv = x.key + '_' + j, vab = openRows.has(kv), mv = metricasAB(x.d, t, v.letra, v.config);
        h += '<tr class="subv"><td class="cb"></td><td></td><td><div class="row nowrap" style="gap:6px"><button class="chevbtn ' + (vab ? 'open' : '') + '" data-expand="' + kv + '" aria-label="Ver paquetes">›</button>' +
          '<span style="white-space:nowrap">' + esc(v.nombre || (v.letra + ' variant')) + '</span><button class="eye" data-abprev="' + x.key + '|' + j + '" title="Ver cómo se ve este bundle">' + LUPA + '</button>' +
          (t.ganador === v.letra ? '<span class="chip" style="background:#cdfee1;color:#0c5132">Winner</span>' : '') + '</div>' +
          (v.nota ? '<span class="sub" style="display:block;margin-left:30px">' + esc(v.nota) + '</span>' : '') + '</td><td></td>' + celdas(mv) +
          '<td>' + (t.fin ? '' : '<button class="btn sm" data-ganadora="' + x.key + '|' + j + '" style="white-space:nowrap">Pick winner</button>') + '</td></tr>';
        if (vab) h += barras(mv);
      });
      return h;
    }).join('') : '<tr><td colspan="' + span + '" style="text-align:center;color:var(--muted);padding:28px">Todavía no hay pruebas A/B. Cuando hagas una, aquí verás cada variante con sus números, la ganadora y la lupa para ver cómo se ve su bundle.</td></tr>';
    $('bulkbar').classList.add('hide');
    return pruebas;
  }
  // lupa: vista previa del bundle de esa variante (el mismo dibujo del editor, con la configuración de la variante)
  var pop = document.createElement('div');
  pop.style.cssText = 'position:fixed;z-index:60;display:none;width:min(430px,92vw);max-height:80vh;overflow:auto;background:#fff;border-radius:14px;box-shadow:0 18px 50px -12px rgba(0,0,0,.35);padding:14px 16px';
  document.body.appendChild(pop);
  function verVariante(btn) {
    var p = btn.getAttribute('data-abprev').split('|'), j = Number(p[1]), m = p[0].match(/^ab(\d+)_(\d+)$/);
    var d = deals[Number(m[1])], t = d._ab[Number(m[2])], v = t.variantes[j];
    pop.innerHTML = '<div class="row between" style="margin-bottom:10px"><b>Preview · ' + esc(v.nombre || v.letra) + '</b><button class="btn sm" data-cerrar>Close</button></div><div class="pb" id="abPrevW"></div>';
    dibujar(document.getElementById('abPrevW'), d, mezclarCfg(d._config, v.config));
    var r = btn.getBoundingClientRect();
    pop.style.display = 'block';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8)) + 'px';
  }
  var enCurso = function (d) { return (d._ab || []).filter(function (t) { return !t.fin; })[0]; };
  var deClave = function (k) { var m = k.match(/^ab(\d+)_(\d+)$/), d = deals[Number(m[1])]; return { d: d, t: d._ab[Number(m[2])] }; };
  function guardarPruebas(d, pruebas, aviso) {
    return ONB.guardarAB(d._product.id, pruebas).then(function () { d._ab = pruebas; toast(aviso); renderDeals(); })
      .catch(function (e) { toast('No se pudo guardar la prueba: ' + e.message); });
  }
  // terminar la prueba con una ganadora; si gana B, su presentación pasa a ser la oferta
  function elegirGanadora(clave) {
    var p = clave.split('|'), x = deClave(p[0]), v = x.t.variantes[Number(p[1])];
    if (!window.confirm('¿Terminar la prueba con "' + (v.nombre || v.letra) + '" como ganadora?' + (v.config ? '\n\nSus títulos, etiquetas y badges pasan a la oferta para todas las clientas.' : ''))) return;
    var pruebas = x.d._ab.map(function (t) { return t === x.t ? Object.assign({}, t, { fin: new Date().toISOString(), ganador: v.letra }) : t; });
    var paso = v.config ? ONB.guardarConfig(x.d._product.id, mezclarCfg(x.d._config, v.config)).then(function () { x.d._config = mezclarCfg(x.d._config, v.config); }) : Promise.resolve();
    paso.then(function () { return guardarPruebas(x.d, pruebas, (v.nombre || v.letra) + ' ganó: la prueba quedó en el archivo'); })
      .catch(function (e) { toast('No se pudo aplicar la ganadora: ' + e.message); });
  }
  // volver a correr una prueba terminada con las mismas variantes
  function reiniciar(clave) {
    var x = deClave(clave);
    if (enCurso(x.d)) { toast('Esta oferta ya tiene una prueba en curso'); return; }
    var nueva = { id: 't' + Date.now().toString(36), nombre: x.t.nombre, inicio: new Date().toISOString(), split: x.t.split || 50,
      variantes: x.t.variantes.map(function (v) { return { letra: v.letra, nombre: v.nombre, nota: v.nota, config: v.config }; }) };
    guardarPruebas(x.d, x.d._ab.concat(nueva), 'Prueba reiniciada: 50% ve A y 50% ve B');
  }
  document.getElementById('dealRows').addEventListener('click', function (e) {
    var b = e.target.closest('[data-abprev], [data-ganadora], [data-reiniciar], [data-smart]'); if (!b) return;
    if (b.hasAttribute('data-smart')) { var d = deals[Number(b.getAttribute('data-smart'))]; if (!d || !d._product) return; e.stopImmediatePropagation(); e.preventDefault(); abrirNuevaPrueba(d); return; }
    e.stopImmediatePropagation(); e.preventDefault();
    if (b.hasAttribute('data-abprev')) verVariante(b);
    else if (b.hasAttribute('data-ganadora')) elegirGanadora(b.getAttribute('data-ganadora'));
    else reiniciar(b.getAttribute('data-reiniciar'));
  }, true);

  /* "Smart test": crear la prueba. A = la oferta tal cual; B = lo que se cambie aquí (solo presentación). */
  var modal = document.createElement('div'); modal.className = 'modal'; modal.id = 'nuevaAB';
  document.body.appendChild(modal);
  // mismos campos que el editor de la maqueta (.field input)
  var estilo = document.createElement('style');
  estilo.textContent = '#nuevaAB .box{background:#fff}#nuevaAB .input{border:1px solid #8a8a8a55;border-radius:8px;padding:7px 9px;background:#fff;outline:none;min-width:0;margin-top:3px}' +
    '#nuevaAB .input:focus{border-color:#303030;box-shadow:0 0 0 1px #303030}#nuevaAB label.hint{font-size:12px;font-weight:500;color:var(--ink)}';
  document.head.appendChild(estilo);
  function abrirNuevaPrueba(d) {
    var corriendo = enCurso(d);
    if (corriendo) { toast('Esta oferta ya tiene una prueba en curso: la ves en "A/B test archive"'); return; }
    var c = d._config, bars = c.bars || [], campo = function (id, val, ph) { return '<input class="input" data-b="' + id + '" value="' + esc(val || '') + '" placeholder="' + esc(ph || '') + '" style="width:100%">'; };
    modal.innerHTML = '<div class="box" style="max-width:1000px;width:96vw;max-height:92vh;overflow:auto">' +
      '<div class="row between"><div><h2 style="font-size:18px">Nueva prueba A/B · ' + esc(d.name) + '</h2>' +
      '<div class="hint">A = tu oferta como está hoy. B = lo que cambies abajo. La mitad de las visitantes ve A y la otra mitad B, y cada una ve siempre la misma.</div></div><button class="btn sm" data-x>Cancelar</button></div>' +
      '<p class="hint" style="background:#fff8e6;border-radius:8px;padding:8px 10px;margin:10px 0">El precio no se puede probar: en el plan Basic de Shopify el precio de cada pack lo pone un descuento automático igual para todas. Sí puedes probar títulos, etiquetas, badges, qué paquete viene marcado y el título del bloque.</p>' +
      '<div style="display:grid;grid-template-columns:minmax(280px,1fr) minmax(280px,1fr) minmax(280px,1fr);gap:16px;align-items:start">' +
        '<div><label class="hint">Nombre de la prueba</label>' + campo('nombre', d.name.replace(/ · packs$/, '') + ' — ' + new Date().toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })) +
        '<label class="hint" style="display:block;margin-top:10px">Título del bloque (B)</label>' + campo('title', c.title) +
        '<label class="hint" style="display:block;margin-top:10px">Paquete marcado al abrir (B)</label><select class="input" data-b="preselected" style="width:100%">' +
          bars.map(function (b, i) { return '<option value="' + i + '"' + (i === (c.preselected || 0) ? ' selected' : '') + '>' + esc(nombreBarra(b)) + '</option>'; }).join('') + '</select>' +
        bars.map(function (b, i) { return '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee"><b>' + esc(b.title || ('Barra ' + (i + 1))) + '</b>' +
          '<label class="hint" style="display:block;margin-top:6px">Título</label>' + campo('bars.' + i + '.title', b.title) +
          '<label class="hint" style="display:block;margin-top:6px">Etiqueta</label>' + campo('bars.' + i + '.label', b.label) +
          '<label class="hint" style="display:block;margin-top:6px">Badge (vacío = sin badge)</label>' + campo('bars.' + i + '.badge', b.badge) + '</div>'; }).join('') + '</div>' +
        '<div><b>A · como está hoy</b><div class="pb" id="nabA" style="margin-top:8px"></div></div>' +
        '<div><b>B · con tus cambios</b><div class="pb" id="nabB" style="margin-top:8px"></div></div>' +
      '</div><div class="row" style="justify-content:flex-end;gap:8px;margin-top:16px"><button class="btn" data-x>Cancelar</button><button class="btn dark" data-empezar>Empezar prueba</button></div></div>';
    var leerB = function () {
      var b = { bars: bars.map(function () { return {}; }) };
      modal.querySelectorAll('[data-b]').forEach(function (el) {
        var k = el.getAttribute('data-b'); if (k === 'nombre') return;
        var m = k.match(/^bars\.(\d+)\.(\w+)$/), val = k === 'preselected' ? Number(el.value) : el.value.trim();
        if (m) b.bars[Number(m[1])][m[2]] = val; else b[k] = val;
      });
      return b;
    };
    var pintar = function () { dibujar(document.getElementById('nabA'), d, c); dibujar(document.getElementById('nabB'), d, mezclarCfg(c, leerB())); };
    modal.oninput = pintar; modal.onchange = pintar;
    modal.onclick = function (e) {
      if (e.target === modal || e.target.closest('[data-x]')) { modal.classList.remove('open'); return; }
      if (!e.target.closest('[data-empezar]')) return;
      var b = leerB(), cambios = [];
      if ((b.title || '') !== (c.title || '')) cambios.push('título del bloque');
      if (b.preselected !== (c.preselected || 0)) cambios.push('marca ' + nombreBarra(bars[b.preselected]));
      bars.forEach(function (x, i) { CAMPOS_B.forEach(function (k) { if (k in b.bars[i] && (b.bars[i][k] || '') !== (x[k] || '')) cambios.push((x.title || 'barra ' + (i + 1)) + ': ' + k); }); });
      if (!cambios.length) { toast('B es igual a A: cambia algo antes de empezar'); return; }
      var nombre = modal.querySelector('[data-b="nombre"]').value.trim() || d.name;
      var prueba = { id: 't' + Date.now().toString(36), nombre: nombre, inicio: new Date().toISOString(), split: 50,
        variantes: [{ letra: 'A', nombre: 'A variant', nota: 'Actual' }, { letra: 'B', nombre: 'B variant', nota: cambios.slice(0, 3).join(' · ') + (cambios.length > 3 ? '…' : ''), config: b }] };
      modal.classList.remove('open');
      guardarPruebas(d, (d._ab || []).concat(prueba), 'Prueba A/B en marcha: la mitad de las visitantes ve B').then(function () { dealFilter = 'archived'; document.querySelectorAll('[data-f]').forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-f') === 'archived'); }); renderDeals(); });
    };
    modal.classList.add('open'); pintar();
  }
  document.addEventListener('click', function (e) { if (pop.style.display === 'block' && (e.target.closest('[data-cerrar]') || (!pop.contains(e.target) && !e.target.closest('[data-abprev]')))) pop.style.display = 'none'; });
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
  };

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
