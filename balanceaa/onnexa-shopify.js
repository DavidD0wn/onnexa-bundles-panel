/* =============================================================================
   onnexa-shopify.js — lo que la app escribe en Shopify (sin servidor propio).
   Una oferta = 1 producto de UNA variante con:
     · metafield onnexa.bundle (json) → lo lee el bloque "Packs" del theme Onnexa; cada pack = qty unidades
     · descuentos automáticos por cantidad que fijan el precio de cada pack (las ventas quedan por unidad)
     · regalos = variante "Regalo del pack" ($0, valor tachado) del producto REAL, que sigue a la venta con su
       precio; el bloque la agrega al desbloquear el pack. No se usa BXGY porque un producto dentro de un BXGY
       no admite otro descuento de producto fuera de Shopify Plus (probado en Vive Wivi el 10-dic)
   gql(query, variables) lo pone quien carga el archivo: App Bridge en el admin,
   el proxy local en desarrollo, o Node en las pruebas.
   ========================================================================== */
(function (root) {
  'use strict';
  var NS = 'onnexa', KEY = 'bundle', OPT = 'Paquete';
  var ONB = { gql: null };

  function q(query, variables) {
    return ONB.gql(query, variables || {}).then(function (r) {
      if (r.errors) throw new Error(r.errors.map(function (e) { return e.message; }).join(' · '));
      return r.data;
    });
  }
  function errs(res) {
    var ue = res && res.userErrors;
    if (ue && ue.length) throw new Error(ue.map(function (e) { return (e.field ? e.field.join('.') + ': ' : '') + e.message; }).join(' · '));
    return res;
  }
  var gid = function (type, id) { return String(id).indexOf('gid://') === 0 ? String(id) : 'gid://shopify/' + type + '/' + id; };
  var num = function (g) { return Number(String(g).split('/').pop()); };
  var packName = function (qty) { return qty === 1 ? '1 pieza' : qty + ' piezas'; };

  /* ------------------------------------------------------------ lectura */
  var PRODUCT = 'id title handle status featuredMedia { preview { image { url } } } media(first: 50) { nodes { preview { image { url } } } } ' +
    'options { id name values } ' +
    'variants(first: 100) { nodes { id title price compareAtPrice sku inventoryPolicy selectedOptions { name value } inventoryItem { tracked } image { url } } } ' +
    'metafield(namespace: "' + NS + '", key: "' + KEY + '") { value updatedAt } ' +
    // visitas/elecciones/carrito por día y paquete: lo escribe cada hora el dashboard de Onnexa
    'stats: metafield(namespace: "' + NS + '", key: "bundle_stats") { value } ' +
    // pruebas A/B de la oferta: [{ id, nombre, inicio, fin, ganador, variantes: [{ letra, nombre, nota, config, visitas }] }]
    'ab: metafield(namespace: "' + NS + '", key: "bundle_ab") { value } ' +
    // paquetes fijos "Pack de N" (theme-propio/packs-fijos.js): { activo, packs: { "2": { id, price } } }
    'fijos: metafield(namespace: "' + NS + '", key: "bundle_fijos") { value }';

  // shortcut: lee hasta 250 productos sin paginar; las tiendas tienen ~20, paginar si pasan de 250
  ONB.listDeals = function () {
    return q('{ products(first: 250, sortKey: UPDATED_AT, reverse: true, query: "-tag:pack-fijo") { nodes { ' + PRODUCT + ' } } }').then(function (d) {
      return d.products.nodes.filter(function (p) { return p.metafield; }).map(function (p) {
        var cfg = {}; try { cfg = JSON.parse(p.metafield.value); } catch (e) {}
        return { product: p, config: cfg };
      });
    });
  };
  // Mercados de Shopify (Configuración → Mercados). Sin el permiso read_markets: solo la moneda de la tienda.
  ONB.mercados = function () {
    return q('{ shop { currencyCode } markets(first: 20) { nodes { name enabled primary currencySettings { baseCurrency { currencyCode } } regions(first: 250) { nodes { name ... on MarketRegionCountry { code } } } } } }').then(function (d) {
      return d.markets.nodes.filter(function (m) { return m.enabled; }).map(function (m) {
        return { nombre: m.name, principal: m.primary, moneda: (m.currencySettings && m.currencySettings.baseCurrency.currencyCode) || d.shop.currencyCode,
          paises: m.regions.nodes.map(function (x) { return { code: x.code, nombre: x.name }; }).filter(function (x) { return x.code; }) };
      });
    }).catch(function () {
      return q('{ shop { currencyCode } }').then(function (d) { return [{ nombre: 'Mexico', principal: true, moneda: d.shop.currencyCode, paises: [{ code: 'MX', nombre: 'Mexico' }] }]; });
    });
  };
  // precio de una variante en un país (con la conversión y redondeo de Shopify Markets)
  ONB.precioLocal = function (variantId, pais) {
    return q('query($id: ID!, $c: CountryCode!) { productVariant(id: $id) { price contextualPricing(context: { country: $c }) { price { amount currencyCode } } } }', { id: variantId, c: pais })
      .then(function (d) { var v = d.productVariant; return { base: Number(v.price), local: Number(v.contextualPricing.price.amount), moneda: v.contextualPricing.price.currencyCode }; });
  };
  ONB.getProduct = function (id) {
    return q('query($id: ID!) { product(id: $id) { ' + PRODUCT + ' } }', { id: gid('Product', id) }).then(function (d) {
      if (!d.product) throw new Error('No encontré el producto ' + id);
      // la variante "Regalo del pack" ($0) no es una pieza a la venta: fuera de precios, barras y panel
      d.product.variants.nodes = d.product.variants.nodes.filter(function (v) { return v.title !== REGALO; });
      return d.product;
    });
  };

  /* ------------------------------------------------- pedidos (métricas) */
  // Una línea es "de pack" si la marcó el bloque Onnexa (_pb_bar / _pb_deal) o Kaching (__kaching_bundles).
  // shortcut: hasta 1,000 pedidos; Shopify sin read_all_orders solo deja ver 60 días.
  ONB.loadOrders = function (days) {
    var desde = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10), todos = [];
    var pagina = function (cursor, n) {
      return q('query($c: String, $q: String) { shop { timezoneOffsetMinutes } orders(first: 100, after: $c, query: $q, sortKey: CREATED_AT) { pageInfo { hasNextPage endCursor } nodes { id name createdAt cancelledAt discountCodes displayFinancialStatus customAttributes { key value } ' +
        'currentTotalPriceSet { shopMoney { amount } } lineItems(first: 25) { nodes { quantity variantTitle originalTotalSet { shopMoney { amount } } discountAllocations { allocatedAmountSet { shopMoney { amount } } } customAttributes { key value } product { id } lineItemGroup { title } } } } } }',
        { c: cursor, q: 'created_at:>=' + desde }).then(function (d) {
          ONB.offsetMin = d.shop.timezoneOffsetMinutes; // los períodos del panel van en días de la tienda
          d.orders.nodes.forEach(function (o) {
            if (o.cancelledAt) return;
            // 12-dic: la prueba A/B también viaja en el pedido (_pb_ab_<prueba>): las piezas de un pack fijo pierden _pb_ab
            var abPedido = (o.customAttributes || []).filter(function (a) { return a.key.indexOf('_pb_ab_') === 0; }).map(function (a) { return a.value; }).join(',');
            var lineas = o.lineItems.nodes.map(function (l) {
              var at = {}; (l.customAttributes || []).forEach(function (a) { at[a.key] = a.value; });
              var kb = at.__kaching_bundles || '';
              // neto = precio original − todas las asignaciones de descuento. No usar discountedTotal: en los packs de Onnexa
              // ya viene con el descuento aplicado y en los de Kaching no, así que restar ahí lo contaba doble (2 piezas a $400).
              var desc = (l.discountAllocations || []).reduce(function (a, x) { return a + Number(x.allocatedAmountSet.shopMoney.amount); }, 0);
              // piezas reales: en el esquema viejo el pack era una variante "2 piezas"/"3 piezas" con cantidad 1
              var m = String(l.variantTitle || '').match(/(\d+)\s*piezas?/i), piezas = (m ? Number(m[1]) : 1) * l.quantity;
              return { qty: l.quantity, piezas: piezas, ab: at._pb_ab || (l.lineItemGroup ? abPedido : ''), total: Number(l.originalTotalSet.shopMoney.amount) - desc, product: l.product && l.product.id,
                // paquete fijo (12-dic): Shopify entrega sus piezas sin las propiedades del carrito, pero con lineItemGroup "Pack de N · …"
                pack: !!(at._pb_bar || at._pb_deal || l.lineItemGroup || (kb && kb.indexOf('"gift"') < 0)) && piezas > 1, gift: !!(at._pb_gift || kb.indexOf('"gift"') >= 0) };
            });
            todos.push({ id: o.id, name: o.name, codigos: o.discountCodes || [], pago: o.displayFinancialStatus, t: new Date(o.createdAt).getTime(), total: Number(o.currentTotalPriceSet.shopMoney.amount), lineas: lineas, pack: lineas.some(function (l) { return l.pack; }) });
          });
          if (d.orders.pageInfo.hasNextPage && n < 10) return pagina(d.orders.pageInfo.endCursor, n + 1);
          return todos;
        });
    };
    return pagina(null, 1);
  };

  /* ------------------------------------------- estado del panel ↔ metafield */
  // state = el objeto del editor (mismo formato que la maqueta aprobada)
  ONB.configFromState = function (state, ctx) {
    var colors = Object.assign({}, state.style.colors);
    var badge = (state.on.badges && state.badges[0]) || {};
    colors.badgeBg = badge.bg || colors.labelBg; colors.badgeText = badge.color || colors.labelText;
    var bars = state.bars.map(function (b, i) {
      var bd = state.on.badges && state.badges.filter(function (x) { return x.bar === i; })[0];
      var out = { qty: b.qty, price: ctx.priceOf(b), title: b.title, subtitle: b.subtitle, label: b.label, image: b.img };
      var vid = ctx.variantOf(b.qty); if (vid) out.variantId = vid;
      // piezas con precios distintos: el bloque suma las piezas que elige la clienta y resta esto (monto fijo o %)
      if (ctx.porPiezas) { if (b.priceType === 'percent') out.pct = Number(b.value) || 0; else out.off = b.priceType === 'amount' ? Number(b.value) || 0 : 0; }
      // siempre: cuánto descuenta el paquete (= el descuento automático que se crea). Con esto la caja de la tienda
      // calcula como el carrito aunque después cambie el precio del producto o se venda en otro país.
      else if (ctx.unitPrice) out.off = Math.max(0, Math.round((ctx.unitPrice * b.qty - out.price) * 100) / 100); // 1 pieza también puede llevar descuento (como Kaching)
      if (bd && bd.text) out.badge = bd.text;
      if (b.soldOut) out.soldOut = true;
      return out;
    });
    // un regalo de producto sin producto elegido no se publica (mandaría "undefined" al carrito)
    var items = state.on.gifts ? state.gifts.items.filter(function (g) { return g.type === 'shipping' || g.variant; }).map(function (g) {
      // la imagen del camión del panel (data:) no se publica: la tienda pone el ícono del tema en su color
      var base = { type: g.type, unlockAt: g.unlockAt, label: g.label, lockedTitle: g.locked, image: g.img && g.img.indexOf('data:') !== 0 ? g.img : undefined };
      if (g.type === 'shipping') return Object.assign(base, { title: g.title });
      return Object.assign(base, { variantId: g.variant, value: g.value, title: (g.title || '').indexOf('{{') >= 0 ? g.product : g.title });
    }) : [];
    return {
      dealId: ctx.dealId, name: state.name, locale: 'es-MX', decimals: state.settings.noDecimals ? 0 : 2,
      variantId: (bars[0] && bars[0].variantId) || undefined, unitCompareAt: ctx.unitCompare,
      title: state.blockTitle, preselected: state.preselected, bars: bars,
      // Settings → Variants / Pricing / Active dates (los lee el bloque de la tienda)
      discountName: state.discountName || undefined, mixLabel: state.mixLabel || undefined, perItem: !!state.settings.perItem || undefined, noCompare: state.settings.compareAt === false || undefined,
      start: fechas(state).start, end: fechas(state).end,
      gifts: { title: state.gifts.title, subtitle: state.gifts.subtitle || undefined, items: items,
        // opciones de Kaching: ocultar hasta desbloquear, etiqueta y portada en las bloqueadas, sumar al precio tachado
        hideLocked: !!state.gifts.hideLocked, lockedLabels: state.gifts.lockedLabels !== false,
        lockedImage: state.gifts.lockedImage !== false, inCompare: !!state.gifts.inCompare },
      style: { radius: state.style.radius, spacing: state.style.spacing, imageSize: 42, colors: colors, fonts: state.style.fonts },
      discounts: ctx.discounts || {},
      // Visibility → Markets: el bloque de la tienda solo se muestra en estos países (sin lista = en todos)
      market: state.market, paises: state.paises && state.paises.length ? state.paises : undefined
    };
  };
  // Active dates (hora de México, GMT-6 como dice el panel) → ISO; sin fecha de fin = sin fin
  function fechas(state) {
    if (state._fechas) return state._fechas;
    var st = state.settings || {}, iso = function (d, t) { var x = new Date(d + 'T' + (t || '00:00') + ':00-06:00'); return isNaN(x) ? undefined : x.toISOString(); };
    return { start: st.startDate ? iso(st.startDate, st.startTime) : undefined, end: st.hasEnd && st.endDate ? iso(st.endDate, '23:59') : undefined };
  }
  ONB.fechas = fechas;
  // vuelve a llenar el editor con una oferta guardada (lo que no viene se queda como estaba)
  // product (opcional): con piezas de un solo precio, los paquetes se abren como "Fixed price" (el total que ve la clienta)
  ONB.applyConfig = function (state, cfg, product) {
    var ps = product ? product.variants.nodes.map(function (v) { return Number(v.price); }) : null;
    var unPrecio = ps && ps.every(function (x) { return x === ps[0]; });
    if (!cfg || !cfg.bars) return state;
    state.name = cfg.name || state.name;
    state.market = cfg.market || 'All markets'; state.paises = cfg.paises || null;
    state.blockTitle = cfg.title || state.blockTitle;
    state.preselected = cfg.preselected != null ? cfg.preselected : state.preselected;
    state.mixLabel = cfg.mixLabel || ''; state.discountName = cfg.discountName || ''; state.thumb = cfg.thumb || '';
    state.settings.perItem = !!cfg.perItem; state.settings.compareAt = !cfg.noCompare; state.settings.noDecimals = cfg.decimals === 0;
    var mx = function (iso) { var d = new Date(Date.parse(iso) - 6 * 36e5).toISOString(); return [d.slice(0, 10), d.slice(11, 16)]; };
    if (cfg.start) { var a = mx(cfg.start); state.settings.startDate = a[0]; state.settings.startTime = a[1]; }
    state.settings.hasEnd = !!cfg.end; if (cfg.end) state.settings.endDate = mx(cfg.end)[0];
    state.bars = cfg.bars.map(function (b) {
      // ofertas por piezas: se abren como "Amount off" / "Percentage off" (así se ven y se editan en el panel)
      var tipo = b.pct != null ? ['percent', b.pct] : b.off != null && !unPrecio ? (b.off ? ['amount', b.off] : ['default', 0]) : ['fixed', b.price];
      return { qty: b.qty, priceType: tipo[0], value: tipo[1], title: b.title, subtitle: b.subtitle, label: b.label, qtySelector: false, soldOut: !!b.soldOut, img: b.image };
    });
    var badges = [];
    cfg.bars.forEach(function (b, i) { if (b.badge) badges.push({ bar: i, style: 'simple', text: b.badge, size: 12, color: (cfg.style && cfg.style.colors.badgeText) || '#ffffff', bg: (cfg.style && cfg.style.colors.badgeBg) || '#c9a08f' }); });
    state.badges = badges; state.on.badges = badges.length > 0;
    if (cfg.gifts) {
      state.on.gifts = (cfg.gifts.items || []).length > 0;
      state.gifts.title = cfg.gifts.title; state.gifts.subtitle = cfg.gifts.subtitle || '';
      state.gifts.hideLocked = !!cfg.gifts.hideLocked; state.gifts.lockedLabels = cfg.gifts.lockedLabels !== false;
      state.gifts.lockedImage = cfg.gifts.lockedImage !== false; state.gifts.inCompare = !!cfg.gifts.inCompare;
      state.gifts.items = (cfg.gifts.items || []).map(function (g) {
        return { type: g.type, product: g.title, value: g.value, variant: g.variantId, unlockAt: g.unlockAt, only: false, qty: 1, label: g.label, crossed: g.type === 'product' ? '{{original_total}}' : '', title: g.title, locked: g.lockedTitle, img: g.image, subsOnly: false, excludeRates: false };
      });
    }
    if (cfg.style) {
      state.style.radius = cfg.style.radius; state.style.spacing = cfg.style.spacing;
      Object.assign(state.style.colors, cfg.style.colors || {});
      if (cfg.style.fonts) Object.assign(state.style.fonts, cfg.style.fonts);
    }
    return state;
  };

  /* -------------------------------------------------------------- publicar */
  // log(msg) recibe cada paso, para mostrarlo en el panel.
  // El producto conserva UNA variante: cada pack es "qty unidades" de esa variante y el precio del pack
  // lo hacen descuentos automáticos por cantidad (así las ventas se registran por unidad, como con Kaching).
  // Pruebas A/B: la lista completa vive en el metafield onnexa.bundle_ab del producto (la lee el widget del theme).
  ONB.guardarAB = function (productId, pruebas) {
    return q('mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }',
      { m: [{ ownerId: gid('Product', productId), namespace: NS, key: 'bundle_ab', type: 'json', value: JSON.stringify(pruebas) }] }).then(function (d) { errs(d.metafieldsSet); });
  };
  // Variante B de una prueba = una copia COMPLETA de la oferta, editada en el editor. Lo que Shopify cobra (precio,
  // descuento, piezas y variante de cada pack) siempre es lo de la oferta A, porque los descuentos automáticos valen
  // para todas las visitantes. B puede quitar o reordenar packs y cambiar todo lo demás. pl-bundle.js hace esta
  // misma mezcla en la tienda: si cambias una, cambia la otra.
  ONB.AB_PACK = ['price', 'off', 'pct', 'variantId', 'compareAt'];
  // Excepción: un pack de B de 2+ piezas con código (code) puede traer su propio descuento (off o pct), siempre MAYOR que el de A.
  // Lo cobra un código de descuento que la tienda pone en el carrito de quien ve B (Shopify aplica el mejor descuento).
  ONB.AB_PRECIO = ['price', 'off', 'pct'];
  ONB.AB_B = ['title', 'preselected', 'gifts', 'style', 'perItem', 'noCompare', 'mixLabel'];
  ONB.varianteAB = function (A, B, sinCodigo) {
    var c = JSON.parse(JSON.stringify(A || {})); if (!B || !B.bars) return c;
    var porQty = {}; (c.bars || []).forEach(function (b) { porQty[b.qty] = b; });
    var bars = B.bars.map(function (b) {
      var a = porQty[b.qty]; if (!a) return null;
      var n = JSON.parse(JSON.stringify(b));
      var propio = b.qty > 1 && !!(b.code || sinCodigo) && (b.off != null || b.pct != null);
      ONB.AB_PACK.forEach(function (k) { if (propio && ONB.AB_PRECIO.indexOf(k) >= 0) return; if (a[k] != null) n[k] = a[k]; else delete n[k]; });
      if (!propio) { delete n.code; delete n.codeId; }
      return n;
    }).filter(Boolean);
    if (!bars.length) return c;
    c.bars = bars;
    ONB.AB_B.forEach(function (k) { if (B[k] !== undefined) c[k] = JSON.parse(JSON.stringify(B[k])); else delete c[k]; });
    c.preselected = Math.max(0, Math.min(c.preselected || 0, bars.length - 1));
    // regalos: su umbral viene en piezas (unlockQty). Se liga al pack más chico de B que lo alcance; si ninguno llega, B no lo ofrece.
    if (c.gifts && c.gifts.items) c.gifts.items = c.gifts.items.filter(function (g) {
      if (g.unlockQty == null) { g.unlockAt = Math.max(1, Math.min(g.unlockAt || 1, bars.length)); return true; }
      var mejor = -1; bars.forEach(function (b, i) { if (b.qty >= g.unlockQty && (mejor < 0 || b.qty < bars[mejor].qty)) mejor = i; });
      if (mejor < 0) return false;
      g.unlockAt = mejor + 1; delete g.unlockQty; return true;
    });
    return c;
  };
  ONB.regalarGratis = function (regalos) { return regalarGratis(regalos); };
  // Delete del menú: quita la oferta del producto. Primero deja respaldo en onnexa.bundle_anterior, luego borra la caja
  // (onnexa.bundle) y al final sus descuentos por cantidad. El producto, sus variantes y los regalos no se tocan.
  ONB.borrarOferta = function (productId, cfg) {
    var id = gid('Product', productId);
    return q('mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }',
      { m: [{ ownerId: id, namespace: NS, key: 'bundle_anterior', type: 'json', value: JSON.stringify({ guardado: new Date().toISOString(), borrada: true, config: cfg }) }] })
      .then(function (d) { errs(d.metafieldsSet); return q('mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { field message } } }', { m: [{ ownerId: id, namespace: NS, key: KEY }] }); })
      .then(function (d) { errs(d.metafieldsDelete); return Promise.all(Object.keys(cfg.discounts || {}).map(function (k) {
        return q('mutation($id: ID!) { discountAutomaticDelete(id: $id) { userErrors { field message } } }', { id: cfg.discounts[k] }).catch(function () { /* ya no existía */ });
      })); });
  };
  ONB.priceOf = function (unitPrice) {
    return function (b) { return b.priceType === 'fixed' ? Number(b.value) : b.priceType === 'percent' ? Math.round(unitPrice * b.qty * (1 - b.value / 100)) : b.priceType === 'amount' ? Math.max(0, unitPrice * b.qty - b.value) : unitPrice * b.qty; };
  };
  // precios del producto como los usa Publish: unidad = 1ª variante; porPiezas = variantes de precios distintos
  ONB.preciosDe = function (p) {
    var ps = p.variants.nodes.map(function (v) { return Number(v.price); });
    return { unitPrice: ps[0], porPiezas: ps.some(function (x) { return x !== ps[0]; }), priceOf: ONB.priceOf(ps[0]) };
  };
  // Variante B con precio propio: un código de descuento por pack, con el mismo alcance y forma que el automático de la oferta.
  // Devuelve los packs con code/codeId. La clienta ve el código en carrito y pago: por eso se llama PACK2-XXXXXX.
  ONB.codigosAB = function (p, bars) {
    var multi = p.variants.nodes.length > 1, base = p.variants.nodes[0], paso = Promise.resolve(), hechos = [];
    var out = bars.map(function (b) { var n = Object.assign({}, b); delete n.code; delete n.codeId; return n; });
    out.forEach(function (b) {
      if (!(b.qty > 1 && (b.off != null || b.pct != null))) return;
      paso = paso.then(function () {
        var code = 'PACK' + b.qty + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();
        return q('mutation($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message } } }', { d: {
          title: 'Prueba A/B · pack de ' + b.qty + ' · ' + p.title.slice(0, 60), code: code, startsAt: new Date().toISOString(), customerSelection: { all: true },
          combinesWith: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true },
          minimumRequirement: { quantity: { greaterThanOrEqualToQuantity: String(b.qty) } },
          customerGets: { value: b.pct != null ? { percentage: b.pct / 100 } : { discountAmount: { amount: Number(b.off).toFixed(2), appliesOnEachItem: false } },
            items: { products: multi ? { productsToAdd: [p.id] } : { productVariantsToAdd: [base.id] } } }
        } }).then(function (d) { errs(d.discountCodeBasicCreate); b.code = code; b.codeId = d.discountCodeBasicCreate.codeDiscountNode.id; hechos.push(b.codeId); });
      });
    });
    return paso.then(function () { return out; }, function (e) { return ONB.borrarCodigos(hechos).then(function () { throw e; }); });
  };
  ONB.borrarCodigos = function (ids) {
    return Promise.all((ids || []).map(function (id) { return q('mutation($id: ID!) { discountCodeDelete(id: $id) { userErrors { message } } }', { id: id }).catch(function () { /* ya no existía */ }); }));
  };
  // Gana una B con precio propio: los descuentos automáticos de la oferta se rehacen con sus precios (igual que un Publish).
  ONB.descuentosDe = function (p, cfg, log) {
    var rg = ONB.registroFijos(p);
    if (rg && rg.activo) return Promise.resolve(cfg.discounts || {}); // con paquetes fijos no hay descuentos por cantidad (12-dic)
    var pr = ONB.preciosDe(p);
    var state = { name: cfg.name, discountName: cfg.discountName, on: { gifts: false }, gifts: { items: [] }, _fechas: { start: cfg.start, end: cfg.end },
      bars: cfg.bars.map(function (b) { return { qty: b.qty, title: b.title, priceType: b.pct != null ? 'percent' : 'amount', value: b.pct != null ? b.pct : b.off != null ? b.off : pr.unitPrice * b.qty - b.price }; }) };
    return sincronizarDescuentos(p, state, p.variants.nodes[0], pr.unitPrice, pr.priceOf, cfg.discounts || {}, log || function () {}, p.variants.nodes.length > 1, pr.porPiezas);
  };
  // Ganadora B: pasa a ser la oferta (precios, piezas y variante no cambian; no hay que tocar descuentos).
  // anterior (opcional): la oferta que se reemplaza; queda de respaldo en onnexa.bundle_anterior (la tienda no lo lee)
  ONB.guardarConfig = function (productId, cfg, anterior) {
    var m = [{ ownerId: gid('Product', productId), namespace: NS, key: KEY, type: 'json', value: JSON.stringify(cfg) }];
    if (anterior) m.push({ ownerId: gid('Product', productId), namespace: NS, key: 'bundle_anterior', type: 'json', value: JSON.stringify({ guardado: new Date().toISOString(), config: anterior }) });
    return q('mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }', { m: m }).then(function (d) { errs(d.metafieldsSet); });
  };

  ONB.publish = function (productId, state, log) {
    log = log || function () {};
    var p, cfgOld = {}, base, unitPrice, unitCompare, porPiezas = false;
    return ONB.getProduct(productId).then(function (prod) {
      p = prod;
      try { cfgOld = JSON.parse((p.metafield || {}).value || '{}'); } catch (e) {}
      var opts = p.options.map(function (o) { return o.name; });
      if (opts.length === 1 && opts[0] === OPT) return quitarVariantesPack(p, log).then(function (pp) { p = pp; });
      // con modelos (Oso/Conejo…): el pack cuenta piezas de CUALQUIER modelo. Si cuestan distinto (51/81/123 piezas),
      // cada pieza se elige en la caja y el paquete solo puede restar un monto fijo o un % (un "precio total" no cuadra)
      var precios = p.variants.nodes.map(function (v) { return Number(v.price); });
      porPiezas = precios.some(function (x) { return x !== precios[0]; });
      var malas = porPiezas ? state.bars.filter(function (b) { return b.qty > 1 && b.priceType === 'fixed'; }) : [];
      if (malas.length) throw new Error('"' + p.title + '" tiene piezas de precios distintos (' + p.variants.nodes.map(function (v) { return v.title + ' $' + Number(v.price); }).join(', ') +
        '). En ' + malas.map(function (b) { return b.title || b.qty + ' piezas'; }).join(' y ') + ' elige Price → "Amount off" (descuento en $) o "Percentage off" (descuento en %), no "Fixed price".');
    }).then(function () {
      var multi = p.variants.nodes.length > 1;
      base = p.variants.nodes[0];
      unitPrice = Number(base.price); unitCompare = Number(base.compareAtPrice || base.price);
      var priceOf = ONB.priceOf(unitPrice);
      var reg = ONB.registroFijos(p), fijos = !!(reg && reg.activo);
      var armar = function (discounts) { return armarConfig(p, state, cfgOld, { unitPrice: unitPrice, unitCompare: unitCompare, discounts: discounts, porPiezas: porPiezas, priceOf: priceOf, multi: multi, base: base }); };
      if (fijos) {
        // 12-dic: con paquetes fijos cada pack es un producto con SU precio; los descuentos por cantidad quedan como están
        // (apagados a propósito) y el precio nuevo va a la variante del "Pack de N" + el registro, todo o nada.
        var cfgF = armar(cfgOld.discounts || {});
        var rev = ONB.revisarPrecios(cfgF.bars, { unitPrice: unitPrice, reg: reg, anterior: cfgOld, porPiezas: porPiezas });
        if (rev.errores.length) return Promise.reject(new Error(rev.errores.join(' · ')));
        var regalos = state.on.gifts ? state.gifts.items.filter(function (g) { return g.type === 'product' && g.variant; }) : [];
        return (regalos.length ? (log('Dejando ' + regalos.length + ' regalo(s) a $0…'), regalarGratis(regalos)) : Promise.resolve())
          .then(function () { return guardarConPacks(p, armar(cfgOld.discounts || {}), cfgOld, reg, log); });
      }
      return sincronizarDescuentos(p, state, base, unitPrice, priceOf, cfgOld.discounts || {}, log, multi, porPiezas).then(function (discounts) {
        var cfg = armar(discounts);
        log('Guardando la oferta en el producto…');
        return q('mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }',
          { m: [{ ownerId: p.id, namespace: NS, key: KEY, type: 'json', value: JSON.stringify(cfg) }] }).then(function (d) { errs(d.metafieldsSet); return { product: p, config: cfg }; });
      });
    });
  };
  function armarConfig(p, state, cfgOld, c) {
    var cfg = ONB.configFromState(state, {
      dealId: cfgOld.dealId || p.handle, unitCompare: c.unitCompare, unitPrice: c.unitPrice, discounts: c.discounts, porPiezas: c.porPiezas,
      // con modelos, el bloque agrega el modelo que la clienta eligió en la página: no se fija ninguno
      priceOf: c.priceOf, variantOf: function () { return c.multi ? null : num(c.base.id); }
    });
    // lo que el editor no maneja pero la oferta ya tenía (miniatura, tachado "N × precio"): se conserva
    if (cfgOld.thumb) cfg.thumb = cfgOld.thumb;
    var p1 = (cfg.bars.filter(function (b) { return b.qty === 1; })[0] || {}).price;
    cfg.bars.forEach(function (b) {
      var vieja = (cfgOld.bars || []).filter(function (x) { return x.qty === b.qty; })[0];
      if (vieja && vieja.compareAt && p1) b.compareAt = b.qty * p1;
    });
    return cfg;
  }

  /* --------------------------------------------- paquetes fijos (12-dic) */
  ONB.registroFijos = function (p) { try { var r = JSON.parse((p && p.fijos || {}).value || 'null'); return r && r.packs ? r : null; } catch (e) { return null; } };
  // Precios de las variantes de un "Pack de N" (pura). Una variante: el precio del pack tal cual. Con modelos: una variante
  // por combinación = suma de sus piezas − off (o −pct %). Tachado = suma de los tachados de las piezas (como el carrito).
  ONB.preciosPacks = function (bar, reales, variantesPack, multi, unitNuevo) {
    var off = bar.off != null ? Number(bar.off) : 0, cambios = [], mapa = {};
    variantesPack.forEach(function (v) {
      var piezas = multi
        ? v.selectedOptions.slice().sort(function (x, y) { return num(x.name.split(' ').pop()) - num(y.name.split(' ').pop()); })
            .map(function (so) { return reales.filter(function (r) { return r.title === so.value; })[0]; })
        : Array.apply(null, Array(bar.qty)).map(function () { return reales[0]; });
      if (piezas.some(function (x) { return !x; })) throw new Error('Pack de ' + bar.qty + ': no reconozco el modelo de ' + JSON.stringify(v.selectedOptions));
      var precioPieza = function (x) { return !multi && unitNuevo ? unitNuevo : Number(x.price); };
      var suma = piezas.reduce(function (a, x) { return a + precioPieza(x); }, 0);
      var cents = !multi ? Math.round(Number(bar.price) * 100) : Math.max(0, Math.round(bar.pct != null ? suma * (100 - bar.pct) : (suma - off) * 100));
      var tach = Math.round(piezas.reduce(function (a, x) { return a + Math.max(Number(x.compareAtPrice) || 0, precioPieza(x)); }, 0) * 100);
      cambios.push({ id: v.id, price: (cents / 100).toFixed(2), compareAtPrice: tach > cents ? (tach / 100).toFixed(2) : null, taxable: false }); // ningún pack cobra impuestos (Shopify los crea con impuesto)
      mapa[piezas.map(function (x) { return num(x.id); }).join(',')] = [num(v.id), cents];
    });
    var solo = mapa[Object.keys(mapa)[0]];
    if (!solo) throw new Error('El "Pack de ' + bar.qty + '" no tiene variantes');
    return { cambios: cambios, entrada: multi ? { mapa: mapa } : { id: solo[0], price: solo[1] / 100 } };
  };
  // Revisión de precios (pura) para el panel, Publish y Claude. errores = no se publica; avisos = se publica si confirman.
  ONB.revisarPrecios = function (bars, ctx) {
    ctx = ctx || {};
    var errores = [], avisos = [], filas = [], vistos = {}, reg = ctx.reg && ctx.reg.activo ? ctx.reg : null;
    var anteriores = {}; ((ctx.anterior || {}).bars || []).forEach(function (b) { anteriores[b.qty] = Number(b.price); });
    var uno = bars.filter(function (b) { return Number(b.qty) === 1; })[0], unit = uno ? Number(uno.price) : Number(ctx.unitPrice) || 0;
    if (reg && uno && ctx.unitPrice && !ctx.porPiezas && Math.abs(Number(uno.price) - ctx.unitPrice) > 0.005)
      avisos.push('La pieza suelta cambia de $' + ctx.unitPrice + ' a $' + Number(uno.price) + ': es el precio del producto en toda la tienda (y en el catálogo de Meta)');
    bars.slice().sort(function (a, b) { return a.qty - b.qty; }).forEach(function (b) {
      var qn = Number(b.qty), pr = Number(b.price);
      if (!(qn >= 1) || Math.round(qn) !== qn) { errores.push('Cantidad inválida: "' + b.qty + '"'); return; }
      if (vistos[qn]) errores.push('Hay dos packs de ' + qn + ' piezas'); vistos[qn] = true;
      if (b.pct != null && !(b.pct > 0 && b.pct < 100)) errores.push('Pack de ' + qn + ': el % debe estar entre 1 y 99');
      if (!ctx.porPiezas && !(pr > 0)) errores.push('Pack de ' + qn + ': el precio está vacío o en $0');
      if (reg && qn > 1 && !reg.packs[qn]) errores.push('El "Pack de ' + qn + '" no existe en la tienda: pídele a Claude que lo cree antes de publicar (packs-fijos.js crear)');
      filas.push({ qty: qn, total: pr, porPieza: Math.round(pr / qn * 100) / 100, ahorro: unit ? Math.round((unit * qn - pr) * 100) / 100 : 0,
        antes: anteriores[qn] != null ? anteriores[qn] : null, enTienda: qn === 1 ? 'pieza suelta' : reg && reg.packs[qn] ? 'Pack de ' + qn : '—' });
    });
    if (!ctx.porPiezas) filas.forEach(function (f, i) {
      var prev = filas[i - 1];
      if (prev && f.porPieza > prev.porPieza + 0.005) avisos.push('El pack de ' + f.qty + ' sale más caro por pieza ($' + f.porPieza + ') que el de ' + prev.qty + ' ($' + prev.porPieza + ')');
      if (f.qty > 1 && unit && f.total > unit * f.qty + 0.005) avisos.push('El pack de ' + f.qty + ' ($' + f.total + ') cuesta más que ' + f.qty + ' piezas sueltas ($' + unit * f.qty + ')');
      if (f.antes && Math.abs(f.total - f.antes) / f.antes > 0.3) avisos.push('El pack de ' + f.qty + ' cambia más de 30 %: $' + f.antes + ' → $' + f.total);
    });
    return { errores: errores, avisos: avisos, filas: filas };
  };
  // Vista previa de Publish (no escribe nada): lo que la clienta pagará por pack, antes → después, con avisos
  ONB.revisarPublicacion = function (productId, state) {
    return ONB.getProduct(productId).then(function (p) {
      var cfgOld = {}; try { cfgOld = JSON.parse((p.metafield || {}).value || '{}'); } catch (e) {}
      var base = p.variants.nodes[0], unitPrice = Number(base.price), precios = p.variants.nodes.map(function (v) { return Number(v.price); });
      var porPiezas = precios.some(function (x) { return x !== precios[0]; }), reg = ONB.registroFijos(p);
      var cfg = armarConfig(p, state, cfgOld, { unitPrice: unitPrice, unitCompare: Number(base.compareAtPrice || base.price), discounts: cfgOld.discounts || {}, porPiezas: porPiezas, priceOf: ONB.priceOf(unitPrice), multi: p.variants.nodes.length > 1, base: base });
      var r = ONB.revisarPrecios(cfg.bars, { unitPrice: unitPrice, reg: reg, anterior: cfgOld, porPiezas: porPiezas });
      r.fijos = !!(reg && reg.activo); r.unitPrice = unitPrice;
      return r;
    });
  };
  function variantesDe(pid) {
    var out = [];
    var pagina = function (after) {
      return q('query($id: ID!, $a: String) { product(id: $id) { variants(first: 250, after: $a) { nodes { id price compareAtPrice selectedOptions { name value } } pageInfo { hasNextPage endCursor } } } }', { id: pid, a: after })
        .then(function (d) { if (!d.product) throw new Error('No encontré el producto del pack'); var v = d.product.variants; out.push.apply(out, v.nodes); return v.pageInfo.hasNextPage ? pagina(v.pageInfo.endCursor) : out; });
    };
    return pagina(null);
  }
  function precioVariantes(pid, cambios) { // de 100 en 100: una sola llamada con cientos de variantes se pasa del límite de Shopify
    var paso = Promise.resolve();
    for (var i = 0; i < cambios.length; i += 100) (function (lote) {
      paso = paso.then(function () { return q('mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $p, variants: $v) { userErrors { field message } } }', { p: pid, v: lote }).then(function (d) { errs(d.productVariantsBulkUpdate); }); });
    })(cambios.slice(i, i + 100));
    return paso;
  }
  // Escribe precios de los packs (y de la pieza suelta si cambió) y después, en UNA llamada, la oferta + el registro + el
  // respaldo. Si algo falla, los precios vuelven a como estaban: la caja y el carrito nunca quedan desalineados.
  function guardarConPacks(p, cfg, cfgOld, reg, log) {
    var reales = p.variants.nodes, multi = reales.length > 1, base = reales[0], hechos = [], nuevo = JSON.parse(JSON.stringify(reg));
    var uno = cfg.bars.filter(function (b) { return b.qty === 1; })[0];
    var unitNuevo = !multi && uno && Number(uno.price) > 0 && Number(uno.price) !== Number(base.price) ? Number(uno.price) : null;
    var paso = Promise.resolve();
    if (unitNuevo) paso = paso.then(function () {
      log('Precio de 1 pieza: $' + Number(base.price) + ' → $' + unitNuevo + '…');
      hechos.push({ pid: p.id, antes: [{ id: base.id, price: base.price, compareAtPrice: base.compareAtPrice }] });
      return precioVariantes(p.id, [{ id: base.id, price: unitNuevo.toFixed(2) }]);
    });
    if (unitNuevo) cfg.bars.forEach(function (b) { if (b.pct == null) b.off = Math.max(0, Math.round((unitNuevo * b.qty - b.price) * 100) / 100); });
    cfg.bars.filter(function (b) { return b.qty > 1; }).forEach(function (bar) {
      var k = String(bar.qty), previo = reg.packs[k];
      var vid = previo.id || (previo.mapa && previo.mapa[Object.keys(previo.mapa)[0]][0]);
      paso = paso.then(function () {
        log('Precio del Pack de ' + k + '…');
        return q('query($id: ID!) { productVariant(id: $id) { product { id } } }', { id: gid('ProductVariant', vid) });
      }).then(function (d) {
        if (!d.productVariant) throw new Error('El "Pack de ' + k + '" ya no existe en Shopify: pídele a Claude que lo vuelva a crear');
        var pid = d.productVariant.product.id;
        return variantesDe(pid).then(function (vs) {
          var r = ONB.preciosPacks(bar, reales, vs, multi, unitNuevo);
          nuevo.packs[k] = Object.assign(r.entrada, previo.t ? { t: previo.t } : {});
          hechos.push({ pid: pid, antes: vs.map(function (v) { return { id: v.id, price: v.price, compareAtPrice: v.compareAtPrice }; }) });
          return precioVariantes(pid, r.cambios);
        });
      });
    });
    return paso.then(function () {
      log('Guardando la oferta y los packs…');
      var m = [{ ownerId: p.id, namespace: NS, key: KEY, type: 'json', value: JSON.stringify(cfg) },
        { ownerId: p.id, namespace: NS, key: 'bundle_fijos', type: 'json', value: JSON.stringify(nuevo) },
        { ownerId: p.id, namespace: NS, key: 'bundle_anterior', type: 'json', value: JSON.stringify({ guardado: new Date().toISOString(), config: cfgOld, fijos: reg }) }];
      return q('mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }', { m: m }).then(function (d) { errs(d.metafieldsSet); });
    }).then(function () { return { product: p, config: cfg, fijos: nuevo }; }, function (e) {
      log('Algo falló: regresando los precios como estaban…');
      return hechos.reduceRight(function (pp, h) { return pp.then(function () { return precioVariantes(h.pid, h.antes).catch(function () {}); }); }, Promise.resolve())
        .then(function () { throw e; });
    });
  }
  ONB.guardarConPacks = guardarConPacks;

  // Migración: productos a los que una versión anterior les creó la opción "Paquete" con variantes 2/3 piezas.
  // Borra esas variantes, quita la opción (la de 1 pieza vuelve a ser la única, "Default Title") y limpia el SKU "-x1".
  function quitarVariantesPack(p, log) {
    var sobran = p.variants.nodes.filter(function (v) { return v.selectedOptions[0].value !== packName(1); }).map(function (v) { return v.id; });
    var una = p.variants.nodes.filter(function (v) { return v.selectedOptions[0].value === packName(1); })[0];
    if (!una) throw new Error('"' + p.title + '" no tiene la variante "1 pieza"; revisa las variantes a mano.');
    var paso = Promise.resolve();
    if (sobran.length) paso = paso.then(function () {
      log('Quitando ' + sobran.length + ' variante(s) pack…');
      return q('mutation($id: ID!, $v: [ID!]!) { productVariantsBulkDelete(productId: $id, variantsIds: $v) { userErrors { field message } } }', { id: p.id, v: sobran }).then(function (d) { errs(d.productVariantsBulkDelete); });
    });
    return paso.then(function () {
      log('Quitando la opción "' + OPT + '"…');
      return q('mutation($id: ID!, $o: [ID!]!) { productOptionsDelete(productId: $id, options: $o, strategy: DEFAULT) { userErrors { field message } } }', { id: p.id, o: [p.options[0].id] }).then(function (d) { errs(d.productOptionsDelete); });
    }).then(function () {
      var sku = (una.sku || '').replace(/-x1$/, '');
      if (sku === (una.sku || '')) return;
      return q('mutation($id: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $id, variants: $v) { userErrors { field message } } }', { id: p.id, v: [{ id: una.id, inventoryItem: { sku: sku } }] }).then(function (d) { errs(d.productVariantsBulkUpdate); });
    }).then(function () { return ONB.getProduct(p.id); });
  }

  // Descuentos automáticos de la oferta (se recrean en cada publicación):
  //  · precio del pack: un descuento por cantidad mínima con el monto total del pack (no por unidad).
  //  · regalos: ver regalarGratis.
  function sincronizarDescuentos(p, state, base, unitPrice, priceOf, viejos, log, multi, porPiezas) {
    var nuevos = {}, paso = Promise.resolve();
    var regalos = state.on.gifts ? state.gifts.items.filter(function (g) { return g.type === 'product' && g.variant; }) : [];
    var nombre = (state.name || p.title).slice(0, 60);
    // Discount name del panel = lo que la clienta ve en carrito y checkout: "<nombre> · <título de la barra>"
    var titulo = function (b) { return state.discountName ? state.discountName + ' · ' + (b.title || 'pack de ' + b.qty) : 'Pack de ' + b.qty + ' · ' + p.title.slice(0, 60); }; // la clienta ve este nombre en carrito y pago: nunca 'Onnexa'; con el producto porque Shopify exige nombres únicos (3-dic)
    Object.keys(viejos).forEach(function (k) {
      paso = paso.then(function () {
        return q('mutation($id: ID!) { discountAutomaticDelete(id: $id) { userErrors { field message } } }', { id: viejos[k] })
          .then(function (d) { errs(d.discountAutomaticDelete); }).catch(function () { /* ya no existía */ });
      });
    });
    state.bars.slice().sort(function (a, b) { return a.qty - b.qty; }).forEach(function (b) {
      // Shopify aplica UN solo descuento de producto por línea (el mayor), aunque estén marcados como
      // combinables. El monto va TOTAL, no por unidad: así el pack más grande siempre descuenta más
      // (2 piezas = $399, 3 = $598) aunque su precio por pieza sea peor, gana el escalón que la clienta
      // eligió y el título del pedido corresponde a ese pack. Por unidad, Reedle Shot no podía ganar
      // nunca con 3 ($199.33/pieza contra $199.50 del pack de 2) y las unidades de más se descontaban.
      var extra = Math.round((unitPrice * b.qty - priceOf(b)) * 100) / 100; // descuento total del pack
      // por piezas con %: el % se aplica sobre las piezas que se elijan (un monto fijo no daría el mismo %)
      var pct = porPiezas && b.priceType === 'percent' ? Number(b.value) || 0 : null;
      var valor = pct != null ? { percentage: pct / 100 } : { discountAmount: { amount: extra.toFixed(2), appliesOnEachItem: false } };
      if (pct != null ? pct > 0 : extra > 0) { // también 1 pieza más barata que el precio del producto (Kaching lo permite)
        paso = paso.then(function () {
          log('Precio del pack de ' + b.qty + ' (' + (pct != null ? '−' + pct + '%' : '−$' + extra + ' en total') + ' desde ' + b.qty + ' piezas)…');
          return q('mutation($d: DiscountAutomaticBasicInput!) { discountAutomaticBasicCreate(automaticBasicDiscount: $d) { automaticDiscountNode { id } userErrors { field message } } }', { d: {
            title: titulo(b), startsAt: fechas(state).start || new Date().toISOString(), endsAt: fechas(state).end || null,
            combinesWith: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true },
            minimumRequirement: { quantity: { greaterThanOrEqualToQuantity: String(b.qty) } },
            customerGets: { value: valor, items: { products: multi ? { productsToAdd: [p.id] } : { productVariantsToAdd: [base.id] } } }
          } }).then(function (d) { errs(d.discountAutomaticBasicCreate); nuevos['pack' + b.qty] = d.discountAutomaticBasicCreate.automaticDiscountNode.id; });
        });
      } else if (b.qty > 1) log('Pack de ' + b.qty + ': sin descuento (no es más barato por unidad que la unidad suelta).');
    });
    // Regalos: en planes que no son Plus, un producto dentro de un BXGY no puede llevar otro descuento de producto
    // (help.shopify.com/manual/discounts/discount-combinations), así que no se usa BXGY: el regalo se vende a $0
    // (precio tachado = su valor) y el bloque de packs solo lo agrega al carrito cuando el pack lo desbloquea.
    if (regalos.length) paso = paso.then(function () { log('Dejando ' + regalos.length + ' regalo(s) a $0…'); return regalarGratis(regalos); });
    return paso.then(function () { return nuevos; });
  }

  // El producto del regalo CONSERVA su precio y su página de venta (10-dic, probado en Vive Wivi):
  // el regalo del carrito es una variante aparte "Regalo del pack" ($0, valor tachado). Así no hay BXGY
  // ni pelea de descuentos, y el theme la esconde del selector. Aquí se crea (o actualiza) esa variante
  // y se cambia g.variant en el estado ANTES de escribir la config, para que el bloque agregue la de $0.
  var REGALO = 'Regalo del pack';
  function regalarGratis(regalos) {
    var ids = regalos.map(function (g) { return gid('ProductVariant', g.variant); });
    return q('query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id title price compareAtPrice product { id title options { name } variants(first: 100) { nodes { id title price } } } } } }', { ids: ids }).then(function (d) {
      return d.nodes.reduce(function (paso, v, i) {
        return paso.then(function () {
          var g = regalos[i];
          if (!v) throw new Error('No existe la variante del regalo ' + g.variant);
          var valor = Number(g.value || v.compareAtPrice || v.price || 0);
          if (v.title === REGALO) return; // ya apunta a la variante regalo
          if (Number(v.price) === 0) return; // ya es gratis (regalos de Pleena): no hay nada que crear
          var ya = v.product.variants.nodes.filter(function (x) { return x.title === REGALO; })[0];
          if (ya) { g.variant = num(ya.id); return; }
          if (v.product.options.length > 1) throw new Error('"' + v.product.title + '" tiene varias opciones; crea a mano la variante "' + REGALO + '" a $0 y usa esa en el regalo.');
          if (v.title === 'Default Title') {
            // producto de variante única: crear por GraphQL BORRA la "Default Title" (probado 10-dic en VW,
            // cubos quedó vendiéndose a $0). Por REST sí conviven, así que esos van por ONB.rest.
            if (!ONB.rest) throw new Error('"' + v.product.title + '" es de variante única: la variante regalo se crea por REST. Publica esta oferta desde el script de la tienda (onb-*.js), no desde el panel.');
            return ONB.rest('POST', 'products/' + num(v.product.id) + '/variants.json', { variant: { option1: REGALO, price: '0.00', compare_at_price: valor ? valor.toFixed(2) : null, taxable: false, inventory_policy: 'continue' } })
              .then(function (r) { if (!r.variant) throw new Error('REST no creó la variante regalo: ' + JSON.stringify(r).slice(0, 150)); g.variant = r.variant.id; });
          }
          return q('mutation($id: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkCreate(productId: $id, variants: $v) { productVariants { id } userErrors { field message } } }',
            { id: v.product.id, v: [{ price: '0.00', compareAtPrice: valor ? valor.toFixed(2) : null, taxable: false, inventoryPolicy: 'CONTINUE', optionValues: [{ optionName: v.product.options[0].name, name: REGALO }] }] })
            .then(function (r) { errs(r.productVariantsBulkCreate); g.variant = num(r.productVariantsBulkCreate.productVariants[0].id); });
        });
      }, Promise.resolve());
    });
  }

  root.ONB = ONB;
})(typeof module !== 'undefined' ? module.exports : window);
