/**
 * Cérebro IA — interface (Prancha Anatômica).
 * O motor (cerebro-engine.js) faz a leitura, a conferência e a montagem; aqui ficam as telas,
 * o pdf.js (carregado sob demanda, do próprio site), as chamadas à OpenRouter com a chave do
 * membro e a gravação do estado no IndexedDB deste navegador.
 * Nada é enviado a servidor nosso: os documentos ficam no navegador; para a IA vão só trechos,
 * com CPF, cartões, senhas, chaves, e-mails e telefones ocultados.
 */
(function () {
  'use strict';
  var E = window.CerebroEngine;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var SVGNS = 'http://www.w3.org/2000/svg';
  var LAVAGENS = ['#e8b9ae', '#e7cf9a', '#bfd0a8', '#b8c7da', '#cdbfd8', '#efc6a0', '#a9c8c2', '#ddd0b0', '#d6b3be', '#c9d6a3'];
  var AREAS_INICIAIS = ['Atendimento', 'Vendas', 'Financeiro', 'Operações'];

  var S = novoEstado();
  var bytesPorDoc = new Map(); // PDFs e imagens (só na memória) para transcrever páginas escaneadas
  var naoLidos = [];           // arquivos recusados nesta sessão
  var wired = false, salvando = null, ctrlAtual = null, antesDoReabrir = null;

  function novoEstado() {
    return { empresa: { nome: '', oQueFaz: '', publico: '', tom: '', regras: [], areas: AREAS_INICIAIS.map(function (n) { return { nome: n, slug: E.areaSlug(n) }; }) },
      docs: [], contradicoes: [], contradicoesConferidas: false, indiceExtra: {}, perguntasProprias: [], opcoes: { agentsMd: false, ocultarContatos: false },
      prova: { perguntas: null, rodadas: [] }, step: 1 };
  }

  // ───────────────────────── avisos
  var toastT = null;
  function toast(msg, erro) {
    var t = $('#toast'); if (!t) return;
    t.textContent = msg; t.className = 'toast' + (erro ? ' is-error' : ''); t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, erro ? 7000 : 4200);
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function svgEl(tag, attrs) { var e = document.createElementNS(SVGNS, tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; }
  function icon(id) { var s = svgEl('svg', { 'aria-hidden': 'true' }); var u = svgEl('use', { href: '#' + id }); s.appendChild(u); return s; }
  function fmt(n) { return Number(n || 0).toLocaleString('pt-BR'); }

  // ───────────────────────── IndexedDB (COR-061: confere o depósito depois de abrir)
  var DBN = 'cerebro-ia', STORE = 'kv';
  function abreDB(tentou) {
    return new Promise(function (resolve) {
      if (!window.indexedDB) return resolve(null);
      var req;
      try { req = indexedDB.open(DBN, 1); } catch (e) { return resolve(null); }
      req.onupgradeneeded = function () { var db = req.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE); };
      req.onsuccess = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.close();
          if (tentou) return resolve(null);
          var del = indexedDB.deleteDatabase(DBN);
          del.onsuccess = del.onerror = function () { abreDB(true).then(resolve); };
          return;
        }
        resolve(db);
      };
      req.onerror = function () { resolve(null); };
    });
  }
  var avisouGravacao = false;
  function dbPut(val) {
    return abreDB().then(function (db) {
      if (!db) throw new Error('sem IndexedDB');
      return new Promise(function (res, rej) { var tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(val, 'estado'); tx.oncomplete = function () { db.close(); res(); }; tx.onerror = function () { db.close(); rej(tx.error); }; });
    }).catch(function () { if (!avisouGravacao) { avisouGravacao = true; toast('Este navegador não deixou guardar o trabalho (modo privado ou sem espaço). Baixe o .zip antes de fechar a aba.', true); } });
  }
  function dbGet() {
    return abreDB().then(function (db) {
      if (!db) return null;
      return new Promise(function (res) { var tx = db.transaction(STORE, 'readonly'); var rq = tx.objectStore(STORE).get('estado'); rq.onsuccess = function () { db.close(); res(rq.result || null); }; rq.onerror = function () { db.close(); res(null); }; });
    }).catch(function () { return null; });
  }
  function dbLimpa() { return new Promise(function (res) { try { var d = indexedDB.deleteDatabase(DBN); d.onsuccess = d.onerror = d.onblocked = function () { res(); }; } catch (e) { res(); } }); }
  function salva() { clearTimeout(salvando); salvando = setTimeout(function () { dbPut(JSON.parse(JSON.stringify(S))); }, 350); }

  // ───────────────────────── pdf.js (do próprio site, sob demanda)
  var pdfjsP = null;
  function pdfjs() {
    if (!pdfjsP) {
      pdfjsP = import('./vendor/pdfjs/pdf.min.mjs').then(function (m) {
        m.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
        return m;
      });
      pdfjsP.catch(function () { pdfjsP = null; });
    }
    return pdfjsP;
  }
  function abrePdf(bytes) {
    return pdfjs().then(function (lib) {
      var task = lib.getDocument({ data: bytes.slice(), useWasm: false, wasmUrl: new URL('vendor/pdfjs/wasm/', location.href).href, verbosity: 0,
        disableFontFace: true, useSystemFonts: false, isOffscreenCanvasSupported: false, stopAtErrors: false });
      return task.promise.then(function (pdf) { pdf.__task = task; return pdf; });
    });
  }
  // pdf.js 6: quem encerra é a tarefa de carregamento (o documento não tem mais destroy()).
  function fechaPdf(pdf) {
    try { if (pdf && typeof pdf.destroy === 'function') return pdf.destroy(); if (pdf && pdf.__task && typeof pdf.__task.destroy === 'function') return pdf.__task.destroy(); } catch (e) { /* já fechado */ }
  }
  function extraiPdf(bytes, onPage) {
    return abrePdf(bytes).then(function (pdf) {
      var n = Math.min(pdf.numPages, 400), pages = [], chain = Promise.resolve();
      for (var p = 1; p <= n; p++) (function (num) {
        chain = chain.then(function () { return pdf.getPage(num); }).then(function (page) {
          return page.getTextContent().then(function (tc) {
            pages.push({ n: num, items: tc.items.filter(function (it) { return typeof it.str === 'string'; }).map(function (it) {
              var t = it.transform || [1, 0, 0, 1, 0, 0];
              return { s: it.str, x: t[4], y: t[5], size: Math.hypot(t[2], t[3]) || it.height || 10, w: it.width || 0, eol: !!it.hasEOL };
            }) });
            page.cleanup();
            if (onPage) onPage(num, n);
          });
        });
      })(p);
      return chain.then(function () { var total = pdf.numPages; fechaPdf(pdf); return { pages: pages, total: total }; }, function (e) { fechaPdf(pdf); throw e; });
    }, function (err) {
      if (err && /password/i.test(err.name + ' ' + err.message)) throw Object.assign(new Error('Este PDF está protegido por senha. Tire a senha e arraste de novo.'), { naoLido: true });
      throw Object.assign(new Error('Não deu para abrir este PDF (' + ((err && err.message) || 'arquivo danificado') + ').'), { naoLido: true });
    });
  }
  function paginaComoImagem(bytes, num) {
    return abrePdf(bytes).then(function (pdf) {
      return pdf.getPage(num).then(function (page) {
        var base = page.getViewport({ scale: 1 }), scale = Math.max(1, Math.min(2.6, 1500 / base.width));
        var vp = page.getViewport({ scale: scale }), canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
        var ctx = canvas.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        return page.render({ canvasContext: ctx, canvas: canvas, viewport: vp }).promise.then(function () {
          var url = canvas.toDataURL('image/jpeg', 0.82); // síncrono (COR-064)
          fechaPdf(pdf); canvas.width = canvas.height = 0;
          return url;
        });
      });
    });
  }
  function fotoComoImagem(bytes, nome) {
    var mime = /\.png$/i.test(nome) ? 'image/png' : /\.webp$/i.test(nome) ? 'image/webp' : 'image/jpeg';
    return createImageBitmap(new Blob([bytes], { type: mime })).then(function (bmp) {
      var scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
      var url = c.toDataURL('image/jpeg', 0.85); bmp.close(); c.width = c.height = 0; return url;
    });
  }

  // ───────────────────────── OpenRouter (chave do membro)
  function temChave() { return !!(window.ApiKeyManager && ApiKeyManager.hasKey()); }
  function cliente() {
    var active = ApiKeyManager.getActiveKey();
    return E.makeOpenRouter({
      key: active.key, referer: location.origin, title: 'Cerebro IA - Maestros da IA', timeoutMs: 170000,
      limiter: function (fn) {
        return RateLimiter.executeWithLimit('openrouter', fn).then(function (r) {
          if (r === null) throw Object.assign(new Error('Muitas chamadas em pouco tempo. Espere um minuto e continue.'), { fatal: true });
          return r;
        });
      }
    });
  }
  function pedeChave(motivo) {
    toast(motivo || 'Esta parte usa IA: cole a sua chave da OpenRouter em "Chave e modelo".', true);
    var b = $('#manage-keys-btn'); if (b) b.click();
  }
  function atualizaChip() {
    var lab = $('#key-chip-label'); if (!lab) return;
    lab.textContent = temChave() ? ApiKeyManager.modelName(ApiKeyManager.getModel()) : 'Sem chave · colocar';
    var fm = $('#fich-model'); if (fm) fm.textContent = temChave() ? ApiKeyManager.modelName(ApiKeyManager.getModel()) : 'sem chave';
  }

  // ───────────────────────── navegação entre pranchas
  function brainPronto() { return S.docs.some(function (d) { return !d.duplicadoDe && (!d.semTexto || (d.escaneadas || []).length); }); }
  function irPara(step) {
    if (step === 2 && !S.empresa.nome) { $('#emp-erro').textContent = 'Dê um nome à empresa para seguir.'; irPara(1); $('#emp-nome').focus(); return; }
    if (step >= 3 && !brainPronto()) step = 2;
    S.step = step;
    $$('[data-step-panel]').forEach(function (p) { p.hidden = String(p.getAttribute('data-step-panel')) !== String(step); });
    $$('.plate-tab').forEach(function (t) {
      var n = parseInt(t.getAttribute('data-step'), 10);
      t.classList.toggle('is-current', n === step);
      t.classList.toggle('is-done', n < step);
      t.setAttribute('aria-current', n === step ? 'step' : 'false');
      t.disabled = (n === 2 && !S.empresa.nome) || (n >= 3 && !brainPronto());
    });
    var cur = $('.plate-tab.is-current'); if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
    if (step === 2) renderDocs();
    if (step === 3) renderCerebro();
    if (step === 4) renderProva();
    window.scrollTo({ top: 0, behavior: 'instant' });
    salva();
  }

  // ───────────────────────── prancha I — a empresa
  function renderEmpresa() {
    $('#emp-nome').value = S.empresa.nome || '';
    $('#emp-faz').value = S.empresa.oQueFaz || '';
    $('#emp-publico').value = S.empresa.publico || '';
    $('#emp-tom').value = S.empresa.tom || '';
    $('#emp-regras').value = (S.empresa.regras || []).join('\n');
    renderChips();
  }
  function renderChips() {
    var box = $('#areas-chips'); box.textContent = '';
    var nomes = E.AREAS_PADRAO.map(function (a) { return a.nome; });
    S.empresa.areas.forEach(function (a) { if (nomes.indexOf(a.nome) < 0) nomes.push(a.nome); });
    nomes.forEach(function (n) {
      var on = S.empresa.areas.some(function (a) { return a.nome === n; });
      var b = el('button', 'chip', n); b.type = 'button'; b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.addEventListener('click', function () {
        var slug = E.areaSlug(n), idx = S.empresa.areas.findIndex(function (a) { return a.slug === slug; });
        if (idx >= 0) {
          var usados = S.docs.filter(function (d) { return d.area === slug; }).length;
          S.empresa.areas.splice(idx, 1);
          S.docs.forEach(function (d) { if (d.area === slug) d.area = ''; });
          if (usados) toast(E.plural(usados, 'documento ficou', 'documentos ficaram') + ' sem área: escolha outra na Prancha II.');
        } else S.empresa.areas.push({ nome: n, slug: slug });
        renderChips(); salva();
      });
      box.appendChild(b);
    });
  }
  function leEmpresa() {
    S.empresa.nome = $('#emp-nome').value.trim();
    S.empresa.oQueFaz = $('#emp-faz').value.trim();
    S.empresa.publico = $('#emp-publico').value.trim();
    S.empresa.tom = $('#emp-tom').value.trim();
    S.empresa.regras = $('#emp-regras').value.split('\n').map(function (l) { return l.replace(/^\s*[-*•]\s*/, '').trim(); }).filter(Boolean).slice(0, 20);
  }

  // ───────────────────────── prancha II — os documentos
  function itemDeArquivo(file, caminho) { return { name: caminho || file.webkitRelativePath || file.name, getBytes: function () { return file.arrayBuffer().then(function (b) { return new Uint8Array(b); }); } }; }
  function status(msg) { var s = $('#drop-status'); if (s) s.textContent = msg; }
  function adicionar(items, opts) {
    opts = opts || {};
    if (!items.length) return Promise.resolve();
    if (items.length > 150) { toast('São muitos arquivos de uma vez (' + items.length + '). Vou ler os 150 primeiros.', true); items = items.slice(0, 150); }
    var i = 0, novos = 0;
    var chain = Promise.resolve();
    if (!opts.dentroDeZip) { jaEstavam = 0; trocados = []; }
    items.forEach(function (it) {
      chain = chain.then(function () {
        i++;
        var nome = String(it.name).replace(/^.*\//, '');
        if (/^\./.test(nome) || /(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(it.name)) return;
        status('Lendo ' + nome + ' (' + i + ' de ' + items.length + ')…');
        return it.getBytes().then(function (bytes) {
          if (bytes.length > 80 * 1024 * 1024) throw Object.assign(new Error('Arquivo grande demais (mais de 80 MB). Divida em partes.'), { naoLido: true });
          var kind = E.detectKind(nome, bytes);
          if (kind === 'zip') return abreZip(bytes, nome, opts).then(function (n) { novos += n; });
          if (kind === 'pdf') {
            return extraiPdf(bytes, function (p, n) { status('Lendo ' + nome + ': página ' + p + ' de ' + n + '…'); }).then(function (r) {
              return E.lerArquivo(nome, bytes, { pdfPages: r.pages }).then(function (doc) {
                if (r.total > r.pages.length) doc.avisos.push('O PDF tem ' + r.total + ' páginas; foram lidas as ' + r.pages.length + ' primeiras.');
                bytesPorDoc.set(doc.id, { bytes: bytes, kind: 'pdf' });
                return entra(doc, opts);
              });
            });
          }
          return E.lerArquivo(nome, bytes, { parseHTML: function (s) { return new DOMParser().parseFromString(s, 'text/html'); } }).then(function (doc) {
            if (kind === 'imagem') bytesPorDoc.set(doc.id, { bytes: bytes, kind: 'imagem' });
            return entra(doc, opts);
          });
        }).then(function (n) { if (n) novos += n; }).catch(function (err) {
          naoLidos.push({ nome: nome, motivo: (err && err.message) || 'Erro ao ler o arquivo.' });
        });
      });
    });
    return chain.then(function () {
      E.marcaDuplicados(S.docs);
      var falhou = naoLidos.length ? (naoLidos.length === 1 ? '1 arquivo não pôde ser lido (veja na tabela).' : naoLidos.length + ' arquivos não puderam ser lidos (veja na tabela).') : '';
      var extra = (trocados.length ? (trocados.length === 1 ? trocados[0] + ' entrou no lugar da versão que estava no cérebro reaberto. ' : trocados.length + ' documentos entraram no lugar das versões que estavam no cérebro reaberto. ') : '') +
        (jaEstavam ? (jaEstavam === 1 ? '1 arquivo já estava na lista (não entrou de novo). ' : jaEstavam + ' arquivos já estavam na lista (não entraram de novo). ') : '');
      status(novos ? E.plural(novos, 'documento lido', 'documentos lidos') + '. ' + extra + falhou : ((jaEstavam || naoLidos.length) ? 'Nenhum documento novo foi lido. ' + extra + falhou : ''));
      invalidaProva();
      renderDocs(); salva();
    });
  }
  var jaEstavam = 0, trocados = [];
  function entra(doc, opts) {
    var mesmoNome = S.docs.filter(function (d) { return d.nome === doc.nome; });
    var igual = mesmoNome.filter(function (d) { return E.mesmaVersao(d, doc); })[0];
    // .zip gerado antes de a ferramenta guardar a identidade do arquivo: um escaneado que volta com o mesmo nome
    // de um documento reaberto já transcrito é o mesmo arquivo (nunca troca o transcrito por um sem transcrição).
    if (!igual && doc.semTexto) igual = mesmoNome.filter(function (d) { return d.reaberto && !d.hashFonte && Object.keys(d.transcritas || {}).length; })[0];
    if (igual) {
      // É o mesmo arquivo: não entra de novo. Se o documento da lista tinha página escaneada esperando o
      // arquivo original (depois de recarregar a página ou de reabrir o .zip), os bytes passam para ele.
      var b = bytesPorDoc.get(doc.id);
      if (b) { bytesPorDoc.delete(doc.id); if (!bytesPorDoc.has(igual.id)) bytesPorDoc.set(igual.id, b); }
      if (!igual.hashFonte && doc.hashFonte) igual.hashFonte = doc.hashFonte;
      jaEstavam++;
      return 0;
    }
    var antigo = mesmoNome.filter(function (d) { return d.reaberto && !d.copiaFixa; })[0];
    if (antigo) {
      // Mesmo nome, conteúdo diferente, e o da lista veio do cérebro reaberto: é a versão nova do documento.
      doc.area = antigo.area; doc.areaSugerida = false; doc.entrouNoLugar = true;
      S.docs[S.docs.indexOf(antigo)] = doc;
      S.docs = S.docs.filter(function (d) { return d.copiaFixa !== antigo.id; }); // a cópia era da versão antiga
      bytesPorDoc.delete(antigo.id);
      if (S.indiceExtra) delete S.indiceExtra[antigo.id];
      var nAntes = (S.contradicoes || []).length;
      S.contradicoes = (S.contradicoes || []).filter(function (c) { return c.a.docId !== antigo.id && c.b.docId !== antigo.id; });
      if (S.contradicoes.length !== nAntes) S.contradicoesConferidas = false; // o que a versão antiga contradizia precisa ser conferido de novo
      trocados.push(doc.nome);
      return 1;
    }
    var preset = opts.areas && opts.areas[doc.nome];
    var slugs = S.empresa.areas.map(function (a) { return a.slug; });
    doc.area = preset && slugs.indexOf(E.areaSlug(preset)) >= 0 ? E.areaSlug(preset) : E.sugereArea(doc, S.empresa.areas);
    doc.areaSugerida = !!doc.area && !preset;
    S.docs.push(doc);
    return 1;
  }
  function abreZip(bytes, nome, opts) {
    return E.readZip(bytes).then(function (ents) {
      if (ents.some(function (e) { return /(^|\/)\.cerebro\/estado\.json$/.test(e.path); })) { reabre(ents, nome); return 0; }
      var docs = ents.filter(function (e) { return e.bytes && !/(^|\/)\./.test(e.path.replace(/^.*\//, '')); });
      var items = docs.map(function (e) { return { name: e.path, getBytes: function () { return Promise.resolve(e.bytes); } }; });
      var antes = S.docs.length;
      return adicionar(items, Object.assign({}, opts, { dentroDeZip: true })).then(function () { return Math.max(0, S.docs.length - antes); });
    });
  }
  function reabre(ents, nome) {
    try {
      var st = E.lerCerebroZip(ents);
      antesDoReabrir = st.docs.filter(function (d) { return !d.duplicadoDe; }).map(versaoDe);
      S = novoEstado();
      S.empresa = st.empresa; S.docs = st.docs; S.opcoes = st.opcoes || S.opcoes; S.indiceExtra = st.indiceExtra || {};
      S.contradicoes = st.contradicoes || []; S.contradicoesConferidas = st.contradicoesConferidas; S.perguntasProprias = st.perguntasProprias || [];
      S.reaberto = { nome: nome, geradoEm: st.geradoEm, antes: antesDoReabrir };
      renderEmpresa();
      var r = $('#reabrir-status'); if (r) r.textContent = 'Cérebro reaberto: ' + E.plural(st.docs.length, 'documento', 'documentos') + ' de ' + (st.geradoEm ? E.dataBR(st.geradoEm.slice(0, 10)) : 'antes') + '. Some os documentos novos na Prancha II.';
      toast('Cérebro reaberto. Agora arraste os documentos novos.');
      salva();
      irPara(2);
    } catch (e) { toast(e.message, true); }
  }
  function invalidaProva() { S.prova = { perguntas: null, rodadas: [] }; }
  // o que identifica a versão de um documento (para "o que mudou")
  function versaoDe(d) { return { nome: d.nome, hash: d.hash, hashFonte: d.hashFonte || '', hashSalvo: d.hashSalvo || '', semTexto: !!d.semTexto }; }

  function renderDocs() {
    var body = $('#docs-body'); if (!body) return;
    body.textContent = '';
    var lista = S.docs;
    $('#docs-table').hidden = !lista.length && !naoLidos.length;
    $('#docs-empty').hidden = !!(lista.length || naoLidos.length);
    lista.forEach(function (d) {
      var tr = el('tr', d.duplicadoDe ? 'doc-dup' : '');
      var td1 = el('td'); td1.appendChild(el('span', 'doc-name', d.nome)); td1.appendChild(el('span', 'doc-kind', (E.TIPOS[d.kind] || d.kind) + (d.paginas ? ' · ' + E.plural(d.paginas, 'página', 'páginas') : '') + (d.reaberto ? ' · do cérebro reaberto' : '')));
      var td2 = el('td');
      if (d.duplicadoDe) td2.appendChild(el('span', 'tag', 'fica de fora'));
      else {
        var sel = el('select', 'select'); sel.setAttribute('aria-label', 'Área de ' + d.nome);
        var o0 = el('option', null, 'Geral (sem área)'); o0.value = ''; sel.appendChild(o0);
        S.empresa.areas.forEach(function (a) { var o = el('option', null, a.nome); o.value = a.slug; if (a.slug === d.area) o.selected = true; sel.appendChild(o); });
        sel.addEventListener('change', function () { d.area = sel.value; d.areaSugerida = false; invalidaProva(); renderResumoDocs(); salva(); });
        td2.appendChild(sel);
        if (d.areaSugerida) td2.appendChild(el('span', 'hint', 'sugerida pela leitura; troque se quiser'));
      }
      var td3 = el('td'); var tags = el('div', 'tags');
      function tag(txt, cls) { tags.appendChild(el('span', 'tag ' + (cls || ''), txt)); }
      if (d.duplicadoDe) { var orig = S.docs.filter(function (x) { return x.id === d.duplicadoDe; })[0]; tag('cópia idêntica de ' + (orig ? orig.nome : 'outro arquivo'), 'tag-warn'); }
      tag(fmt(d.palavras) + ' palavras · ≈' + fmt(d.tokens) + ' tokens', '');
      var esc = (d.escaneadas || []).filter(function (p) { return !(d.transcritas || {})[p]; });
      if (esc.length) tag(E.plural(esc.length, 'página escaneada', 'páginas escaneadas') + (bytesPorDoc.has(d.id) ? ' (transcrever abaixo)' : ' (arraste o arquivo de novo para transcrever)'), 'tag-warn');
      var tr2 = Object.keys(d.transcritas || {}).length; if (tr2) tag(E.plural(tr2, 'página transcrita', 'páginas transcritas') + ' por IA — confira', 'tag-info');
      var oc = d.ocultados || {}, ocN = Object.keys(oc).reduce(function (a, k) { return a + oc[k]; }, 0);
      if (ocN) tag(E.plural(ocN, 'dado sensível ocultado', 'dados sensíveis ocultados') + ' (' + Object.keys(oc).map(function (k) { return oc[k] + ' ' + ({ cpf: 'CPF', cartao: 'cartão', chave: 'chave', senha: 'senha' }[k] || k); }).join(', ') + ')', 'tag-ok');
      var cont = (d.sensiveis && ((d.sensiveis.email || 0) + (d.sensiveis.telefone || 0))) || 0; if (cont) tag(E.plural(cont, 'e-mail/telefone', 'e-mails/telefones') + ' (não vão para a IA)', 'tag-info');
      if (d.anoMaisRecente && d.anoMaisRecente < new Date().getFullYear() - 1) tag('ano mais recente citado: ' + d.anoMaisRecente + ' — pode estar desatualizado', 'tag-warn');
      if (d.semTexto && !esc.length && !d.duplicadoDe) tag('sem texto — fica de fora', 'tag-bad');
      if (d.entrouNoLugar) tag('versão nova: entrou no lugar da que estava no cérebro reaberto', 'tag-info');
      (d.avisos || []).forEach(function (a) { tag(a, 'tag-warn'); });
      if (d.fich) tag('fichado', 'tag-ok');
      td3.appendChild(tags);
      var td4 = el('td'); var acts = el('div', 'row-actions');
      var ver = el('button', 'btn-icon'); ver.type = 'button'; ver.title = 'Ver o texto convertido'; ver.setAttribute('aria-label', 'Ver o texto convertido de ' + d.nome); ver.appendChild(icon('i-eye'));
      ver.addEventListener('click', function () { abreDoc(d); });
      var rm = el('button', 'btn-icon'); rm.type = 'button'; rm.title = 'Tirar da lista'; rm.setAttribute('aria-label', 'Tirar ' + d.nome + ' da lista'); rm.appendChild(icon('i-trash'));
      rm.addEventListener('click', function () { S.docs = S.docs.filter(function (x) { return x.id !== d.id; }); bytesPorDoc.delete(d.id); E.marcaDuplicados(S.docs); invalidaProva(); renderDocs(); salva(); });
      acts.appendChild(ver); acts.appendChild(rm); td4.appendChild(acts);
      tr.appendChild(td1); tr.appendChild(td2); tr.appendChild(td3); tr.appendChild(td4);
      body.appendChild(tr);
    });
    naoLidos.forEach(function (n) {
      var tr = el('tr', 'doc-dup');
      var a = el('td'); a.appendChild(el('span', 'doc-name', n.nome)); a.appendChild(el('span', 'doc-kind', 'não lido'));
      var b = el('td', null, '—'); var c = el('td'); var t = el('div', 'tags'); t.appendChild(el('span', 'tag tag-bad', n.motivo)); c.appendChild(t);
      var dd = el('td'); var x = el('button', 'btn-icon'); x.type = 'button'; x.setAttribute('aria-label', 'Dispensar o aviso de ' + n.nome); x.appendChild(icon('i-close'));
      x.addEventListener('click', function () { naoLidos = naoLidos.filter(function (y) { return y !== n; }); renderDocs(); }); dd.appendChild(x);
      tr.appendChild(a); tr.appendChild(b); tr.appendChild(c); tr.appendChild(dd); body.appendChild(tr);
    });
    renderResumoDocs();
    renderOcrBox();
    $('#docs-seguir').disabled = !brainPronto();
    irParaTabs();
  }
  function irParaTabs() {
    $$('.plate-tab').forEach(function (t) { var n = parseInt(t.getAttribute('data-step'), 10); t.disabled = (n === 2 && !S.empresa.nome) || (n >= 3 && !brainPronto()); });
  }
  function renderResumoDocs() {
    var bar = $('#docs-summary'); var ativos = S.docs.filter(E.vaiProCerebro);
    bar.hidden = !S.docs.length; bar.textContent = '';
    function stat(n, txt) { var s = el('span', 'stat'); s.appendChild(el('b', null, fmt(n))); s.appendChild(document.createTextNode(' ' + txt)); bar.appendChild(s); }
    stat(ativos.length, ativos.length === 1 ? 'documento' : 'documentos');
    stat(ativos.reduce(function (a, d) { return a + (d.tokens || 0); }, 0), 'tokens (≈)');
    var esc = ativos.reduce(function (a, d) { return a + (d.escaneadas || []).filter(function (p) { return !(d.transcritas || {})[p]; }).length; }, 0); if (esc) stat(esc, esc === 1 ? 'página escaneada' : 'páginas escaneadas');
    var oc = ativos.reduce(function (a, d) { var o = d.ocultados || {}; return a + Object.keys(o).reduce(function (x, k) { return x + o[k]; }, 0); }, 0); if (oc) stat(oc, oc === 1 ? 'dado sensível ocultado' : 'dados sensíveis ocultados');
    var dup = S.docs.filter(function (d) { return d.duplicadoDe; }).length; if (dup) stat(dup, dup === 1 ? 'cópia deixada de fora' : 'cópias deixadas de fora');
    var vazios = S.docs.length - ativos.length - dup; if (vazios) stat(vazios, vazios === 1 ? 'arquivo sem texto (fica de fora)' : 'arquivos sem texto (ficam de fora)');
    var semArea = ativos.filter(function (d) { return !d.area; }).length; if (semArea) stat(semArea, 'em "Geral" (sem área)');
  }
  function abreDoc(d) {
    var m = $('#doc-modal'); $('#doc-modal-title').textContent = d.nome;
    $('#doc-modal-meta').textContent = (E.TIPOS[d.kind] || d.kind) + ' · ' + fmt(d.palavras) + ' palavras · ≈' + fmt(d.tokens) + ' tokens. É este o texto que entra no cérebro (CPF, cartões, senhas e chaves já ocultados).';
    $('#doc-modal-text').textContent = d.md || '(sem texto)';
    abreModal(m);
  }
  var modalFoco = null;
  function abreModal(m) { modalFoco = document.activeElement; m.hidden = false; var c = m.querySelector('.btn-icon'); if (c) c.focus(); }
  function fechaModal(m) { m.hidden = true; if (modalFoco && modalFoco.focus) { try { modalFoco.focus({ preventScroll: true }); } catch (e) {} } }

  // OCR
  function pendentesOcr() {
    var out = [];
    S.docs.forEach(function (d) { if (d.duplicadoDe) return; (d.escaneadas || []).forEach(function (p) { if (!(d.transcritas || {})[p]) out.push({ d: d, p: p, ok: bytesPorDoc.has(d.id) }); }); });
    return out;
  }
  function renderOcrBox() {
    var pend = pendentesOcr(), box = $('#ocr-box');
    box.hidden = !pend.length;
    if (!pend.length) return;
    var com = pend.filter(function (x) { return x.ok; }).length;
    $('#ocr-desc').textContent = E.plural(pend.length, 'página é imagem', 'páginas são imagens') + ' (PDF escaneado ou foto): ' + (pend.length === 1 ? 'não tem texto para ler. Um modelo de leitura de imagem transcreve a página' : 'não têm texto para ler. Um modelo de leitura de imagem transcreve cada uma') + '; confira depois os números e nomes.' + (com < pend.length ? ' ' + (pend.length === 1 ? 'Ela veio' : (pend.length - com === 1 ? '1 delas veio' : (pend.length - com) + ' delas vieram')) + ' de um cérebro reaberto ou de antes de recarregar a página: arraste o arquivo original de novo para transcrever.' : '');
    $('#ocr-btn').textContent = 'Transcrever ' + E.plural(com, 'página', 'páginas');
    $('#ocr-btn').disabled = !com;
    ApiKeyManager.renderVisionPicker('vision-model-select');
  }
  function transcreve() {
    if (!temChave()) return pedeChave('Para transcrever páginas escaneadas, cole a sua chave da OpenRouter (há um modelo grátis de leitura de imagem).');
    var pend = pendentesOcr().filter(function (x) { return x.ok; });
    if (!pend.length) return;
    var or = cliente(), model = ApiKeyManager.getVisionModel(), ctrl = new AbortController(); ctrlAtual = ctrl;
    var st = $('#ocr-status'), btn = $('#ocr-btn'), stop = $('#ocr-stop');
    btn.disabled = true; stop.hidden = false;
    var feitas = 0, chain = Promise.resolve(), erro = null;
    pend.forEach(function (x) {
      chain = chain.then(function () {
        if (ctrl.signal.aborted || erro) return;
        st.textContent = 'Transcrevendo ' + x.d.nome + ', página ' + x.p + ' (' + (feitas + 1) + ' de ' + pend.length + ')…';
        var b = bytesPorDoc.get(x.d.id);
        var img = b.kind === 'pdf' ? paginaComoImagem(b.bytes, x.p) : fotoComoImagem(b.bytes, x.d.nome);
        return img.then(function (url) {
          return or.chat({ model: model, messages: E.ocrMessages(url, x.d.nome, x.p), maxTokens: 6000, temperature: 0, signal: ctrl.signal,
            onWait: function (ms) { st.textContent = 'O modelo pediu uma pausa (limite de uso). Continuo em ' + Math.round(ms / 1000) + ' s…'; } });
        }).then(function (res) {
          var t = String(res.texto || '').replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/, '').trim();
          if (/^\[p[aá]gina em branco\]$/i.test(t)) t = '_(página em branco)_';
          x.d.pg = x.d.pg || [''];
          x.d.pg[x.p - 1] = t;
          x.d.transcritas = x.d.transcritas || {}; x.d.transcritas[x.p] = true;
          x.d.fich = null; // o texto mudou: precisa fichar de novo
          E.finalizaDoc(x.d);
          feitas++; salva();
        }).catch(function (e) { if (!(e && e.aborted)) erro = e; });
      });
    });
    chain.then(function () {
      stop.hidden = true; ctrlAtual = null;
      E.marcaDuplicados(S.docs); invalidaProva();
      st.textContent = erro ? 'Parei: ' + erro.message + (feitas ? ' (' + E.plural(feitas, 'página transcrita', 'páginas transcritas') + ' antes do erro).' : '') : (ctrl.signal.aborted ? 'Parado. ' : '') + E.plural(feitas, 'página transcrita', 'páginas transcritas') + ' com ' + ApiKeyManager.visionName(model) + '. Confira os números e nomes no texto de cada documento.';
      toast(st.textContent, !!erro); // o quadro some quando não sobra página: o aviso não pode sumir junto
      renderDocs();
    });
  }

  // ───────────────────────── prancha III — o cérebro
  var brainAtual = null, arquivoAtual = 'CLAUDE.md';
  // As opções moram no estado (S.opcoes); as caixas só refletem. Ler as caixas aqui desfazia o clique:
  // a tela era redesenhada a partir do estado ANTES de o estado saber do clique (COR-116).
  function monta() {
    S.opcoes = S.opcoes || { agentsMd: false, ocultarContatos: false };
    brainAtual = E.montaCerebro(S);
    return brainAtual;
  }
  function renderCerebro() {
    $('#opt-agents').checked = !!S.opcoes.agentsMd;
    $('#opt-contatos').checked = !!S.opcoes.ocultarContatos;
    var b = monta();
    desenhaPrancha($('#brain-plate'), b, null);
    renderFichSheet();
    renderChecks(b);
    renderArvore(b);
    atualizaChip();
  }
  function renderFichSheet() {
    var alvos = S.docs.filter(function (d) { return !d.duplicadoDe && !d.semTexto; });
    var feitos = alvos.filter(function (d) { return d.fich; }).length;
    var btn = $('#fich-btn');
    btn.textContent = feitos && feitos < alvos.length ? (alvos.length - feitos === 1 ? 'Fichar o que falta' : 'Fichar os ' + (alvos.length - feitos) + ' que faltam') : (feitos === alvos.length && feitos ? 'Fichar tudo de novo' : 'Fichar os documentos');
    var desc = $('#fich-desc');
    desc.textContent = temChave()
      ? 'A IA lê cada documento e devolve os fatos, as regras, os termos e as decisões, cada um com o trecho copiado do documento. A ferramenta confere cada trecho: o que não estiver no documento é descartado. Depois ela procura contradições entre os documentos.'
      : 'Sem chave, o cérebro já sai com o índice pelos títulos e seções de cada documento. O fichamento (fatos, regras e decisões com a citação conferida), as contradições e a prova precisam da sua chave da OpenRouter — há modelos grátis.';
    var ul = $('#fich-list'); ul.textContent = '';
    alvos.forEach(function (d) {
      var falhou = !d.fich && d.fichErro;
      var li = el('li'), st = el('span', 'st ' + (d.fich ? 'st-ok' : falhou ? 'st-bad' : ''), d.fich ? '✓' : falhou ? '✗' : '·');
      li.appendChild(st);
      var t = el('span', null, d.fich ? d.fich.titulo : d.nome);
      li.appendChild(t);
      if (d.fich) li.appendChild(el('small', null, ' — ' + E.plural(d.fich.fatos.length + d.fich.regras.length, 'fato/regra', 'fatos/regras') + (d.descartados && d.descartados.length ? ', ' + d.descartados.length + ' descartado(s)' : '')));
      else if (falhou) li.appendChild(el('small', null, ' — ' + d.fichErro));
      ul.appendChild(li);
    });
  }
  function fichar() {
    if (!temChave()) return pedeChave('O fichamento usa IA: cole a sua chave da OpenRouter (há modelos grátis).');
    var todos = S.docs.filter(function (d) { return !d.duplicadoDe && !d.semTexto; });
    var refazer = todos.every(function (d) { return d.fich; });
    var alvos = refazer ? todos : todos.filter(function (d) { return !d.fich; });
    if (!alvos.length) return;
    var or = cliente(), model = ApiKeyManager.getModel(), ctrl = new AbortController(); ctrlAtual = ctrl;
    var st = $('#fich-status'), bar = $('#fich-bar'), prog = $('#fich-progress'), btn = $('#fich-btn'), stop = $('#fich-stop');
    btn.disabled = true; stop.hidden = false; prog.hidden = false; bar.style.width = '0%';
    var n = 0, fatal = null, falhas = 0, chain = Promise.resolve();
    alvos.forEach(function (d) {
      chain = chain.then(function () {
        if (ctrl.signal.aborted || fatal) return;
        st.textContent = 'Fichando ' + d.nome + ' (' + (n + 1) + ' de ' + alvos.length + ')…';
        marcaFich(d, 'run');
        return or.chatJSON({ model: model, messages: E.fichamentoMessages(d, S.empresa, S.empresa.areas), maxTokens: 16000, temperature: 0.2, reasoning: 'low', signal: ctrl.signal,
          onWait: function (ms) { st.textContent = 'O modelo pediu uma pausa (limite de uso). Continuo em ' + Math.round(ms / 1000) + ' s…'; } })
          .then(function (res) {
            var r = E.confereFichamento(res.obj, d, S.empresa.areas);
            d.fich = r.fich; d.descartados = r.descartados;
            if (!d.area && r.fich.area) { d.area = r.fich.area; d.areaSugerida = true; }
            E.finalizaDoc(d);
            delete d.fichErro;
            n++; bar.style.width = Math.round(100 * n / alvos.length) + '%';
            marcaFich(d, 'ok'); salva();
            // O quadro de conferência acompanha o fichamento: antes ele dizia «0 de 8 — ainda não feito»
            // por minutos enquanto a lista ao lado já mostrava os ✓ (cerebro-ia, aceitação de 09/12).
            try { renderChecks(monta()); } catch (x) { /* o quadro volta a ser montado no fim */ }
          }, function (e) {
            if (e && e.aborted) return;
            if (e && (e.fatal || e.httpStatus === 401 || e.httpStatus === 402 || e.httpStatus === 404)) fatal = e;
            else { falhas++; n++; d.fichErro = (e && e.message) || 'erro ao fichar'; marcaFich(d, 'bad', d.fichErro); salva(); }
          });
      });
    });
    chain.then(function () {
      if (fatal || ctrl.signal.aborted) return;
      var fatos = E.listaFatos(S.docs);
      var docsComFatos = {}; fatos.forEach(function (f) { docsComFatos[f.docId] = true; });
      if (Object.keys(docsComFatos).length < 2) { S.contradicoes = []; S.contradicoesConferidas = true; return; }
      st.textContent = 'Procurando contradições entre os documentos…';
      return or.chatJSON({ model: model, messages: E.contradicoesMessages(fatos.slice(0, 180)), maxTokens: 16000, temperature: 0.1, reasoning: 'low', signal: ctrl.signal })
        .then(function (res) { S.contradicoes = E.confereContradicoes(res.obj, fatos); S.contradicoesConferidas = true; },
          function (e) { if (!(e && e.aborted)) toast('Não deu para procurar contradições agora: ' + e.message, true); });
    }).then(function () {
      btn.disabled = false; stop.hidden = true; ctrlAtual = null;
      var custo = or.stats.custo;
      st.textContent = fatal ? 'Parei: ' + fatal.message : (ctrl.signal.aborted ? 'Parado. ' : '') + E.plural(n - falhas, 'documento fichado', 'documentos fichados') + (falhas ? ', ' + falhas + ' com erro (tente de novo)' : '') + ' com ' + ApiKeyManager.modelName(model) + '. Custo informado pela OpenRouter: US$ ' + custo.toFixed(4).replace('.', ',') + '.';
      invalidaProva(); renderCerebro(); salva();
    });
  }
  function marcaFich(d, estado, msg) {
    var lis = $$('#fich-list li'); var alvos = S.docs.filter(function (x) { return !x.duplicadoDe && !x.semTexto; });
    var i = alvos.indexOf(d); if (i < 0 || !lis[i]) return;
    var st = lis[i].querySelector('.st');
    st.className = 'st ' + (estado === 'ok' ? 'st-ok' : estado === 'bad' ? 'st-bad' : 'st-run');
    st.textContent = estado === 'ok' ? '✓' : estado === 'bad' ? '✗' : '…';
    var antigo = lis[i].querySelector('small'); if (antigo && estado !== 'bad') antigo.remove();
    if (estado === 'bad' && msg) { var sm = antigo || el('small'); sm.textContent = ' — ' + msg; lis[i].appendChild(sm); }
    if (estado === 'ok' && d.fich) {
      lis[i].querySelector('span:not(.st)').textContent = d.fich.titulo;
      lis[i].appendChild(el('small', null, ' — ' + E.plural(d.fich.fatos.length + d.fich.regras.length, 'fato/regra', 'fatos/regras')));
    }
  }
  function renderChecks(b) {
    var box = $('#checks'); box.textContent = '';
    function card(cls, titulo, big, texto) {
      var c = el('div', 'check-card ' + cls); c.appendChild(el('h4', null, titulo)); c.appendChild(el('p', 'big', big)); if (texto) c.appendChild(el('p', null, texto)); box.appendChild(c); return c;
    }
    var m = b.medidas;
    card(m.raiz.linhas < E.LIMITE_LINHAS ? 'ok' : 'warn', 'CLAUDE.md da raiz', m.raiz.linhas + ' linhas', '≈' + fmt(m.raiz.tokens) + ' tokens em toda conversa. Meta oficial: menos de 200 linhas.');
    var ativos = S.docs.filter(E.vaiProCerebro);
    card('ok', 'Documentos', fmt(ativos.length), '≈' + fmt(m.totalTokensDocs) + ' tokens, lidos só quando o Claude abre o arquivo.');
    var oc = { cpf: 0, cartao: 0, chave: 0, senha: 0 }; ativos.forEach(function (d) { Object.keys(d.ocultados || {}).forEach(function (k) { oc[k] = (oc[k] || 0) + d.ocultados[k]; }); });
    var ocN = oc.cpf + oc.cartao + oc.chave + oc.senha;
    card(ocN ? 'warn' : 'ok', 'Dados sensíveis ocultados', fmt(ocN), ocN ? [oc.cpf ? oc.cpf + ' CPF' : '', oc.cartao ? oc.cartao + ' cartão' : '', oc.senha ? oc.senha + ' senha' : '', oc.chave ? oc.chave + ' chave' : ''].filter(Boolean).join(' · ') + '. Saíram dos arquivos e da IA.' : 'Nenhum CPF, cartão, senha ou chave nos documentos.');
    var pend = pendentesOcr().length;
    if (pend) card('warn', 'Páginas escaneadas', fmt(pend), 'Sem transcrição ainda: o texto delas não está no cérebro. Volte à Prancha II para transcrever.');
    var fich = ativos.filter(function (d) { return d.fich; }).length, total = ativos.filter(function (d) { return !d.semTexto; }).length;
    var desc = ativos.reduce(function (a, d) { return a + (d.descartados || []).length; }, 0);
    card(fich === total && total ? 'ok' : 'warn', 'Fichamento', fich + ' de ' + total, fich ? E.plural(desc, 'item descartado', 'itens descartados') + ' porque a citação não estava no documento.' : 'Ainda não feito: o índice usa os títulos e as seções.');
    var cs = S.contradicoes || [];
    card(cs.length ? 'bad' : (S.contradicoesConferidas ? 'ok' : 'warn'), 'Contradições', S.contradicoesConferidas ? fmt(cs.length) : '—', S.contradicoesConferidas ? (cs.length ? 'Resolva antes de confiar: lista abaixo e em base/contradicoes.md.' : 'Nenhuma entre os documentos fichados.') : 'A busca roda depois do fichamento.');
    m.alertas.forEach(function (a) { card('bad', 'Atenção', '!', a); });
    if (S.reaberto && antesDoReabrir) {
      var mud = E.oQueMudou(antesDoReabrir, S.docs.filter(function (d) { return !d.duplicadoDe; }).map(versaoDe));
      card('ok', 'Desde o cérebro anterior', '+' + mud.novos.length, (mud.novos.length ? 'Novos: ' + mud.novos.slice(0, 6).join(', ') + (mud.novos.length > 6 ? '…' : '') + '. ' : '') + (mud.alterados.length ? 'Alterados: ' + mud.alterados.join(', ') + '. ' : '') + (mud.removidos.length ? 'Removidos: ' + mud.removidos.join(', ') + '.' : '') || 'Nada mudou ainda.');
    }
    if (cs.length) {
      var wrap = el('div', 'check-card bad conflicts'); wrap.appendChild(el('h4', null, 'O que os documentos dizem de jeitos diferentes'));
      cs.forEach(function (c) {
        var d = el('div', 'conflict'); d.appendChild(el('p', null, c.tema + (c.explicacao ? ' — ' + c.explicacao : '')));
        [c.a, c.b].forEach(function (x) { var p = el('p'); p.appendChild(el('span', 'src', x.docNome + ': ')); p.appendChild(el('q', null, x.citacao)); d.appendChild(p); });
        wrap.appendChild(d);
      });
      box.appendChild(wrap);
    }
    var descs = []; ativos.forEach(function (d) { (d.descartados || []).forEach(function (x) { descs.push({ d: d, x: x }); }); });
    if (descs.length) {
      var dw = el('div', 'check-card warn conflicts'); dw.appendChild(el('h4', null, 'O que a IA disse e não estava nos documentos (descartado)'));
      descs.slice(0, 30).forEach(function (it) { var p = el('p', 'descartado'); p.appendChild(el('s', null, it.x.texto)); p.appendChild(document.createTextNode(' — ' + it.x.tipo + ' de ' + it.d.nome)); dw.appendChild(p); });
      box.appendChild(dw);
    }
  }
  function renderArvore(b) {
    var ul = $('#tree'); ul.textContent = '';
    var paths = b.files.map(function (f) { return f.path; });
    if (paths.indexOf(arquivoAtual) < 0) arquivoAtual = 'CLAUDE.md';
    var pastas = {};
    function folderRow(nome, nivel) { var li = el('li'); var bt = el('button', 'folder indent-' + nivel); bt.type = 'button'; bt.disabled = true; bt.appendChild(icon('i-folder')); bt.appendChild(document.createTextNode(nome + '/')); li.appendChild(bt); ul.appendChild(li); }
    b.files.forEach(function (f) {
      var parts = f.path.split('/'), nivel = Math.min(parts.length - 1, 2);
      if (parts.length > 1) {
        var key = parts.slice(0, -1).join('/');
        if (!pastas[key]) {
          if (parts[0] === 'areas' && !pastas['areas']) { pastas['areas'] = true; folderRow('areas', 0); }
          pastas[key] = true;
          var label = parts.length >= 3 && parts[0] === 'areas' ? (parts.length === 3 ? parts[1] : parts[1] + '/docs') : parts.slice(0, -1).join('/');
          folderRow(label, parts[0] === 'areas' ? Math.min(parts.length - 2, 2) : 0);
        }
      }
      var li = el('li'); var bt = el('button', 'indent-' + nivel); bt.type = 'button'; bt.setAttribute('role', 'treeitem'); bt.setAttribute('aria-selected', f.path === arquivoAtual ? 'true' : 'false');
      bt.appendChild(icon('i-file')); bt.appendChild(document.createTextNode(parts[parts.length - 1]));
      bt.appendChild(el('span', 'size', '≈' + fmt(E.tokens(f.content)) + ' tk'));
      bt.addEventListener('click', function () { arquivoAtual = f.path; $$('#tree button[role="treeitem"]').forEach(function (x) { x.setAttribute('aria-selected', 'false'); }); bt.setAttribute('aria-selected', 'true'); mostraArquivo(b, f.path); });
      li.appendChild(bt); ul.appendChild(li);
    });
    mostraArquivo(b, arquivoAtual);
  }
  function mostraArquivo(b, path) {
    var f = b.files.filter(function (x) { return x.path === path; })[0] || b.files[0];
    $('#preview-title').textContent = f.path;
    $('#preview').textContent = f.content;
  }
  function nomeBase() { return 'cerebro-' + E.slugify(S.empresa.nome || 'empresa', 40); }
  function baixa(nome, blob) {
    var url = URL.createObjectURL(blob), a = el('a'); a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function baixaZip() {
    var b = monta(), pref = nomeBase() + '/';
    baixa(nomeBase() + '.zip', new Blob([E.writeZip(b.files.map(function (f) { return { path: pref + f.path, data: f.content }; }))], { type: 'application/zip' }));
    toast('Pasta baixada. Descompacte e abra o Claude Code dentro dela.');
  }
  function baixaProjetos() {
    var b = monta(), files = E.pacoteProjetos(S, b), pref = nomeBase() + '-projetos/';
    baixa(nomeBase() + '-projetos.zip', new Blob([E.writeZip(files.map(function (f) { return { path: pref + f.path, data: f.content }; }))], { type: 'application/zip' }));
    toast('Pacote baixado: envie os arquivos para o Projeto do claude.ai, o GPT ou o Gem; o 00-instrucoes.md vai nas instruções.');
  }
  function baixaRelatorio() {
    var b = monta();
    baixa('relatorio-' + nomeBase() + '.html', new Blob([E.relatorioHtml(S, b, S.prova)], { type: 'text/html;charset=utf-8' }));
  }

  // ───────────────────────── a prancha (assinatura): o cérebro em gravura
  function rnd(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  var CONTORNO = 'M120 262 C86 236 84 178 112 140 C138 100 190 70 252 60 C318 48 398 52 452 76 C512 102 548 150 548 206 C548 246 528 276 494 290 C470 300 446 300 428 296 C404 312 372 318 336 314 C292 310 262 300 236 292 C196 296 150 290 120 262 Z';
  var CENTRO = { x: 326, y: 246 };
  function setorPath(a0, a1) {
    var R = 420, pts = [CENTRO.x + ',' + CENTRO.y];
    for (var k = 0; k <= 8; k++) { var a = (a0 + (a1 - a0) * k / 8) * Math.PI / 180; pts.push((CENTRO.x + R * Math.cos(a)).toFixed(1) + ',' + (CENTRO.y - R * Math.sin(a)).toFixed(1)); }
    return 'M' + pts.join(' L') + ' Z';
  }
  function centroLobo(am) { var a = am * Math.PI / 180, r = am > 150 || am < 25 ? 150 : 128; return { x: CENTRO.x + r * Math.cos(a), y: CENTRO.y - r * Math.sin(a) * 0.92 }; }
  function bordaLobo(am) { var a = am * Math.PI / 180; return { x: CENTRO.x + 262 * Math.cos(a), y: CENTRO.y - 214 * Math.sin(a) }; }
  /**
   * Desenha a prancha num container. areas = [{nome, docs}]. prova = [{areaSlug, ok}] (opcional).
   */
  var pranchaSeq = 0;
  function desenhaPrancha(container, brain, prova, demo) {
    if (!container) return;
    container.textContent = '';
    var uid = 'pl' + (++pranchaSeq);
    var areas = demo ? demo : brain.areas.map(function (a) { var m = brain.medidas.areas.filter(function (x) { return x.slug === a.slug; })[0]; return { slug: a.slug, nome: a.nome, docs: m ? m.docs : 0, tokens: m ? m.tokensDocs : 0 }; });
    var svg = svgEl('svg', { viewBox: '0 0 640 440', class: 'brain-svg', role: 'img', 'aria-label': 'Prancha: o cérebro da empresa, com ' + areas.length + ' áreas' });
    var defs = svgEl('defs');
    var clip = svgEl('clipPath', { id: uid + '-c' }); clip.appendChild(svgEl('path', { d: CONTORNO })); defs.appendChild(clip);
    var clipCb = svgEl('clipPath', { id: uid + '-cb' }); clipCb.appendChild(svgEl('ellipse', { cx: 470, cy: 318, rx: 74, ry: 40 })); defs.appendChild(clipCb);
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 640, height: 440, class: 'paper' }));
    // cerebelo (base comum) com hachura
    svg.appendChild(svgEl('ellipse', { cx: 470, cy: 318, rx: 74, ry: 40, class: 'cerebellum' }));
    var gh = svgEl('g', { 'clip-path': 'url(#' + uid + '-cb)' });
    for (var hy = 286; hy < 360; hy += 7) gh.appendChild(svgEl('path', { d: 'M396 ' + hy + ' Q470 ' + (hy + 6) + ' 548 ' + hy, class: 'hatch', fill: 'none' }));
    svg.appendChild(gh);
    // tronco (o CLAUDE.md da raiz)
    svg.appendChild(svgEl('path', { d: 'M394 298 C400 338 404 370 402 424 L438 424 C434 378 432 342 432 298 Z', class: 'stem' }));
    // cérebro
    svg.appendChild(svgEl('path', { d: CONTORNO, class: 'cerebrum-fill' }));
    var lobes = svgEl('g', { 'clip-path': 'url(#' + uid + '-c)' });
    var n = Math.max(areas.length, 1), a0 = 196, a1 = -16, maxDocs = Math.max.apply(null, areas.map(function (a) { return a.docs || 0; }).concat([1]));
    var geo = [];
    areas.forEach(function (a, i) {
      var s0 = a0 + (a1 - a0) * i / n, s1 = a0 + (a1 - a0) * (i + 1) / n, am = (s0 + s1) / 2;
      var p = svgEl('path', { d: setorPath(s0, s1), class: 'lobe', fill: LAVAGENS[i % LAVAGENS.length], 'fill-opacity': (a.docs ? 0.35 + 0.6 * (a.docs / maxDocs) : 0.12).toFixed(2) });
      p.setAttribute('data-slug', a.slug);
      lobes.appendChild(p);
      geo.push({ a: a, am: am, c: centroLobo(am), b: bordaLobo(am), el: p });
    });
    // giros (traço de gravura), sempre o mesmo desenho
    var r = rnd(20261207);
    for (var g = 0; g < 26; g++) {
      var x = 120 + r() * 420, y = 80 + r() * 220, ang = r() * Math.PI, len = 50 + r() * 70, d = 'M' + x.toFixed(1) + ' ' + y.toFixed(1);
      for (var k = 1; k <= 4; k++) {
        var t = k / 4, nx = x + Math.cos(ang) * len * t, ny = y + Math.sin(ang) * len * t, w = (k % 2 ? 1 : -1) * (6 + r() * 7);
        var cx = x + Math.cos(ang) * len * (t - 0.125) - Math.sin(ang) * w, cy = y + Math.sin(ang) * len * (t - 0.125) + Math.cos(ang) * w;
        d += ' Q' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ' ' + nx.toFixed(1) + ' ' + ny.toFixed(1);
      }
      lobes.appendChild(svgEl('path', { d: d, class: 'gyrus' }));
    }
    svg.appendChild(lobes);
    svg.appendChild(svgEl('path', { d: CONTORNO, class: 'outline' }));
    // chamadas numeradas (legenda da prancha)
    geo.forEach(function (gm, i) {
      var out = { x: CENTRO.x + 300 * Math.cos(gm.am * Math.PI / 180), y: CENTRO.y - 236 * Math.sin(gm.am * Math.PI / 180) };
      out.x = Math.max(22, Math.min(618, out.x)); out.y = Math.max(22, Math.min(300, out.y));
      svg.appendChild(svgEl('path', { d: 'M' + gm.c.x.toFixed(1) + ' ' + gm.c.y.toFixed(1) + ' L' + out.x.toFixed(1) + ' ' + out.y.toFixed(1), class: 'leader' }));
      svg.appendChild(svgEl('circle', { cx: gm.c.x.toFixed(1), cy: gm.c.y.toFixed(1), r: 3, class: 'dot' }));
      svg.appendChild(svgEl('circle', { cx: out.x.toFixed(1), cy: out.y.toFixed(1), r: 14, class: 'num-bg' }));
      var tn = svgEl('text', { x: out.x.toFixed(1), y: out.y.toFixed(1), class: 'num' }); tn.textContent = String(i + 1); svg.appendChild(tn);
      gm.out = out;
    });
    var ts = svgEl('text', { x: 446, y: 414, class: 'lbl-stem' }); ts.textContent = 'CLAUDE.md'; svg.appendChild(ts);
    var tb = svgEl('text', { x: 552, y: 372, class: 'lbl-sub' }); tb.textContent = 'base'; svg.appendChild(tb);
    // a prova: o caminho de cada pergunta, do tronco ao lobo
    if (prova && prova.length) {
      var porArea = {};
      prova.forEach(function (pq, qi) {
        var gm = geo.filter(function (x) { return x.a.slug === pq.areaSlug; })[0]; if (!gm) return;
        var k = porArea[pq.areaSlug] = (porArea[pq.areaSlug] || 0) + 1;
        var ex = gm.c.x + ((k % 3) - 1) * 16, ey = gm.c.y + Math.floor((k - 1) / 3) * 16 - 8;
        var path = svgEl('path', { d: 'M416 300 C416 250 ' + ((416 + ex) / 2).toFixed(1) + ' ' + (ey + 40).toFixed(1) + ' ' + ex.toFixed(1) + ' ' + ey.toFixed(1), class: 'nerve anim' + (pq.ok ? '' : ' bad') });
        path.style.animationDelay = (qi * 0.08).toFixed(2) + 's';
        svg.appendChild(path);
        svg.appendChild(svgEl('circle', { cx: ex.toFixed(1), cy: ey.toFixed(1), r: 8, class: pq.ok ? 'mark-ok' : 'mark-bad' }));
        var tx = svgEl('text', { x: ex.toFixed(1), y: ey.toFixed(1), class: 'mark-txt' }); tx.textContent = pq.ok ? '✓' : '✗'; svg.appendChild(tx);
        gm.el.classList.add('is-hot');
      });
    }
    container.appendChild(svg);
    // legenda em texto (lê bem em qualquer tela)
    var ol = el('ol', 'legend');
    areas.forEach(function (a) { var li = el('li'); li.appendChild(el('strong', null, a.nome)); li.appendChild(document.createTextNode(demo ? '' : ' — ' + E.plural(a.docs || 0, 'documento', 'documentos') + (a.tokens ? ', ≈' + fmt(a.tokens) + ' tokens' : ''))); ol.appendChild(li); });
    container.appendChild(ol);
  }

  // ───────────────────────── prancha IV — a prova
  function perguntasAtuais(b) {
    S.perguntasProprias = $('#perguntas-proprias').value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 20);
    var lista = E.perguntasDaProva(S, b);
    return lista;
  }
  function renderProva() {
    var b = monta();
    $('#perguntas-proprias').value = (S.perguntasProprias || []).join('\n');
    var qs = S.prova.perguntas || E.perguntasDaProva(S, b);
    var ol = $('#perguntas'); ol.textContent = '';
    if (!qs.filter(function (q) { return q.esperado; }).length) {
      var li = el('li', null, temChave() ? 'Faça o fichamento na Prancha III: é dele que saem as perguntas (com a resposta e o trecho que prova). Você também pode escrever as perguntas da sua equipe abaixo.' : 'A prova usa IA: cole a sua chave da OpenRouter (há modelos grátis) e faça o fichamento na Prancha III.');
      ol.appendChild(li);
    }
    qs.forEach(function (q) {
      var li = el('li', null, q.pergunta);
      li.appendChild(el('span', 'src', q.esperado ? 'esperado em ' + q.esperado.path : 'pergunta da equipe'));
      ol.appendChild(li);
    });
    var ult = S.prova.rodadas[S.prova.rodadas.length - 1];
    desenhaPrancha($('#prova-plate'), b, ult ? ult.resultados.map(function (x) { return { areaSlug: areaDaRota(x, b), ok: respostaBoa(x) }; }) : null);
    renderResultados();
  }
  // Na prancha, ✓ acompanha o veredito verde da lista (gerada: certa; da equipe: com fonte conferida); o resto é ✗.
  function respostaBoa(x) { return x.av.veredito === 'certa' || x.av.veredito === 'fonte'; }
  function areaDaRota(x, b) {
    var p = (x.resp && x.resp.arquivo) || (x.rota && x.rota[0]) || (x.q.esperado && x.q.esperado.path) || '';
    var m = /^areas\/([^/]+)\//.exec(p); return m ? m[1] : '';
  }
  function provar(tipo) {
    if (!temChave()) return pedeChave('A prova usa IA: cole a sua chave da OpenRouter (há modelos grátis).');
    var b = monta();
    var qs;
    if (tipo === 'depois' && S.prova.perguntas) qs = S.prova.perguntas;
    else { qs = perguntasAtuais(b); S.prova = { perguntas: qs, rodadas: [] }; }
    if (!qs.length) { toast('Ainda não há perguntas: faça o fichamento na Prancha III ou escreva perguntas da equipe.', true); return; }
    var or = cliente(), model = ApiKeyManager.getModel(), ctrl = new AbortController(); ctrlAtual = ctrl;
    var st = $('#prova-status'), btn = $('#prova-btn'), stop = $('#prova-stop');
    btn.disabled = true; stop.hidden = false; $('#conserto-btn').disabled = true;
    var textosIA = {}; b.files.forEach(function (f) { if (/^areas\/[^/]+\/docs\//.test(f.path)) textosIA[f.path] = E.textoParaIA(f.content); });
    var rotas = {}, lotes = [];
    for (var i = 0; i < qs.length; i += 8) lotes.push(qs.slice(i, i + 8)); // lotes pequenos: menos raciocínio por chamada (COR-053)
    var chain = Promise.resolve(), off = 0;
    lotes.forEach(function (lote, li) {
      var base = off; off += lote.length;
      chain = chain.then(function () {
        if (ctrl.signal.aborted) return;
        st.textContent = 'O roteador está escolhendo os arquivos (lote ' + (li + 1) + ' de ' + lotes.length + ')…';
        return or.chatJSON({ model: model, messages: E.roteadorMessages(b.mapa, lote), maxTokens: 16000, temperature: 0, reasoning: 'low', signal: ctrl.signal,
          onWait: function (ms) { st.textContent = 'O modelo pediu uma pausa (limite de uso). Continuo em ' + Math.round(ms / 1000) + ' s…'; } }).then(function (res) {
          var r = E.parseRotas(res.obj, lote.length);
          lote.forEach(function (q, j) { rotas[q.id] = (r[j + 1] || []).filter(function (p) { return textosIA[p] !== undefined; }); });
        });
      });
    });
    var resultados = [];
    chain = chain.then(function () {
      if (ctrl.signal.aborted) return;
      var grupos = {};
      qs.forEach(function (q) { var rt = rotas[q.id] || []; var k = rt.slice().sort().join('|'); (grupos[k] = grupos[k] || []).push(q); });
      var keys = Object.keys(grupos), feitos = 0, c2 = Promise.resolve();
      keys.forEach(function (k) {
        c2 = c2.then(function () {
          if (ctrl.signal.aborted) return;
          var grupo = grupos[k], rota = k ? k.split('|') : [];
          if (!rota.length) { grupo.forEach(function (q) { resultados.push({ q: q, rota: [], resp: null, av: E.avaliaResposta(q, [], null, textosIA, S) }); }); return; }
          feitos++;
          st.textContent = 'O leitor está respondendo (' + feitos + ' de ' + keys.filter(Boolean).length + ' grupos de perguntas)…';
          var files = rota.map(function (p) { return { path: p, texto: E.clip(textosIA[p], 14000) }; });
          var numeradas = grupo.map(function (q, j) { return { n: j + 1, pergunta: q.pergunta }; });
          return or.chatJSON({ model: model, messages: E.leitorMessages(files, numeradas), maxTokens: 16000, temperature: 0, reasoning: 'low', signal: ctrl.signal,
            onWait: function (ms) { st.textContent = 'O modelo pediu uma pausa (limite de uso). Continuo em ' + Math.round(ms / 1000) + ' s…'; } }).then(function (res) {
            var resp = E.parseRespostas(res.obj);
            grupo.forEach(function (q, j) { resultados.push({ q: q, rota: rota, resp: resp[j + 1] || null, av: E.avaliaResposta(q, rota, resp[j + 1] || null, textosIA, S) }); });
          });
        });
      });
      return c2;
    });
    chain.then(function () {
      btn.disabled = false; stop.hidden = true; ctrlAtual = null; $('#conserto-btn').disabled = false;
      if (ctrl.signal.aborted) { st.textContent = 'Prova parada.'; return; }
      var ordem = {}; qs.forEach(function (q, i2) { ordem[q.id] = i2; });
      resultados.sort(function (a, b2) { return ordem[a.q.id] - ordem[b2.q.id]; });
      var resumo = E.resumoProva(resultados);
      S.prova.rodadas.push({ tipo: tipo || 'antes', quando: new Date().toISOString(), modelo: ApiKeyManager.modelName(model), resultados: resultados, resumo: resumo });
      if (S.prova.rodadas.length > 2) S.prova.rodadas = S.prova.rodadas.slice(-2);
      st.textContent = 'Prova feita com ' + ApiKeyManager.modelName(model) + '. Custo informado pela OpenRouter: US$ ' + or.stats.custo.toFixed(4).replace('.', ',') + '.';
      salva(); renderProva();
      var sc = $('#prova-score'); if (sc && sc.scrollIntoView) sc.scrollIntoView({ block: 'start', behavior: 'instant' });
    }, function (e) {
      btn.disabled = false; stop.hidden = true; ctrlAtual = null; $('#conserto-btn').disabled = false;
      st.textContent = (e && e.aborted) ? 'Prova parada.' : 'Parei: ' + ((e && e.message) || 'erro');
    });
  }
  function renderResultados() {
    var ol = $('#prova-results'), sc = $('#prova-score'), box = $('#conserto-box');
    ol.textContent = ''; sc.textContent = '';
    var rods = S.prova.rodadas || [];
    if (!rods.length) { sc.hidden = true; box.hidden = true; return; }
    var ult = rods[rods.length - 1], ant = rods.length > 1 ? rods[0] : null, s = ult.resumo;
    sc.hidden = false;
    function card(cls, t, big, txt) { var c = el('div', 'check-card ' + cls); c.appendChild(el('h4', null, t)); c.appendChild(el('p', 'big', big)); if (txt) c.appendChild(el('p', null, txt)); sc.appendChild(c); }
    if (s.total) {
      card(s.nota >= 80 ? 'ok' : s.nota >= 50 ? 'warn' : 'bad', ant ? 'Depois do conserto' : 'Respostas certas, com fonte', s.certas + ' de ' + s.total, ant ? 'Antes: ' + ant.resumo.certas + ' de ' + ant.resumo.total + ' (arquivo certo em ' + ant.resumo.rotas + ').' : 'A citação existe no arquivo e o número da resposta confere.');
      card(s.rotas === s.total ? 'ok' : 'warn', 'Chegou ao arquivo certo', s.rotas + ' de ' + s.total, 'O roteador só viu os CLAUDE.md, como o Claude Code.');
      Object.keys(s.porArea).forEach(function (a) { var x = s.porArea[a]; var nome = (S.empresa.areas.filter(function (y) { return y.slug === a; })[0] || { nome: a === 'geral' ? 'Geral' : a }).nome; card(x.certas === x.total ? 'ok' : 'warn', 'Área: ' + nome, x.certas + ' de ' + x.total); });
    }
    if (s.proprias) card(s.propriasComFonte === s.proprias ? 'ok' : 'warn', 'Perguntas da equipe', s.propriasComFonte + ' de ' + s.proprias, 'Com o trecho conferido no arquivo. Aqui a ferramenta confere a fonte, não se a resposta está certa.');
    if (s.emDisputa) card('bad', 'Respostas em disputa', String(s.emDisputa), 'O trecho citado é contradito por outro documento. Resolva as contradições (Prancha III) e rode a prova de novo.');
    var nota = el('p', 'hint'); nota.textContent = 'A prova simula, com o modelo ' + ult.modelo + ', como um modelo acha e responde pela estrutura. Não é o próprio Claude Code: serve para achar índice fraco, documento faltando e contradição.';
    sc.appendChild(nota);
    ult.resultados.forEach(function (x) {
      var li = el('li', 'result v-' + x.av.veredito);
      // rodadas gravadas antes da correção marcavam "certa" nas perguntas da equipe: o rótulo certo é "com fonte"
      var ved = (!x.q.esperado && x.av.veredito === 'certa') ? 'fonte' : x.av.veredito;
      li.className = 'result v-' + ved;
      var v = el('span', 'verdict'); v.appendChild(icon(ved === 'certa' || ved === 'fonte' ? 'i-check' : 'i-x')); v.appendChild(document.createTextNode(E.VEREDITOS[ved] || ved)); li.appendChild(v);
      if (x.av.contradicao && ved !== 'disputa') { var v2 = el('span', 'verdict verdict-dispute'); v2.appendChild(icon('i-x')); v2.appendChild(document.createTextNode('os documentos discordam')); li.appendChild(v2); }
      li.appendChild(el('h4', null, x.q.pergunta));
      if (x.resp && x.resp.resposta) li.appendChild(el('p', null, x.resp.resposta));
      if (x.resp && x.resp.citacao) {
        var bq = el('blockquote', null, x.resp.citacao); li.appendChild(bq);
        var p = el('p', 'src'); p.appendChild(el('span', 'qmark ' + (x.av.citacaoConferida ? 'ok' : 'bad'), x.av.citacaoConferida ? '✓ trecho conferido em ' : '✗ trecho não existe em ')); p.appendChild(document.createTextNode(x.resp.arquivo || (x.rota[0] || ''))); li.appendChild(p);
      }
      li.appendChild(el('p', 'hint', x.av.motivo + (x.q.esperado ? ' Esperado: ' + x.q.esperado.path + (x.av.rotaCerta === false ? ' (o roteador abriu ' + (x.rota.length ? x.rota.join(', ') : 'nenhum arquivo') + ').' : '') : '')));
      ol.appendChild(li);
    });
    var itens = E.itensConserto(ult.resultados, S);
    box.hidden = !itens.length || ult.tipo === 'depois';
    if (!box.hidden) $('#conserto-desc').textContent = E.plural(itens.length, 'documento não foi achado', 'documentos não foram achados') + ' pelo roteador. A IA reescreve só a linha do índice ' + (itens.length === 1 ? 'dele' : 'deles') + ' (em termos gerais, sem copiar as perguntas) e a prova roda de novo com as MESMAS perguntas.';
  }
  function consertar() {
    if (!temChave()) return pedeChave();
    var ult = S.prova.rodadas[S.prova.rodadas.length - 1]; if (!ult) return;
    var itens = E.itensConserto(ult.resultados, S); if (!itens.length) return;
    var or = cliente(), model = ApiKeyManager.getModel(), st = $('#prova-status'), btn = $('#conserto-btn');
    btn.disabled = true; st.textContent = 'Reescrevendo ' + E.plural(itens.length, 'linha do índice', 'linhas do índice') + '…';
    or.chatJSON({ model: model, messages: E.consertoMessages(itens), maxTokens: 16000, temperature: 0.2, reasoning: 'low' }).then(function (res) {
      var n = E.aplicaConserto(res.obj, itens, S);
      if (!n) { st.textContent = 'O modelo não devolveu linhas novas válidas. Tente de novo ou troque de modelo.'; btn.disabled = false; return; }
      S.prova.rodadas = [ult];
      salva();
      st.textContent = E.plural(n, 'linha reescrita', 'linhas reescritas') + '. Rodando a prova de novo com as mesmas perguntas…';
      provar('depois');
    }, function (e) { btn.disabled = false; st.textContent = 'Parei: ' + e.message; });
  }

  // ───────────────────────── exemplo e reabrir
  function carregaExemplo() {
    var btn = $('#exemplo-btn'); btn.disabled = true; btn.textContent = 'Carregando o exemplo…';
    fetch('samples/clinica-bem-estar/manifest.json', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('Não achei o exemplo (' + r.status + ').'); return r.json(); }).then(function (man) {
      S = novoEstado(); naoLidos = []; bytesPorDoc.clear(); antesDoReabrir = null;
      var e = man.empresa || {};
      S.empresa = { nome: e.nome || '', oQueFaz: e.oQueFaz || '', publico: e.publico || '', tom: e.tom || '', regras: e.regras || [], areas: (e.areas || AREAS_INICIAIS).map(function (n) { return { nome: n, slug: E.areaSlug(n) }; }) };
      renderEmpresa();
      var areas = {}; (man.arquivos || []).forEach(function (a) { if (a.area) areas[a.nome] = a.area; });
      var items = (man.arquivos || []).map(function (a) { return { name: a.nome, getBytes: function () { return fetch('samples/clinica-bem-estar/' + encodeURIComponent(a.nome), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('Não consegui baixar ' + a.nome + '.'); return r.arrayBuffer(); }).then(function (b) { return new Uint8Array(b); }); } }; });
      irPara(2);
      return adicionar(items, { areas: areas });
    }).then(function () { toast('Exemplo carregado: 9 documentos de uma clínica fictícia. Repare nas páginas escaneadas, na cópia e nos dados ocultados.'); })
      .catch(function (err) { toast(err.message, true); })
      .then(function () { btn.disabled = false; btn.textContent = 'Carregar o exemplo da clínica'; });
  }

  // ───────────────────────── arrastar pastas
  function lerEntrada(entry, prefix) {
    return new Promise(function (resolve) {
      if (entry.isFile) entry.file(function (f) { resolve([itemDeArquivo(f, prefix + f.name)]); }, function () { resolve([]); });
      else if (entry.isDirectory) {
        var reader = entry.createReader(), all = [];
        (function lote() {
          reader.readEntries(function (ents) {
            if (!ents.length) { Promise.all(all.map(function (e2) { return lerEntrada(e2, prefix + entry.name + '/'); })).then(function (arrs) { resolve([].concat.apply([], arrs)); }); return; }
            all = all.concat(Array.prototype.slice.call(ents)); lote();
          }, function () { resolve([]); });
        })();
      } else resolve([]);
    });
  }
  function onDrop(ev) {
    ev.preventDefault(); $('#dropzone').classList.remove('is-over');
    var dt = ev.dataTransfer; if (!dt) return;
    var entries = []; if (dt.items) for (var i = 0; i < dt.items.length; i++) { var en = dt.items[i].webkitGetAsEntry && dt.items[i].webkitGetAsEntry(); if (en) entries.push(en); }
    if (entries.length) Promise.all(entries.map(function (en2) { return lerEntrada(en2, ''); })).then(function (arrs) { adicionar([].concat.apply([], arrs)); });
    else adicionar(Array.prototype.slice.call(dt.files || []).map(function (f) { return itemDeArquivo(f); }));
  }

  // ───────────────────────── apagar dados e sair
  var wipeArmed = 0, AVISO_APAGADO = 'cerebro-ia_apagado';
  function apagaTudo() {
    var btn = $('#wipe-btn');
    if (!wipeArmed) { btn.textContent = 'Toque de novo para apagar'; wipeArmed = setTimeout(function () { wipeArmed = 0; btn.textContent = 'Apagar meus dados deste navegador'; }, 4000); return; }
    clearTimeout(wipeArmed); wipeArmed = 0;
    if (ctrlAtual) try { ctrlAtual.abort(); } catch (e) {}
    try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('cerebro-ia_') === 0 || k === 'maestria_member_session' || k === 'maestria_rate_counts') localStorage.removeItem(k); }); } catch (e) {}
    try { ApiKeyManager.clearAllKeys(); } catch (e) {}
    S = novoEstado(); bytesPorDoc.clear(); naoLidos = []; antesDoReabrir = null; brainAtual = null;
    dbLimpa().then(function () {
      // Zerar só o estado deixava na TELA os documentos, o nome da empresa e a prova de quem apagou:
      // quem entrasse em seguida, na mesma aba, via tudo (COR-118). Recarregar a página leva junto a tela e a memória.
      try { sessionStorage.setItem(AVISO_APAGADO, '1'); } catch (e) { /* sem sessionStorage: só não mostra o aviso */ }
      var lo = $('#logout-btn'); if (lo) lo.click();
      location.reload();
    });
  }

  // ───────────────────────── ligações
  function wire() {
    if (wired) return; wired = true;
    $$('.plate-tab').forEach(function (t) { t.addEventListener('click', function () { if (t.disabled) return; leEmpresa(); irPara(parseInt(t.getAttribute('data-step'), 10)); }); });
    $('#empresa-form').addEventListener('submit', function (e) {
      e.preventDefault(); leEmpresa();
      if (!S.empresa.nome) { $('#emp-erro').textContent = 'Dê um nome à empresa para seguir.'; $('#emp-nome').focus(); return; }
      if (!S.empresa.areas.length) { $('#emp-erro').textContent = 'Marque pelo menos uma área.'; return; }
      $('#emp-erro').textContent = ''; salva(); irPara(2);
    });
    ['#emp-nome', '#emp-faz', '#emp-publico', '#emp-tom', '#emp-regras'].forEach(function (s) { $(s).addEventListener('change', function () { leEmpresa(); salva(); irParaTabs(); }); });
    $('#area-add-btn').addEventListener('click', function () {
      var inp = $('#area-nova'), n = inp.value.trim().replace(/\s+/g, ' ');
      if (!n) { inp.focus(); return; }
      n = n.charAt(0).toUpperCase() + n.slice(1);
      var slug = E.areaSlug(n);
      if (slug === 'geral' || slug === 'base') { toast('Escolha outro nome: "' + n + '" já é usado pela estrutura.', true); return; }
      if (!S.empresa.areas.some(function (a) { return a.slug === slug; })) S.empresa.areas.push({ nome: n, slug: slug });
      inp.value = ''; renderChips(); salva();
    });
    $('#area-nova').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); $('#area-add-btn').click(); } });
    $('#exemplo-btn').addEventListener('click', carregaExemplo);
    $('#reabrir-input').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0]; if (!f) return;
      f.arrayBuffer().then(function (b) { return E.readZip(new Uint8Array(b)); }).then(function (ents) { reabre(ents, f.name); }).catch(function (err) { toast(err.message, true); });
      e.target.value = '';
    });
    var dz = $('#dropzone');
    dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('is-over'); });
    dz.addEventListener('dragleave', function () { dz.classList.remove('is-over'); });
    dz.addEventListener('drop', onDrop);
    dz.addEventListener('click', function (e) { if (e.target.closest('label, input, button')) return; $('#files-input').click(); });
    dz.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target === dz) { e.preventDefault(); $('#files-input').click(); } });
    $('#files-input').addEventListener('change', function (e) { adicionar(Array.prototype.slice.call(e.target.files || []).map(function (f) { return itemDeArquivo(f); })); e.target.value = ''; });
    $('#folder-input').addEventListener('change', function (e) { adicionar(Array.prototype.slice.call(e.target.files || []).map(function (f) { return itemDeArquivo(f); })); e.target.value = ''; });
    $('#ocr-btn').addEventListener('click', transcreve);
    $('#ocr-stop').addEventListener('click', function () { if (ctrlAtual) ctrlAtual.abort(); });
    $('#docs-voltar').addEventListener('click', function () { irPara(1); });
    $('#docs-seguir').addEventListener('click', function () { irPara(3); });
    $('#fich-btn').addEventListener('click', fichar);
    $('#fich-stop').addEventListener('click', function () { if (ctrlAtual) ctrlAtual.abort(); });
    $('#fich-model-change').addEventListener('click', function () { $('#manage-keys-btn').click(); });
    $('#opt-agents').addEventListener('change', function () { S.opcoes.agentsMd = this.checked; renderCerebro(); salva(); });
    $('#opt-contatos').addEventListener('change', function () { S.opcoes.ocultarContatos = this.checked; renderCerebro(); salva(); });
    $('#dl-zip').addEventListener('click', baixaZip);
    $('#prova-zip').addEventListener('click', baixaZip);
    $('#dl-projetos').addEventListener('click', baixaProjetos);
    $('#dl-relatorio').addEventListener('click', baixaRelatorio);
    $('#preview-copy').addEventListener('click', function () {
      var t = $('#preview').textContent;
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast('Copiado.'); }, function () { toast('Não deu para copiar aqui; selecione o texto e copie.', true); });
    });
    $('#brain-voltar').addEventListener('click', function () { irPara(2); });
    $('#brain-seguir').addEventListener('click', function () { irPara(4); });
    $('#prova-btn').addEventListener('click', function () { provar('antes'); });
    $('#prova-stop').addEventListener('click', function () { if (ctrlAtual) ctrlAtual.abort(); });
    $('#conserto-btn').addEventListener('click', consertar);
    $('#prova-voltar').addEventListener('click', function () { irPara(3); });
    $('#perguntas-proprias').addEventListener('change', function () { S.perguntasProprias = this.value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 20); S.prova.perguntas = null; salva(); renderProva(); });
    $('#wipe-btn').addEventListener('click', apagaTudo);
    $('#doc-modal-close').addEventListener('click', function () { fechaModal($('#doc-modal')); });
    $('#doc-modal .modal-overlay').addEventListener('click', function () { fechaModal($('#doc-modal')); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('#doc-modal').hidden) fechaModal($('#doc-modal')); });
    document.addEventListener('cerebro:keys-changed', atualizaChip);
    document.addEventListener('cerebro:model-changed', atualizaChip);
    var km = $('#key-modal');
    if (km && window.MutationObserver) new MutationObserver(function () { if (km.hidden) { atualizaChip(); if (S.step === 2) renderOcrBox(); if (S.step === 3) renderFichSheet(); } }).observe(km, { attributes: true, attributeFilter: ['hidden'] });
    dbGet().then(function (saved) {
      if (saved && saved.empresa && Array.isArray(saved.docs)) {
        S = Object.assign(novoEstado(), saved);
        S.prova = S.prova && Array.isArray(S.prova.rodadas) ? S.prova : { perguntas: null, rodadas: [] };
        if (S.reaberto && Array.isArray(S.reaberto.antes)) antesDoReabrir = S.reaberto.antes;
      }
      renderEmpresa(); atualizaChip();
      irPara(S.step && S.docs.length ? Math.min(S.step, brainPronto() ? 4 : 2) : (S.empresa.nome ? Math.min(S.step || 1, 2) : 1));
    });
  }

  // Sair: o login não tem senha, então os campos do formulário saem junto (COR-062).
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#logout-btn') : null;
    if (!t) return;
    if (ctrlAtual) try { ctrlAtual.abort(); } catch (x) {}
    ['#gate-email', '#gate-phone'].forEach(function (s) { var i = $(s); if (i) i.value = ''; });
    var ge = $('#gate-error'); if (ge) { ge.textContent = ''; ge.style.display = 'none'; }
  }, true);

  // A portaria (decorativa) mostra uma prancha de exemplo.
  function portaria() {
    desenhaPrancha($('#gate-brain'), null, null, ['Atendimento', 'Vendas', 'Marketing', 'Financeiro', 'Operações', 'Pessoas'].map(function (n, i) { return { slug: E.areaSlug(n), nome: n, docs: [4, 3, 2, 5, 3, 1][i] }; }));
  }

  // Liga quando a tela do app aparece, por qualquer caminho (COR-008/COR-044).
  function quandoApp() { var app = $('#app-screen'); if (app && app.classList.contains('active')) wire(); }
  window.addEventListener('maestria:app-ready', wire);
  document.addEventListener('DOMContentLoaded', function () {
    portaria();
    try { if (sessionStorage.getItem(AVISO_APAGADO)) { sessionStorage.removeItem(AVISO_APAGADO); toast('Tudo apagado deste navegador: documentos, chave e sessão.'); } } catch (e) { /* ok */ }
    quandoApp();
    var app = $('#app-screen');
    if (app && window.MutationObserver) new MutationObserver(quandoApp).observe(app, { attributes: true, attributeFilter: ['class'] });
  });
})();
