const { spawnSync } = require('node:child_process');
const { testDatabaseConfig, acquireDatabaseLock } = require('./lib/documentJobsTestDatabase');

let unlock;
try {
  unlock = acquireDatabaseLock(testDatabaseConfig(process.env.FILES_TEST_MONGO_URI));
  const suites = [
    'library', 'sharedLibraryList', 'sharedMaintenance', 'deduplicateLibrary',
    'preparationQueue', 'storage', 'http', 'worker', 'zip',
  ];
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1',
    ...suites.map(name => 'test/files/' + name + '.integration.test.js')], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (unlock) unlock();
}
