const test = require('node:test');
const assert = require('node:assert/strict');
const {read} = require('../../src/services/pdfCell/dateRequest');
const numberRequest = require('../../src/services/pdfCell/numberRequest');
const sixLanguages = require('./dateSectionRequests.json');
const numberRequests = require('./numberRequests.json');

test('six languages bind the same page, section and date strings; old number requests still route separately', () => {
  const expected = {
    scope:{page:2, section:'Умови оплати', party:null},
    changes:[{old:'13.11.2026', new:'07.11.2026'}],
  };
  for (const {lang, message} of sixLanguages) {
    assert.deepEqual(read(message), {
      responseLanguage:lang === 'mixed' ? 'uk' : lang,
      filename:'QA_PDF_date_result.pdf',
      text:expected,
    });
  }
  for (const message of Object.values(numberRequests)) {
    assert.strictEqual(read(message), null);
    assert.equal(numberRequest.read(message).cell.page_number, 2);
  }
  const tableDate = 'On page 2, in row "A", in column "Date", replace 13.11.2026 with 07.11.2026.';
  assert.strictEqual(read(tableDate), null);
  assert.equal(numberRequest.read(tableDate).cell.old, '13.11.2026');
});

test('location order, date padding, protected titles and explicit reply language', () => {
  const message = 'Change the date from 1.2.2024 to 29.02.2024 in section “Reply in Polish”; on page 9. Reply in German.';
  assert.deepEqual(read(message), {responseLanguage:'de',
    text:{scope:{page:9, section:'Reply in Polish', party:null}, changes:[{old:'1.2.2024', new:'29.02.2024'}]}});
  const infix = read('Change the date on page 5 in section “Receipt” from 1.2.2024 to 2.2.2024.');
  assert.deepEqual(infix.text, {scope:{page:5, section:'Receipt', party:null}, changes:[{old:'1.2.2024', new:'2.2.2024'}]});
  assert.equal(read('In section Annual review, on page 1 replace “28.02.2000” with “29.02.2000”.').text.scope.section,'Annual review');
  const labelled = read('Update the date. New date: 29.02.2024. Section: “Annual review”. Old date: 1.2.2024. Page: 3.');
  assert.deepEqual(labelled.text, {scope:{page:3, section:'Annual review', party:null},
    changes:[{old:'1.2.2024', new:'29.02.2024'}]});
  for (const [page, old, next] of [['٣','١٣.١١.٢٠٢٦','٠٧.١١.٢٠٢٦'], ['۳','۱۳.۱۱.۲۰۲۶','۰۷.۱۱.۲۰۲۶']]) {
    const rtl = 'في الصفحة '+page+'، في القسم «شروط الدفع»، استبدل التاريخ '+old+' بـ\u200f'+next+'.';
    const result = read(rtl);
    assert.equal(result.responseLanguage, 'ar');
    assert.deepEqual(result.text, {scope:{page:3, section:'شروط الدفع', party:null}, changes:[{old, new:next}]});
  }
});

test('partial, repeated, ambiguous or invalid requests stop before any fallback; discussions stay ordinary text', () => {
  const request = 'On page 2, in section “Terms”, replace the date 13.11.2026 with 07.11.2026.';
  for (const problem of [
    request.replace('On page 2, ', ''), request.replace('in section “Terms”, ', ''),
    request.replace('page 2', 'page 0'), request.replace('page 2', 'page 2 or 3'),
    request.replace('“Terms”', '“Terms” or “Review”'), request + ' On page 6.',
    request + ' In section “Terms”.', request + ' Delete the footer.',
    request + ' Return the copy as x.pdf. Return the copy as y.pdf.',
    request.replace('07.11.2026', '03/04/2026'), request.replace('07.11.2026', '31.04.2026'),
    request.replace('07.11.2026', '29.02.1900'), request.replace('07.11.2026', '०7.11.2026'),
    request.replace('07.11.2026', '0٧.11.2026'), request.replace('07.11.2026','13.11.2026'),
    request.replace('“Terms”', '“Ter\u202ems”'), request.replace('“Terms”', '⟦7⟧'),
    request.replace('replace', 'do not replace'), request.replace('replace', 'replace all'),
  ]) {
    assert.equal(read(problem)?.error, 'PDF_CELL_TEXT_SYNTAX', problem);
  }
  assert.strictEqual(read('Explain how to change a date in a PDF.'), null);
  assert.strictEqual(read('Summarize all dates on page 2.'), null);
  assert.strictEqual(read('Replace “North District” with “West District”.'), null);
});
