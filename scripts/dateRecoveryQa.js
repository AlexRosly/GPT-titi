const path = require('node:path');
const { spawnSync } = require('node:child_process');
const qa = require('./lib/dateRecoveryQa');

const pm2Environment = () => Object.fromEntries(['PATH','HOME','USER','LOGNAME','SHELL','LANG','LC_ALL','PM2_HOME']
  .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
function pm2(args, options = {}) {
  const result = spawnSync('pm2', args, { encoding: 'utf8', env: { ...pm2Environment(), ...options.env }, timeout: 60000 });
  if (result.error || result.status !== 0) throw Error('PM2 command failed. Inspect pm2 status locally; no credentials were printed.');
  return result.stdout;
}
function validateProcessEntry(entry) {
  const env = entry?.pm2_env || {};
  const script = path.resolve(env.pm_exec_path || '.');
  const args = Array.isArray(env.args) ? env.args.map(String) : typeof env.args === 'string' ? env.args.trim().split(/\s+/) : [];
  const npmStart = ['npm','npm-cli.js'].includes(path.basename(script)) &&
    (args.join(' ') === 'start' || args.join(' ') === 'run start');
  if (!entry || path.resolve(env.pm_cwd || '.') !== qa.ROOT ||
      (script !== path.join(qa.ROOT, 'server.js') && !npmStart) || env.exec_mode === 'cluster_mode') {
    throw Error('Expected a fork-mode PM2 backend from this checkout: server.js or npm start.');
  }
  return { nodeOptions: env.NODE_OPTIONS ?? env.env?.NODE_OPTIONS ?? '', status: env.status };
}
function processInfo(id) {
  let entries;
  try { entries = JSON.parse(pm2(['jlist'])); } catch { throw Error('Could not read PM2 process metadata. Check pm2 list locally.'); }
  const entry = entries.find(item => String(item.pm_id) === String(id));
  return validateProcessEntry(entry);
}
async function createEmptyQaChat(db, source) {
  const { ChatConversation } = require('../src/models');
  const now = new Date();
  const document = new ChatConversation({ user: source.user, modelId: 'gpt-5.4',
    title: 'Dates recovery QA', createdAt: now, updatedAt: now });
  if (document.validateSync()) throw Error('Cannot create the QA chat: the reference chat has no valid owner.');
  const conversation = document.toObject();
  // Apply the application's schema defaults without opening a second connection.
  // Copy only ownership from the reference chat, never messages or project links.
  await db.collection('chatconversations').insertOne(conversation);
  return conversation;
}
async function report(db, control) {
  const saved = qa.readControl();
  if (!saved || saved.id !== control.id) return { passed: false, error: 'QA_SESSION_CHANGED' };
  const turn = await db.collection('chatturns').findOne(saved?.checkpoint ? { turnId: saved.checkpoint.turnId }
    : { conversation: new (require('mongodb').ObjectId)(control.conversationId) }, { sort: { createdAt: -1 } });
  const job = turn && await db.collection('documentjobs').findOne({ turnId: turn.turnId, attempt: turn.attempt });
  const message = turn?.assistantMessage && await db.collection('chatmessages').findOne({ _id: turn.assistantMessage });
  const file = job?.resultFile && await db.collection('managedfiles').findOne({ _id: job.resultFile });
  const billingCount = turn ? await db.collection('chatbillingledgers').countDocuments({ turnId: turn.turnId }) : 0;
  const checkpoint = saved?.checkpoint || null, resume = saved?.resume || null;
  const passed = Boolean(checkpoint && resume && checkpoint.jobId === String(job?._id) && resume.jobId === checkpoint.jobId &&
    checkpoint.cursor > 0 && checkpoint.chunks > 0 && resume.cursor === checkpoint.cursor &&
    job.attempt === checkpoint.attempt && turn.attempt === checkpoint.attempt &&
    job.restarts > checkpoint.restarts && job.status === 'ready' && turn.status === 'completed' && turn.reservationState === 'settled' &&
    billingCount === 1 && message?.attachments?.length === 1 && file?.status === 'ready' && file.originalName === qa.FILENAME &&
    String(message.attachments[0].fileId) === String(file._id) &&
    file.documentEdit?.formulaTargets === 8 && file.documentEdit?.verifiedFormulas === 8 &&
    /Wrote 8 formula cells\./.test(message.content) && /results of 8 cells\./.test(message.content));
  return { passed, conversationId: control.conversationId, checkpoint, resume, jobStatus: job?.status || null,
    jobRestarts: job?.restarts || null, turnStatus: turn?.status || null, billingCount,
    attachmentCount: message?.attachments?.length ?? 0, filename: file?.originalName || null,
    written: file?.documentEdit?.formulaTargets ?? null, verified: file?.documentEdit?.verifiedFormulas ?? null,
    summary: message?.content || null, fileId: file ? String(file._id) : null };
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!['arm','status','disarm'].includes(command) || (command === 'arm' && (args.length !== 4 || !['--conversation-id','--new-chat-from'].includes(args[0]) ||
      !/^[a-f0-9]{24}$/i.test(args[1]) || args[2] !== '--pm2-id' || !/^\d+$/.test(args[3]))) ||
      (command === 'status' && args.length > 0 && !(args.length === 1 && args[0] === '--wait')) || (command === 'disarm' && args.length)) {
    throw Error('Usage: node scripts/dateRecoveryQa.js arm --conversation-id ID --pm2-id 4 OR arm --new-chat-from EXISTING_CHAT_ID --pm2-id 4 | status [--wait] | disarm');
  }
  if (command === 'disarm') {
    const control = qa.readControl();
    if (!control) throw Error('No date recovery QA configuration found.');
    const info = processInfo(control.pm2Id);
    if (info.nodeOptions !== control.installedNodeOptions && info.nodeOptions !== control.originalNodeOptions) {
      throw Error('PM2 NODE_OPTIONS changed after arming. Review them before restoring; nothing was overwritten.');
    }
    qa.writeControl({ ...control, enabled: false });
    pm2(['restart', String(control.pm2Id), '--update-env'], { env: { NODE_OPTIONS: control.originalNodeOptions } });
    console.log('Date recovery QA disabled; original NODE_OPTIONS restored. Evidence kept at ' + qa.CONTROL);
    return;
  }
  require('dotenv').config({ path: path.join(qa.ROOT, '.env'), quiet: true });
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw Error('Backend MONGO_URI is missing.');
  const { MongoClient, ObjectId } = require('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect(); const db = client.db();
    if (command === 'arm') {
      if (process.platform !== 'linux') throw Error('Run arm on the Ubuntu backend server.');
      const previous = qa.readControl();
      if (previous?.enabled) throw Error('A previous QA session is still enabled. Run disarm first.');
      const newChat = args[0] === '--new-chat-from', pm2Id = Number(args[3]);
      let conversation = await db.collection('chatconversations').findOne({ _id: new ObjectId(args[1]), archived: false });
      if (!conversation) throw Error('The specified chat was not found or is archived in the configured backend database.');
      if (!newChat && await db.collection('chatturns').countDocuments({ conversation: conversation._id })) {
        throw Error('This chat already has requests. Use arm --new-chat-from THIS_CHAT_ID --pm2-id YOUR_BACKEND_PM2_ID to create an empty QA chat.');
      }
      if (await db.collection('chatturns').countDocuments({ status: { $in: ['queued','processing'] } })) {
        throw Error('Wait for active chat requests to finish before the temporary PM2 restart.');
      }
      const info = processInfo(pm2Id);
      if (info.status !== 'online' || info.nodeOptions.includes('dateRecoveryQaHook')) throw Error('Expected an online backend without an existing QA preload.');
      if (newChat) conversation = await createEmptyQaChat(db, conversation);
      const conversationId = String(conversation._id);
      const installedNodeOptions = [info.nodeOptions, '--require=' + JSON.stringify(path.join(qa.ROOT, 'scripts/dateRecoveryQaHook.js'))].filter(Boolean).join(' ');
      const control = { version: 1, id: require('node:crypto').randomUUID(), enabled: true, conversationId, pm2Id,
        modelId: 'gpt-5.4', filename: qa.FILENAME, sourceChecksum: qa.SOURCE_SHA256,
        armedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(),
        originalNodeOptions: info.nodeOptions, installedNodeOptions };
      qa.writeControl(control);
      pm2(['restart', String(pm2Id), '--update-env'], { env: { NODE_OPTIONS: installedNodeOptions } });
      console.log('ARMED for this empty chat only, for one hour. Attach GPTiti_dates_input.xlsx and send the date request ONCE.');
      console.log('conversationId=' + conversationId + '\nEvidence: ' + qa.CONTROL);
      console.log('Open this chat: https://gptiti.com/front/chats/' + conversationId);
      return;
    }
    const control = qa.readControl();
    if (!control) throw Error('Run arm first.');
    const end = Date.now() + (args[0] === '--wait' ? 600000 : 0);
    while (true) {
      const result = await report(db, control);
      const terminal = ['completed','failed','cancelled'].includes(result.turnStatus);
      if (result.passed || result.error || terminal || Date.now() >= end || !qa.armed(qa.readControl())) {
        console.log(JSON.stringify(result, null, 2));
        if (result.passed || terminal) qa.writeControl({ ...qa.readControl(), finalReport: result });
        if (!result.passed) process.exitCode = 1;
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } finally { await client.close(); }
}
if (require.main === module) main().catch(error => {
  // MongoDB/PM2 errors can contain credentials. Only our own operator messages are printed.
  console.error(error.name?.startsWith('Mongo') ? 'MongoDB check failed; inspect the server connection locally.' : error.message);
  process.exitCode = 1;
});
module.exports = { report, createEmptyQaChat, validateProcessEntry };
