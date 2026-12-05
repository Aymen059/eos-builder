/* EOS Builder — everything runs locally in the browser. No network calls with ticket data. */
(function () {
  'use strict';

  // Column order in the review table and in copied output.
  var FIELDS = ['alias', 'id', 'code', 'desc', 'notes', 'site'];
  var FIELD_CLASS = { alias: 'col-alias', id: 'col-id', code: 'col-code', desc: 'col-desc', notes: 'col-notes', site: 'col-site' };

  var state = { rows: [] };

  // ---------- Settings (localStorage, always wrapped in try/catch) ----------
  var SETTINGS_KEY = 'eosBuilder.settings';
  var DEFAULT_SETTINGS = { alias: '', notes: 'Resolved', site: '' };

  function loadSettings() {
    var s = Object.assign({}, DEFAULT_SETTINGS);
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        var saved = JSON.parse(raw);
        if (saved && typeof saved === 'object') {
          ['alias', 'notes', 'site'].forEach(function (k) {
            if (typeof saved[k] === 'string') s[k] = saved[k];
          });
        }
      }
    } catch (e) { /* storage unavailable or corrupt: use defaults */ }
    return s;
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
    catch (e) { /* storage unavailable: settings last for this session only */ }
  }

  var settings = loadSettings();

  // ---------- Learned fault codes (built from your own CSV imports; nothing shipped) ----------
  var CODES_KEY = 'eosBuilder.faultCodes';

  function loadCodes() {
    try {
      var saved = JSON.parse(localStorage.getItem(CODES_KEY) || '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
    } catch (e) { /* storage unavailable or corrupt */ }
    return {};
  }

  function saveCodes() {
    try { localStorage.setItem(CODES_KEY, JSON.stringify(faultCodes)); }
    catch (e) { /* storage unavailable: learned codes last for this session only */ }
  }

  var faultCodes = loadCodes();

  function isTruncated(desc) { return /\.\.\.|\u2026/.test(desc); }

  // Save code -> description pairs. Only clean pairs are kept: a valid 5-6 digit
  // code and a description that isn't cut off with "...".
  function learnCodes(tickets) {
    var learned = 0;
    tickets.forEach(function (t) {
      var code = clean(t.code);
      var desc = clean(t.desc);
      if (!/^\d{5,6}$/.test(code) || !desc || isTruncated(desc)) return;
      if (faultCodes[code] !== desc) { faultCodes[code] = desc; learned++; }
    });
    if (learned) saveCodes();
    updateCodesInfo();
    return learned;
  }

  // Replace OCR descriptions with the saved one when the fault code is known.
  function applyLearnedDescriptions(tickets) {
    var used = 0;
    tickets.forEach(function (t) {
      var known = Object.prototype.hasOwnProperty.call(faultCodes, t.code) ? faultCodes[t.code] : null;
      if (known) { t.desc = known; t.learned = true; used++; }
    });
    return used;
  }

  // Change a setting and carry it into the rows it applies to:
  // - Work Site: only rows using the fallback (no site in the data, not typed by hand)
  // - Alias / Notes: rows that still hold the old value (hand-edited cells are left alone)
  function setSetting(key, value) {
    var old = settings[key];
    if (old === value) return;
    settings[key] = value;
    saveSettings();
    var applies = key === 'site'
      ? function (r) { return !r.siteFromData; }
      : function (r) { return r[key] === old; };
    var touched = state.rows.filter(applies);
    if (touched.some(function (r) { return r[key] !== value; })) recordStep();
    touched.forEach(function (r) { r[key] = value; });
    render();
  }

  // ---------- DOM ----------
  var $ = function (id) { return document.getElementById(id); };
  var dropZone = $('drop-zone');
  var fileInput = $('file-input');
  var importStatus = $('import-status');
  var tbody = $('rows');
  var emptyMsg = $('empty');
  var countEl = $('count');
  var copyBtn = $('copy-rows');

  // ---------- Row helpers ----------
  function clean(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }

  // siteFromData: true when the site came from the CSV/screenshot (or was typed by hand).
  // Otherwise the Work Site setting is used as a fallback and the cell shows bold.
  function newRow(data) {
    data = data || {};
    var site = clean(data.site);
    return {
      alias: settings.alias,
      id: clean(data.id),
      code: clean(data.code),
      desc: clean(data.desc),
      notes: settings.notes,
      site: site || settings.site,
      siteFromData: !!site
    };
  }

  // ---------- Undo / redo ----------
  // Each step is a copy of the table before a change. Last 50 kept.
  var HISTORY_LIMIT = 50;
  var undoStack = [];
  var redoStack = [];
  var editSnapshot = null;   // table as it was when a cell edit started

  function snapshotRows() {
    return state.rows.map(function (r) { return Object.assign({}, r); });
  }

  function sameRows(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  function commitStep(before) {
    undoStack.push(before);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];                       // a new action clears the redo history
    hideToast();
    updateHistoryButtons();
  }

  // Finish a pending cell edit (saved as one step when the edit ends, not per keystroke).
  function flushEdit() {
    if (!editSnapshot) return;
    var before = editSnapshot;
    editSnapshot = null;
    if (!sameRows(before, state.rows)) commitStep(before);
  }

  // Call right before changing the table.
  function recordStep() {
    flushEdit();
    commitStep(snapshotRows());
  }

  function undo() {
    flushEdit();
    if (!undoStack.length) return;
    redoStack.push(snapshotRows());
    state.rows = undoStack.pop();
    hideToast();
    render();
  }

  function redo() {
    flushEdit();
    if (!redoStack.length) return;
    undoStack.push(snapshotRows());
    state.rows = redoStack.pop();
    hideToast();
    render();
  }

  function updateHistoryButtons() {
    $('undo').disabled = !undoStack.length;
    $('redo').disabled = !redoStack.length;
  }

  // ---------- Import message ("Added X tickets (Y total) · Undo") ----------
  var toastTimer = null;

  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function showImportToast(added, dupes) {
    var msg = 'Added ' + plural(added, 'ticket') + ' (' + state.rows.length + ' total)';
    if (dupes) msg += ' · ' + plural(dupes, 'duplicate') + ' skipped';
    $('toast-text').textContent = msg;
    $('toast-undo').hidden = !added;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 10000);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    var t = $('toast');
    if (t) t.hidden = true;
  }

  // Add parsed tickets, skipping IDs already in the table or repeated in the batch.
  // Saves one undo step for the whole import.
  function addTickets(tickets) {
    var before = snapshotRows();
    flushEdit();
    var split = EOSParser.dedupe(tickets, state.rows.map(function (r) { return r.id; }));
    split.fresh.forEach(function (t) { state.rows.push(newRow(t)); });
    if (split.fresh.length) commitStep(before);
    render();
    return { added: split.fresh.length, dupes: split.dupes.length };
  }

  // ---------- CSV / tab-separated tables (parsing lives in parser.js) ----------
  // Used for CSV files and for table text pasted from Excel. Saves fault codes too.
  function importTableText(text, label) {
    var res = EOSParser.parseTableText(text);
    if (!res.ok) {
      setStatus(res.error.replace(/\.$/, '') + ' in ' + label + '.');
      return;
    }
    learnCodes(res.tickets);
    var r = addTickets(res.tickets);
    showImportToast(r.added, r.dupes);
    setStatus('Last import: ' + label + '.' +
      (res.missingColumns.length ? ' No "' + res.missingColumns.join('" or "') + '" column found.' : ''));
  }

  function readTextFile(file, onText) {
    var reader = new FileReader();
    reader.onload = function () { onText(String(reader.result || '')); };
    reader.onerror = function () { setStatus('Could not read ' + file.name + '.'); };
    reader.readAsText(file);
  }

  function handleFiles(files) {
    Array.prototype.forEach.call(files, function (file) {
      if (EOSParser.isExcelFile(file)) {
        setStatus(file.name + ' is an Excel file. Use Export to CSV instead.');
        return;
      }
      if (/^image\//.test(file.type)) { queueOcr(file, file.name); return; }
      var isCsv = /\.csv$/i.test(file.name) || file.type === 'text/csv';
      var isText = isCsv || /\.(tsv|txt)$/i.test(file.name) || /^text\//.test(file.type);
      if (!isText) { setStatus('Unsupported file: ' + file.name + '. Drop a CSV or a screenshot.'); return; }
      readTextFile(file, function (text) {
        if (isCsv || EOSParser.hasHeaderRow(text)) importTableText(text, file.name);
        else setStatus(file.name + ' has no header row with "Id" and "Fault Code" or "Fault Description".');
      });
    });
  }

  // ---------- Screenshot OCR (Tesseract.js, all local) ----------
  var ocrWorkerPromise = null;
  var ocrQueue = Promise.resolve();

  function libUrl(path) { return new URL(path, location.href).href; }

  function getOcrWorker() {
    if (!ocrWorkerPromise) {
      ocrWorkerPromise = Tesseract.createWorker('eng', 1, {
        workerPath: libUrl('lib/tesseract/worker.min.js'),
        corePath: libUrl('lib/tesseract/core'),
        langPath: libUrl('lib/tesseract/lang'),
        logger: function (m) {
          if (m.status === 'recognizing text') {
            setStatus('Reading screenshot… ' + Math.round(m.progress * 100) + '%');
          }
        }
      }).then(function (worker) {
        return worker.setParameters({
          tessedit_pageseg_mode: '6',      // treat the grid as one block, read row by row
          preserve_interword_spaces: '1'
        }).then(function () { return worker; });
      });
      ocrWorkerPromise.catch(function () { ocrWorkerPromise = null; });
    }
    return ocrWorkerPromise;
  }

  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }

  // Upscale 2-3x and convert to grayscale. Dark screenshots are inverted
  // so text is always dark on light, which OCR reads best.
  function preprocess(img) {
    var scale = img.naturalWidth < 1400 ? 3 : 2;
    var MAX = 8000;
    scale = Math.min(scale, MAX / img.naturalWidth, MAX / img.naturalHeight);
    var w = Math.round(img.naturalWidth * scale);
    var h = Math.round(img.naturalHeight * scale);
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    var data = ctx.getImageData(0, 0, w, h);
    var px = data.data;
    var sum = 0;
    for (var i = 0; i < px.length; i += 4) {
      var g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      px[i] = px[i + 1] = px[i + 2] = g;
      sum += g;
    }
    if (sum / (px.length / 4) < 128) {
      for (var j = 0; j < px.length; j += 4) {
        px[j] = px[j + 1] = px[j + 2] = 255 - px[j];
      }
    }
    ctx.putImageData(data, 0, 0);
    return canvas;
  }

  // ---------- Screenshot preview (kept only in memory, as a local blob URL) ----------
  var shotUrl = null;
  var shotPanel = $('shot-panel');
  var workspace = $('workspace');

  function showShot(blob) {
    if (shotUrl) URL.revokeObjectURL(shotUrl);
    shotUrl = URL.createObjectURL(blob);
    // Show at on-screen size (screenshots from high-DPI displays have extra pixels).
    var img = $('shot-img');
    img.onload = function () {
      var w = Math.round(img.naturalWidth / (window.devicePixelRatio || 1)) + 'px';
      img.style.width = w;
      $('shot-full').style.width = w;
    };
    img.src = shotUrl;
    $('shot-full').src = shotUrl;
    shotPanel.hidden = false;
    workspace.classList.add('with-shot');
    autosizeAll();
  }

  function hideShot() {
    shotPanel.hidden = true;
    workspace.classList.remove('with-shot');
    $('shot-img').removeAttribute('src');
    $('shot-full').removeAttribute('src');
    if (shotUrl) { URL.revokeObjectURL(shotUrl); shotUrl = null; }
    autosizeAll();
  }

  $('shot-hide').addEventListener('click', hideShot);
  function openShot() { $('shot-dialog').showModal(); }
  $('shot-open').addEventListener('click', openShot);
  document.querySelector('.shot-view').addEventListener('dblclick', openShot);

  function queueOcr(blob, label) {
    ocrQueue = ocrQueue.then(function () { return runOcr(blob, label); });
  }

  function runOcr(blob, label) {
    if (location.protocol === 'file:') {
      setStatus('Screenshots need the page served over http (GitHub Pages or a local server). See README.');
      return;
    }
    if (typeof Tesseract === 'undefined') {
      setStatus('OCR library failed to load. Reload the page.');
      return;
    }
    showShot(blob);
    setStatus('Preparing screenshot…');
    var canvas;
    return loadImage(blob).then(function (img) {
      canvas = preprocess(img);
      setStatus('Loading OCR engine…');
      return getOcrWorker();
    }).then(function (worker) {
      return worker.recognize(canvas, {}, { text: true, blocks: true });
    }).then(function (res) {
      var parsed = parseScreenshot(res.data);
      var seen = {};
      state.rows.forEach(function (r) { if (r.id) seen[r.id] = true; });
      var tickets = [], dupes = 0;
      parsed.lines.forEach(function (l) {
        if (!l.ticket) return;
        if (seen[l.ticket.id]) {
          l.verdict = 'skipped';
          l.reason = 'Duplicate ID (already in the table or earlier in this screenshot)';
          dupes++;
          return;
        }
        seen[l.ticket.id] = true;
        tickets.push(l.ticket);
      });
      var fromMemory = applyLearnedDescriptions(tickets);
      parsed.lines.forEach(function (l) {
        if (l.ticket && l.ticket.learned && l.verdict !== 'skipped') l.reason += '; description from learned fault code';
      });
      var r = addTickets(tickets);
      lastOcr = { label: label, headerFound: parsed.headerFound, lines: parsed.lines };
      renderDebug();

      var flagged = parsed.lines.filter(function (l) { return l.verdict === 'flagged'; }).length;
      var noHeader = parsed.headerFound ? '' : ' Grid header row not found, so only rows with a fault code were kept.';
      if (!r.added && !dupes) {
        setStatus('No tickets found in ' + label + '. Try a sharper or larger screenshot.' + noHeader);
        return;
      }
      showImportToast(r.added, dupes + r.dupes);
      setStatus('Last import: ' + label + '.' +
        (flagged ? ' ' + flagged + ' need' + (flagged === 1 ? 's' : '') + ' a look.' : '') +
        (fromMemory ? ' ' + plural(fromMemory, 'description') + ' filled from learned fault codes.' : '') +
        ' Check bold cells against the screenshot.' + noHeader);
    }).catch(function () {
      setStatus('Could not read ' + label + '.');
    });
  }

  // ---------- Screenshot text parser ----------
  // Grid order: Groups, Id, Fault Description, Fault Code, Severity, Priority, OLA, Datacenter, Cluster, Location.
  // Only lines below the grid's header row are read, so browser tabs, the address bar
  // and toolbars are ignored. Every line gets a verdict and a reason (see the debug view).

  var HEADER_WORDS = [/\bgroups?\b/i, /\bid\b/i, /fault\s*desc/i, /fault\s*code/i, /\bseverity\b/i,
    /\bpriority\b/i, /\bola\b/i, /\bdata\s*center\b/i, /\bcluster\b/i, /\blocation\b/i];

  function isHeaderLine(text) {
    var hits = HEADER_WORDS.filter(function (re) { return re.test(text); }).length;
    return (/fault\s*(desc|code)/i.test(text) && hits >= 2) || hits >= 4;
  }

  // Lines in top-to-bottom order, with their vertical position when Tesseract gives one.
  function ocrLines(data) {
    var lines = [];
    (data.blocks || []).forEach(function (b) {
      (b.paragraphs || []).forEach(function (p) {
        (p.lines || []).forEach(function (l) {
          lines.push({ text: String(l.text || '').replace(/\s+$/, ''), top: l.bbox ? l.bbox.y0 : null, bottom: l.bbox ? l.bbox.y1 : null });
        });
      });
    });
    if (!lines.length) {
      lines = String(data.text || '').split(/\r?\n/).map(function (t) { return { text: t, top: null, bottom: null }; });
    }
    lines = lines.filter(function (l) { return clean(l.text); });
    if (lines.length && lines[0].top != null) lines.sort(function (a, b) { return a.top - b.top; });
    return lines;
  }

  // Letter/digit mix-ups (O->0, I/l->1), only inside tokens that are mostly digits.
  // Both versions keep the string length, so positions line up with the original text.
  function fixDigits(text, edgesToo) {
    return text.replace(/[0-9OoIl]{5,14}/g, function (tok) {
      var digits = tok.replace(/\D/g, '').length;
      if (digits < tok.length - 2) return tok;
      return tok.split('').map(function (ch, i) {
        var edge = i === 0 || i === tok.length - 1;
        if (edge && !edgesToo) return ch;
        if (ch === 'O' || ch === 'o') return '0';
        if (ch === 'I' || ch === 'l') return '1';
        return ch;
      }).join('');
    });
  }

  // Find the Task ID. Returns { id, end, valid, note } or null.
  function findTaskId(text) {
    var inner = fixDigits(text, false);
    var all = fixDigits(text, true);
    var re = /(?:^|\D)(10\d{9})(?!\d)/;
    var m = re.exec(inner);
    var at;
    if (m) { at = inner.indexOf(m[1], m.index); return { id: m[1], start: at, end: at + 11, valid: true, note: '' }; }
    m = re.exec(all);
    if (m) { at = all.indexOf(m[1], m.index); return { id: m[1], start: at, end: at + 11, valid: true, note: 'fixed letters read as digits' }; }

    // OCR sometimes splits an ID with a space ("1026051 0876"): join the pieces back.
    var seqRe = /\d+(?: \d+)+/g, seq;
    while ((seq = seqRe.exec(inner))) {
      var groups = seq[0].split(' '), acc = '', pos = seq.index;
      for (var i = 0; i < groups.length; i++) {
        acc += groups[i];
        pos += groups[i].length + (i ? 1 : 0);
        if (acc.length >= 11) break;
      }
      if (acc.length === 11 && /^10/.test(acc) && i > 0) {
        return { id: acc, start: seq.index, end: pos, valid: true, note: 'joined an ID that OCR split with a space' };
      }
    }

    // Looks like an ID but isn't valid: keep it so the row isn't lost (the cell shows bold).
    m = /\d{8,14}/.exec(all);
    if (m) return { id: m[0], start: m.index, end: m.index + m[0].length, valid: false, note: 'ID not 11 digits starting with 10' };
    return null;
  }

  function cleanDescription(text) {
    return clean(text)
      .replace(/^[\s|_—–\-:;,.'"‘’“”)\]}!]+/, '')
      .replace(/[\s|_—–\-:;,'"‘’“”]+$/, '');
  }

  // Site code in the Groups cell: 2-4 letters then 1-3 digits (e.g. BL21).
  // A trailing l/I/| on the digits is a misread 1.
  function findSite(prefix) {
    var tokens = clean(prefix).split(' ');
    for (var i = tokens.length - 1; i >= 0; i--) {
      var tok = tokens[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      var m = /^([A-Za-z]{2,4})(\d{1,3}|\d{0,2}[Il])$/.exec(tok);
      if (m) return (m[1] + m[2].replace(/[Il]$/, '1')).toUpperCase();
    }
    return '';
  }

  // Group header rows like "BL24 (3)": returns the site code, or ''.
  function groupRowSite(text) {
    var m = /^\s*\W{0,3}([A-Za-z]{2,4}\d{1,3})\s*\(\s*\d+\s*\)\s*$/.exec(text.replace(/[|¦]/g, ' '));
    return m ? m[1].toUpperCase() : '';
  }

  // Parse one grid line. strict = header not found, so only rows with a fault code are kept.
  function parseGridLine(rawText, strict) {
    var text = rawText.replace(/[|¦]/g, ' ');           // column dividers are never part of a value
    var found = findTaskId(text);
    if (!found) {
      return { verdict: 'skipped', reason: /\(\s*\d+\s*\)\s*$/.test(text) ? 'Group row' : 'No ticket ID on this line' };
    }
    var rest = ' ' + text.slice(found.end);
    var restFixed = fixDigits(rest, true);
    var m = /^(.*?)\s(\d{5,6})(?=\s|$)/.exec(restFixed);
    var codeNote = '';
    if (!m) { m = /^(.*?)\s(\d{3,8})(?=\s|$)/.exec(restFixed); if (m) codeNote = 'fault code not 5-6 digits'; }

    if (!m && strict) {
      return { verdict: 'skipped', reason: 'No fault code, and the grid header row was not found (so only complete rows are kept)' };
    }
    var ticket = m
      ? { id: found.id, desc: cleanDescription(rest.slice(0, m[1].length)), code: m[2] }
      : { id: found.id, desc: cleanDescription(rest.replace(/\s(\d{1,2}|P\d)(\s.*)?$/, '')), code: '' };   // stop at Severity/Priority
    ticket.site = findSite(text.slice(0, found.start));

    var notes = [];
    if (!found.valid) notes.push(found.note);
    if (!m) notes.push('fault code not found');
    else if (codeNote) notes.push(codeNote);
    if (isTruncated(ticket.desc)) notes.push('description cut off');
    var fixes = found.valid && found.note ? ' (' + found.note + ')' : '';
    return notes.length
      ? { verdict: 'flagged', reason: 'Kept, needs a look: ' + notes.join(', ') + fixes, ticket: ticket }
      : { verdict: 'kept', reason: 'Kept' + fixes, ticket: ticket };
  }

  // Returns { headerFound, lines: [{ n, top, text, verdict, reason, ticket? }] }.
  function parseScreenshot(data) {
    var lines = ocrLines(data);
    var headerIdx = -1;
    for (var i = 0; i < lines.length; i++) {
      if (isHeaderLine(lines[i].text)) { headerIdx = i; break; }
    }
    var header = headerIdx >= 0 ? lines[headerIdx] : null;
    var groupSite = '';
    var out = lines.map(function (l, idx) {
      var base = { n: idx + 1, top: l.top, text: l.text };
      if (header) {
        if (idx === headerIdx) return Object.assign(base, { verdict: 'skipped', reason: 'Grid header row' });
        var above = header.bottom != null && l.top != null
          ? (l.top + l.bottom) / 2 < header.bottom
          : idx < headerIdx;
        if (above) return Object.assign(base, { verdict: 'skipped', reason: 'Above the grid header (browser tabs, address bar, toolbars)' });
      }
      var res = parseGridLine(l.text, !header);
      if (res.reason === 'Group row') {
        groupSite = groupRowSite(l.text);
        if (groupSite) res.reason = 'Group row (site ' + groupSite + ')';
      }
      if (res.ticket) {
        if (res.ticket.site) res.reason += '; site ' + res.ticket.site;
        else if (groupSite) { res.ticket.site = groupSite; res.reason += '; site ' + groupSite + ' from group row above'; }
        else res.reason += '; no site found, using Work Site setting';
      }
      return Object.assign(base, res);
    });
    return { headerFound: !!header, lines: out };
  }

  // ---------- Debug view (hidden: Ctrl+Shift+D, or add #debug to the URL) ----------
  var lastOcr = null;
  var debugPanel = $('debug-panel');
  var VERDICT_LABEL = { kept: 'Kept', flagged: 'Kept, needs a look', skipped: 'Skipped' };

  function renderDebug() {
    if (debugPanel.hidden) return;
    var body = $('debug-rows');
    body.textContent = '';
    if (!lastOcr) {
      $('debug-summary').textContent = 'No screenshot read yet.';
      return;
    }
    var counts = { kept: 0, flagged: 0, skipped: 0 };
    lastOcr.lines.forEach(function (l) {
      counts[l.verdict]++;
      var tr = document.createElement('tr');
      tr.className = 'v-' + l.verdict;
      [String(l.n), l.top == null ? '' : String(Math.round(l.top)), VERDICT_LABEL[l.verdict], l.reason, l.text].forEach(function (v, i) {
        var td = document.createElement('td');
        td.textContent = v;
        if (i === 4) td.className = 'raw';
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    $('debug-summary').textContent = lastOcr.label + ': ' + lastOcr.lines.length + ' lines, ' +
      counts.kept + ' kept, ' + counts.flagged + ' kept but need a look, ' + counts.skipped + ' skipped. ' +
      (lastOcr.headerFound ? 'Grid header found.' : 'Grid header NOT found: only rows with a fault code were kept.');
  }

  function setDebug(show) {
    debugPanel.hidden = !show;
    renderDebug();
  }

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
      e.preventDefault();
      setDebug(debugPanel.hidden);
    }
  });
  window.addEventListener('hashchange', function () { if (location.hash === '#debug') setDebug(true); });
  $('debug-close').addEventListener('click', function () { setDebug(false); });
  $('debug-copy').addEventListener('click', function () {
    if (!lastOcr) return;
    var text = lastOcr.lines.map(function (l) {
      return [l.n, VERDICT_LABEL[l.verdict], l.reason, l.text].join('\t');
    }).join('\n');
    writeClipboard(text).then(function () {
      $('debug-copy').textContent = 'Copied ✓';
      setTimeout(function () { $('debug-copy').textContent = 'Copy'; }, 2000);
    }, function () {});
  });

  // Ctrl+V / Cmd+V anywhere on the page:
  // - table text with a header row (copied from Excel or a CSV) is imported like a CSV.
  //   Checked first, because Excel also puts a picture of the cells on the clipboard.
  // - otherwise an image on the clipboard is read with OCR.
  // - any other text pastes normally.
  document.addEventListener('paste', function (e) {
    var text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (text && /[\r\n]/.test(text) && EOSParser.hasHeaderRow(text)) {
      e.preventDefault();
      importTableText(text, 'pasted table');
      return;
    }
    var items = (e.clipboardData && e.clipboardData.items) || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && /^image\//.test(items[i].type)) {
        var file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          queueOcr(file, 'pasted screenshot');
          return;
        }
      }
    }
  });

  function setStatus(msg) { importStatus.textContent = msg; }

  // ---------- Flags (cells that look wrong are shown bold) ----------
  var CHECKS = {
    id: function (v) { return /^10\d{9}$/.test(clean(v)); },
    code: function (v) { return /^\d{5,6}$/.test(clean(v)); },
    desc: function (v) { return !/\.\.\.|\u2026/.test(v); }
  };

  function cellLooksWrong(field, value, row) {
    if (field === 'site') return !(row && row.siteFromData);   // fallback from settings
    return CHECKS[field] ? !CHECKS[field](value) : false;
  }

  // Bold if it looks wrong; an empty flagged cell says "missing" (placeholder, never copied).
  function markCell(el, field, value, row) {
    var wrong = cellLooksWrong(field, value, row);
    el.classList.toggle('flag', wrong);
    el.placeholder = wrong && !clean(value) ? 'missing' : '';
  }

  function rowNeedsLook(row) {
    return ['id', 'code', 'desc', 'site'].some(function (f) { return cellLooksWrong(f, row[f], row); });
  }

  function countFlaggedRows() {
    return state.rows.filter(rowNeedsLook).length;
  }

  // ---------- Rendering ----------
  function render() {
    editSnapshot = null;
    tbody.textContent = '';
    state.rows.forEach(function (row, idx) {
      var tr = document.createElement('tr');
      FIELDS.forEach(function (f) {
        var td = document.createElement('td');
        td.className = FIELD_CLASS[f];
        // Description wraps (auto-growing textarea); other cells are single-line inputs.
        var input = document.createElement(f === 'desc' ? 'textarea' : 'input');
        if (f === 'desc') input.rows = 1;
        else input.type = 'text';
        input.className = 'cell';
        input.value = row[f];
        input.dataset.idx = idx;
        input.dataset.field = f;
        input.setAttribute('aria-label', f);
        markCell(input, f, row[f], row);
        td.appendChild(input);
        tr.appendChild(td);
      });
      var tdDel = document.createElement('td');
      tdDel.className = 'col-del';
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.title = 'Delete row';
      del.setAttribute('aria-label', 'Delete row');
      del.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">' +
        '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
      del.dataset.idx = idx;
      tdDel.appendChild(del);
      tr.appendChild(tdDel);
      tbody.appendChild(tr);
    });
    emptyMsg.hidden = state.rows.length > 0;
    autosizeAll();
    updateCount();
    updateHistoryButtons();
  }

  function autosize(el) {
    if (el.tagName !== 'TEXTAREA') return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 2 + 'px';
  }

  function autosizeAll() {
    Array.prototype.forEach.call(tbody.querySelectorAll('textarea.cell'), autosize);
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(autosizeAll, 100);
  });

  function updateCount() {
    var n = state.rows.length;
    var y = countFlaggedRows();
    countEl.textContent = n + ' ticket' + (n === 1 ? '' : 's') +
      (y ? ', ' + y + ' need' + (y === 1 ? 's' : '') + ' a look' : '');
  }

  // ---------- Copy ----------
  function rowsToTsv() {
    return state.rows.map(function (row) {
      return FIELDS.map(function (f) { return clean(row[f]).replace(/\t/g, ' '); }).join('\t');
    }).join('\n');
  }

  function writeClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy') ? resolve() : reject(); }
      catch (e) { reject(e); }
      finally { document.body.removeChild(ta); }
    });
  }

  var copyTimer = null;
  function flashCopy(text) {
    copyBtn.textContent = text;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(function () { copyBtn.textContent = 'Copy rows'; }, 2000);
  }

  function doCopy() {
    var n = state.rows.length;
    if (!n) { flashCopy('Nothing to copy'); return; }
    var y = countFlaggedRows();
    if (y) {
      $('confirm-text').textContent = y + ' row' + (y === 1 ? '' : 's') + ' still need' + (y === 1 ? 's' : '') + ' a look, copy anyway?';
      confirmDialog.returnValue = '';
      confirmDialog.showModal();
      return;
    }
    copyNow();
  }

  function copyNow() {
    var n = state.rows.length;
    writeClipboard(rowsToTsv()).then(function () {
      flashCopy('Copied ' + n + ' row' + (n === 1 ? '' : 's') + ' ✓');
    }, function () {
      flashCopy('Copy failed');
    });
  }

  // ---------- Events ----------
  tbody.addEventListener('input', function (e) {
    var t = e.target;
    if (t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA') return;
    var row = state.rows[+t.dataset.idx];
    if (!row) return;
    if (/[\r\n]/.test(t.value)) t.value = t.value.replace(/[\r\n]+/g, ' ');
    autosize(t);
    if (!editSnapshot) editSnapshot = snapshotRows();   // table before this edit (first keystroke)
    row[t.dataset.field] = t.value;
    if (t.dataset.field === 'site') row.siteFromData = !!clean(t.value);   // typed by hand = not a fallback
    markCell(t, t.dataset.field, t.value, row);
    updateCount();
  });

  tbody.addEventListener('click', function (e) {
    var btn = e.target.closest('.del-btn');
    if (!btn) return;
    recordStep();
    state.rows.splice(+btn.dataset.idx, 1);
    render();
  });

  $('add-row').addEventListener('click', function () {
    recordStep();
    state.rows.push(newRow());
    render();
    var inputs = tbody.querySelectorAll('tr:last-child input');
    if (inputs[1]) inputs[1].focus();
  });

  // Enter in the description finishes editing instead of adding a line break.
  tbody.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.tagName === 'TEXTAREA') {
      e.preventDefault();
      e.target.blur();
    }
  });

  // New report: empties the table. Undoable, so no confirmation.
  $('new-report').addEventListener('click', function () {
    flushEdit();
    if (state.rows.length) recordStep();
    state.rows = [];
    hideShot();
    setStatus('');
    render();
  });

  // Cell edits: the table is copied on the first keystroke and saved as one step
  // when the edit ends (leaving the cell, or before any other action).
  tbody.addEventListener('focusout', function (e) {
    if (e.target.classList.contains('cell')) flushEdit();
  });
  tbody.addEventListener('change', function (e) {
    if (e.target.classList.contains('cell')) flushEdit();
  });

  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('toast-undo').addEventListener('click', undo);
  $('toast-close').addEventListener('click', hideToast);

  // Ctrl/Cmd+Z = undo; Ctrl/Cmd+Shift+Z or Ctrl+Y = redo.
  // Inside a text field the browser's own text undo is used instead.
  document.addEventListener('keydown', function (e) {
    var el = e.target;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
    if (document.querySelector('dialog[open]')) return;
    var mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    var key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey && !e.shiftKey)) { e.preventDefault(); redo(); }
  });

  copyBtn.addEventListener('click', doCopy);

  var confirmDialog = $('confirm-dialog');
  confirmDialog.addEventListener('close', function () {
    if (confirmDialog.returnValue === 'copy') copyNow();
    else copyBtn.focus();
  });

  fileInput.addEventListener('change', function () {
    handleFiles(fileInput.files);
    fileInput.value = '';
  });

  // Drag and drop anywhere on the page; highlight the drop zone.
  ['dragenter', 'dragover'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      e.preventDefault();
      if (ev === 'dragleave' && e.relatedTarget) return;
      dropZone.classList.remove('dragover');
    });
  });
  document.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
  });

  // ---------- Settings UI ----------
  var identityView = $('identity-view');
  var identityEdit = $('identity-edit');
  var aliasInput = $('alias-input');
  var cancelAlias = $('cancel-alias');
  var notesInput = $('notes-input');
  var siteInput = $('site-input');

  function showIdentity(editing) {
    var hasAlias = !!settings.alias;
    editing = editing || !hasAlias;
    $('alias-display').textContent = settings.alias;
    identityView.hidden = editing;
    identityEdit.hidden = !editing;
    cancelAlias.hidden = !hasAlias;
    if (editing) {
      aliasInput.value = settings.alias;
      aliasInput.focus();
      aliasInput.select();
    }
  }

  identityEdit.addEventListener('submit', function (e) {
    e.preventDefault();
    var alias = clean(aliasInput.value);
    if (!alias) { aliasInput.focus(); return; }
    setSetting('alias', alias);
    showIdentity(false);
  });

  $('change-alias').addEventListener('click', function () { showIdentity(true); });
  cancelAlias.addEventListener('click', function () { showIdentity(false); });

  $('switch-user').addEventListener('click', function () {
    setSetting('alias', '');
    showIdentity(true);
  });

  notesInput.value = settings.notes;
  siteInput.value = settings.site;
  notesInput.addEventListener('change', function () { setSetting('notes', clean(notesInput.value)); });
  siteInput.addEventListener('change', function () { setSetting('site', clean(siteInput.value)); });

  // Learned fault codes: count + two-click forget (no browser popups).
  var codesCount = $('codes-count');
  var forgetBtn = $('forget-codes');
  var forgetTimer = null;

  function updateCodesInfo() {
    var n = Object.keys(faultCodes).length;
    codesCount.textContent = n ? n + ' fault code' + (n === 1 ? '' : 's') + ' learned' : 'No fault codes learned yet';
    forgetBtn.hidden = !n;
  }

  forgetBtn.addEventListener('click', function () {
    if (forgetBtn.dataset.armed !== '1') {
      forgetBtn.dataset.armed = '1';
      forgetBtn.textContent = 'Click again to forget';
      clearTimeout(forgetTimer);
      forgetTimer = setTimeout(function () {
        forgetBtn.dataset.armed = '';
        forgetBtn.textContent = 'Forget';
      }, 3000);
      return;
    }
    clearTimeout(forgetTimer);
    forgetBtn.dataset.armed = '';
    forgetBtn.textContent = 'Forget';
    faultCodes = {};
    try { localStorage.removeItem(CODES_KEY); } catch (e) { /* ignore */ }
    updateCodesInfo();
  });

  updateCodesInfo();
  if (location.hash === '#debug') setDebug(true);
  showIdentity(false);
  render();
})();
