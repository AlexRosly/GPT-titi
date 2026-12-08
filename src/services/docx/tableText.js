const {fail} = require('../files/validation');

const {profile, plan} = require('./tableRequest');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function only(items, code = 'UNSUPPORTED') {
  if (items.length !== 1) throw fail('DOCX_QUALITY_' + code);
  return items[0];
}

const children = (node, local) => node.children.filter(n => n.uri === W && n.local === local);
const isWord = (node, local) => node?.uri === W && node.local === local;

function requireChildren(node, allowed) {
  if (node.children.some(child => child.uri !== W || !allowed.includes(child.local))) throw fail('DOCX_QUALITY_UNSUPPORTED');
}

const ambiguousStructure = new Set(['tbl', 'gridSpan', 'vMerge', 'hMerge', 'gridBefore', 'gridAfter',
  'sdt', 'fldChar', 'fldSimple', 'drawing', 'pict', 'ins', 'del']);
function hasAmbiguousStructure(node) {
  return (node.uri === W && ambiguousStructure.has(node.local)) || node.children.some(hasAmbiguousStructure);
}

function operation(doc, selector) {
  const body = only(children(doc.root,'body'));
  const table = only(body.children.filter((node,i,all) => isWord(node,'tbl') &&
    isWord(all[i-1],'p') && all[i-1].text === selector.title));
  requireChildren(table, ['tblPr', 'tblGrid', 'tr']);
  if (table.children.some(hasAmbiguousStructure)) throw fail('DOCX_QUALITY_UNSUPPORTED');
  const rows = children(table,'tr').map(row => {
    requireChildren(row, ['tc', 'trPr', 'tblPrEx']);
    return children(row,'tc');
  });
  if (!rows.length || rows.some(row => row.length !== rows[0].length)) throw fail('DOCX_QUALITY_UNSUPPORTED');
  const columns = rows[0].map((cell,i) => ({name:cell.text,index:i}));
  const codeIndex = only(columns.filter(c => /^(код|code|id|kod|kennung|رمز|الرمز|معرف|المعرف)$/iu.test(c.name))).index;
  const valueIndex = only(columns.filter(c => c.name === selector.column)).index;
  if (valueIndex === codeIndex) throw fail('DOCX_QUALITY_UNSUPPORTED');
  const row = only(rows.slice(1).filter(cells => cells[codeIndex].text === selector.code), 'COVERAGE');
  const cell = row[valueIndex];
  requireChildren(cell, ['tcPr', 'p']);
  const p = only(children(cell,'p'));
  requireChildren(p, ['pPr', 'r']);
  const run = only(children(p,'r'));
  requireChildren(run, ['rPr', 't']);
  const text = only(children(run,'t'));
  if (cell.text !== selector.oldText || text.text !== selector.oldText) throw fail('DOCX_QUALITY_COVERAGE');
  return {type:'replace_text',target:text.id,expected:selector.oldText,value:selector.newText};
}

// Resolve the user-selected cell in the inspected original before engine.edit can modify a copy.
function checkedOperations(doc, args) {
  const selector = args.requestedCell || args.repairCell;
  if (!selector) return args.operations;
  const expected = operation(doc, selector);
  if (!args.repairCell) {
    const proposed = args.operations;
    if (proposed.length !== 1 || Object.entries(expected).some(([key, value]) => proposed[0][key] !== value)) {
      throw fail('DOCX_QUALITY_CELL_MISMATCH');
    }
  }
  return [expected];
}

// Only an invalid edit proposal is repairable. Never apply the next operation to the
// rejected candidate. The caller shares its cancellation signal and deadline across both.
const repairable = new Set([
  'DOCX_TARGET_NOT_FOUND', 'DOCX_TEXT_MISMATCH', 'DOCX_OVERLAPPING_OPERATIONS', 'DOCX_NO_CHANGES',
  'DOCX_INVALID_OPERATION', 'DOCX_QUALITY_CELL_MISMATCH', 'DOCX_QUALITY_OTHER_CHANGES',
]);

async function editVerified(plan, args, source, processDocument, remaining, signal) {
  async function attempt(workerArgs, repairAttempts) {
    const output = await processDocument(workerArgs);
    const verify = require('./signatureQuality').verify;
    const quality = await verify(plan, source, Buffer.from(output.buffer), signal, remaining());
    signal?.throwIfAborted();
    output.report = {...output.report, visualVerification:true, tableTextQuality:{...quality, repairAttempts}};
    return output;
  }
  try {
    return await attempt({...args, requestedCell:plan.cell}, 0);
  } catch (error) {
    signal?.throwIfAborted();
    if (!repairable.has(error.fileError)) throw error;
  }
  try {
    return await attempt({...args, repairCell:plan.cell}, 1);
  } catch (error) {
    if (!error.cleanupUnconfirmed && !signal?.aborted && repairable.has(error.fileError)) {
      throw fail('DOCX_QUALITY_CELL_MISMATCH');
    }
    throw error;
  }
}

function matchesCheckpoint(fileReport, saved) {
  return fileReport?.profile === profile && saved?.profile === profile &&
    fileReport.changedCells === 1 && fileReport.changedPages === 1 && fileReport.pages === saved.pages &&
    (fileReport.repairAttempts === 0 || fileReport.repairAttempts === 1) && fileReport.repairAttempts === saved.repairAttempts;
}

module.exports = {profile, plan, operation, checkedOperations, editVerified, matchesCheckpoint};
