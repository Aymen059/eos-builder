/* EOS Builder: table parsing shared by the app (browser) and the tests (Node).
   Turns CSV exports and tab-separated text copied from Excel into tickets.
   Everything runs locally; nothing is sent anywhere. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./lib/papaparse.min.js'));
  } else {
    root.EOSParser = factory(root.Papa);
  }
})(typeof self !== 'undefined' ? self : this, function (Papa) {
  'use strict';

  // Exact header names (matched trimmed, case-insensitive; never partial).
  var COLUMNS = {
    id: 'Id',
    desc: 'Fault Description',
    code: 'Fault Code',
    site: 'Datacenter Code',
    groups: 'Groups'
  };

  function clean(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  }

  function headerKey(h) {
    return clean(h).replace(/^"|"$/g, '').toLowerCase();
  }

  // Exact match only: "Description" never matches "Fault Description", "Group" never matches "Groups".
  function findColumn(headers, name) {
    var target = name.toLowerCase();
    for (var i = 0; i < headers.length; i++) {
      if (headerKey(headers[i]) === target) return headers[i];
    }
    return null;
  }

  function stripBom(text) {
    return String(text || '').replace(/^﻿/, '');
  }

  function firstLine(text) {
    var m = /^[^\r\n]*/.exec(stripBom(text));
    return m ? m[0] : '';
  }

  // Tab if the header line has more tabs than commas, otherwise comma.
  function detectDelimiter(text) {
    var line = firstLine(text);
    var tabs = (line.match(/\t/g) || []).length;
    var commas = (line.match(/,/g) || []).length;
    return tabs > commas ? '\t' : ',';
  }

  function headerCells(text) {
    var line = firstLine(text);
    return line.split(detectDelimiter(text)).map(function (c) { return headerKey(c); });
  }

  // True when the text starts with a header row this app understands:
  // an "Id" column plus "Fault Description" or "Fault Code".
  function hasHeaderRow(text) {
    var cells = headerCells(text);
    var has = function (name) { return cells.indexOf(name.toLowerCase()) !== -1; };
    return has(COLUMNS.id) && (has(COLUMNS.desc) || has(COLUMNS.code));
  }

  // Groups cells look like "BL21" on ticket rows and " -> BL21" on group rows.
  function siteFromGroups(v) {
    return clean(v).replace(/^-+>\s*/, '');
  }

  // Parse CSV or tab-separated text with a header row.
  // Returns { ok, error?, delimiter, tickets, skippedNoId, ignoredColumns }.
  function parseTableText(text) {
    if (!Papa) return { ok: false, error: 'CSV parser failed to load. Reload the page.', tickets: [] };
    text = stripBom(text);
    var delimiter = detectDelimiter(text);
    var res = Papa.parse(text, {
      header: true,
      delimiter: delimiter,
      skipEmptyLines: 'greedy'
    });
    var headers = res.meta.fields || [];
    var col = {};
    Object.keys(COLUMNS).forEach(function (k) { col[k] = findColumn(headers, COLUMNS[k]); });
    if (!col.id) {
      return { ok: false, error: 'Could not find an "Id" column.', delimiter: delimiter, tickets: [] };
    }

    var tickets = [];
    var skippedNoId = 0;
    res.data.forEach(function (row) {
      var id = clean(row[col.id]);
      if (!id) { skippedNoId++; return; }          // group rows like " -> BL21", blank lines
      tickets.push({
        id: id,
        desc: col.desc ? clean(row[col.desc]) : '',
        code: col.code ? clean(row[col.code]) : '',
        site: (col.site && clean(row[col.site])) || (col.groups && siteFromGroups(row[col.groups])) || ''
      });
    });

    return {
      ok: true,
      delimiter: delimiter,
      tickets: tickets,
      skippedNoId: skippedNoId,
      missingColumns: ['desc', 'code'].filter(function (k) { return !col[k]; }).map(function (k) { return COLUMNS[k]; })
    };
  }

  // Split tickets into new ones and duplicates (already in existingIds, or repeated).
  function dedupe(tickets, existingIds) {
    var seen = {};
    (existingIds || []).forEach(function (id) { if (id) seen[id] = true; });
    var fresh = [], dupes = [];
    tickets.forEach(function (t) {
      if (!t.id) return;
      if (seen[t.id]) { dupes.push(t); return; }
      seen[t.id] = true;
      fresh.push(t);
    });
    return { fresh: fresh, dupes: dupes };
  }

  function isExcelFile(file) {
    return /\.(xlsx|xlsm|xlsb|xls)$/i.test(file.name || '') ||
      /spreadsheetml|ms-excel/i.test(file.type || '');
  }

  return {
    COLUMNS: COLUMNS,
    clean: clean,
    findColumn: findColumn,
    detectDelimiter: detectDelimiter,
    hasHeaderRow: hasHeaderRow,
    parseTableText: parseTableText,
    dedupe: dedupe,
    isExcelFile: isExcelFile
  };
});
