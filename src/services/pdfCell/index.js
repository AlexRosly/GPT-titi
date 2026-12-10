const textPlan = require('./textPlan');
const numbers = require('./numberRequest');
const dates = require('./dateRequest');
const dateFeedback = require('./dateFeedback');
const feedback = require('./numberFeedback');
const {replyLanguage} = require('../documentJobs/responseLanguage');
const {singleProfile, batchProfile, maxCells, parse, sha, key, covers} = require('./plan');
const { fail, safeName } = require('../files/validation');
const store = require('../files/store');
const sandbox = require('../computation/session');

const name = 'edit_pdf_table_cell';
const tool = {type:'function', function:{name, description:'Apply all requested PDF table edits in one verified copy.',
  strict:true, parameters:{type:'object', properties:{}, required:[], additionalProperties:false}}};
const textTool = {type:'function', function:{...tool.function, name:'edit_pdf_text',
  description:'Apply the requested scoped text replacements to the attached PDF and verify the copy.'}};
const toolFor = plan => plan?.profile === textPlan.profile ? textTool : tool;
const isTool = value => value === name || value === textTool.function.name;
const enabled = model => process.env.PDF_CELL_EDIT_ENABLED === 'true' && require('../computation/policy').enabled(model)
  && require('../files/pdfInput').enabled(model) && require('../files/artifacts').outputEnabled(model);
function plan(message, files, model, prior = [], outputFile = null) {
  if (!enabled(model) || typeof message !== 'string') return null;
  const sources = files.filter(f => f?.storage === 'private' && f.fileId && /\.pdf$/iu.test(f.originalName));
  if (!sources.length && !/(?:PDF|ПДФ)/iu.test(message)) return null;
  const file = sources[0];
  const fileId = file ? String(file.fileId) : null;
  const legacy = file && parse(message, fileId);
  if (legacy?.profile === batchProfile) {
    if (files.length === 1 && (!outputFile || outputFile.filename === legacy.filename)) return legacy;
    return {profile:singleProfile, fileId, cellVerification:2, responseLanguage:replyLanguage(message, prior),
      error:files.length === 1 ? 'PDF_CELL_NEW_FILENAME_REQUIRED' : 'PDF_CELL_SOURCE'};
  }
  const date = !legacy && dates.read(message, prior);
  if (!file && files.length && !date) return null;
  // Existing party-scoped and batch text commands may legitimately contain dates.
  // Only retain a complete legacy command, never use a partial parse as a fallback.
  if (date?.error && file && files.length === 1 && !outputFile) {
    const previous = textPlan.parseText(message, fileId, file.originalName);
    if (previous?.text && (previous.text.scope.party || previous.text.changes.length > 1)) return previous;
  }
  const parsed = legacy || date || numbers.read(message, prior);
  if (!parsed) return file && files.length === 1 && !outputFile ? textPlan.parseText(message, fileId, file.originalName) : null;
  const base = {...(date ? {profile:textPlan.profile, textVerification:2} : {profile:singleProfile, cellVerification:2}), fileId,
    responseLanguage:parsed.responseLanguage || replyLanguage(message, prior)};
  if (!file || files.length !== 1) return {...base, error:'PDF_CELL_SOURCE'};
  if (parsed.error) return {...base, error:parsed.error};
  const filename = parsed.filename || outputFile?.filename || textPlan.defaultName(file.originalName);
  if (!/\.pdf$/iu.test(filename) || (outputFile && filename !== outputFile.filename) ||
      filename.normalize('NFC').toLowerCase() === file.originalName.normalize('NFC').toLowerCase())
    return {...base, error:'PDF_CELL_NEW_FILENAME_REQUIRED'};
  return {...base, filename, ...(date ? {text:parsed.text} : {cell:parsed.cell}),
    ...(Number.isInteger(file.version) ? {sourceVersion:file.version} : {})};
}

