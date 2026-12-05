// Run with: npm test   (or: node --test)
// Uses only the fake files in sample-data/. Never add real ticket data here.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../parser.js');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'sample-data', name), 'utf8');

const EXPECTED = [
  { id: '10000000101', code: '100001', site: 'BL21', desc: 'Fake: Investigate Rack Manager' },
  { id: '10000000102', code: '100002', site: 'BL21', desc: 'Batch Repair: DIMM, DIMM' },
  { id: '10000000103', code: '100003', site: 'BL21', desc: 'Fake errors - Hard Errors (cannot be corrected unless pages are mapped out)' },
  { id: '10000000201', code: '100004', site: 'BL24', desc: 'Fake Extended Diagnostics, Stress Test, Config Validation' },
  { id: '10000000202', code: '100005', site: 'BL24', desc: 'HW Fault with DIMMs' } // site from Groups
];

function importLikeTheApp(text) {
  const res = P.parseTableText(text);
  assert.equal(res.ok, true, res.error);
  const split = P.dedupe(res.tickets, []);
  return { res, fresh: split.fresh, dupes: split.dupes };
}

for (const [file, delimiter] of [['fake-export.csv', ','], ['fake-excel-paste.txt', '\t']]) {
  test(`${file}: 5 tickets, duplicate 101 skipped, 202 site from Groups`, () => {
    const text = read(file);
    assert.equal(P.detectDelimiter(text), delimiter);
    assert.equal(P.hasHeaderRow(text), true);

    const { res, fresh, dupes } = importLikeTheApp(text);
    assert.deepEqual(
      fresh.map(({ id, code, site, desc }) => ({ id, code, site, desc })),
      EXPECTED
    );
    assert.deepEqual(dupes.map((t) => t.id), ['10000000101']);
    assert.equal(res.skippedNoId, 2, 'the " -> BL21" and " -> BL24" group rows are skipped');
  });

  test(`${file}: multi-line quoted Description column is one field and is ignored`, () => {
    const { res } = importLikeTheApp(read(file));
    // 6 ticket rows in the file (5 + duplicate); no junk rows from the multi-line text.
    assert.equal(res.tickets.length, 6);
    for (const t of res.tickets) {
      assert.match(t.id, /^10\d{9}$/, `unexpected row id ${JSON.stringify(t.id)}`);
      assert.doesNotMatch(t.desc, /RoleInstance|Please check|\$type|Duplicate ID on purpose/,
        'Fault Description must not come from the "Description" column');
    }
  });
}

test('both sample files give identical tickets', () => {
  const a = P.parseTableText(read('fake-export.csv')).tickets;
  const b = P.parseTableText(read('fake-excel-paste.txt')).tickets;
  assert.deepEqual(a, b);
});

test('headers match exactly: "Description" is not "Fault Description", "Group" is not "Groups"', () => {
  const text = 'Group,Id,Description,Fault Code\nBL99,10000000301,Not this one,123456\n';
  const res = P.parseTableText(text);
  assert.equal(res.ok, true);
  assert.equal(res.tickets[0].desc, '');
  assert.equal(res.tickets[0].site, '');
  assert.deepEqual(res.missingColumns, ['Fault Description']);
});

test('headers match trimmed and case-insensitive', () => {
  const text = ' ID \t fault description \tFAULT CODE\tdatacenter code\n10000000401\tDisk failure\t23456\tBL21\n';
  const [t] = P.parseTableText(text).tickets;
  assert.deepEqual(t, { id: '10000000401', desc: 'Disk failure', code: '23456', site: 'BL21' });
});

test('site: Datacenter Code, then Groups, then empty (app uses the default, shown bold)', () => {
  const text = 'Groups,Id,Fault Code,Datacenter Code\nBL21,10000000501,123456,BL24\nBL21,10000000502,123456,\n,10000000503,123456,\n';
  assert.deepEqual(P.parseTableText(text).tickets.map((t) => t.site), ['BL24', 'BL21', '']);
});

test('text without a header row is not treated as a table', () => {
  assert.equal(P.hasHeaderRow('10000000101\tsomething\n10000000102\tother'), false);
  assert.equal(P.hasHeaderRow('just some text'), false);
  assert.equal(P.hasHeaderRow('Id,Name\n1,x'), false, 'needs Fault Description or Fault Code too');
});

test('missing Id column is reported', () => {
  const res = P.parseTableText('Fault Code,Fault Description\n123456,x\n');
  assert.equal(res.ok, false);
  assert.match(res.error, /Id/);
});

test('Excel files are recognised so the app can say "Use Export to CSV instead."', () => {
  assert.equal(P.isExcelFile({ name: 'tickets.xlsx', type: '' }), true);
  assert.equal(P.isExcelFile({ name: 'x', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), true);
  assert.equal(P.isExcelFile({ name: 'tickets.csv', type: 'text/csv' }), false);
});

test('a UTF-8 byte order mark before the header is ignored', () => {
  const res = P.parseTableText('﻿Id,Fault Code\n10000000601,123456\n');
  assert.equal(res.tickets[0].id, '10000000601');
});
