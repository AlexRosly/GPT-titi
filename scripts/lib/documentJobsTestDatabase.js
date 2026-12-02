const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MongoClient } = require('mongoose').mongo;

function testDatabaseConfig(uri) {
  let options;
  try {
    options = new MongoClient(uri).options;
  } catch {
    throw Error('FILES_TEST_MONGO_URI must be a valid MongoDB URI for a disposable gptiti_files_test_* database.');
  }
  if (!/^gptiti_files_test_[a-zA-Z0-9_-]+$/.test(options.dbName)) {
    throw Error('FILES_TEST_MONGO_URI must name a disposable gptiti_files_test_* database. Never use production.');
  }
  const hosts = options.srvHost || options.hosts.map(host => host.toString()).sort().join(',');
  return { databaseName: options.dbName, lockKey: crypto.createHash('sha256').update(hosts + '/' + options.dbName).digest('hex') };
}

function acquireDatabaseLock(config, directory = os.tmpdir()) {
  const filename = path.join(directory, 'gptiti-document-tests-' + config.lockKey + '.lock');
  const owner = JSON.stringify({ pid: process.pid, token: crypto.randomUUID(), createdAt: new Date().toISOString() });
  let fd;
  try {
    fd = fs.openSync(filename, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let pid = 'unknown';
    try { pid = JSON.parse(fs.readFileSync(filename, 'utf8')).pid; } catch {}
    throw Error(`Document integration database is locked (PID ${pid}): ${filename}. ` +
      'Do not run two suites against this database. Remove a stale lock only after confirming that the previous test process has exited.');
  }
  try { fs.writeFileSync(fd, owner); } finally { fs.closeSync(fd); }
  return () => {
    try {
      if (fs.readFileSync(filename, 'utf8') === owner) fs.unlinkSync(filename);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  };
}

module.exports = { testDatabaseConfig, acquireDatabaseLock };
