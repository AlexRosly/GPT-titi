const mongoose = require('mongoose');
const usage = 'node scripts/migrateLibraryDuplicates.js (--owner <24-hex-user-id> | --all) [--details] [--dry-run | --apply]';
function parse(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!['--dry-run', '--apply', '--owner', '--all', '--details'].includes(flag) || options[flag]) throw Error(usage);
    if (flag === '--owner') {
      const id = args[++i];
      if (!id || !/^[a-f\d]{24}$/i.test(id)) throw Error(usage);
      options[flag] = id;
    } else options[flag] = true;
  }
  if (options['--apply'] && options['--dry-run']) throw Error(usage);
  if (Boolean(options['--all']) === Boolean(options['--owner'])) throw Error(usage);
  return options;
}
async function main() {
  if (process.argv[2] === '--help') { console.log(usage); return; }
  const flags = parse(process.argv.slice(2));
  require('dotenv').config({ quiet: true });
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw Error('MONGO_URI or MONGODB_URI required');
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
  const { migrateDuplicates } = require('../src/services/files/deduplicateLibrary');
  const output = data => console.log(JSON.stringify(data));
  output({ mode: flags['--apply'] ? 'apply' : 'dry-run', database: mongoose.connection.name });
  const total = await migrateDuplicates({ owner: flags['--owner'], apply: flags['--apply'] || false,
    onCandidate: flags['--details'] ? row => output({ candidate: row }) : undefined,
    onOwner: row => output({ ownerSummary: row }),
  });
  output({ total });
}
if (require.main === module) main().catch(error => {
  console.error(error.message.replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[MongoDB]'));
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
