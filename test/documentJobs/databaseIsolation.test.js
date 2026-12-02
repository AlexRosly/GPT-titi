const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { testDatabaseConfig, acquireDatabaseLock } = require('../../scripts/lib/documentJobsTestDatabase');

test('only an explicitly named disposable database passes the reset guard', () => {
  for (const uri of [undefined, '', 'not-a-uri', 'mongodb://127.0.0.1/GP-TITI',
    'mongodb://127.0.0.1/', 'mongodb://127.0.0.1/gptiti_files_test_',
    'mongodb://127.0.0.1/GP-TITI?appName=/gptiti_files_test_dev']) {
    assert.throws(() => testDatabaseConfig(uri), /FILES_TEST_MONGO_URI/);
  }
  assert.equal(testDatabaseConfig('mongodb://127.0.0.1/gptiti_files_test_dev?replicaSet=rs0').databaseName, 'gptiti_files_test_dev');
  assert.equal(testDatabaseConfig('mongodb+srv://user:password@example.test/gptiti_files_test_dev?authSource=admin').databaseName, 'gptiti_files_test_dev');
});

test('the lock identifies the database independently of credentials and query options', () => {
  const a = testDatabaseConfig('mongodb://alice:secret@127.0.0.1/gptiti_files_test_dev?authSource=admin');
  const b = testDatabaseConfig('mongodb://bob:other@127.0.0.1:27017/gptiti_files_test_dev?directConnection=true');
  assert.equal(a.lockKey, b.lockKey);
  assert.notEqual(a.lockKey, testDatabaseConfig('mongodb://127.0.0.1/gptiti_files_test_other').lockKey);
  assert.doesNotMatch(JSON.stringify(a), /alice|secret/);
});

test('another process cannot reset a database while its test owns the lock; normal release permits rerun', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gptiti-test-lock-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const uri = 'mongodb://127.0.0.1/gptiti_files_test_dev';
  const config = testDatabaseConfig(uri);
  const release = acquireDatabaseLock(config, directory);
  t.after(release);
  const child = spawnSync(process.execPath, ['-e', `
    const {testDatabaseConfig,acquireDatabaseLock}=require(process.argv[1]);
    try { acquireDatabaseLock(testDatabaseConfig(process.argv[2]),process.argv[3])(); }
    catch(error) { console.error(error.message); process.exitCode=2; }
  `, require.resolve('../../scripts/lib/documentJobsTestDatabase'), uri, directory], { encoding: 'utf8' });
  assert.equal(child.status, 2);
  assert.match(child.stderr, /database is locked/);
  release();
  acquireDatabaseLock(config, directory)();
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('an interrupted owner leaves a visible lock instead of permitting an unsafe reset', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gptiti-stale-lock-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const uri = 'mongodb://127.0.0.1/gptiti_files_test_dev';
  const child = spawnSync(process.execPath, ['-e', `
    const {testDatabaseConfig,acquireDatabaseLock}=require(process.argv[1]);
    acquireDatabaseLock(testDatabaseConfig(process.argv[2]),process.argv[3]);
  `, require.resolve('../../scripts/lib/documentJobsTestDatabase'), uri, directory], { encoding: 'utf8' });
  assert.equal(child.status, 0);
  assert.throws(() => acquireDatabaseLock(testDatabaseConfig(uri), directory), /Remove a stale lock only after confirming/);
  assert.equal(fs.readdirSync(directory).length, 1);
});
