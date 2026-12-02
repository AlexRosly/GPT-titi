const {spawnSync}=require('node:child_process');
const {testDatabaseConfig}=require('./lib/documentJobsTestDatabase');
const uri=process.env.FILES_TEST_MONGO_URI;
try{testDatabaseConfig(uri);}catch(error){console.error(error.message);process.exit(1);}
const result=spawnSync(process.execPath,['--test','--test-concurrency=1','test/documentJobs/integration.test.js'],{stdio:'inherit'});process.exit(result.status??1);
