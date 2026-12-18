/**
 * Cérebro IA — motor sem DOM (roda no navegador e no Node para os testes).
 *
 * Lê os documentos da empresa (texto, Markdown, CSV, .xlsx, .docx, .pptx, HTML, legendas e as
 * páginas de texto de um PDF já extraídas pelo pdf.js), converte tudo em Markdown limpo, mascara
 * dados sensíveis, acha cópias, sugere a área, confere as citações que a IA devolve, monta a pasta
 * do segundo cérebro (CLAUDE.md raiz + uma pasta por área + base comum) seguindo a documentação
 * oficial do Claude Code, roda a contagem da prova e escreve o .zip.
 *
 * Fatos da documentação oficial (code.claude.com/docs/en/memory, conferidos em 07/12/2026):
 * - o CLAUDE.md da pasta aberta (e das pastas acima) carrega no início de toda sessão;
 * - o CLAUDE.md de uma SUBPASTA só carrega quando o Claude lê/escreve/edita um arquivo dela;
 * - meta: menos de 200 linhas por CLAUDE.md; comentários HTML de bloco não vão para o contexto;
 * - instruções contraditórias: o Claude escolhe uma ao acaso.
 *
 * Caracteres especiais são montados com String.fromCharCode (COR-097: a ferramenta de escrita
 * pode transformar escapes \u em caracteres invisíveis no código).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.CerebroEngine = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var VERSAO_ESTADO = 1;
  var LIMITE_LINHAS = 200;          // meta oficial por CLAUDE.md
  var MAX_MD = 400000;              // caracteres por documento convertido
  var CHARS_POR_TOKEN = 3.6;        // estimativa para português

  var COMBINING = new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g');
  var INVISIVEIS = new RegExp('[' + String.fromCharCode(0x200b) + '-' + String.fromCharCode(0x200d) + String.fromCharCode(0xfeff) + String.fromCharCode(0xad) + ']', 'g');
  var NBSP = new RegExp(String.fromCharCode(0xa0), 'g');
  var SOFT_HYPHEN_CHARS = String.fromCharCode(0x2010) + String.fromCharCode(0x2011);
  var HIFEN_FIM = new RegExp('[-' + SOFT_HYPHEN_CHARS + ']$');

  // ───────────────────────── utilidades de texto
  function clean(v) {
    if (v === null || v === undefined) return '';
    var s = String(v).trim();
    if (/^(null|undefined|n\/a|na|-|none|nenhum|nenhuma)$/i.test(s)) return ''; // COR-015
    return s;
  }
  function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function semAcento(s) { return String(s || '').normalize('NFD').replace(COMBINING, ''); }
  function normText(s) {
    return semAcento(s).toLowerCase().replace(/[^\p{L}\p{N}%$]+/gu, ' ').replace(/\s+/g, ' ').trim();
  }
  function tokens(s) { return Math.ceil(String(s || '').length / CHARS_POR_TOKEN); }
  function escapeHTML(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function slugify(s, max) {
    var out = semAcento(s).toLowerCase().replace(/&/g, ' e ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    out = out.slice(0, max || 60).replace(/-+$/g, '');
    return out || 'documento';
  }
  function uniqueSlug(base, taken) {
    var s = base, n = 2;
    while (taken[s]) { s = base + '-' + n; n++; }
    taken[s] = true;
    return s;
  }
  function limpaTexto(s) {
    return String(s || '').normalize('NFC').replace(/\r\n?/g, '\n').replace(INVISIVEIS, '').replace(NBSP, ' ')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[ \t]+\n/g, '\n');
  }
  function colapsaLinhas(s) { return String(s).replace(/\n{3,}/g, '\n\n').trim(); }
  // hash de 53 bits (cyrb53) para achar cópias idênticas
  function hash53(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0, ch; i < str.length; i++) {
      ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  /**
   * Identidade do arquivo de origem, pelos BYTES. Não muda com a transcrição de páginas, com o fichamento
   * nem ao reabrir o .zip (o texto guardado no .zip ganha título e pode sair com contatos ocultos; o hash
   * do texto muda, o do arquivo não). É por ela que "o mesmo arquivo arrastado de novo" é reconhecido (COR-117).
   */
  function hashBytes(u8) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0, n = u8.length; i < n; i++) { var b = u8[i]; h1 = Math.imul(h1 ^ b, 2654435761); h2 = Math.imul(h2 ^ b, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + '.' + u8.length.toString(36);
  }
  function hoje() { var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dataBR(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : String(iso || ''); }
  function plural(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }
  function yamlStr(s) { return '"' + String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ') + '"'; }

  // ───────────────────────── bytes e .zip (leitor e escritor reaproveitados do skills-ia)
  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  function encodeUtf8(s) { return encoder.encode(String(s)); }
  function decodeUtf8(b) { return new TextDecoder('utf-8').decode(b); }
  /** Texto de um arquivo do membro: UTF-8; se não for UTF-8 válido, Windows-1252 (exportações antigas). */
  function decodeText(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' }; }
    catch (e) {
      try { return { text: new TextDecoder('windows-1252').decode(u8), encoding: 'windows-1252' }; }
      catch (e2) { return { text: new TextDecoder('utf-8').decode(u8), encoding: 'utf-8 (com erros)' }; }
    }
  }
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('Este navegador não abre arquivos compactados (.docx, .xlsx, .zip). Use o Chrome, o Edge ou o Safari atualizados.'));
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }
  function isZip(u8) { return u8 && u8.length > 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04; }
  function isPdf(u8) { return u8 && u8.length > 4 && u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46; }
  /** Lê um .zip: [{path, bytes}] (pastas e lixo do macOS ficam de fora). wanted(path) filtra. */
  function readZip(input, wanted) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) return Promise.reject(new Error('Este arquivo não parece um .zip válido.'));
    var count = dv.getUint16(eocd + 10, true), cdOffset = dv.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff) return Promise.reject(new Error('Este arquivo usa o formato ZIP64, que a ferramenta não lê.'));
    var entries = [], p = cdOffset;
    for (var n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) return Promise.reject(new Error('O índice deste arquivo compactado está corrompido.'));
      var flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      var nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      var name = decodeUtf8(bytes.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, '/');
      entries.push({ name: name, method: method, csize: csize, lho: lho, encrypted: !!(flags & 1) });
      p += 46 + nlen + xlen + clen;
    }
    var out = [], chain = Promise.resolve();
    entries.forEach(function (e) {
      if (/\/$/.test(e.name) || /(^|\/)(__MACOSX|\.DS_Store)(\/|$)/.test(e.name)) return;
      if (wanted && !wanted(e.name)) return;
      chain = chain.then(function () {
        if (e.encrypted) { out.push({ path: e.name, bytes: null, error: 'protegido por senha' }); return; }
        var l = e.lho;
        if (dv.getUint32(l, true) !== 0x04034b50) { out.push({ path: e.name, bytes: null, error: 'cabeçalho corrompido' }); return; }
        var start = l + 30 + dv.getUint16(l + 26, true) + dv.getUint16(l + 28, true);
        var data = bytes.subarray(start, start + e.csize);
        if (e.method === 0) { out.push({ path: e.name, bytes: data.slice() }); return; }
        if (e.method === 8) return inflateRaw(data).then(function (u) { out.push({ path: e.name, bytes: u }); }, function () { out.push({ path: e.name, bytes: null, error: 'não deu para descompactar' }); });
        out.push({ path: e.name, bytes: null, error: 'compressão não suportada (' + e.method + ')' });
      });
    });
    return chain.then(function () { return out; });
  }
  /** Escreve um .zip sem compressão (STORE). files = [{path, data: string|Uint8Array}] */
  function writeZip(files) {
    var parts = [], central = [], offset = 0, now = new Date();
    var dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() / 2) & 31);
    var dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    files.forEach(function (f) {
      var nameBytes = encodeUtf8(f.path), data = typeof f.data === 'string' ? encodeUtf8(f.data) : f.data, crc = crc32(data);
      var lh = new Uint8Array(30 + nameBytes.length), lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x800, true); lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true); lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);
      var ch = new Uint8Array(46 + nameBytes.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x800, true);
      cv.setUint16(10, 0, true); cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      parts.push(lh, data); central.push(ch); offset += lh.length + data.length;
    });
    var cdSize = central.reduce(function (a, c) { return a + c.length; }, 0);
    var end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
    var all = parts.concat(central, [end]), total = all.reduce(function (a, c) { return a + c.length; }, 0);
    var out = new Uint8Array(total), pos = 0;
    all.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }

  // ───────────────────────── XML (Office) sem biblioteca
  function xmlDecode(s) {
    return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, e) {
      if (e[0] === '#') { var cp = (e[1] === 'x' || e[1] === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(cp); } catch (x) { return ''; } }
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
    });
  }
  function attr(tag, name) { var m = new RegExp('\\b' + name.replace(':', '\\:') + '="([^"]*)"').exec(tag); return m ? xmlDecode(m[1]) : ''; }
  function mdCell(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim(); }
  function mdTable(rows, maxRows) {
    rows = rows.filter(function (r) { return r.some(function (c) { return String(c || '').trim() !== ''; }); });
    if (!rows.length) return '';
    var width = rows.reduce(function (a, r) { return Math.max(a, r.length); }, 0);
    var lim = Math.min(rows.length, maxRows || 2000);
    var lines = [];
    for (var i = 0; i < lim; i++) {
      var r = rows[i].slice(); while (r.length < width) r.push('');
      lines.push('| ' + r.map(mdCell).join(' | ') + ' |');
      if (i === 0) lines.push('|' + new Array(width + 1).join(' --- |'));
    }
    if (rows.length > lim) lines.push('', '_(' + (rows.length - lim) + ' linhas a mais não foram incluídas.)_');
    return lines.join('\n');
  }

  // ───────────────────────── leitores
  function fromPlainText(text) {
    var lines = limpaTexto(text).split('\n'), out = [];
    lines.forEach(function (l) {
      var t = l.trim();
      // linha curta em CAIXA ALTA vira título (atas e manuais em .txt costumam usar)
      if (t.length >= 4 && t.length <= 80 && /\p{L}/u.test(t) && t === t.toUpperCase() && !/[.;,]$/.test(t)) out.push('## ' + capitaliza(t));
      else out.push(l.replace(/^\s*[•●▪◦]\s*/, '- '));
    });
    return colapsaLinhas(out.join('\n'));
  }
  function capitaliza(t) {
    var low = t.toLowerCase();
    return low.charAt(0).toUpperCase() + low.slice(1);
  }
  function parseCsv(text) {
    text = limpaTexto(text);
    var first = text.split('\n').slice(0, 5).join('\n');
    var cand = [';', ',', '\t'], delim = ',', best = -1;
    cand.forEach(function (d) { var c = first.split(d).length; if (c > best) { best = c; delim = d; } });
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (q) {
        if (ch === '"') { if (text.charAt(i + 1) === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function fromCsv(text, name) {
    var rows = parseCsv(text);
    return '## ' + tituloDoNome(name) + '\n\n' + mdTable(rows, 1500);
  }
  function colIndex(ref) {
    var m = /^([A-Z]+)/.exec(ref); if (!m) return -1;
    var n = 0; for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }
  function xmlTexts(xml) { var t = '', re = /<t\b[^>]*>([\s\S]*?)<\/t>/g, m; while ((m = re.exec(xml))) t += xmlDecode(m[1]); return t; }
  function parseSheetXml(xml, shared) {
    var rows = [], rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g, rm;
    while ((rm = rowRe.exec(xml))) {
      var row = [], cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, cm, next = 0;
      while ((cm = cRe.exec(rm[1]))) {
        var attrs = cm[1] || '', inner = cm[2] || '';
        var r = /\br="([A-Z]+\d+)"/.exec(attrs), t = /\bt="(\w+)"/.exec(attrs);
        var ci = r ? colIndex(r[1]) : next; next = ci + 1;
        var type = t ? t[1] : 'n', v = '';
        if (type === 'inlineStr') v = xmlTexts(inner);
        else {
          var vm = /<v>([\s\S]*?)<\/v>/.exec(inner), raw = vm ? xmlDecode(vm[1]) : '';
          if (type === 's') v = shared[parseInt(raw, 10)] || '';
          else if (type === 'b') v = raw === '1' ? 'VERDADEIRO' : 'FALSO';
          else v = numeroBR(raw);
        }
        row[ci] = v;
      }
      for (var i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
      rows.push(row);
    }
    return rows;
  }
  function numeroBR(raw) {
    if (!/^-?\d+(\.\d+)?(E-?\d+)?$/i.test(raw)) return raw;
    var n = Number(raw);
    if (!isFinite(n)) return raw;
    if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
    return String(Math.round(n * 100) / 100).replace('.', ',');
  }
  function fromXlsx(bytes) {
    return readZip(bytes, function (n) { return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n); }).then(function (ents) {
      var files = {}; ents.forEach(function (e) { if (e.bytes) files[e.path] = decodeUtf8(e.bytes); });
      var shared = [], ss = files['xl/sharedStrings.xml'] || '', m, re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      while ((m = re.exec(ss))) shared.push(xmlTexts(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
      var wb = files['xl/workbook.xml'] || '', rels = files['xl/_rels/workbook.xml.rels'] || '';
      var sheets = [], sre = /<sheet\b[^>]*>/g, sm;
      while ((sm = sre.exec(wb))) {
        var nome = attr(sm[0], 'name'), rid = attr(sm[0], 'r:id'), target = '';
        var rel = new RegExp('<Relationship\\b[^>]*Id="' + rid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*>').exec(rels);
        if (rel) target = attr(rel[0], 'Target').replace(/^\/?(xl\/)?/, 'xl/');
        if (/state="hidden"/.test(sm[0])) continue;
        sheets.push({ nome: nome, path: target });
      }
      if (!sheets.length) Object.keys(files).filter(function (n) { return /^xl\/worksheets\//.test(n); }).sort().forEach(function (p, i) { sheets.push({ nome: 'Planilha ' + (i + 1), path: p }); });
      var parts = [];
      sheets.forEach(function (s) {
        if (!files[s.path]) return;
        var t = mdTable(parseSheetXml(files[s.path], shared), 1500);
        if (t) parts.push('## Planilha: ' + s.nome + '\n\n' + t);
      });
      if (!parts.length) throw new Error('Não achei nenhuma planilha com dados dentro do .xlsx.');
      return parts.join('\n\n');
    });
  }
  function docxParagraph(p, numbering) {
    var style = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(p), outline = /<w:outlineLvl\b[^>]*w:val="(\d)"/.exec(p);
    var texto = '';
    var re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>/g, m;
    while ((m = re.exec(p))) texto += m[1] !== undefined ? xmlDecode(m[1]) : (m[0].indexOf('tab') > 0 ? ' ' : '\n');
    texto = texto.replace(/[ \t]+/g, ' ').trim();
    if (!texto) return '';
    var nivel = 0;
    if (style) {
      var sid = semAcento(style[1]).toLowerCase();
      var h = /^(heading|titulo|ttulo|cabecalho)\s*([1-6])$/.exec(sid);
      if (h) nivel = parseInt(h[2], 10);
      else if (/^(title|titulo)$/.test(sid)) nivel = 1;
    }
    if (!nivel && outline) nivel = Math.min(6, parseInt(outline[1], 10) + 1);
    if (nivel) return new Array(Math.min(nivel, 6) + 1).join('#') + ' ' + texto;
    if (/<w:numPr\b/.test(p)) {
      var ilvl = /<w:ilvl\b[^>]*w:val="(\d)"/.exec(p), numId = /<w:numId\b[^>]*w:val="(\d+)"/.exec(p);
      var indent = ilvl ? new Array(parseInt(ilvl[1], 10) + 1).join('  ') : '';
      var ordered = numId && numbering && numbering[numId[1]] === 'ordered';
      return indent + (ordered ? '1. ' : '- ') + texto;
    }
    // lista pelo ESTILO do parágrafo (a numeração mora no estilo, não no parágrafo): "List Bullet", "List Number",
    // "Com marcadores", "Numerada" e as variações com nível (2, 3…)
    if (style) {
      var ls = semAcento(style[1]).toLowerCase().replace(/[\s_-]+/g, '');
      var lm = /^(listbullet|commarcadores|listacommarcadores)(\d)?$/.exec(ls), ln = /^(listnumber|numerada|listanumerada|comnumeracao)(\d)?$/.exec(ls);
      if (lm || ln) return new Array(parseInt((lm || ln)[2] || '1', 10)).join('  ') + (ln ? '1. ' : '- ') + texto;
    }
    return texto;
  }
  function fromDocx(bytes) {
    return readZip(bytes, function (n) { return n === 'word/document.xml' || n === 'word/numbering.xml'; }).then(function (ents) {
      var doc = '', num = '';
      ents.forEach(function (e) { if (e.path === 'word/document.xml' && e.bytes) doc = decodeUtf8(e.bytes); if (e.path === 'word/numbering.xml' && e.bytes) num = decodeUtf8(e.bytes); });
      if (!doc) throw new Error('Este .docx não tem o conteúdo principal (word/document.xml).');
      // listas numeradas × marcadores
      var numbering = {};
      if (num) {
        var abs = {}, am, are = /<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g;
        while ((am = are.exec(num))) { var fmt = /<w:numFmt\b[^>]*w:val="([^"]+)"/.exec(am[2]); abs[am[1]] = fmt && fmt[1] !== 'bullet' ? 'ordered' : 'bullet'; }
        var nm, nre = /<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g;
        while ((nm = nre.exec(num))) { var a = /<w:abstractNumId\b[^>]*w:val="(\d+)"/.exec(nm[2]); if (a) numbering[nm[1]] = abs[a[1]] || 'bullet'; }
      }
      var body = (/<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(doc) || [, doc])[1];
      var out = [];
      // percorre tabelas e parágrafos na ordem
      var re = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>|<w:p\b[^>]*\/>/g, m;
      while ((m = re.exec(body))) {
        var chunk = m[0];
        if (chunk.indexOf('<w:tbl') === 0) {
          var rows = [], rr, rre = /<w:tr\b[\s\S]*?<\/w:tr>/g;
          while ((rr = rre.exec(chunk))) {
            var cells = [], cc, cre = /<w:tc\b[\s\S]*?<\/w:tc>/g;
            while ((cc = cre.exec(rr[0]))) {
              var ps = [], pm, pre = /<w:p\b[\s\S]*?<\/w:p>/g;
              while ((pm = pre.exec(cc[0]))) { var t = docxParagraph(pm[0], numbering).replace(/^#+\s*|^\s*(-|1\.)\s+/, ''); if (t) ps.push(t); }
              cells.push(ps.join(' / '));
            }
            rows.push(cells);
          }
          var tb = mdTable(rows, 500);
          if (tb) out.push(tb);
        } else {
          var line = docxParagraph(chunk, numbering);
          if (line) out.push(line);
        }
      }
      var md = [], prevList = false;
      out.forEach(function (l) {
        var isList = /^\s*(-|1\.)\s/.test(l);
        if (md.length && !(isList && prevList)) md.push('');
        md.push(l); prevList = isList;
      });
      return colapsaLinhas(md.join('\n'));
    });
  }
  function fromPptx(bytes) {
    return readZip(bytes, function (n) { return /^ppt\/slides\/slide\d+\.xml$/.test(n); }).then(function (ents) {
      var slides = ents.filter(function (e) { return e.bytes; }).map(function (e) { return { n: parseInt(/slide(\d+)\.xml$/.exec(e.path)[1], 10), xml: decodeUtf8(e.bytes) }; })
        .sort(function (a, b) { return a.n - b.n; });
      if (!slides.length) throw new Error('Não achei slides dentro do .pptx.');
      return slides.map(function (s) {
        var paras = [], pm, pre = /<a:p\b[\s\S]*?<\/a:p>/g;
        while ((pm = pre.exec(s.xml))) {
          var t = '', tm, tre = /<a:t>([\s\S]*?)<\/a:t>/g;
          while ((tm = tre.exec(pm[0]))) t += xmlDecode(tm[1]);
          t = t.trim(); if (t) paras.push(t);
        }
        if (!paras.length) return '';
        return '## Slide ' + s.n + ': ' + paras[0] + (paras.length > 1 ? '\n\n' + paras.slice(1).map(function (p) { return '- ' + p; }).join('\n') : '');
      }).filter(Boolean).join('\n\n');
    });
  }
  /** HTML salvo de uma página: só o conteúdo (scripts, estilos e menus ficam de fora). parse = DOMParser do navegador. */
  function fromHtml(text, parse) {
    if (!parse) return fromPlainText(String(text).replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'));
    var doc = parse(String(text));
    ['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'nav', 'form'].forEach(function (t) {
      var list = doc.querySelectorAll(t); for (var i = 0; i < list.length; i++) list[i].remove();
    });
    var rootEl = doc.querySelector('main') || doc.querySelector('article') || doc.body;
    if (!rootEl) return '';
    var out = [];
    function inline(el) { return String(el.textContent || '').replace(/\s+/g, ' ').trim(); }
    function walk(el) {
      var tag = (el.tagName || '').toLowerCase();
      if (/^h[1-6]$/.test(tag)) { var t = inline(el); if (t) out.push('', new Array(parseInt(tag[1], 10) + 1).join('#') + ' ' + t, ''); return; }
      if (tag === 'p' || tag === 'blockquote' || tag === 'figcaption' || tag === 'dd' || tag === 'dt') { var tp = inline(el); if (tp) out.push('', (tag === 'blockquote' ? '> ' : '') + tp, ''); return; }
      if (tag === 'li') { var tl = inline(el); if (tl) out.push('- ' + tl); return; }
      if (tag === 'table') {
        var rows = [];
        var trs = el.querySelectorAll('tr');
        for (var i = 0; i < trs.length; i++) { var cells = trs[i].querySelectorAll('th,td'), r = []; for (var j = 0; j < cells.length; j++) r.push(inline(cells[j])); rows.push(r); }
        var tb = mdTable(rows, 500); if (tb) out.push('', tb, ''); return;
      }
      if (tag === 'footer' || tag === 'header') { var tf = inline(el); if (tf && tag === 'footer') out.push('', '_Rodapé da página:_ ' + clip(tf, 300), ''); return; }
      var kids = el.children || [];
      if (!kids.length) { var tx = inline(el); if (tx) out.push('', tx, ''); return; }
      for (var k = 0; k < kids.length; k++) walk(kids[k]);
    }
    var title = doc.querySelector('title');
    walk(rootEl);
    var md = colapsaLinhas(out.join('\n'));
    if (title && title.textContent && md.indexOf('# ') !== 0 && !/^#\s/m.test(md)) md = '# ' + title.textContent.trim() + '\n\n' + md;
    return md;
  }
  /** Legendas .srt/.vtt: tira números e tempos, junta as falas em parágrafos e marca o tempo a cada ~2 min. */
  function fromSubtitles(text) {
    var lines = limpaTexto(text).split('\n'), out = [], buf = [], lastMark = -999, curT = 0, speaker = '';
    function flush() { if (buf.length) { out.push(buf.join(' ')); buf = []; } }
    lines.forEach(function (l) {
      var t = l.trim();
      if (!t || /^WEBVTT/i.test(t) || /^NOTE\b/.test(t) || /^\d+$/.test(t)) { if (!t) return; return; }
      var tm = /^(\d{1,2}:)?(\d{1,2}):(\d{2})[.,]\d{1,3}\s*-->/.exec(t);
      if (tm) {
        curT = (tm[1] ? parseInt(tm[1], 10) * 3600 : 0) + parseInt(tm[2], 10) * 60 + parseInt(tm[3], 10);
        if (curT - lastMark >= 120) { flush(); out.push('[' + fmtTempo(curT) + ']'); lastMark = curT; }
        return;
      }
      var v = /^<v\s+([^>]+)>/.exec(t);
      var who = v ? v[1].trim() : '';
      t = t.replace(/<[^>]+>/g, '').trim();
      if (!t) return;
      if (who && who !== speaker) { flush(); speaker = who; buf.push('**' + who + ':** ' + t); }
      else buf.push(t);
      if (buf.join(' ').length > 600) flush();
    });
    flush();
    return out.join('\n\n');
  }
  function fmtTempo(s) { var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ':' + pad2(m) : m) + ':' + pad2(x); }

  /**
   * PDF: recebe as páginas já extraídas pelo pdf.js — [{n, w, h, items:[{s, x, y, size, eol}]}] —
   * e devolve {pages:[md...], escaneadas:[n...]}. Monta as linhas pela posição, acha títulos pelo
   * tamanho da letra, tira cabeçalho/rodapé repetido e número de página, desfaz a hifenização.
   */
  function fromPdfPages(pages) {
    var allLines = [], sizes = {};
    pages.forEach(function (pg) {
      var items = (pg.items || []).filter(function (it) { return it.s && it.s.trim() !== '' || it.eol; });
      var lines = [];
      items.forEach(function (it) {
        var y = Math.round(it.y), size = Math.round((it.size || 10) * 2) / 2;
        var line = null;
        for (var i = lines.length - 1; i >= 0 && i >= lines.length - 4; i--) {
          if (Math.abs(lines[i].y - y) <= Math.max(2, size * 0.35)) { line = lines[i]; break; }
        }
        if (!line) { line = { y: y, parts: [], size: size }; lines.push(line); }
        line.parts.push({ x: it.x, s: it.s || '', w: it.w || 0 });
        if (size > line.size) line.size = size;
      });
      lines.sort(function (a, b) { return b.y - a.y; });
      lines.forEach(function (l) {
        l.parts.sort(function (a, b) { return a.x - b.x; });
        var txt = '', lastEnd = null;
        l.parts.forEach(function (p) {
          if (lastEnd !== null && p.x - lastEnd > 1.5 && !/\s$/.test(txt) && !/^\s/.test(p.s)) txt += ' ';
          txt += p.s; lastEnd = p.x + (p.w || p.s.length * l.size * 0.45);
        });
        l.text = txt.replace(/\s+/g, ' ').trim();
        if (l.text) { var k = String(l.size); sizes[k] = (sizes[k] || 0) + l.text.length; }
      });
      allLines.push(lines.filter(function (l) { return l.text; }));
    });
    // tamanho do corpo = o que tem mais caracteres
    var body = 10, bestChars = -1;
    Object.keys(sizes).forEach(function (k) { if (sizes[k] > bestChars) { bestChars = sizes[k]; body = parseFloat(k); } });
    var bigger = Object.keys(sizes).map(parseFloat).filter(function (s) { return s >= body * 1.18; }).sort(function (a, b) { return b - a; });
    function nivel(size) { var i = bigger.indexOf(size); if (i < 0) { for (var j = 0; j < bigger.length; j++) if (Math.abs(bigger[j] - size) < 0.6) { i = j; break; } } return i < 0 ? 0 : Math.min(i + 1, 3) + 0; }
    // cabeçalho e rodapé: linha (sem números) que se repete no topo/fim de metade ou mais das páginas
    var freq = {}, n = pages.length;
    allLines.forEach(function (lines) {
      var seen = {};
      lines.slice(0, 2).concat(lines.slice(-2)).forEach(function (l) { var k = l.text.replace(/\d+/g, '#').toLowerCase(); if (!seen[k]) { seen[k] = true; freq[k] = (freq[k] || 0) + 1; } });
    });
    function repetida(l) { if (n < 3) return false; var k = l.text.replace(/\d+/g, '#').toLowerCase(); return freq[k] >= Math.max(2, Math.ceil(n * 0.5)); }
    var md = [], escaneadas = [];
    allLines.forEach(function (lines, idx) {
      var chars = lines.reduce(function (a, l) { return a + l.text.length; }, 0);
      if (chars < 60) { escaneadas.push(idx + 1); md.push(''); return; }
      var out = [];
      lines.forEach(function (l, i) {
        if (repetida(l) && (i < 2 || i >= lines.length - 2)) return;
        if (/^(p[aá]gina\s*)?\d{1,4}(\s*(de|\/)\s*\d{1,4})?$/i.test(l.text)) return;
        var lv = l.text.length <= 140 ? nivel(l.size) : 0;
        var t = l.text.replace(/^[•●▪◦·]\s*/, '- ');
        if (lv) out.push({ t: new Array(lv + 2).join('#') + ' ' + t, h: true });
        else out.push({ t: t, h: false });
      });
      // junta linhas do mesmo parágrafo e desfaz a hifenização
      var paras = [], cur = '';
      out.forEach(function (o) {
        if (o.h || /^(- |\d{1,2}[.)] |[a-z]\) )/.test(o.t)) { if (cur) paras.push(cur); cur = ''; paras.push(o.t); return; }
        if (!cur) { cur = o.t; return; }
        if (HIFEN_FIM.test(cur) && /^\p{Ll}/u.test(o.t)) cur = cur.replace(new RegExp('[-' + SOFT_HYPHEN_CHARS + ']$'), '') + o.t;
        else if (/[.:;!?]$/.test(cur) && /^\p{Lu}/u.test(o.t) && cur.length < 90) { paras.push(cur); cur = o.t; }
        else cur += ' ' + o.t;
      });
      if (cur) paras.push(cur);
      var pageMd = [], prevList = false;
      paras.forEach(function (p) {
        var isList = /^(- |\d{1,2}[.)] |[a-z]\) )/.test(p);
        if (pageMd.length && !(isList && prevList)) pageMd.push('');
        pageMd.push(p); prevList = isList;
      });
      md.push(pageMd.join('\n'));
    });
    return { pages: md, escaneadas: escaneadas };
  }
  /** Junta as páginas de um PDF com o marcador de página (comentário HTML, só para quem lê o arquivo). */
  function joinPdfPages(pages, transcritas) {
    return pages.map(function (p, i) {
      var mark = '<!-- página ' + (i + 1) + (transcritas && transcritas[i + 1] ? ' · transcrita por IA a partir da imagem; confira números e nomes' : '') + ' -->';
      return mark + (p ? '\n\n' + p : '\n\n_(página sem texto: escaneada; ainda não transcrita)_');
    }).join('\n\n');
  }

  // ───────────────────────── tipos de arquivo
  var TIPOS = {
    pdf: 'PDF', docx: 'Word', xlsx: 'Planilha', pptx: 'Apresentação', csv: 'Planilha (CSV)', txt: 'Texto', md: 'Markdown',
    html: 'Página da web', vtt: 'Transcrição', srt: 'Transcrição', json: 'Dados (JSON)', imagem: 'Imagem (foto/escaneado)'
  };
  function detectKind(name, u8) {
    var ext = (/\.([a-z0-9]+)$/i.exec(name || '') || [, ''])[1].toLowerCase();
    if (/^cerebro-.*\.zip$/i.test(name || '') || (ext === 'zip')) return 'zip';
    if (ext === 'pdf' || isPdf(u8)) return 'pdf';
    if (ext === 'docx') return 'docx';
    if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
    if (ext === 'pptx') return 'pptx';
    if (ext === 'csv' || ext === 'tsv') return 'csv';
    if (ext === 'md' || ext === 'markdown') return 'md';
    if (ext === 'txt' || ext === 'text' || ext === 'log') return 'txt';
    if (ext === 'html' || ext === 'htm') return 'html';
    if (ext === 'vtt') return 'vtt';
    if (ext === 'srt') return 'srt';
    if (ext === 'json') return 'json';
    if (/^(jpe?g|png|webp)$/.test(ext)) return 'imagem';
    if (/^(doc|xls|ppt|rtf|odt|ods|odp|pages|numbers|key)$/.test(ext)) return 'antigo';
    return 'desconhecido';
  }
  function motivoNaoLido(kind, name) {
    if (kind === 'antigo') return 'Formato antigo ou de outro programa (' + ((/\.([a-z0-9]+)$/i.exec(name) || [, ''])[1]) + '). Salve como .docx, .xlsx, .pptx ou .pdf e arraste de novo.';
    return 'Formato que a ferramenta não lê. Aceitos: PDF, Word (.docx), planilhas (.xlsx, .csv), apresentações (.pptx), textos (.txt, .md), páginas (.html), transcrições (.vtt, .srt), fotos de documentos (.jpg, .png).';
  }
  function tituloDoNome(name) {
    var base = String(name || 'documento').replace(/^.*\//, '').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return base.charAt(0).toUpperCase() + base.slice(1);
  }

  // ───────────────────────── dados sensíveis
  function soDigitos(s) { return String(s).replace(/\D/g, ''); }
  function cpfValido(s) {
    var d = soDigitos(s); if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    var sum = 0, i; for (i = 0; i < 9; i++) sum += +d[i] * (10 - i);
    var r = (sum * 10) % 11; if (r === 10) r = 0; if (r !== +d[9]) return false;
    sum = 0; for (i = 0; i < 10; i++) sum += +d[i] * (11 - i);
    r = (sum * 10) % 11; if (r === 10) r = 0; return r === +d[10];
  }
  function cnpjValido(s) {
    var d = soDigitos(s); if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
    function dv(len) { var w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], s2 = 0; for (var i = 0; i < len; i++) s2 += +d[i] * w[i]; var r = s2 % 11; return r < 2 ? 0 : 11 - r; }
    return dv(12) === +d[12] && dv(13) === +d[13];
  }
  function luhn(s) {
    var d = soDigitos(s); if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
    var sum = 0, alt = false; for (var i = d.length - 1; i >= 0; i--) { var n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
    return sum % 10 === 0;
  }
  var RE_SEGREDOS = [
    { tipo: 'chave', re: /\bsk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g },
    { tipo: 'chave', re: /\bAKIA[0-9A-Z]{16}\b/g },
    { tipo: 'chave', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
    { tipo: 'chave', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
    { tipo: 'chave', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { tipo: 'chave', re: /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}\b/g },
    { tipo: 'chave', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
    { tipo: 'senha', re: /\b(senha|password|passwd|pwd|token|api[ _-]?key|chave de api|pin)\b(\s*(do|da|de)\s+[\p{L} ]{2,30})?\s*[:=]\s*(?!\[senha oculta\])\S+/giu } // idempotente: não mascara de novo
  ];
  /** Acha dados sensíveis. Devolve [{tipo, inicio, fim, valor}] sem sobreposição. */
  function findSensitive(text) {
    var s = String(text || ''), hits = [];
    function add(tipo, a, b) { hits.push({ tipo: tipo, inicio: a, fim: b, valor: s.slice(a, b) }); }
    RE_SEGREDOS.forEach(function (r) { r.re.lastIndex = 0; var m; while ((m = r.re.exec(s))) add(r.tipo, m.index, m.index + m[0].length); });
    var m;
    var reCpf = /(?<![\d.\/-])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d\/-])(?!\.\d)/g; // COR-141: o ponto final da frase não é mais número
    while ((m = reCpf.exec(s))) if (cpfValido(m[0])) add('cpf', m.index, m.index + m[0].length);
    var reCnpj = /(?<![\d.\/-])\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?![\d\/-])(?!\.\d)/g;
    while ((m = reCnpj.exec(s))) if (cnpjValido(m[0])) add('cnpj', m.index, m.index + m[0].length);
    var reCard = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
    while ((m = reCard.exec(s))) if (luhn(m[0]) && !cpfValido(m[0]) && !cnpjValido(m[0])) add('cartao', m.index, m.index + m[0].length);
    var reMail = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    while ((m = reMail.exec(s))) add('email', m.index, m.index + m[0].length);
    var reTel = /(?<![\d\w])(?:\+?55\s?)?\(?\d{2}\)?\s?(?:9\s?)?\d{4}[-\s]?\d{4}(?![\d\w])/g;
    while ((m = reTel.exec(s))) if (!cpfValido(m[0]) && soDigitos(m[0]).length >= 10) add('telefone', m.index, m.index + m[0].length);
    hits.sort(function (a, b) { return a.inicio - b.inicio || (b.fim - b.inicio) - (a.fim - a.inicio); });
    var out = [], end = -1;
    hits.forEach(function (h) { if (h.inicio >= end) { out.push(h); end = h.fim; } });
    return out;
  }
  var ROTULO_OCULTO = { cpf: '[CPF oculto]', cnpj: '[CNPJ]', cartao: '[cartão oculto]', chave: '[chave oculta]', senha: '[senha oculta]', email: '[e-mail]', telefone: '[telefone]' };
  // Nome de cada tipo de dado oculto, no singular e no plural: «1 CPF», «2 chaves», «2 cartões». Um só lugar para a
  // linha do documento, o quadro de conferência e o relatório (antes: «2 chave» e «1 cpf» — aceitação de 10/12).
  var NOME_TIPO = { cpf: ['CPF', 'CPFs'], cnpj: ['CNPJ', 'CNPJs'], cartao: ['cartão', 'cartões'], chave: ['chave', 'chaves'], senha: ['senha', 'senhas'], email: ['e-mail', 'e-mails'], telefone: ['telefone', 'telefones'] };
  function rotuloOculto(tipo, n) { var r = NOME_TIPO[tipo]; return n + ' ' + (r ? (n === 1 ? r[0] : r[1]) : tipo); }
  /** Mascara os tipos pedidos. tipos = {cpf:true,...}. A senha guarda o rótulo ("Senha do sistema: [senha oculta]"). */
  function maskSensitive(text, tipos) {
    var s = String(text || ''), hits = findSensitive(s), out = '', pos = 0, cont = {};
    hits.forEach(function (h) {
      if (!tipos[h.tipo]) return;
      cont[h.tipo] = (cont[h.tipo] || 0) + 1;
      out += s.slice(pos, h.inicio);
      if (h.tipo === 'senha') { var lab = /^[^:=]+[:=]\s*/.exec(h.valor); out += (lab ? lab[0] : '') + ROTULO_OCULTO.senha; }
      else out += ROTULO_OCULTO[h.tipo];
      pos = h.fim;
    });
    return { text: out + s.slice(pos), contagem: cont };
  }
  var SEMPRE = { cpf: true, cartao: true, chave: true, senha: true };
  var CONTATOS = { email: true, telefone: true };
  var MARCADORES = { cpf: '[CPF oculto]', cartao: '[cartão oculto]', chave: '[chave oculta]', senha: '[senha oculta]' };
  function contaOcultos(text) {
    var c = {}, s = String(text || '');
    Object.keys(MARCADORES).forEach(function (k) { var n = s.split(MARCADORES[k]).length - 1; if (n) c[k] = n; });
    return c;
  }
  function contaSensiveis(text) { var c = {}; findSensitive(text).forEach(function (h) { c[h.tipo] = (c[h.tipo] || 0) + 1; }); return c; }
  /** Texto que vai para a IA: segredos já saíram na leitura; aqui saem também e-mails e telefones. */
  function textoParaIA(md) { return maskSensitive(md, CONTATOS).text; }

  // ───────────────────────── leitura de um arquivo (orquestra os leitores)
  /**
   * opts: { parseHTML(text) → Document, pdfPages: [...] (quando é PDF, já extraído pelo app) }
   * Devolve um doc: {id, nome, kind, md, pg?, escaneadas, sensiveis, hash, palavras, tokens, avisos, titulo}
   */
  function lerArquivo(name, bytes, opts) {
    opts = opts || {};
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    var kind = opts.kind || detectKind(name, u8);
    var p;
    if (kind === 'pdf') p = Promise.resolve(fromPdfPages(opts.pdfPages || []));
    else if (kind === 'docx') p = fromDocx(u8);
    else if (kind === 'xlsx') p = fromXlsx(u8);
    else if (kind === 'pptx') p = fromPptx(u8);
    else if (kind === 'imagem') p = Promise.resolve({ pages: [''], escaneadas: [1] });
    else if (kind === 'csv' || kind === 'txt' || kind === 'md' || kind === 'html' || kind === 'vtt' || kind === 'srt' || kind === 'json') {
      var dec = decodeText(u8), t = dec.text;
      if (kind === 'csv') p = Promise.resolve(fromCsv(t, name));
      else if (kind === 'md') p = Promise.resolve(colapsaLinhas(limpaTexto(t)));
      else if (kind === 'html') p = Promise.resolve(fromHtml(t, opts.parseHTML));
      else if (kind === 'vtt' || kind === 'srt') p = Promise.resolve(fromSubtitles(t));
      else if (kind === 'json') p = Promise.resolve('```json\n' + clip(limpaTexto(t), 60000) + '\n```');
      else p = Promise.resolve(fromPlainText(t));
      if (dec.encoding !== 'utf-8') opts._aviso = 'O arquivo não estava em UTF-8; foi lido como ' + dec.encoding + '. Confira os acentos.';
    } else return Promise.reject(Object.assign(new Error(motivoNaoLido(kind, name)), { naoLido: true, kind: kind }));
    return p.then(function (res) {
      var doc = { id: 'd' + hash53(name + ':' + u8.length + ':' + Math.random()).slice(0, 9), nome: String(name).replace(/^.*\//, ''), caminhoOriginal: String(name), kind: kind,
        area: '', avisos: [], escaneadas: [], transcritas: {}, fich: null, descartados: [], lidoEm: hoje(), hashFonte: hashBytes(u8) };
      if (opts._aviso) doc.avisos.push(opts._aviso);
      if (typeof res === 'object' && res && res.pages) {
        doc.pg = res.pages.map(function (x) { return limpaTexto(x); });
        doc.escaneadas = res.escaneadas.slice();
        doc.paginas = res.pages.length;
      } else doc.md = limpaTexto(res);
      return finalizaDoc(doc);
    });
  }
  /** Recalcula md, máscara, hash e números de um doc (depois de ler ou de transcrever uma página). */
  function finalizaDoc(doc) {
    // as páginas guardadas também saem mascaradas: CPF, cartão, senha e chave não ficam gravados nem no navegador
    if (doc.pg) doc.pg = doc.pg.map(function (p) { return maskSensitive(p, SEMPRE).text; });
    var raw = doc.pg ? joinPdfPages(doc.pg, doc.transcritas) : String(doc.md || '');
    if (raw.length > MAX_MD) { raw = raw.slice(0, MAX_MD); if (doc.avisos.indexOf('Documento muito grande: só os primeiros 400 mil caracteres entram no cérebro.') < 0) doc.avisos.push('Documento muito grande: só os primeiros 400 mil caracteres entram no cérebro.'); }
    var masked = maskSensitive(raw, SEMPRE); // idempotente: texto já mascarado não muda
    doc.md = masked.text;
    doc.sensiveis = contaSensiveis(doc.md);  // e-mails, telefones e CNPJ (ficam nos arquivos)
    doc.ocultados = contaOcultos(doc.md);    // contado pelos marcadores: não se perde ao refazer
    // O aviso "_(página sem texto: escaneada…)_" não é texto do documento: se contasse, toda página escaneada
    // teria as mesmas 7 "palavras" e o mesmo hash, e duas fotos diferentes sairiam como cópia uma da outra (COR-121).
    var plain = doc.md.replace(/<!--[\s\S]*?-->/g, ' ').replace(/_\(página sem texto:[^)]*\)_/g, ' ');
    doc.palavras = (plain.match(/[\p{L}\p{N}]+/gu) || []).length;
    doc.tokens = tokens(doc.md);
    doc.hash = hash53(normText(plain));
    doc.titulo = doc.fich && doc.fich.titulo ? doc.fich.titulo : tituloDe(doc);
    doc.semTexto = doc.palavras < 2;
    doc.anoMaisRecente = anoMaisRecente(plain);
    return doc;
  }
  function tituloDe(doc) {
    if (doc.kind === 'xlsx' || doc.kind === 'csv') return tituloDoNome(doc.nome); // o nome da aba ("Serviços") diz pouco
    var m = /^#{1,2}\s+(.{3,90})$/m.exec(doc.md || '');
    var t = m ? m[1].replace(/^Planilha:\s*/, '').replace(/^Slide \d+:\s*/, '').trim() : '';
    // "1. Antes de enviar" é a primeira SEÇÃO de um documento cujo título ficou no cabeçalho repetido das páginas:
    // o nome do arquivo diz mais.
    if (t && !/^\[?\d+[:.]?\d*\]?$/.test(t) && !/^\d{1,2}[.)]\s/.test(t)) return clip(t, 90);
    return tituloDoNome(doc.nome);
  }
  function anoMaisRecente(text) {
    var anos = (String(text).match(/\b(19[89]\d|20[0-4]\d)\b/g) || []).map(Number);
    return anos.length ? Math.max.apply(null, anos) : 0;
  }
  function secoes(md, max) {
    var out = [], re = /^#{1,3}\s+(.+)$/gm, m;
    while ((m = re.exec(md || '')) && out.length < (max || 12)) { var t = m[1].replace(/^Planilha:\s*/, '').trim(); if (t && out.indexOf(t) < 0) out.push(clip(t, 70)); }
    return out;
  }
  /**
   * Marca as cópias: mesmo arquivo de origem (bytes) ou mesmo texto. Uma cópia que veio de um cérebro
   * reaberto não tem texto (ela ficou fora do .zip): continua cópia enquanto o original estiver na lista (COR-117).
   */
  function marcaDuplicados(docs) {
    var porTexto = {}, porFonte = {}, ids = {};
    docs.forEach(function (d) { ids[d.id] = true; });
    docs.forEach(function (d) {
      d.duplicadoDe = null;
      if (d.copiaFixa && ids[d.copiaFixa] && d.copiaFixa !== d.id) { d.duplicadoDe = d.copiaFixa; return; }
      var chaves = [];
      if (!d.semTexto && d.hash) chaves.push(d.hash);
      if (d.hashSalvo && chaves.indexOf(d.hashSalvo) < 0) chaves.push(d.hashSalvo);
      var dono = d.hashFonte && porFonte[d.hashFonte];
      for (var i = 0; i < chaves.length && !dono; i++) dono = porTexto[chaves[i]];
      if (dono) { d.duplicadoDe = dono; return; }
      if (d.hashFonte) porFonte[d.hashFonte] = d.id;
      chaves.forEach(function (k) { porTexto[k] = d.id; });
    });
    return docs;
  }
  /**
   * É a mesma versão do mesmo arquivo? Mesmos bytes, ou mesmo texto (o lido agora ou o que estava guardado
   * no .zip). Documento sem texto (página escaneada ainda não transcrita) só conta pelos bytes: o "texto"
   * de dois escaneados diferentes é igual (vazio).
   */
  function mesmaVersao(a, b) {
    if (!a || !b) return false;
    if (a.hashFonte && b.hashFonte && a.hashFonte === b.hashFonte) return true;
    function textos(d) { var t = []; if (!d.semTexto && d.hash) t.push(d.hash); if (d.hashSalvo) t.push(d.hashSalvo); return t; }
    var ta = textos(a), tb = textos(b);
    return ta.some(function (x) { return tb.indexOf(x) >= 0; });
  }

  // ───────────────────────── áreas
  var AREAS_PADRAO = [
    { nome: 'Atendimento', kw: ['atendimento', 'cliente', 'paciente', 'aluno', 'suporte', 'reclama', 'agendamento', 'agendar', 'remarca', 'cancelamento', 'whatsapp', 'sac', 'faq', 'perguntas frequentes', 'recepção', 'recepcao', 'confirmação'] },
    { nome: 'Vendas', kw: ['venda', 'vendas', 'proposta', 'comissão', 'comissao', 'desconto', 'funil', 'lead', 'oferta', 'orçamento', 'orcamento', 'negociação', 'fechamento', 'script'] },
    { nome: 'Marketing', kw: ['marketing', 'campanha', 'anúncio', 'anuncio', 'instagram', 'post', 'conteúdo', 'conteudo', 'marca', 'branding', 'tom de voz', 'redes sociais', 'tráfego', 'trafego', 'copy'] },
    { nome: 'Financeiro', kw: ['financeiro', 'pagamento', 'preço', 'preco', 'tabela de preços', 'valor', 'boleto', 'pix', 'nota fiscal', 'contas', 'fluxo de caixa', 'inadimpl', 'cobrança', 'cobranca', 'convênio', 'convenio', 'reembolso', 'faturamento'] },
    { nome: 'Operações', kw: ['processo', 'procedimento', 'protocolo', 'estoque', 'entrega', 'logística', 'logistica', 'pop', 'checklist', 'higieniza', 'limpeza', 'fornecedor', 'manutenção', 'manutencao', 'operação', 'operacao'] },
    { nome: 'Jurídico', kw: ['contrato', 'cláusula', 'clausula', 'lgpd', 'termo de uso', 'termos de uso', 'política de privacidade', 'jurídico', 'juridico', 'processo judicial', 'procuração', 'procuracao', 'petição', 'peticao'] },
    { nome: 'Pessoas', kw: ['treinamento', 'colaborador', 'funcionário', 'funcionario', 'equipe', 'contratação', 'contratacao', 'férias', 'ferias', 'salário', 'salario', 'onboarding', 'cargo', 'escala', 'rh'] },
    { nome: 'Produto', kw: ['produto', 'serviço', 'servico', 'funcionalidade', 'especificação', 'especificacao', 'catálogo', 'catalogo', 'portfólio', 'portfolio', 'roadmap', 'manual do produto'] },
    { nome: 'Diretoria', kw: ['ata', 'reunião', 'reuniao', 'decidimos', 'decisão', 'decisao', 'estratégia', 'estrategia', 'meta', 'planejamento', 'diretoria', 'conselho', 'okr'] }
  ];
  function areaSlug(nome) { return slugify(nome, 40); }
  /** Sugere a área entre as do membro (nome do arquivo pesa 3×). Sem pista → ''. */
  function sugereArea(doc, areas) {
    var nomeN = normText(doc.nome), texto = normText(String(doc.md || '').slice(0, 20000));
    var best = '', bestScore = 0;
    areas.forEach(function (a) {
      var pad = AREAS_PADRAO.filter(function (p) { return normText(p.nome) === normText(a.nome); })[0];
      var kws = (pad ? pad.kw : []).concat([a.nome]);
      var sc = 0;
      kws.forEach(function (k) {
        var kn = normText(k); if (!kn) return;
        if (nomeN.indexOf(kn) >= 0) sc += 3;
        var idx = 0, c = 0; while ((idx = texto.indexOf(kn, idx)) >= 0 && c < 8) { c++; idx += kn.length; }
        sc += c;
      });
      if (sc > bestScore) { bestScore = sc; best = a.slug; }
    });
    return bestScore >= 2 ? best : '';
  }

  // ───────────────────────── trecho para a IA
  function trechoParaIA(doc, max) {
    max = max || 9000;
    var txt = textoParaIA(doc.md).replace(/<!--[\s\S]*?-->/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (txt.length <= max) return { texto: txt, completo: true };
    var head = txt.slice(0, Math.floor(max * 0.62));
    var midStart = Math.floor(txt.length / 2) - Math.floor(max * 0.12);
    var mid = txt.slice(midStart, midStart + Math.floor(max * 0.18));
    var tail = txt.slice(txt.length - Math.floor(max * 0.16));
    var sec = secoes(doc.md, 30);
    return { texto: (sec.length ? 'SEÇÕES DO DOCUMENTO: ' + sec.join(' | ') + '\n\n' : '') + head + '\n\n[…]\n\n' + mid + '\n\n[…]\n\n' + tail, completo: false };
  }

  // ───────────────────────── prompts
  function perfilTexto(emp) {
    return [
      'Empresa: ' + (clean(emp.nome) || '(sem nome)'),
      emp.oQueFaz ? 'O que faz: ' + emp.oQueFaz : '',
      emp.publico ? 'Para quem: ' + emp.publico : ''
    ].filter(Boolean).join('\n');
  }
  function fichamentoMessages(doc, emp, areas) {
    var tr = trechoParaIA(doc, 9000);
    var sys = 'Você faz o FICHAMENTO de um documento interno de uma empresa brasileira, para montar a base de conhecimento que o Claude Code vai consultar.\n' +
      'Regras:\n' +
      '- Use SOMENTE o que está escrito no documento. Não complete com conhecimento geral.\n' +
      '- Toda "citacao" é um trecho COPIADO LITERALMENTE do documento (de 4 a 30 palavras), sem trocar nenhuma palavra ou número. Citação que não estiver no documento será descartada.\n' +
      '- Fatos: o que vale para a empresa como regra geral — preços, prazos, quantidades, horários de funcionamento, contatos de setor, nomes de produtos/serviços, quem é responsável por quê. NÃO inclua episódios de um cliente, paciente ou funcionário específico, dados de pessoas, nem a logística da própria reunião (horário, quem estava presente).\n' +
      '- Regras: o que deve ou não deve ser feito ("sempre", "nunca", "só", "é proibido", "deve").\n' +
      '- Decisões: só quando o texto diz que algo FOI decidido (atas, comunicados), com a data se houver (AAAA-MM-DD).\n' +
      '- Perguntas: 2 ou 3 perguntas que alguém da equipe faria e que ESTE documento responde, com a resposta curta e a citação que prova.\n' +
      '- Escreva em português do Brasil. Responda APENAS com o objeto JSON, sem markdown.';
    var user = perfilTexto(emp) + '\n\n' +
      'Áreas da empresa: ' + areas.map(function (a) { return a.slug + ' (' + a.nome + ')'; }).join(', ') + '\n\n' +
      'Arquivo: ' + doc.nome + (tr.completo ? '' : ' (trecho: o documento é longo)') + '\n' +
      '--- DOCUMENTO ---\n' + tr.texto + '\n--- FIM ---\n\n' +
      'Devolva este JSON:\n' +
      '{"titulo":"título claro do documento (até 70 caracteres)",' +
      '"resumo":"uma frase: o que é este documento e para que serve",' +
      '"responde":["até 5 assuntos curtos que este documento responde"],' +
      '"area":"o slug da área que mais combina (da lista) ou vazio",' +
      '"fatos":[{"texto":"o fato, curto","citacao":"trecho literal"}],' +
      '"regras":[{"texto":"a regra, curta","citacao":"trecho literal"}],' +
      '"termos":[{"termo":"palavra própria da empresa","definicao":"o que significa aqui","citacao":"trecho literal"}],' +
      '"decisoes":[{"decisao":"o que foi decidido","data":"AAAA-MM-DD ou vazio","citacao":"trecho literal"}],' +
      '"perguntas":[{"pergunta":"…","resposta":"curta","citacao":"trecho literal que prova a resposta"}]}\n' +
      'Limites: até 8 fatos, 6 regras, 5 termos, 6 decisões, 3 perguntas. Listas vazias são aceitas.';
    return [{ role: 'system', content: sys }, { role: 'user', content: user }];
  }
  function ocrMessages(dataUrl, nome, pagina) {
    return [{ role: 'user', content: [
      { type: 'text', text: 'Esta é a página ' + pagina + ' do arquivo "' + nome + '", um documento escaneado de uma empresa brasileira. Transcreva a página para Markdown, fiel ao original: títulos com #, listas, tabelas em Markdown e TODOS os números, datas, valores e nomes exatamente como aparecem. Não resuma, não traduza, não corrija, não comente. Trecho ilegível: escreva [ilegível]. Página em branco: responda apenas [página em branco].' },
      { type: 'image_url', image_url: { url: dataUrl } }
    ] }];
  }
  function contradicoesMessages(fatos) {
    var lista = fatos.map(function (f) { return f.id + ' [' + f.docNome + '] ' + f.texto; }).join('\n');
    return [
      { role: 'system', content: 'Você confere a base de conhecimento de uma empresa. Ache CONTRADIÇÕES: dois fatos de documentos diferentes que dizem coisas incompatíveis sobre o MESMO assunto (preço, prazo, regra, horário, quem faz). Uma atualização com data (ex.: uma ata que muda uma regra) também conta, explique qual parece mais nova. Não invente: use só os ids da lista. Na explicação, cite os documentos pelo nome, nunca pelos ids. Responda APENAS com JSON.' },
      { role: 'user', content: 'FATOS:\n' + lista + '\n\nDevolva: {"contradicoes":[{"tema":"assunto curto","fatos":["id1","id2"],"explicacao":"o que diverge e, se der para saber pelas datas, qual parece valer"}]}\nAté 12 contradições. Sem contradição: {"contradicoes":[]}' }
    ];
  }
  function roteadorMessages(mapa, perguntas) {
    return [
      { role: 'system', content: 'Você é o Claude Code aberto na pasta do segundo cérebro de uma empresa. Você só enxerga os arquivos CLAUDE.md abaixo (o da raiz e os das áreas, com o índice de cada pasta). Para cada pergunta, diga quais arquivos você ABRIRIA para responder (no máximo 2 caminhos, exatamente como aparecem nos índices). Se nenhum arquivo parecer ter a resposta, devolva a lista vazia. Responda APENAS com JSON.' },
      { role: 'user', content: mapa + '\n\n=== PERGUNTAS ===\n' + perguntas.map(function (q, i) { return (i + 1) + '. ' + q.pergunta; }).join('\n') +
        '\n\nDevolva: {"rotas":[{"n":1,"arquivos":["areas/…/docs/….md"]}]}' }
    ];
  }
  function leitorMessages(arquivos, perguntas) {
    var corpo = arquivos.map(function (a) { return '=== ARQUIVO: ' + a.path + ' ===\n' + a.texto; }).join('\n\n');
    return [
      { role: 'system', content: 'Responda às perguntas usando SOMENTE os arquivos abaixo. Para cada resposta, copie LITERALMENTE o trecho que a prova (de 4 a 30 palavras, sem trocar nada) e diga de qual arquivo ele saiu. Se os arquivos não tiverem a resposta, responda exatamente "NÃO ENCONTREI" e deixe a citação vazia. Responda APENAS com JSON.' },
      { role: 'user', content: corpo + '\n\n=== PERGUNTAS ===\n' + perguntas.map(function (q) { return q.n + '. ' + q.pergunta; }).join('\n') +
        '\n\nDevolva: {"respostas":[{"n":1,"resposta":"curta","citacao":"trecho literal","arquivo":"caminho"}]}' }
    ];
  }
  function consertoMessages(itens) {
    return [
      { role: 'system', content: 'Você reescreve a linha do índice de alguns documentos de uma base de conhecimento. A linha é o que o Claude Code lê para decidir se abre o arquivo. Ela deve dizer, em termos GERAIS, os assuntos que o documento cobre — não copie as perguntas, não cite nomes de pessoas nem valores específicos, não invente assunto que o documento não tem. Até 200 caracteres por linha, em português do Brasil. Responda APENAS com JSON.' },
      { role: 'user', content: itens.map(function (it, i) {
        return (i + 1) + '. ARQUIVO ' + it.path + '\nLINHA ATUAL: ' + it.linha + '\nSEÇÕES: ' + (it.secoes.join(' | ') || '—') + '\nASSUNTOS QUE ELE TEM E A LINHA NÃO DEIXOU CLARO (das perguntas que erraram): ' + it.assuntos.join(' | ');
      }).join('\n\n') + '\n\nDevolva: {"linhas":[{"arquivo":"caminho","linha":"nova linha"}]}' }
    ];
  }

  // ───────────────────────── JSON robusto (COR-032/075)
  function stripToObject(s) {
    s = String(s).replace(/```json/gi, '').replace(/```/g, '').trim();
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a !== -1 && b !== -1 && b > a) s = s.slice(a, b + 1);
    return s;
  }
  function tryParse(s) { try { return JSON.parse(s); } catch (e) { return null; } }
  function balancedObject(s) {
    s = String(s); var start = s.indexOf('{'); if (start === -1) return null;
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < s.length; i++) {
      var ch = s.charAt(i);
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return s.slice(start, i + 1); }
    }
    return null;
  }
  function parseJSONLadder(raw) {
    var s = stripToObject(raw), o = tryParse(s); if (o) return o;
    var b = balancedObject(String(raw).replace(/```json/gi, '').replace(/```/g, ''));
    if (b) { o = tryParse(b); if (o) return o; o = tryParse(b.replace(/,\s*([}\]])/g, '$1')); if (o) return o; }
    var s2 = s.replace(/,\s*([}\]])/g, '$1'); o = tryParse(s2); if (o) return o;
    var s3 = s2.replace(/[\x00-\x1f]+/g, ' '); o = tryParse(s3); if (o) return o;
    var s4 = s3.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"); o = tryParse(s4); if (o) return o;
    return null;
  }

  // ───────────────────────── conferência das citações
  function lcsSubstringLen(a, b) {
    var n = a.length, m = b.length; if (!n || !m) return 0;
    var prev = new Uint16Array(m + 1), cur = new Uint16Array(m + 1), best = 0;
    for (var i = 1; i <= n; i++) {
      var ai = a.charCodeAt(i - 1);
      for (var j = 1; j <= m; j++) { if (ai === b.charCodeAt(j - 1)) { var v = prev[j - 1] + 1; cur[j] = v; if (v > best) best = v; } else cur[j] = 0; }
      var t = prev; prev = cur; cur = t; cur.fill(0);
    }
    return best;
  }
  /** O trecho citado existe no texto? (acentos, pontuação e espaços não contam; reticências dividem; 80% contínuo serve) */
  function citacaoExiste(quote, haystackNorm) {
    quote = semEscapes(quote); // "\\n" literal do modelo = quebra de linha (COR-126)
    var q = normText(quote);
    if (q.length < 8) return false;
    if (haystackNorm.indexOf(q) !== -1) return true;
    var parts = String(quote).split(/\.\.\.|…|\[\s*\.\.\.\s*\]|\[…\]|\(\s*\.\.\.\s*\)/).map(normText).filter(function (p) { return p.length >= 8; });
    if (parts.length > 1 && parts.every(function (p) { return haystackNorm.indexOf(p) !== -1; })) return true;
    if (q.length <= 400 && haystackNorm.length <= 600000) {
      var need = Math.max(14, Math.floor(q.length * 0.8));
      // procura numa janela perto da primeira palavra rara, para não varrer o documento inteiro
      var words = q.split(' ').filter(function (w) { return w.length >= 5; }).slice(0, 3);
      var hay = haystackNorm;
      if (haystackNorm.length > 20000 && words.length) {
        var idx = -1;
        for (var k = 0; k < words.length && idx < 0; k++) idx = haystackNorm.indexOf(words[k]);
        if (idx < 0) return false;
        hay = haystackNorm.slice(Math.max(0, idx - 1200), idx + 1200 + q.length);
      }
      if (lcsSubstringLen(q, hay) >= need) return true;
    }
    return false;
  }
  // O modelo às vezes devolve a quebra de linha ESCAPADA DUAS VEZES dentro do JSON ("\\n"): depois do parse fica
  // a barra + n como texto. Uma citação de duas linhas seguidas do documento virava «trecho não existe» e a tela
  // mostrava o "\n" cru (aceitação de 10/12, COR-126). Só texto do modelo passa por aqui.
  function semEscapes(s) { return String(s || '').replace(/\\r\\n|\\[nr]/g, '\n').replace(/\\t/g, ' '); }
  function str(v, n) { return clip(semEscapes(clean(v)), n || 400); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  /** Confere o fichamento contra o texto do documento. Itens sem citação real vão para descartados. */
  function confereFichamento(obj, doc, areas) {
    var hay = normText(textoParaIA(doc.md).replace(/<!--[\s\S]*?-->/g, ' ') + ' ' + doc.md.replace(/<!--[\s\S]*?-->/g, ' '));
    var descartados = [];
    function filtra(lista, tipo, campos, max) {
      var ok = [];
      arr(lista).slice(0, max).forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var item = {}; campos.forEach(function (c) { item[c] = str(it[c], c === 'citacao' ? 500 : 300); });
        var principal = item[campos[0]];
        if (!principal) return;
        if (item.citacao && citacaoExiste(item.citacao, hay)) ok.push(item);
        else descartados.push({ tipo: tipo, texto: principal, citacao: item.citacao || '(sem citação)' });
      });
      return ok;
    }
    var slugs = areas.map(function (a) { return a.slug; });
    var area = slugify(clean(obj.area), 40);
    var f = {
      titulo: str(obj.titulo, 90) || doc.titulo,
      resumo: str(obj.resumo, 240),
      responde: arr(obj.responde).map(function (x) { return str(x, 90); }).filter(Boolean).slice(0, 5),
      area: slugs.indexOf(area) >= 0 ? area : '',
      fatos: filtra(obj.fatos, 'fato', ['texto', 'citacao'], 8),
      regras: filtra(obj.regras, 'regra', ['texto', 'citacao'], 6),
      termos: filtra(obj.termos, 'termo', ['termo', 'definicao', 'citacao'], 5),
      decisoes: filtra(obj.decisoes, 'decisão', ['decisao', 'data', 'citacao'], 6),
      perguntas: filtra(obj.perguntas, 'pergunta', ['pergunta', 'resposta', 'citacao'], 3)
    };
    f.decisoes.forEach(function (d) { if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data)) d.data = ''; });
    return { fich: f, descartados: descartados };
  }
  /** Lista de fatos/regras com ids (para a busca de contradições). */
  function listaFatos(docs) {
    var out = [], n = 0;
    docs.forEach(function (d) {
      if (!d.fich || d.duplicadoDe) return;
      d.fich.fatos.concat(d.fich.regras).concat(d.fich.decisoes.map(function (x) { return { texto: x.decisao + (x.data ? ' (decidido em ' + dataBR(x.data) + ')' : ''), citacao: x.citacao }; }))
        .forEach(function (f) { n++; out.push({ id: 'f' + n, docId: d.id, docNome: d.nome, texto: f.texto, citacao: f.citacao }); });
    });
    return out;
  }
  function confereContradicoes(obj, fatos) {
    var byId = {}; fatos.forEach(function (f) { byId[f.id] = f; });
    var out = [], vistos = {};
    arr(obj && obj.contradicoes).slice(0, 12).forEach(function (c) {
      var ids = arr(c && c.fatos).map(function (x) { return String(x).trim(); }).filter(function (x) { return byId[x]; });
      if (ids.length < 2) return;
      var a = byId[ids[0]], b = byId[ids[1]];
      if (a.docId === b.docId) return;
      var k = [a.id, b.id].sort().join('|'); if (vistos[k]) return; vistos[k] = true;
      var expl = str(c.explicacao, 300).replace(/\s*\(\s*f\d{1,3}\s*\)/g, '').replace(/\bf\d{1,3}\b/g, '').replace(/\s{2,}/g, ' ').trim(); // os ids são internos
      out.push({ tema: str(c.tema, 80) || 'Assunto', explicacao: expl, a: a, b: b });
    });
    return out;
  }

  // ───────────────────────── montagem do cérebro
  /** O documento vira arquivo no cérebro? Cópia fica de fora; sem texto só entra se tiver página escaneada (a transcrever). */
  function vaiProCerebro(d) { return !!d && !d.duplicadoDe && !(d.semTexto && !(d.escaneadas || []).length); }
  function slugsDosDocs(state) {
    var porArea = {}, taken = {};
    state.docs.forEach(function (d) {
      if (!vaiProCerebro(d)) return;
      var a = d.area || 'geral';
      taken[a] = taken[a] || {};
      d.slug = uniqueSlug(slugify((d.fich && d.fich.titulo) || d.titulo || d.nome, 60), taken[a]);
      d.path = 'areas/' + a + '/docs/' + d.slug + '.md';
      (porArea[a] = porArea[a] || []).push(d);
    });
    return porArea;
  }
  function linhaIndice(d, state) {
    var extra = state.indiceExtra && state.indiceExtra[d.id];
    if (extra) return extra;
    if (d.fich && (d.fich.resumo || d.fich.responde.length)) {
      return (d.fich.resumo ? d.fich.resumo.replace(/\.$/, '') + '.' : '') + (d.fich.responde.length ? ' Responde: ' + d.fich.responde.join('; ') + '.' : '');
    }
    var sec = secoes(d.md, 6);
    return 'Documento "' + d.titulo + '".' + (sec.length ? ' Seções: ' + sec.join('; ') + '.' : '');
  }
  function areasEfetivas(state, porArea) {
    var list = (state.empresa.areas || []).map(function (a) { return { nome: a.nome, slug: a.slug }; });
    if (porArea.geral && !list.some(function (a) { return a.slug === 'geral'; })) list.push({ nome: 'Geral', slug: 'geral' });
    return list.filter(function (a) { return (porArea[a.slug] || []).length; });
  }
  function resumoArea(docs) {
    var assuntos = [];
    docs.forEach(function (d) {
      var r = d.fich && d.fich.responde.length ? d.fich.responde : [d.titulo];
      r.forEach(function (x) { if (assuntos.length < 6 && assuntos.indexOf(x) < 0) assuntos.push(x); });
    });
    return assuntos.join('; ');
  }
  function contradicoesDaArea(state, docs) {
    var ids = docs.map(function (d) { return d.id; });
    return (state.contradicoes || []).filter(function (c) { return ids.indexOf(c.a.docId) >= 0 || ids.indexOf(c.b.docId) >= 0; });
  }
  function docPathById(state, id) { var d = state.docs.filter(function (x) { return x.id === id; })[0]; return d && d.path ? d.path : ''; }

  function claudeRaiz(state, areas, porArea) {
    var e = state.empresa, L = [];
    L.push('# ' + (clean(e.nome) || 'Nossa empresa') + ' — segundo cérebro');
    L.push('');
    L.push('<!-- Gerado pelo Cérebro IA (Comunidade Maestros da IA) em ' + dataBR(hoje()) + '. Comentários como este não entram no contexto do Claude. Para atualizar: reabra o .zip no Cérebro IA com os documentos novos. -->');
    L.push('');
    L.push('## Quem somos');
    if (e.oQueFaz) L.push('- ' + clip(e.oQueFaz, 300));
    if (e.publico) L.push('- Para quem: ' + clip(e.publico, 200));
    if (e.tom) L.push('- Tom de voz: ' + clip(e.tom, 120));
    L.push('');
    L.push('## Como trabalhar com esta base');
    L.push('- Antes de responder sobre a empresa, abra o arquivo certo pela tabela "Mapa das áreas" e, dentro da área, pelo índice do CLAUDE.md dela.');
    L.push('- Diga de qual arquivo saiu cada preço, prazo ou regra (o caminho do arquivo basta).');
    L.push('- Se a informação não estiver nos arquivos, diga que não está. Não invente preço, prazo, regra ou nome.');
    L.push('- Quando dois documentos discordarem, mostre os dois e avise: a lista está em `base/contradicoes.md`.');
    (e.regras || []).filter(Boolean).slice(0, 12).forEach(function (r) { L.push('- ' + clip(r, 240)); });
    L.push('');
    L.push('## Mapa das áreas');
    L.push('| Área | Pasta | Assuntos |');
    L.push('| --- | --- | --- |');
    areas.forEach(function (a) {
      var docs = porArea[a.slug] || [];
      L.push('| ' + mdCell(a.nome) + ' | `areas/' + a.slug + '/` | ' + mdCell(clip(resumoArea(docs), 260)) + ' |');
    });
    L.push('');
    L.push('## Base comum');
    L.push('- `base/glossario.md` — termos da casa e o que significam aqui');
    L.push('- `base/decisoes.md` — decisões de reunião, com data e fonte');
    L.push('- `base/contradicoes.md` — o que os documentos dizem de jeitos diferentes (resolver antes de confiar)');
    L.push('');
    L.push('## Como manter');
    L.push('- Documento novo: salve em `areas/<área>/docs/` e acrescente uma linha no CLAUDE.md da área (ou reabra o .zip no Cérebro IA).');
    L.push('- Mudou um preço, prazo ou regra: corrija o documento e apague a contradição resolvida.');
    return L.join('\n') + '\n';
  }
  function claudeArea(state, area, docs) {
    var L = [];
    L.push('# Área: ' + area.nome);
    L.push('');
    L.push('<!-- ' + plural(docs.length, 'documento', 'documentos') + ' · gerado pelo Cérebro IA em ' + dataBR(hoje()) + ' -->');
    L.push('');
    var fatos = [], regras = [];
    docs.forEach(function (d) {
      if (!d.fich) return;
      d.fich.fatos.forEach(function (f) { fatos.push({ t: f.texto, p: 'docs/' + d.slug + '.md' }); });
      d.fich.regras.forEach(function (r) { regras.push({ t: r.texto, p: 'docs/' + d.slug + '.md' }); });
    });
    // prioriza fatos com número (preço, prazo, horário)
    fatos.sort(function (a, b) { return (/\d/.test(b.t) ? 1 : 0) - (/\d/.test(a.t) ? 1 : 0); });
    if (fatos.length) {
      L.push('## O essencial');
      fatos.slice(0, 14).forEach(function (f) { L.push('- ' + clip(f.t, 200) + ' (`' + f.p + '`)'); });
      L.push('');
    }
    if (regras.length) {
      L.push('## Regras');
      regras.slice(0, 12).forEach(function (r) { L.push('- ' + clip(r.t, 200) + ' (`' + r.p + '`)'); });
      L.push('');
    }
    var cs = contradicoesDaArea(state, docs);
    if (cs.length) {
      L.push('## Atenção: documentos que discordam');
      cs.slice(0, 8).forEach(function (c) { L.push('- ' + clip(c.tema, 80) + ': veja `base/contradicoes.md` antes de responder.'); });
      L.push('');
    }
    L.push('## Documentos desta pasta');
    docs.forEach(function (d) { L.push('- `docs/' + d.slug + '.md` — ' + clip(linhaIndice(d, state), 300)); });
    L.push('');
    L.push('## Pergunta de outra área');
    L.push('Volte ao `CLAUDE.md` da raiz e siga o "Mapa das áreas".');
    return L.join('\n') + '\n';
  }
  function docArquivo(d, state) {
    var fm = ['---',
      'titulo: ' + yamlStr(d.fich && d.fich.titulo || d.titulo),
      'fonte: ' + yamlStr(d.nome),
      'tipo: ' + yamlStr(TIPOS[d.kind] || d.kind),
      d.paginas ? 'paginas: ' + d.paginas : '',
      'convertido_em: ' + hoje(),
      Object.keys(d.transcritas || {}).length ? 'paginas_transcritas_por_ia: [' + Object.keys(d.transcritas).join(', ') + ']' : '',
      (d.ocultados && Object.keys(d.ocultados).length) ? 'dados_ocultados: ' + yamlStr(Object.keys(d.ocultados).map(function (k) { return rotuloOculto(k, d.ocultados[k]); }).join(', ')) : '',
      '---'].filter(Boolean).join('\n');
    var corpo = state.opcoes && state.opcoes.ocultarContatos ? maskSensitive(d.md, CONTATOS).text : d.md;
    if (!/^#\s/.test(corpo)) corpo = '# ' + (d.fich && d.fich.titulo || d.titulo) + '\n\n' + corpo;
    return fm + '\n\n' + corpo.trim() + '\n';
  }
  function glossario(state) {
    var L = ['# Glossário', '', 'Termos da casa e o que significam aqui. Cada um diz de qual documento saiu.', ''], n = 0;
    state.docs.forEach(function (d) { if (d.fich && !d.duplicadoDe) d.fich.termos.forEach(function (t) { n++; L.push('- **' + clip(t.termo, 60) + '**: ' + clip(t.definicao, 240) + ' (`' + d.path + '`)'); }); });
    if (!n) L.push('_Nenhum termo próprio encontrado ainda._');
    return L.join('\n') + '\n';
  }
  function decisoes(state) {
    var L = ['# Decisões', '', 'Decisões de reunião e comunicados, da mais nova para a mais antiga, com a fonte.', ''], itens = [];
    state.docs.forEach(function (d) { if (d.fich && !d.duplicadoDe) d.fich.decisoes.forEach(function (x) { itens.push({ x: x, d: d }); }); });
    itens.sort(function (a, b) { return String(b.x.data).localeCompare(String(a.x.data)); });
    itens.forEach(function (it) { L.push('- ' + (it.x.data ? '**' + dataBR(it.x.data) + '** — ' : '') + clip(it.x.decisao, 260) + ' (`' + it.d.path + '`)'); });
    if (!itens.length) L.push('_Nenhuma decisão registrada nos documentos lidos._');
    return L.join('\n') + '\n';
  }
  function contradicoesMd(state) {
    var L = ['# Contradições a resolver', '', 'Cada item mostra os dois trechos, copiados dos documentos. Enquanto não for resolvido, o Claude deve mostrar os dois lados.', ''];
    (state.contradicoes || []).forEach(function (c, i) {
      L.push('## ' + (i + 1) + '. ' + c.tema);
      if (c.explicacao) L.push(c.explicacao);
      L.push('- `' + docPathById(state, c.a.docId) + '`: "' + clip(c.a.citacao, 300) + '"');
      L.push('- `' + docPathById(state, c.b.docId) + '`: "' + clip(c.b.citacao, 300) + '"');
      L.push('');
    });
    if (!(state.contradicoes || []).length) L.push(state.contradicoesConferidas ? '_Nenhuma contradição encontrada entre os documentos._' : '_A busca de contradições ainda não foi feita (precisa da chave da OpenRouter)._');
    return L.join('\n') + '\n';
  }
  function leiaMe(state, areas) {
    var e = state.empresa;
    return ['# Segundo cérebro — ' + (clean(e.nome) || 'empresa'), '',
      'Montado pelo Cérebro IA (Comunidade Maestros da IA) em ' + dataBR(hoje()) + '.', '',
      '## Como usar no Claude Code',
      '1. Descompacte esta pasta onde quiser.',
      '2. Abra o Claude Code DENTRO dela (no terminal: `cd` até a pasta e `claude`; no VS Code: Abrir pasta).',
      '3. Pergunte como perguntaria a um colega: "qual o prazo do retorno?", "quanto custa X?", "como funciona o agendamento?".', '',
      'O `CLAUDE.md` desta pasta carrega em toda sessão e leva o Claude até a área certa. O `CLAUDE.md` de cada área só carrega quando o Claude abre um arquivo daquela pasta (é assim que o Claude Code funciona), por isso o mapa da raiz é curto e direto.', '',
      '## Para Codex, Cursor e outros agentes',
      (state.opcoes && state.opcoes.agentsMd ? 'Os arquivos `AGENTS.md` têm o mesmo conteúdo dos `CLAUDE.md` (o Claude Code lê só o CLAUDE.md quando os dois existem).' : 'Marque "Também gerar AGENTS.md" no Cérebro IA para ter a mesma base no Codex, no Cursor e em outros agentes.'), '',
      '## Áreas', areas.map(function (a) { return '- `areas/' + a.slug + '/` — ' + a.nome; }).join('\n'), '',
      '## Para atualizar',
      'Abra o Cérebro IA, arraste este .zip e os documentos novos. A ferramenta guarda o estado em `.cerebro/estado.json` e mostra o que mudou.', ''].join('\n');
  }
  /** Estado mínimo para reabrir (o texto de cada documento já está no arquivo dele). */
  function estadoParaSalvar(state) {
    return {
      versao: VERSAO_ESTADO, ferramenta: 'cerebro-ia', geradoEm: new Date().toISOString(),
      empresa: state.empresa, opcoes: state.opcoes || {}, indiceExtra: state.indiceExtra || {},
      contradicoes: (state.contradicoes || []).map(function (c) { return { tema: c.tema, explicacao: c.explicacao, a: c.a, b: c.b }; }),
      contradicoesConferidas: !!state.contradicoesConferidas,
      perguntasProprias: (state.perguntasProprias || []).slice(0, 40),
      docs: state.docs.map(function (d) {
        return { id: d.id, nome: d.nome, kind: d.kind, area: d.area, path: d.path || '', hash: d.hashSalvo || d.hash, hashFonte: d.hashFonte || '', paginas: d.paginas || 0,
          transcritas: d.transcritas || {}, escaneadas: d.escaneadas || [], fich: d.fich, descartados: d.descartados || [],
          ocultados: d.ocultados || {}, sensiveis: d.sensiveis || {}, avisos: d.avisos || [], duplicadoDe: d.duplicadoDe || null, lidoEm: d.lidoEm || '' };
      })
    };
  }
  /**
   * Monta todos os arquivos do cérebro. Devolve {files:[{path, content}], medidas, mapa}.
   * mapa = texto que o roteador da prova vê (raiz + CLAUDE.md das áreas).
   */
  function montaCerebro(state) {
    var porArea = slugsDosDocs(state);
    var areas = areasEfetivas(state, porArea);
    var files = [], medidas = { areas: [] };
    var raiz = claudeRaiz(state, areas, porArea);
    files.push({ path: 'CLAUDE.md', content: raiz });
    medidas.raiz = { linhas: raiz.split('\n').length, tokens: tokens(raiz.replace(/<!--[\s\S]*?-->/g, '')) };
    var mapa = '=== CLAUDE.md (raiz) ===\n' + raiz;
    areas.forEach(function (a) {
      var docs = porArea[a.slug] || [];
      var c = claudeArea(state, a, docs);
      files.push({ path: 'areas/' + a.slug + '/CLAUDE.md', content: c });
      mapa += '\n=== areas/' + a.slug + '/CLAUDE.md ===\n' + c.replace(/`docs\//g, '`areas/' + a.slug + '/docs/');
      var tk = 0;
      docs.forEach(function (d) { var body = docArquivo(d, state); tk += tokens(body); files.push({ path: d.path, content: body }); });
      medidas.areas.push({ slug: a.slug, nome: a.nome, docs: docs.length, linhas: c.split('\n').length, tokens: tokens(c.replace(/<!--[\s\S]*?-->/g, '')), tokensDocs: tk });
    });
    files.push({ path: 'base/glossario.md', content: glossario(state) });
    files.push({ path: 'base/decisoes.md', content: decisoes(state) });
    files.push({ path: 'base/contradicoes.md', content: contradicoesMd(state) });
    files.push({ path: 'LEIA-ME.md', content: leiaMe(state, areas) });
    if (state.opcoes && state.opcoes.agentsMd) {
      files.filter(function (f) { return /(^|\/)CLAUDE\.md$/.test(f.path); }).forEach(function (f) {
        files.push({ path: f.path.replace(/CLAUDE\.md$/, 'AGENTS.md'), content: f.content });
      });
    }
    files.push({ path: '.cerebro/estado.json', content: JSON.stringify(estadoParaSalvar(state), null, 1) });
    medidas.totalTokensDocs = medidas.areas.reduce(function (a, x) { return a + x.tokensDocs; }, 0);
    medidas.arquivos = files.length;
    medidas.alertas = [];
    if (medidas.raiz.linhas > LIMITE_LINHAS) medidas.alertas.push('O CLAUDE.md da raiz passou de ' + LIMITE_LINHAS + ' linhas (' + medidas.raiz.linhas + '). A documentação oficial recomenda menos de 200.');
    medidas.areas.forEach(function (a) { if (a.linhas > LIMITE_LINHAS) medidas.alertas.push('O CLAUDE.md da área ' + a.nome + ' passou de ' + LIMITE_LINHAS + ' linhas (' + a.linhas + ').'); });
    return { files: files, medidas: medidas, mapa: mapa, areas: areas, porArea: porArea };
  }
  /** Pacote para Projetos do claude.ai / ChatGPT / Gemini: 1 arquivo por área + instruções. */
  function pacoteProjetos(state, brain) {
    var out = [];
    var instr = brain.files.filter(function (f) { return f.path === 'CLAUDE.md'; })[0].content
      .replace(/<!--[\s\S]*?-->\n?/g, '')
      .replace(/abra o arquivo certo pela tabela "Mapa das áreas" e, dentro da área, pelo índice do CLAUDE\.md dela/, 'procure nos arquivos da área certa (um arquivo por área, listados no mapa)');
    out.push({ path: '00-instrucoes.md', content: instr });
    brain.areas.forEach(function (a, i) {
      var parts = [brain.files.filter(function (f) { return f.path === 'areas/' + a.slug + '/CLAUDE.md'; })[0].content.replace(/<!--[\s\S]*?-->\n?/g, '')];
      (brain.porArea[a.slug] || []).forEach(function (d) { parts.push('\n\n---\n\n<!-- arquivo: ' + d.path + ' -->\n' + docArquivo(d, state)); });
      out.push({ path: pad2(i + 1) + '-area-' + a.slug + '.md', content: parts.join('') });
    });
    out.push({ path: pad2(brain.areas.length + 1) + '-base.md', content: [glossario(state), decisoes(state), contradicoesMd(state)].join('\n\n---\n\n') });
    return out;
  }

  // ───────────────────────── a prova
  function perguntasDaProva(state, brain) {
    var qs = [];
    state.docs.forEach(function (d) {
      if (!d.fich || d.duplicadoDe || !d.path) return;
      d.fich.perguntas.slice(0, 2).forEach(function (p) { qs.push({ id: 'g' + qs.length, pergunta: p.pergunta, esperado: { path: d.path, resposta: p.resposta, citacao: p.citacao, docId: d.id }, area: d.area || 'geral' }); });
    });
    // no máximo 20 geradas (2 por documento), espalhadas entre os documentos
    if (qs.length > 20) { var step = qs.length / 20, pick = []; for (var i = 0; i < 20; i++) pick.push(qs[Math.floor(i * step)]); qs = pick; }
    (state.perguntasProprias || []).forEach(function (p, i) { var t = clean(p); if (t) qs.push({ id: 'm' + i, pergunta: clip(t, 300), esperado: null, area: '' }); });
    return qs;
  }
  function numerosDe(s) {
    return (String(s || '').match(/\d+(?:[.,]\d+)?/g) || []).map(function (n) { return n.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'); })
      .map(function (n) { var x = parseFloat(n); return isFinite(x) ? String(Math.round(x * 100) / 100) : n; });
  }
  function parseRotas(obj, n) {
    var out = {}; arr(obj && obj.rotas).forEach(function (r) { var i = parseInt(r && r.n, 10); if (i >= 1 && i <= n) out[i] = arr(r.arquivos).map(function (x) { return String(x || '').trim().replace(/^`|`$/g, '').replace(/^\.\//, ''); }).filter(Boolean).slice(0, 2); });
    return out;
  }
  function parseRespostas(obj) {
    var out = {}; arr(obj && obj.respostas).forEach(function (r) { var i = parseInt(r && r.n, 10); if (i) out[i] = { resposta: str(r.resposta, 600), citacao: str(r.citacao, 600), arquivo: String(r.arquivo || '').trim().replace(/^`|`$/g, '').replace(/^\.\//, '') }; });
    return out;
  }
  /**
   * Nota de uma resposta, sem IA: a citação existe no arquivo citado? é o arquivo certo
   * (ou um que também tem o trecho esperado)? os números da resposta esperada aparecem?
   */
  /**
   * O trecho citado na resposta é um dos lados de uma contradição já conferida? Então outro documento
   * diz diferente, e a ferramenta sabe disso: a resposta não pode sair como "certa" sem o aviso (COR-119).
   */
  function contradicaoDaResposta(resp, path, state) {
    var cs = (state && state.contradicoes) || [];
    if (!cs.length || !resp || !resp.citacao || !path) return null;
    var doc = (state.docs || []).filter(function (d) { return d.path === path; })[0];
    if (!doc) return null;
    var q = normText(resp.citacao), alvo = normText(resp.citacao + ' ' + (resp.resposta || ''));
    if (q.length < 8) return null;
    for (var i = 0; i < cs.length; i++) {
      var lados = [[cs[i].a, cs[i].b], [cs[i].b, cs[i].a]];
      for (var j = 0; j < 2; j++) {
        var meu = lados[j][0], outro = lados[j][1];
        if (!meu || !outro || meu.docId !== doc.id) continue;
        var m = normText(meu.citacao);
        if (m.length < 8) continue;
        var comum = (alvo.indexOf(m) !== -1 || m.indexOf(q) !== -1) ? Math.min(m.length, q.length) : lcsSubstringLen(q, m);
        if (comum >= Math.max(12, Math.floor(Math.min(q.length, m.length) * 0.6))) return { tema: cs[i].tema, outroNome: outro.docNome, outraCitacao: outro.citacao };
      }
    }
    return null;
  }
  function avaliaResposta(q, rota, resp, textoPorPath, state) {
    var r = { rotaCerta: null, citacaoConferida: false, veredito: 'nao_achou', motivo: '', contradicao: null };
    var arquivos = rota || [];
    if (q.esperado) r.rotaCerta = arquivos.indexOf(q.esperado.path) >= 0;
    if (!resp || !resp.resposta || /n[aã]o encontrei/i.test(resp.resposta)) {
      r.motivo = arquivos.length ? 'O leitor não achou a resposta nos arquivos abertos.' : 'O roteador não abriu nenhum arquivo.';
      return r;
    }
    var path = resp.arquivo && textoPorPath[resp.arquivo] !== undefined ? resp.arquivo : (arquivos.filter(function (p) { return textoPorPath[p] !== undefined; })[0] || '');
    var hay = path ? normText(textoPorPath[path]) : '';
    r.citacaoConferida = !!(resp.citacao && hay && citacaoExiste(resp.citacao, hay));
    if (!r.citacaoConferida) { r.veredito = 'inventou'; r.motivo = 'O trecho citado não está no arquivo indicado.'; return r; }
    r.contradicao = contradicaoDaResposta(resp, path, state);
    var aviso = r.contradicao ? ' Atenção: os documentos discordam sobre "' + r.contradicao.tema + '" — ' + r.contradicao.outroNome + ' diz: "' + clip(r.contradicao.outraCitacao, 160) + '". Resolva em base/contradicoes.md.' : '';
    if (!q.esperado) {
      // Pergunta da equipe: não há resposta esperada. A ferramenta confere a FONTE, não se a resposta está certa.
      r.veredito = r.contradicao ? 'disputa' : 'fonte';
      r.motivo = 'O trecho citado existe em ' + path + '.' + (r.contradicao ? aviso : ' Não há resposta esperada para comparar: confira você se é isso mesmo.');
      return r;
    }
    var mesmoDoc = path === q.esperado.path || (q.esperado.citacao && citacaoExiste(q.esperado.citacao, hay));
    var nums = numerosDe(q.esperado.resposta), got = numerosDe(resp.resposta); // o número tem de estar na RESPOSTA, não só na citação
    var numerosOk = nums.every(function (n) { return got.indexOf(n) >= 0; });
    if (mesmoDoc && numerosOk) { r.veredito = 'certa'; r.motivo = 'Fonte conferida no arquivo certo.' + aviso; }
    else if (mesmoDoc) { r.veredito = 'parcial'; r.motivo = 'Arquivo certo, mas faltou ' + nums.filter(function (n) { return got.indexOf(n) < 0; }).join(', ') + ' na resposta.' + aviso; }
    else { r.veredito = 'parcial'; r.motivo = 'Respondeu com outro arquivo (' + path + ').' + (aviso || ' Pode ser uma contradição entre documentos.'); }
    return r;
  }
  /** Veredito que conta como "com fonte" numa pergunta da equipe (rodadas antigas gravaram "certa"). */
  function comFonte(v) { return v === 'fonte' || v === 'disputa' || v === 'certa'; }
  function resumoProva(resultados) {
    var ger = resultados.filter(function (x) { return x.q.esperado; });
    var certas = ger.filter(function (x) { return x.av.veredito === 'certa'; }).length;
    var rotas = ger.filter(function (x) { return x.av.rotaCerta; }).length;
    var porArea = {};
    ger.forEach(function (x) { var a = x.q.area || 'geral'; porArea[a] = porArea[a] || { total: 0, certas: 0 }; porArea[a].total++; if (x.av.veredito === 'certa') porArea[a].certas++; });
    return { total: ger.length, certas: certas, rotas: rotas, nota: ger.length ? Math.round(100 * certas / ger.length) : 0, porArea: porArea,
      proprias: resultados.filter(function (x) { return !x.q.esperado; }).length,
      propriasComFonte: resultados.filter(function (x) { return !x.q.esperado && comFonte(x.av.veredito); }).length,
      // respostas apoiadas num trecho que outro documento contradiz (geradas ou da equipe)
      emDisputa: resultados.filter(function (x) { return x.av && x.av.contradicao; }).length };
  }
  /** Itens para o conserto do índice: documentos cujas perguntas não chegaram ao arquivo certo. */
  function itensConserto(resultados, state) {
    var porDoc = {};
    resultados.forEach(function (x) {
      if (!x.q.esperado || x.av.rotaCerta) return;
      var d = state.docs.filter(function (dd) { return dd.id === x.q.esperado.docId; })[0]; if (!d) return;
      porDoc[d.id] = porDoc[d.id] || { doc: d, path: d.path, linha: linhaIndice(d, state), secoes: secoes(d.md, 10), assuntos: [] };
      porDoc[d.id].assuntos.push(clip(x.q.pergunta, 140));
    });
    return Object.keys(porDoc).map(function (k) { return porDoc[k]; });
  }
  function aplicaConserto(obj, itens, state) {
    state.indiceExtra = state.indiceExtra || {};
    var n = 0;
    arr(obj && obj.linhas).forEach(function (l) {
      var p = String(l && l.arquivo || '').trim(), linha = str(l && l.linha, 240);
      var it = itens.filter(function (i) { return i.path === p; })[0];
      if (it && linha) { state.indiceExtra[it.doc.id] = linha; n++; }
    });
    return n;
  }

  // ───────────────────────── reabrir um cérebro e comparar
  function lerCerebroZip(entries) {
    var estado = null, textos = {};
    entries.forEach(function (e) {
      if (!e.bytes) return;
      var p = e.path.replace(/^[^/]+\/(?=(\.cerebro|areas|base|CLAUDE\.md))/, '');
      if (/\.cerebro\/estado\.json$/.test(p)) estado = tryParse(decodeUtf8(e.bytes));
      else if (/^areas\/[^/]+\/docs\/[^/]+\.md$/.test(p)) textos[p] = decodeUtf8(e.bytes);
    });
    if (!estado || estado.ferramenta !== 'cerebro-ia') throw new Error('Este .zip não é um cérebro do Cérebro IA (falta .cerebro/estado.json).');
    var docs = (estado.docs || []).map(function (d) {
      var t = d.path && textos[d.path] ? textos[d.path].replace(/^---[\s\S]*?\n---\n\n?/, '') : '';
      var doc = Object.assign({}, d, { md: t, pg: null, avisos: (d.avisos || []).slice() });
      if (!t && !d.duplicadoDe) doc.avisos.push('O texto deste documento não veio no .zip.');
      doc.reaberto = true;
      // A cópia ficou fora do .zip (sem texto): segue marcada como cópia do mesmo original (COR-117).
      if (d.duplicadoDe) doc.copiaFixa = d.duplicadoDe;
      finalizaDoc(doc);
      // O texto guardado no .zip ganhou título (e pode ter saído com contatos ocultos): o hash recalculado
      // não é o do arquivo original. Guarda o que estava salvo para reconhecer o mesmo arquivo arrastado de novo.
      if (d.hash && (d.duplicadoDe || !doc.semTexto)) doc.hashSalvo = d.hash;
      return doc;
    });
    return { empresa: estado.empresa || {}, opcoes: estado.opcoes || {}, indiceExtra: estado.indiceExtra || {}, contradicoes: estado.contradicoes || [],
      contradicoesConferidas: !!estado.contradicoesConferidas, perguntasProprias: estado.perguntasProprias || [], docs: docs, geradoEm: estado.geradoEm || '' };
  }
  function oQueMudou(antes, depois) {
    var mapA = {}, mapD = {};
    (antes || []).forEach(function (d) { mapA[d.nome] = d; });
    (depois || []).forEach(function (d) { mapD[d.nome] = d; });
    var novos = [], alterados = [], removidos = [];
    Object.keys(mapD).forEach(function (n) { if (!mapA[n]) novos.push(n); else if (!mesmaVersao(mapA[n], mapD[n])) alterados.push(n); });
    Object.keys(mapA).forEach(function (n) { if (!mapD[n]) removidos.push(n); });
    return { novos: novos, alterados: alterados, removidos: removidos };
  }

  // ───────────────────────── relatório HTML (autossuficiente, sem script)
  function relatorioHtml(state, brain, prova) {
    var e = state.empresa, m = brain.medidas;
    var css = 'body{font:16px/1.55 Georgia,serif;color:#2f2218;background:#f6f0e2;margin:0;padding:28px}main{max-width:880px;margin:0 auto;background:#fffdf7;border:1px solid #cdbb98;padding:32px}h1{font-size:28px;margin:0 0 6px}h2{font-size:20px;border-bottom:1px solid #cdbb98;padding-bottom:4px;margin-top:28px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #d9c9a6;padding:6px 8px;text-align:left;vertical-align:top}th{background:#efe4cc}.ok{color:#2b5d34}.no{color:#a3322a}.mut{color:#6b5a48}code{font:13px/1.4 "Courier New",monospace;background:#f1e7d1;padding:1px 4px}s{color:#8a7a68}';
    var h = ['<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relatório do cérebro — ' + escapeHTML(e.nome || 'empresa') + '</title><style>' + css + '</style></head><body><main>'];
    h.push('<h1>Relatório do segundo cérebro — ' + escapeHTML(e.nome || 'empresa') + '</h1><p class="mut">Cérebro IA · Comunidade Maestros da IA · ' + dataBR(hoje()) + '</p>');
    var lidos = state.docs.filter(function (d) { return !d.duplicadoDe; });
    h.push('<h2>Números</h2><table><tr><th>Documentos lidos</th><td>' + lidos.length + '</td></tr><tr><th>Arquivos no cérebro</th><td>' + m.arquivos + '</td></tr><tr><th>CLAUDE.md da raiz</th><td>' + m.raiz.linhas + ' linhas · ≈' + m.raiz.tokens + ' tokens em toda sessão (meta oficial: menos de 200 linhas)</td></tr><tr><th>Documentos convertidos</th><td>≈' + m.totalTokensDocs.toLocaleString('pt-BR') + ' tokens no total (lidos só quando o Claude abre o arquivo)</td></tr></table>');
    h.push('<h2>Áreas</h2><table><tr><th>Área</th><th>Documentos</th><th>CLAUDE.md</th></tr>' + m.areas.map(function (a) { return '<tr><td>' + escapeHTML(a.nome) + '</td><td>' + a.docs + '</td><td>' + a.linhas + ' linhas · ≈' + a.tokens + ' tokens</td></tr>'; }).join('') + '</table>');
    h.push('<h2>Documentos</h2><table><tr><th>Arquivo</th><th>Área</th><th>Situação</th></tr>' + state.docs.map(function (d) {
      var sit = [];
      if (d.duplicadoDe) sit.push('cópia de outro arquivo (ficou de fora)');
      // Contagem zero não vai para o relatório, e os nomes saem como na tela («1 CPF», não «1 cpf») — aceitação de 10/12.
      var nTransc = Object.keys(d.transcritas || {}).length, nPend = (d.escaneadas || []).length - nTransc;
      if (nPend > 0) sit.push(plural(nPend, 'página escaneada sem transcrição', 'páginas escaneadas sem transcrição'));
      if (nTransc) sit.push(plural(nTransc, 'página transcrita por IA — confira', 'páginas transcritas por IA — confira'));
      if (d.ocultados && Object.keys(d.ocultados).length) sit.push('dados ocultados: ' + Object.keys(d.ocultados).map(function (k) { return rotuloOculto(k, d.ocultados[k]); }).join(', '));
      if (d.fich) sit.push(plural(d.fich.fatos.length + d.fich.regras.length, 'fato/regra conferido', 'fatos/regras conferidos'));
      if ((d.descartados || []).length) sit.push(plural(d.descartados.length, 'item descartado', 'itens descartados') + ' (citação não encontrada)');
      return '<tr><td><code>' + escapeHTML(d.nome) + '</code></td><td>' + escapeHTML(d.area || 'geral') + '</td><td>' + escapeHTML(sit.join(' · ') || 'ok') + '</td></tr>';
    }).join('') + '</table>');
    h.push('<h2>Contradições</h2>' + ((state.contradicoes || []).length ? '<ol>' + state.contradicoes.map(function (c) {
      return '<li><b>' + escapeHTML(c.tema) + '</b> — ' + escapeHTML(c.explicacao) + '<br><code>' + escapeHTML(docPathById(state, c.a.docId)) + '</code>: “' + escapeHTML(c.a.citacao) + '”<br><code>' + escapeHTML(docPathById(state, c.b.docId)) + '</code>: “' + escapeHTML(c.b.citacao) + '”</li>';
    }).join('') + '</ol>' : '<p class="mut">' + (state.contradicoesConferidas ? 'Nenhuma contradição encontrada.' : 'Busca não feita (precisa da chave).') + '</p>'));
    var desc = [];
    state.docs.forEach(function (d) { (d.descartados || []).forEach(function (x) { desc.push('<li><s>' + escapeHTML(x.texto) + '</s> <span class="mut">(' + escapeHTML(x.tipo) + ' de ' + escapeHTML(d.nome) + ': a citação não está no documento)</span></li>'); }); });
    if (desc.length) h.push('<h2>O que a IA disse e não estava nos documentos (descartado)</h2><ul>' + desc.join('') + '</ul>');
    if (prova && prova.rodadas && prova.rodadas.length) {
      prova.rodadas.forEach(function (rd, i) {
        var s = rd.resumo;
        h.push('<h2>Prova ' + (i + 1) + (rd.tipo === 'depois' ? ' (depois do conserto do índice)' : '') + ' — ' + s.certas + ' de ' + s.total + ' certas · arquivo certo em ' + s.rotas + ' de ' + s.total + '</h2><p class="mut">Modelo: ' + escapeHTML(rd.modelo) + '. A prova simula como um modelo acha e responde pela estrutura; não é o próprio Claude Code.</p>');
        h.push('<table><tr><th>Pergunta</th><th>Veredito</th><th>Resposta e fonte</th></tr>' + rd.resultados.map(function (x) {
          var cls = x.av.veredito === 'certa' || x.av.veredito === 'fonte' ? 'ok' : 'no';
          return '<tr><td>' + escapeHTML(x.q.pergunta) + '</td><td class="' + cls + '">' + escapeHTML(VEREDITOS[x.av.veredito] || x.av.veredito) + '<br><span class="mut">' + escapeHTML(x.av.motivo) + '</span></td><td>' + escapeHTML(x.resp ? x.resp.resposta : '—') + (x.resp && x.resp.citacao ? '<br><span class="mut">“' + escapeHTML(x.resp.citacao) + '” — <code>' + escapeHTML(x.resp.arquivo || '') + '</code></span>' : '') + '</td></tr>';
        }).join('') + '</table>');
      });
    }
    h.push('<p class="mut" style="margin-top:28px">Os documentos foram lidos no navegador. Para a IA foram só trechos, com CPF, cartões, senhas, chaves, e-mails e telefones ocultados.</p></main></body></html>');
    return h.join('');
  }
  var VEREDITOS = { certa: 'Certa, com fonte', parcial: 'Em parte', nao_achou: 'Não achou', inventou: 'Fonte não confere',
    fonte: 'Com fonte conferida', disputa: 'Com fonte, mas os documentos discordam' };

  // ───────────────────────── cliente OpenRouter (do teste-agente-ia, com espera para os grátis)
  var OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
  function abortError() { var e = new Error('Interrompido.'); e.aborted = true; return e; }
  function friendlyError(status, msg, model) {
    if (status === 401) return 'Chave inválida ou sem permissão. Confira a sua chave da OpenRouter.';
    if (status === 402) return 'Créditos insuficientes na sua conta da OpenRouter. Escolha um modelo grátis ou recarregue.';
    if (status === 429) return 'O modelo "' + model + '" está no limite de uso agora. Espere um pouco ou escolha outro modelo.';
    if (status === 404 || /not a valid model|model not found|no endpoints found/i.test(msg)) return 'O modelo "' + model + '" não está disponível na OpenRouter. Escolha outro.';
    if (status === 400 && /image|vision|multimodal/i.test(msg)) return 'O modelo "' + model + '" não lê imagens. Escolha um modelo de leitura de imagem.';
    if (status === 400 && /context|too long|maximum/i.test(msg)) return 'O texto ficou grande demais para o modelo "' + model + '". Escolha um modelo com mais contexto.';
    if (status === 403) return 'A OpenRouter recusou o pedido (' + clip(msg, 120) + ').';
    return 'Erro ' + status + ' da OpenRouter' + (msg ? ': ' + clip(msg, 160) : '.');
  }
  function ehGratis(model) { return /:free$/.test(String(model)); }
  function makeOpenRouter(opts) {
    var fetchImpl = opts.fetch || (typeof fetch !== 'undefined' ? fetch.bind(root) : null);
    var limiter = opts.limiter || function (fn) { return fn(); };
    var stats = { chamadas: 0, custo: 0, tokensEntrada: 0, tokensSaida: 0 };
    var waitScale = opts.waitScale == null ? 1 : opts.waitScale; // os testes encurtam as esperas
    function sleep(ms, signal) {
      return new Promise(function (resolve, reject) {
        var t = setTimeout(resolve, ms * waitScale);
        if (signal) signal.addEventListener('abort', function () { clearTimeout(t); reject(abortError()); }, { once: true });
      });
    }
    function oneCall(req, body) {
      if (req.signal && req.signal.aborted) return Promise.reject(abortError());
      var ctrl = new AbortController();
      // Quem decide «tempo esgotado» é o nosso relógio, não o tipo do erro: o Chrome rejeita a leitura do
      // corpo cortada com AbortError, mas outros caminhos (e outros navegadores) entregam TypeError.
      var expirou = false;
      var timer = setTimeout(function () { expirou = true; ctrl.abort(); }, opts.timeoutMs || 170000);
      var onAbort = function () { ctrl.abort(); };
      if (req.signal) req.signal.addEventListener('abort', onAbort);
      var headers = { 'Authorization': 'Bearer ' + opts.key, 'Content-Type': 'application/json' };
      if (opts.referer) headers['HTTP-Referer'] = opts.referer;
      if (opts.title) headers['X-Title'] = opts.title; // só ASCII
      function done() { clearTimeout(timer); if (req.signal) req.signal.removeEventListener('abort', onAbort); }
      // A OpenRouter devolve os cabeçalhos em ~2 s e segura o corpo (espaços de keep-alive) enquanto o
      // modelo pensa; o tempo esgotado — e o «Parar» do membro — quase sempre caem na LEITURA do corpo.
      // Antes, só a falha do fetch passava pela tradução: o corte durante r.text() chegava à tela como
      // «signal is aborted without reason» (em inglês) e o Parar virava «erro» do documento. Agora o
      // fetch e a leitura do corpo caem no mesmo tratamento (cerebro-ia, aceitação de 09/12).
      return fetchImpl(OPENROUTER_URL, { method: 'POST', headers: headers, body: JSON.stringify(body), signal: ctrl.signal }).then(function (r) {
        return r.text().then(function (txt) { return { r: r, txt: txt }; });
      }).then(function (x) {
        done();
        var r = x.r, txt = x.txt;
        if (!r.ok) {
          var msg = ''; try { var j = JSON.parse(txt); msg = (j.error && (j.error.message || j.error)) || ''; } catch (e) {}
          var err = new Error(friendlyError(r.status, String(msg), body.model));
          err.httpStatus = r.status; err.retryable = (r.status === 429 || r.status >= 500); err.fatal = (r.status === 401 || r.status === 402 || r.status === 404);
          throw err;
        }
        var data = tryParse(txt) || {}, choice = (data.choices && data.choices[0]) || {}, content = (choice.message && choice.message.content) || '', usage = data.usage || {};
        if (data.error) { var e2 = new Error(friendlyError(data.error.code || 500, String(data.error.message || ''), body.model)); e2.retryable = true; throw e2; }
        stats.chamadas += 1;
        if (typeof usage.cost === 'number') stats.custo += usage.cost;
        stats.tokensEntrada += usage.prompt_tokens || 0; stats.tokensSaida += usage.completion_tokens || 0;
        return { texto: String(content || ''), custo: usage.cost || 0, usage: usage, fim: choice.finish_reason || '' };
      }, function (err) {
        done();
        if (req.signal && req.signal.aborted) throw abortError();
        var tempo = expirou || !!(err && err.name === 'AbortError');
        var e = new Error(tempo
          ? 'O modelo demorou demais para responder (mais de ' + Math.round((opts.timeoutMs || 170000) / 1000) + ' s). Tente de novo ou escolha outro modelo.'
          : 'Falha de rede ao falar com a OpenRouter. Verifique a sua conexão.');
        // Tempo esgotado não se repete sozinho (seriam até 3 × 170 s parados): o membro decide refazer
        // (o «Fichar o que falta» refaz só o que faltou). Falha de rede, sim, tenta de novo.
        e.timeout = tempo; e.retryable = !tempo; throw e;
      });
    }
    function chat(req) {
      var body = { model: req.model, messages: req.messages, temperature: req.temperature == null ? 0.2 : req.temperature, max_tokens: req.maxTokens || 16000, usage: { include: true } };
      var isDeepSeek = String(req.model).indexOf('deepseek/') === 0;
      if (req.reasoning && !isDeepSeek && !ehGratis(req.model)) body.reasoning = { effort: req.reasoning }; // COR-034/035
      var attempt = 0, emptyRetried = false;
      function go() {
        return limiter(function () { return oneCall(req, body); }).then(function (res) {
          if (!res.texto.trim() && !emptyRetried) { emptyRetried = true; if (body.reasoning) delete body.reasoning; return go(); } // COR-035
          return res;
        }, function (e) {
          if (e && e.aborted) throw e;
          if (e && e.retryable && attempt < 2) {
            attempt += 1;
            var wait = e.httpStatus === 429 ? (attempt === 1 ? 9000 : 18000) : (attempt === 1 ? 1500 : 4000);
            if (req.onWait) req.onWait(wait, e);
            return sleep(wait, req.signal).then(go);
          }
          throw e;
        });
      }
      return go();
    }
    function chatJSON(req) {
      return chat(req).then(function (res) {
        var obj = parseJSONLadder(res.texto);
        if (obj) return { obj: obj, custo: res.custo };
        var strict = req.messages.concat([
          { role: 'assistant', content: clip(res.texto, 2000) },
          { role: 'user', content: 'Sua resposta anterior NÃO era um JSON válido. Responda novamente APENAS com o objeto JSON pedido, com aspas retas ("), sem markdown, sem comentários, sem texto antes ou depois.' }
        ]);
        return chat(Object.assign({}, req, { messages: strict, temperature: 0.1 })).then(function (res2) {
          var obj2 = parseJSONLadder(res2.texto);
          if (obj2) return { obj: obj2, custo: (res.custo || 0) + (res2.custo || 0) };
          var e = new Error('O modelo não devolveu um JSON válido duas vezes seguidas. Tente de novo ou escolha outro modelo.');
          e.badJSON = true; throw e;
        });
      });
    }
    return { chat: chat, chatJSON: chatJSON, stats: stats };
  }

  return {
    VERSAO_ESTADO: VERSAO_ESTADO, LIMITE_LINHAS: LIMITE_LINHAS, TIPOS: TIPOS, AREAS_PADRAO: AREAS_PADRAO, VEREDITOS: VEREDITOS,
    clean: clean, clip: clip, normText: normText, tokens: tokens, escapeHTML: escapeHTML, slugify: slugify, hash53: hash53, hoje: hoje, dataBR: dataBR, plural: plural, rotuloOculto: rotuloOculto,
    decodeText: decodeText, readZip: readZip, writeZip: writeZip, crc32: crc32, isZip: isZip, isPdf: isPdf,
    parseCsv: parseCsv, fromCsv: fromCsv, fromXlsx: fromXlsx, fromDocx: fromDocx, fromPptx: fromPptx, fromHtml: fromHtml, fromSubtitles: fromSubtitles,
    fromPlainText: fromPlainText, fromPdfPages: fromPdfPages, joinPdfPages: joinPdfPages,
    detectKind: detectKind, motivoNaoLido: motivoNaoLido, lerArquivo: lerArquivo, finalizaDoc: finalizaDoc, secoes: secoes, marcaDuplicados: marcaDuplicados,
    hashBytes: hashBytes, mesmaVersao: mesmaVersao, contradicaoDaResposta: contradicaoDaResposta, comFonte: comFonte, vaiProCerebro: vaiProCerebro,
    cpfValido: cpfValido, cnpjValido: cnpjValido, luhn: luhn, findSensitive: findSensitive, maskSensitive: maskSensitive, textoParaIA: textoParaIA,
    areaSlug: areaSlug, sugereArea: sugereArea, trechoParaIA: trechoParaIA,
    fichamentoMessages: fichamentoMessages, ocrMessages: ocrMessages, contradicoesMessages: contradicoesMessages,
    roteadorMessages: roteadorMessages, leitorMessages: leitorMessages, consertoMessages: consertoMessages,
    parseJSONLadder: parseJSONLadder, citacaoExiste: citacaoExiste, confereFichamento: confereFichamento, listaFatos: listaFatos, confereContradicoes: confereContradicoes,
    montaCerebro: montaCerebro, pacoteProjetos: pacoteProjetos, linhaIndice: linhaIndice, docArquivo: docArquivo,
    perguntasDaProva: perguntasDaProva, parseRotas: parseRotas, parseRespostas: parseRespostas, avaliaResposta: avaliaResposta, resumoProva: resumoProva,
    itensConserto: itensConserto, aplicaConserto: aplicaConserto, numerosDe: numerosDe,
    lerCerebroZip: lerCerebroZip, oQueMudou: oQueMudou, relatorioHtml: relatorioHtml, estadoParaSalvar: estadoParaSalvar,
    makeOpenRouter: makeOpenRouter, ehGratis: ehGratis
  };
});
