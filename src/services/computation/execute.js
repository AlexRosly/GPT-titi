// Shared single-action executor. Both provider protocols use the same sandbox,
// ownership checks, budgets, quotas and transactional file checkpoints.
const { ChatTurn } = require('../../models');
const policy = require('./policy');
const accounting = require('./accounting');
const fileIO = require('./files');
const store = require('../files/store');
const {safeErrorCode} = require('../files/validation');

async function run({ turn, token, model, call, available, transcript, initialUsage, save, signal, completionAllowed = false }) {
  signal?.throwIfAborted();
  const l = policy.limits();
  const docx = require('../docx/policy').isTool(call.function.name);
  const xlsx = require('../xlsx/policy').isTool(call.function.name);
  const batch = require('../docxBatch/policy').isTool(call.function.name);
  const pdf = require('../pdfCell').isTool(call.function.name);
  const document = docx || xlsx || batch || pdf;
  if (turn.xlsxEditPlan && !xlsx) throw policy.fail('XLSX_COPY_UNVERIFIED');
  if (turn.pdfCellPlan && !pdf) throw policy.fail('PDF_CELL_UNVERIFIED');
  if (!policy.accepts(call.function.name, model)) throw policy.fail('COMPUTE_INVALID_ACTION');
  // DOCX arguments are validated by action.run inside the guarded try below,
  // before any file read. Return correctable argument errors to the model and
  // count the attempt against the existing run limit, rather than ending the
  // Chat Completions turn before it can correct its inspection request.
  if (turn.docxQualityPlan && !docx) throw policy.fail('DOCX_QUALITY_UNVERIFIED');
  const action = document ? null : policy.parse(call.function.arguments);
  const state = turn.computeState;
  if (state.runs >= l.runs || state.executionMs >= l.totalMs) throw policy.fail('COMPUTE_RUN_LIMIT');
  if (!document && action.exports.length && !require('../files/artifacts').outputEnabled(model)) throw policy.fail('COMPUTE_OUTPUT_DISABLED');
  if (!document || docx && !require('../docx/continuation').enabled()) {
    const preview = require('./budget').estimate(transcript, policy.toolsFor(model), turn.pricing);
    const extra = accounting.cost({ promptTokens: state.usage.promptTokens - initialUsage.promptTokens,
      completionTokens: state.usage.completionTokens - initialUsage.completionTokens }, turn.pricing) * turn.pricing.tokenValueUsd;
    if (extra + preview.usd > l.usd) {
      const diagnostic = require('./budget').diagnoseRejection(turn, 'before_python', preview, extra, l.usd);
      await accounting.recordBudgetRejection(turn, token, diagnostic);
      throw policy.fail('COMPUTE_BUDGET_LIMIT');
    }
  }
  // A DOCX worker makes no provider call. Its resource/ownership/quota guards
  // remain below; accounting.begin still enforces the cap before every paid call.
  const inputs = document ? null : await fileIO.inputs(turn, action, available);
  const started = Date.now();
  await save({ ...state, runs: state.runs + 1, stage: 'executing', ...(document ? {kind:'document'} : {}) });
  let result, prepared = [], statePatch = {}, completed = false;
  try {
    if (pdf) {
      ({result, prepared, statePatch} = await require('../pdfCell').run({turn,model,call,available,signal,completionAllowed}));
    } else if (xlsx || batch) {
      const action = batch ? require('../docxBatch/action') : require('../xlsx/action');
      const output = await action.run({turn,token,model,call,available,signal,completionAllowed});
      if (output.deferred) return output;
      ({result,prepared,statePatch}=output);
    } else if (docx) {
      ({result,prepared,statePatch,completed}=await require('../docx/action').run({turn,model,call,available,signal,completionAllowed}));
    } else {
      result = await require('./session').run({ code: action.code, files: inputs, exports: action.exports,
      timeoutMs: Math.min(l.runMs, l.totalMs - state.executionMs) }, signal);
      prepared = await fileIO.outputs(result, action, model);
    }
  } catch (error) {
    if (error.cleanupUnconfirmed) throw error;
    if (signal?.aborted) throw policy.fail('COMPUTE_ABORTED');
    result = { ok: false, text: error.fileError || 'COMPUTE_EXECUTION_FAILED', exports: [], truncated: false };
  }
  signal?.throwIfAborted();
  const next = { ...turn.computeState, ...statePatch, lastActionFailed:!result.ok,
    lastActionError: result.ok ? null : safeErrorCode(result.text),
    ...(document ? {kind:'document'} : {}), executionMs: state.executionMs + Date.now() - started, stage: 'computed' };
  await store.transaction(async session => {
    signal?.throwIfAborted();
    const current = await ChatTurn.findOne(accounting.guard(turn, token)).session(session);
    if (!current) throw Object.assign(Error('Stale lease'), { staleLease: true });
    const replacements = new Set(prepared.map(f => f.name.normalize('NFC').toLowerCase()));
    const previous = current.computeState.files || [];
    const refs = previous.filter(f => !replacements.has(f.name.normalize('NFC').toLowerCase()));
    if (refs.length + prepared.length > l.files || refs.reduce((n, f) => n + f.size, 0) + prepared.reduce((n, f) => n + f.buffer.length, 0) > l.outputBytes) throw policy.fail('COMPUTE_OUTPUT_LIMIT');
    for (const old of previous) if (replacements.has(old.name.normalize('NFC').toLowerCase())) await store.removeTemporary(turn.user, old.fileId, session);
    for (let i = 0; i < prepared.length; i++) {
      const f = prepared[i];
      const stored = await store.create({ ...f, user: turn.user, source: 'generated', retention: 'temporary',
        resultKey: `${turn.turnId}:${turn.attempt}:compute:${next.runs}:${i}`, session });
      refs.push({ fileId: String(stored._id), name: stored.originalName, size: stored.size });
    }
    next.files = refs;
    if (pdf && result.ok && prepared.length === 1) next.pdfCellFileId = refs.at(-1).fileId;
    const editReport = prepared[0]?.documentEdit;
    const verification = turn.docxQualityPlan?.profile === require('../docx/tableText').profile
      ? editReport?.tableTextQuality : editReport?.signatureQuality;
    if (docx && completionAllowed && completed && result.ok && prepared.length === 1 &&
        (turn.docxQualityPlan ? verification : require('../docx/continuation').enabled())) {
      // Durable only with the verified output in this same quota transaction.
      next.docxCompletion = { version: 1, run: next.runs, fileId: refs.at(-1).fileId };
      if (turn.docxQualityPlan) {
        next.docxCompletion.sourceFileId = prepared[0].documentEdit.sourceFileId;
        next.docxCompletion.quality = verification;
      }
    }
    signal?.throwIfAborted();
    const update = await ChatTurn.updateOne(accounting.guard(turn, token), { $set: { computeState: next } }, { session });
    if (!update.matchedCount) throw Object.assign(Error('Stale lease'), { staleLease: true });
  });
  turn.computeState = next;
  return { result, next };
}

module.exports = { run };
