require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const ChatModels = require('../src/models/chatModels');
const catalog = require('../src/config/modelCatalog20261212');

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply')) throw Error('Usage: node scripts/addGpt63Model.js [--apply]');
  if (!process.env.MONGO_URI) throw Error('MONGO_URI is required.');
  await mongoose.connect(process.env.MONGO_URI, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10000 });
  const filter = { modelId: catalog.model.modelId };
  const existing = await ChatModels.find(filter).lean();
  const operations = catalog.plan(existing);
  console.log(JSON.stringify({ mode: args.includes('--apply') ? 'apply' : 'preview', database: mongoose.connection.name,
    changes: operations, model: catalog.model }, null, 2));
  if (!args.includes('--apply')) {
    console.log('Preview only. --apply adds/enables only GPT-6.3 Astra with Responses API and low effort.');
    return;
  }
  const session = await mongoose.startSession();
  let backupFile = null;
  try {
    await session.withTransaction(async () => {
      const current = await ChatModels.find(filter).session(session).lean();
      const updates = catalog.plan(current);
      if (!updates.length) return;
      const directory = path.resolve('backups/model-catalog');
      fs.mkdirSync(directory, { recursive: true });
      backupFile = path.join(directory, `before-gpt63-activation-${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2)}.json`);
      fs.writeFileSync(backupFile, JSON.stringify({ database: mongoose.connection.name, host: mongoose.connection.host,
        targetIds: [catalog.model.modelId], records: current }, null, 2), { flag: 'wx', mode: 0o600 });
      await ChatModels.bulkWrite(updates, { session, ordered: true });
    });
  } finally { await session.endSession(); }
  const saved = await ChatModels.find(filter).select('modelId label enabled default apiMode reasoningEffort inputPerM outputPerM').lean();
  if (saved.length !== 1 || catalog.plan(saved).length) throw Error('GPT-6.3 Astra activation verification failed.');
  console.log(JSON.stringify({ success: true, models: saved, backupFile }, null, 2));
}

main().catch(error => {
  console.error(error.name?.startsWith('Mongo') ? `MongoDB operation failed (${error.codeName || error.code || error.name}).` : error.message);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
