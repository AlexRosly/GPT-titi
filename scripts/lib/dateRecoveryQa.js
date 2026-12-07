const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');
const CONTROL = path.join(ROOT, 'backups/date-recovery/active.json');
const SOURCE_SHA256 = '20931f12377446dc4c6dc25c38462f7bac2dc3fd908617c27c7dcc88ea069456';
const FILENAME = 'GPTiti_dates_test.xlsx';

function readControl(filename = CONTROL) {
  try { return JSON.parse(fs.readFileSync(filename, 'utf8')); } catch { return null; }
}
function writeControl(value, filename = CONTROL) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = filename + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, filename);
}
const armed = c => c?.version === 1 && c.enabled === true &&
  /^[a-f0-9]{24}$/i.test(c.conversationId || '') && c.sourceChecksum === SOURCE_SHA256 &&
  c.filename === FILENAME && c.modelId === 'gpt-5.4' && Date.parse(c.expiresAt) > Date.now();

async function resolveJob(control, args) {
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState !== 1) return null;
  const { ChatTurn } = require('../../src/models');
  const turn = await ChatTurn.findOne({ conversation: control.conversationId, modelId: control.modelId, status: 'processing' }).lean();
  if (!turn) return null;
  const job = await require('../../src/models/documentJob').findOne({ turn: turn._id, status: 'running',
    adapter: 'xlsx-v1', sourceFile: args.fileId, sourceChecksum: control.sourceChecksum, 'plan.filename': FILENAME }).lean();
  return job;
}
function recordEvent(control, kind, event) {
  try {
    const current = readControl();
    if (!armed(current) || current.id !== control.id) return false;
    if (kind === 'checkpoint' && current.checkpoint) return false;
    if (kind === 'resume' && (current.resume || current.checkpoint?.jobId !== event.jobId)) return false;
    writeControl({ ...current, [kind]: event });
    console.log('DATES_RECOVERY_QA_' + kind.toUpperCase(), event);
    return true;
  } catch {
    console.warn('DATES_RECOVERY_QA_EVIDENCE_WRITE_FAILED');
    return false;
  }
}

function wrapRun(real, { read = readControl, resolve = resolveJob, record = recordEvent } = {}) {
  return async function (buffer, action, args, options = {}) {
    const control = read();
    if (action !== 'chunks' || !armed(control) || args?.filename !== FILENAME || args?.sourceChecksum !== SOURCE_SHA256) {
      return real(buffer, action, args, options);
    }
    let job;
    try { job = await resolve(control, args); } catch { return real(buffer, action, args, options); }
    if (!job) return real(buffer, action, args, options);
    const jobId = String(job._id), cursor = options.cursor || 0;
    if (control.checkpoint) {
      if (control.checkpoint.jobId === jobId && cursor >= control.checkpoint.cursor) {
        record(control, 'resume', { jobId, turnId: job.turnId, cursor, restarts: job.restarts, at: new Date().toISOString() });
      }
      return real(buffer, action, args, options);
    }
    let chunks = job.chunks;
    return real(buffer, action, args, { ...options, onChunk: async chunk => {
      // The real callback commits XML, cursor and quota before the injected error.
      await options.onChunk(chunk);
      const event = { jobId, turnId: job.turnId, attempt: job.attempt,
        cursor: chunk.processed, chunks: ++chunks, total: job.total,
        chunkHash: chunk.hash, restarts: job.restarts, at: new Date().toISOString() };
      if (event.cursor > 0 && event.chunks > 0 && record(control, 'checkpoint', event)) {
        throw Object.assign(Error('One-shot date QA interruption after committed checkpoint'), { fileError: 'DOCUMENT_WORKER_CRASH' });
      }
    } });
  };
}
function install() {
  if (!require('node:worker_threads').isMainThread) return;
  const key = Symbol.for('gptiti.date-recovery-qa');
  if (global[key]) return;
  global[key] = true;
  const process = require('../../src/services/xlsx/process');
  process.run = wrapRun(process.run);
}
module.exports = { ROOT, CONTROL, SOURCE_SHA256, FILENAME, readControl, writeControl, armed, wrapRun, install };
