const test = require('node:test');
const assert = require('node:assert/strict');
const {replyLanguage, stripResponseDirective} = require('../../src/services/documentJobs/responseLanguage');
const {get} = require('../../src/services/documentJobs/adapters');
const {atAdmission, publication, unverified} = require('../../src/services/xlsx/sourceCopy');

const requests = {
  uk: 'У прикріпленій книзі на аркуші «English» зміни клітинки B2:B3. У B2 запиши =YEAR(A2).',
  en: 'In the attached workbook, on sheet “الكميات”, change cells B2:B3. In B2 enter =YEAR(A2).',
  pl: 'W załączonym skoroszycie na arkuszu „Дані” zmień komórki B2:B3. W B2 wpisz =YEAR(A2).',
  de: 'Ändere in der angehängten Arbeitsmappe auf dem Blatt „Дані“ die Zellen B2:B3. Trage in B2 =YEAR(A2) ein.',
  ar: 'في المصنف المرفق، عدّل الخلايا B2:B3 في ورقة «Дані». اكتب في B2 الصيغة =YEAR(A2).',
  mixed: 'У прикріпленій книзі на аркуші «Копія листопада» зміни клітинки B2:B3. In B2 enter =YEAR(A2). Поверни файл.',
};
const markers = {en:/Edited Excel/, uk:/Оновлену книгу/, pl:/skoroszyt Excel/, de:/bearbeitete Excel-Datei/, ar:/النسخة/};

test('five request languages and mixed instructions choose the server response language independently of workbook text', () => {
  const report = {formulaTargets:8, verifiedFormulas:11};
  for (const [key, message] of Object.entries(requests)) {
    const expected = key === 'mixed' ? 'uk' : key;
    assert.equal(replyLanguage(message), expected);
    const summary = get('xlsx-v1').summary(report, expected);
    assert.match(summary, markers[expected]);
    assert.deepEqual(summary.match(/[0-9]+/g), ['8', '11']);
  }
});

test('an explicit current instruction wins, cell content and quoted names are preserved', () => {
  const commands = [
    ['Відповідай англійською.', 'en'], ['Respond in Polish.', 'pl'], ['Odpowiedz po ukraińsku.', 'uk'],
    ['Antworte auf Arabisch.', 'ar'], ['أجب بالألمانية.', 'de'],
  ];
  const data = 'На аркуші «Reply in German» зміни клітинку B2. У B2 запиши =IF(A2="Answer in Arabic",1,0).';
  assert.equal(replyLanguage(data), 'uk');
  assert.equal(replyLanguage('Wpisz =AND(AND(A1,A2),AND(B1,B2))'), 'pl');
  for (const [instruction, expected] of commands) {
    assert.equal(replyLanguage(data + ' ' + instruction), expected);
    assert.equal(stripResponseDirective(data + ' ' + instruction), data);
    assert.equal(stripResponseDirective(instruction + ' ' + data), data);
  }
  const literal = 'In cell A1 write "відповідай англійською" and in A2 write "Do not reply in German".';
  assert.equal(stripResponseDirective(literal), literal);
  assert.equal(stripResponseDirective('Do not reply in German.'), 'Do not reply in German.');
  assert.equal(replyLanguage('B4', [{role:'user', content:requests.pl}, {role:'assistant', content:'Edited Excel copy attached.'}]), 'pl');
  assert.equal(replyLanguage('B4', [{role:'user', content:requests.uk+' Відповідай англійською.'}]), 'en');
  assert.equal(replyLanguage(requests.de, [{role:'user', content:requests.uk+' Відповідай англійською.'}]), 'de');
});

test('formula publication reads the language frozen at admission, and derives it from the saved request for old turns', async t => {
  const attached = [{storage:'private', fileId:'1234567890abcdef12345678', originalName:'дані.xlsx'}];
  t.mock.method(require('../../src/services/xlsx/policy'), 'enabled', () => true);
  t.mock.method(require('../../src/services/files/store'), 'owned', async () => ({checksum:'abc'}));
  const message = requests.uk+' Відповідай польською.';
  const plan = await atAdmission({message, attached, prior:[], model:{}, user:'user'});
  assert.equal(plan.responseLanguage, 'pl');
  const report = {sourceChecksum:'abc',resultChecksum:'def',structuralChecksPassed:true,otherPartsByteIdentical:true,
    formulaTargets:5, verifiedFormulas:7};
  const files = [{fileId:'file',name:'dates.xlsx'}];
  const computation = {status:'completed', kind:'document', files};
  const saved = JSON.stringify({message, xlsxEditPlan:plan, providerResult:{computation},
    computeState:{files, pending:false, documentJob:{active:false, state:'completed', report}}});
  const recovered = JSON.parse(saved);
  recovered.message = requests.de;
  const result = publication(recovered);
  assert.deepEqual(result.computation, computation);
  assert.match(result.assistantText, markers.pl);
  assert.deepEqual(result.assistantText.match(/[0-9]+/g), ['5','7']);
  delete recovered.xlsxEditPlan.responseLanguage;
  assert.match(publication(recovered).assistantText, markers.de);
});

test('ambiguous formula and target failures give localized feedback without publishing a file', () => {
  for (const reason of ['XLSX_FORMULA_LOCALE_UNSUPPORTED', 'XLSX_FORMULA_SCOPE_REQUIRED']) {
    const messages = Object.keys(markers).map(language => {
      const result = unverified({message:requests[language],xlsxEditPlan:{responseLanguage:language}}, reason);
      assert.equal(result.computation.reason, reason);
      assert.deepEqual(result.computation.files, []);
      assert.equal(result.computation.status, 'partial');
      return result.assistantText;
    });
    assert.equal(new Set(messages).size, 5);
    assert.ok(messages.every(text => text && !text.includes('null')));
  }
});