async function run({turn, model, call, available, signal, completionAllowed}) {
  const plan = turn.pdfCellPlan;
  if (!completionAllowed || !enabled(model) || ![singleProfile, batchProfile, textPlan.profile].includes(plan?.profile) || call.function.name !== toolFor(plan).function.name)
    throw fail('PDF_CELL_UNAVAILABLE');
  if (plan.error) throw fail(plan.error);
  let args;
  try { args = JSON.parse(call.function.arguments); } catch { throw fail('PDF_CELL_INVALID_ACTION'); }
  if (!args || Array.isArray(args) || typeof args !== 'object' || Object.keys(args).length) throw fail('PDF_CELL_INVALID_ACTION');
  if (!available.some(f => f.fileId === plan.fileId)) throw fail('COMPUTE_FILE_FORBIDDEN');
  safeName(plan.filename);
  const source = await store.owned(turn.user, plan.fileId);
  if (plan.sourceVersion !== undefined && source.version !== plan.sourceVersion) throw fail('PDF_CELL_SOURCE_MISMATCH');
  if (source.mimetype !== 'application/pdf' || !/\.pdf$/i.test(source.originalName) || source.size > 5*1024**2) throw fail('PDF_CELL_SIZE');
  if (source.originalName.normalize('NFC').toLowerCase() === plan.filename.normalize('NFC').toLowerCase()) throw fail('PDF_CELL_NEW_FILENAME_REQUIRED');
  const limits = require('../computation/policy').limits();
  const timeoutMs = Math.min(limits.runMs, limits.totalMs - turn.computeState.executionMs);
  if (timeoutMs <= 0) throw fail('COMPUTE_TIMEOUT');
  signal?.throwIfAborted();
  const {buffer, file:readSource} = await store.read(turn.user, plan.fileId);
  if ((plan.sourceVersion !== undefined && readSource?.version !== plan.sourceVersion) || sha(buffer) !== source.checksum) throw fail('PDF_CELL_SOURCE_MISMATCH');
  const textEdit = plan.profile === textPlan.profile;
  const edits = textEdit ? {text:plan.text} : plan.profile === batchProfile ? {cells:plan.cells} : {cell:plan.cell};
  const response = await sandbox.runPdfCell({source:buffer.toString('base64'), ...edits,
    ...(plan.cellVerification === 2 ? {cellVerification:2} : {}),
    ...(plan.textVerification === 2 ? {textVerification:2} : {}), timeoutMs}, signal);
  if (!response.ok) {
    const reason = /^PDF_CELL_[A-Z_]{1,42}$/.test(response.text) ? response.text : 'PDF_CELL_UNVERIFIED';
    const index = response.failedIndex;
    const targets = textEdit ? plan.text.changes : plan.cells;
    if (targets && Number.isInteger(index) && index >= 0 && index < targets.length) {
      return {result:{ok:false, text:reason}, prepared:[], statePatch:{pdfFailedIndex:index}};
    }
    throw fail(reason);
  }
  let report;
  try { report = JSON.parse(response.text); } catch { throw fail('PDF_CELL_UNVERIFIED'); }
  if (!covers(plan, report) || !Array.isArray(response.exports) ||
      response.exports.length !== 1 || typeof response.exports[0] !== 'string') throw fail('PDF_CELL_UNVERIFIED');
  const output = Buffer.from(response.exports[0], 'base64');
  if (output.length > 8*1024**2 || output.toString('ascii',0,5) !== '%PDF-') throw fail('PDF_CELL_UNVERIFIED');
  const outputChecksum = sha(output);
  const verifiedArea = plan.cellVerification === 2 || plan.textVerification === 2;
  if (verifiedArea && (report.sourceChecksum !== source.checksum ||
      report.outputChecksum !== outputChecksum || outputChecksum === source.checksum)) throw fail('PDF_CELL_UNVERIFIED');
  const coverage = textEdit ? {verifiedTexts:report.verifiedTexts, targetPages:report.targetPages, changedTexts:report.changedTexts} : plan.profile === batchProfile ? {verifiedCells:report.verifiedCells} : {
    page:report.page, ...(plan.cellVerification === 2 ? {verifiedCells:report.verifiedCells} : {}),
  };
  const evidence = {profile:plan.profile, key:key(plan), sourceChecksum:source.checksum, outputChecksum,
    pages:report.pages, changedCells:report.changedCells, changedPages:report.changedPages, ...coverage,
    ...(verifiedArea ? {box:report.box} : {})};
  return {result:{ok:true,text:textEdit ? 'PDF text replacements verified' : 'PDF cell verified'}, prepared:[{name:plan.filename,mimetype:'application/pdf',buffer:output,
    documentEdit:{sourceFileId:plan.fileId,visualVerification:true,pdfCell:evidence}}],
    statePatch:{pdfCellEvidence:evidence}};
}

function matchesFile(turn, file) {
  const plan = turn.pdfCellPlan, evidence = turn.computeState?.pdfCellEvidence, actual = file?.documentEdit?.pdfCell;
  return Boolean(evidence && actual && file.originalName === plan.filename && file.mimetype === 'application/pdf' &&
    String(file._id) === turn.computeState.pdfCellFileId && file.documentEdit.sourceFileId === plan.fileId &&
    file.documentEdit.visualVerification === true && actual.profile === plan.profile && evidence.profile === plan.profile && covers(plan, actual) &&
    covers(plan, evidence) && actual.key === key(plan) && evidence.key === actual.key &&
    actual.sourceChecksum === evidence.sourceChecksum && actual.outputChecksum === file.checksum &&
    actual.outputChecksum === evidence.outputChecksum && actual.pages === evidence.pages &&
    (!(plan.cellVerification === 2 || plan.textVerification === 2) || actual.box.every((coordinate, i) => coordinate === evidence.box[i])));
}

