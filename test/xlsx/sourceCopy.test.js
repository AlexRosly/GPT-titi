const test = require('node:test');
const assert = require('node:assert/strict');
const {chooseSource, publication, matchesFile} = require('../../src/services/xlsx/sourceCopy');
const workbook = (fileId, originalName) => ({storage:'private', fileId, originalName});
const earlier = workbook('a', 'budget.xlsx'), latest = workbook('b', 'updated.xlsx');
const history = [earlier, latest].map(f => ({role:'assistant', attachments:[f]}));
const request = 'У попередній книзі зміни кількість папок із 3 на 2 та поверни оновлену копію.';

test('binds a previous or attached workbook, preserving the original filename for source selection', () => {
  assert.deepEqual(chooseSource(request, [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource('Зміни кількість папок на 2 і поверни оновлену копію', [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource(request, [earlier], history), {sourceFileId:'a'});
  assert.deepEqual(chooseSource('У BUDGET.xlsx зміни B2. Поверни updated.xlsx', [], history), {sourceFileId:'a'});
  assert.deepEqual(chooseSource('Change B2 in the previous workbook and save as budget.xlsx', [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource('Change B2 and return a copy', [], [...history,{attachments:[workbook('c','note.docx')]}]),null);
  assert.deepEqual(chooseSource("Change B2 in the previous workbook. Don't create a new workbook.", [], history), {sourceFileId:'b'});
  assert.deepEqual(chooseSource('Set B2 to 2', [earlier], []), {sourceFileId:'a'});
});
test('missing and ambiguous source requests do not select a workbook by guesswork', () => {
  assert.equal(chooseSource(request, [], []).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource(request, [], [{attachments:[earlier, latest]}]).error, 'XLSX_SOURCE_AMBIGUOUS');
  assert.equal(chooseSource('Edit missing.xlsx', [], history).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource('Edit budget.xlsx.xlsx', [], history).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource('Edit the original workbook', [], history).error, 'XLSX_SOURCE_AMBIGUOUS');
  assert.equal(chooseSource('Edit my-budget.xlsx', [], history).error, 'XLSX_SOURCE_REQUIRED');
  assert.equal(chooseSource('Edit budget.xlsx', [], [...history,{attachments:[workbook('c','budget.xlsx')]}]).error, 'XLSX_SOURCE_AMBIGUOUS');
});
test('conditional formula edits bind the original workbook and the explicitly named output copy', () => {
  const policy = require('../../src/services/xlsx/policy');
  const artifacts = require('../../src/services/files/artifacts');
  const edit = 'У попередній книзі на аркуші «Копія листопада» зміни клітинки E2:F3. Для E2:E3 запиши формулу =IF(B2>=3,D2,0), для F2:F3 запиши формулу =IFERROR(D2/(B2-2),-1). Формули наведено для рядка 2. У рядку 3 змісти відносні посилання на один рядок вниз.';
  const filename = 'GPTiti_if_iferror_test.xlsx';
  const message = edit + ' Поверни файл під назвою ' + filename + '.';
  for (const [attached, source] of [[[],latest], [[earlier],earlier]]) {
    const plan = chooseSource(message, attached, history);
    assert.deepEqual(plan, {sourceFileId:source.fileId, requestedFilename:filename});
  }
  const tools = policy.toolsForTurn({xlsxEditPlan:chooseSource(message, [], history)});
  assert.deepEqual(tools.map(t => t.function.name), ['inspect_xlsx','edit_xlsx']);
  for (const tool of [tools[1], artifacts.toolOptions({filename}).tools[0], artifacts.autoToolOptions().tools[0]]) {
    assert.match(tool.function.description, /IF\(test,/);
    assert.match(tool.function.description, /IFERROR\(expression,/);
  }
  const operations = [
    {type:'set_formula',range:'E2:E3',formula:'=IF(B2>=3,D2,0)'},
    {type:'set_formula',range:'F2:F3',formula:'=IFERROR(D2/(B2-2),-1)'},
  ];
  const action = {fileId:'a'.repeat(24),sourceChecksum:'b'.repeat(64),selectionId:'c'.repeat(64),filename,expectedRows:2,operations};
  assert.deepEqual(policy.parse('edit_xlsx', JSON.stringify(action)), action);
  for (const suffix of [' Не поверни файл під назвою old.xlsx.', ' «Поверни файл під назвою old.xlsx».', ' Якщо можеш, поверни файл під назвою old.xlsx.']) {
    assert.deepEqual(chooseSource(edit + suffix, [], history), {sourceFileId:latest.fileId});
  }
});
test('new workbooks, analysis questions and requests for other output formats keep their existing routes', () => {
  for (const message of ['Створи Excel з формулами', 'У попередній книзі поясни формулу в B2.',
    'Як мені змінити кількість у попередній книзі?', 'How can I change this workbook?', 'Explain the change in the spreadsheet.',
    'Create a new workbook and change the header to Title.', 'Створи Excel і зміни кількість у щойно створеній книзі.',
    'Зміни заголовок у звіті DOCX і поверни копію.', 'Які зміни в попередній книзі?']) {
    assert.equal(chooseSource(message, [], history), null, message);
  }
});
test('publication requires a completed job, matching reference, source identity and the checksum of the output bytes', () => {
  const report = {sourceChecksum:'abc',resultChecksum:'def',structuralChecksPassed:true,otherPartsByteIdentical:true,processedRows:3,changed:1};
  const files = [{fileId:'f',name:'copy.xlsx'}];
  const turn = {turnId:'t',attempt:2,xlsxEditPlan:{sourceFileId:'b',sourceChecksum:'abc'},
    providerResult:{computation:{status:'completed',kind:'document',files}},computeState:{files,pending:false,documentJob:{active:false,state:'completed',report}}};
  const file = {resultKey:'t:2:compute:document-job',checksum:'def',originalName:'copy.xlsx',
    mimetype:require('../../src/services/files/office').mimes.xlsx,documentEdit:{sourceFileId:'b',...report}};
  assert.equal(publication(turn).computation.status,'completed');
  assert.equal(matchesFile(turn,file),true);
  for (const altered of [{resultKey:'t:1:compute:document-job'}, {checksum:'different'},
    {documentEdit:{...file.documentEdit,sourceFileId:'a'}}, {documentEdit:{...file.documentEdit,otherPartsByteIdentical:false}}, {documentEdit:null}]) {
    assert.equal(matchesFile(turn,{...file,...altered}), false);
  }
  for (const altered of [{providerResult:{artifact:{filename:'regenerated.xlsx'}}}, {responseState:{pending:true}},
    {xlsxEditPlan:{sourceFileId:'b',sourceChecksum:'old'}}, {computeState:{}}, {cancelRequestedAt:new Date()},
    {providerResult:{computation:{status:'completed',files:[{fileId:'other'}]}}}]) {
    const result = publication({...turn,...altered}).computation;
    assert.equal(result.status,'partial');
    assert.deepEqual(result.files,[]);
  }
  assert.equal(publication({}),null);
});

test('the action rejects another available workbook or changed source bytes before inspection', async t => {
  const policy = require('../../src/services/xlsx/policy');
  const store = require('../../src/services/files/store');
  t.mock.method(policy,'enabled',() => true);
  const source = '1234567890abcdef12345678', other = 'abcdef1234567890abcdef12';
  const turn = {xlsxEditPlan:{sourceFileId:source,sourceChecksum:'old'}, computeState:{files:[]}};
  const available = [source, other].map(fileId => ({fileId}));
  function inspect(fileId) {
    const call = {function:{name:'inspect_xlsx',arguments:JSON.stringify({fileId,sheet:null,range:null,where:null,offset:0})}};
    return require('../../src/services/xlsx/action').run({turn,model:{},call,available});
  }
  const owned = t.mock.method(store,'owned',async () => ({originalName:'source.xlsx',size:100,checksum:'different'}));
  await assert.rejects(inspect(other), {fileError:'XLSX_SOURCE_MISMATCH'});
  assert.equal(owned.mock.callCount(),0);
  await assert.rejects(inspect(source), {fileError:'XLSX_SOURCE_CHANGED'});
});