function failureText(turn, reason) {
  if (turn.pdfCellPlan.textVerification === 2) return dateFeedback.problem(turn.pdfCellPlan, reason);
  if (turn.pdfCellPlan.cellVerification === 2) return feedback.problem(turn.pdfCellPlan, reason);
  const cell = turn.pdfCellPlan.cells?.[turn.computeState?.pdfFailedIndex];
  const textChange = turn.pdfCellPlan.text?.changes?.[turn.computeState?.pdfFailedIndex];
  const target = textChange ? ` Запитана заміна: «${textChange.old}» → «${textChange.new}».` : cell ? ` Сторінка ${cell.page_number}, рядок «${cell.row_key}», колонка «${cell.column}».` : '';
  const messages = {
    PDF_CELL_TEXT_SCOPE:'Не вдалося однозначно визначити вказаний розділ або сторону.',
    PDF_CELL_TEXT_AMBIGUOUS:'Є кілька відповідників. Уточни сторінку, розділ або довший фрагмент.',
    PDF_CELL_TEXT_NOT_FOUND:'У вказаній області не знайдено потрібного тексту.',
    PDF_CELL_TEXT_SYNTAX:'Вкажи кожну заміну як «старий текст» на «новий текст» і, за потреби, назву розділу.',
    PDF_CELL_TEXT_OVERLAP:'Дві заміни стосуються того самого фрагмента.',
    PDF_CELL_TEXT_NO_CHANGE:'Указане значення вже є в документі.',
    PDF_CELL_TEXT_GLYPH:'У шрифті документа бракує символів для цієї заміни.',
    PDF_CELL_TEXT_STYLE:'Цей текстовий рядок має оформлення, яке редактор поки не підтримує.',
    PDF_CELL_TEXT_FIT:'Заміна не вміщується зі збереженням верстки.',
    PDF_CELL_TEXT_VERIFY:'Копія не пройшла перевірку тексту й вигляду сторінок.',
    PDF_CELL_TEXT_LAYER:'Для цієї заміни потрібен PDF із текстовим шаром.',
    PDF_CELL_NOT_FOUND:'У таблиці не знайдено вказаного рядка або колонки.',
    PDF_CELL_VALUE_MISMATCH:'Поточне значення клітинки відрізняється від указаного у запиті.',
    PDF_CELL_AMBIGUOUS:'Адреса відповідає кільком клітинкам.',
    PDF_CELL_DUPLICATE_TARGET:'Дві правки вказують на ту саму область таблиці.',
    PDF_CELL_BATCH_SIZE:`В одному запиті можна вказати до ${maxCells} клітинок.`,
    PDF_CELL_BATCH_SYNTAX:'Для кожної правки вкажи сторінку, рядок, колонку, старе й нове значення. Наприкінці вкажи назву копії.',
  };
  return messages[reason] ? messages[reason] + target + ' Копію не створено.' :
    'PDF processing stopped before a verified copy could be delivered.';
}

function successText(plan, evidence) {
  if (plan.textVerification === 2) return dateFeedback.success(plan, evidence);
  if (plan.cellVerification === 2) return feedback.success(plan, evidence);
  if (plan.profile === textPlan.profile)
    return `Прикріплено виправлену копію PDF. Перевірено замін: ${evidence.changedTexts}. Порівняно сторінок: ${evidence.pages}.`;
  const count = evidence.changedCells === 1 ? 'one table cell' : `${evidence.changedCells} table cells`;
  return `Edited PDF attached. Verified ${count} and compared all ${evidence.pages} page(s).`;
}

function publication(turn) {
  if (!turn.pdfCellPlan) return null;
  const state = turn.computeState || {}, evidence = state.pdfCellEvidence;
  const file = state.files?.find(f => f.fileId === state.pdfCellFileId);
  const verified = file && covers(turn.pdfCellPlan, evidence) && evidence.profile === turn.pdfCellPlan.profile &&
    evidence.key === key(turn.pdfCellPlan) && state.pending === false &&
    !turn.responseState?.pending && !state.lastActionFailed && !turn.cancelRequestedAt && turn.providerResult?.computation?.status !== 'partial';
  const reason = turn.providerResult?.computation?.reason || state.lastActionError || turn.pdfCellPlan.error || 'PDF_CELL_UNVERIFIED';
  return {assistantText:verified ? successText(turn.pdfCellPlan, evidence) : failureText(turn, reason),
    computation:{kind:'document', status:verified?'completed':'partial', files:verified?[file]:[],
      runs:state.runs, executionMs:state.executionMs, ...(verified ? {} : {reason})}};
}

function completion(turn) {
  const result = publication(turn), usage = turn.computeState?.usage;
  if (result?.computation.status !== 'completed' || !usage ||
      ![usage.promptTokens,usage.completionTokens,usage.totalTokens].every(n=>Number.isSafeInteger(n)&&n>=0)) return null;
  return {...result, usage};
}
module.exports = {maxCells, name, tool, toolFor, isTool, enabled, plan, run, matchesFile, publication, completion, failureText};
