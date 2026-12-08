const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const pdf = require('../src/services/pdfCell');
const {covers} = require('../src/services/pdfCell/plan');
const requests = require('../test/pdfCell/numberRequests.json');

const fixtures = [
  ['LTR','source.pdf','Сума, грн','760,18','7606,18',[430,250,552.2756,287]],
  ['RTL','number_rtl_source.pdf','الرصيد','760,18','7606,18',[168,147,310,179]],
  ['RTL native digits','number_rtl_source.pdf','المبلغ','٧٦٠٫١٨','٧٦٠٦٫١٨',[44,147,168,179]],
];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function smoke(run = require('../src/services/computation/session').runPdfCell) {
  // Exercise admission and the installed worker in this dedicated smoke process.
  Object.assign(process.env,{PDF_CELL_EDIT_ENABLED:'true',PRIVATE_FILES_ENABLED:'true',COMPUTE_V2_ENABLED:'true'});
  for (const [label,sourceName,column,old,replacement,expectedBox] of fixtures) {
    const source = await fs.readFile(path.join(__dirname,'../test/pdfCell',sourceName));
    const file = {storage:'private',fileId:'0123456789abcdef01234567',originalName:sourceName,version:1};
    let digest;
    for (const [variant,template] of Object.entries(requests)) {
      const prompt=template.replace('Сума, грн',column).replace('760,18',old).replace('7606,18',replacement);
      const plan=pdf.plan(prompt,[file],{});
      assert.deepEqual(plan.cell,{page_number:2,row_key:'QA-202',column,old,new:replacement});
      assert.equal(plan.responseLanguage,variant==='mixed'?'uk':variant);
      const res=await run({cell:plan.cell,cellVerification:plan.cellVerification,source:source.toString('base64'),timeoutMs:60000});
      assert.equal(res.ok,true,res.text);
      const report=JSON.parse(res.text);
      assert.ok(covers(plan,report));
      assert.equal(report.pages,2);
      assert.equal(res.exports.length,1);
      assert.ok(report.box.every((n,i)=>Math.abs(n-expectedBox[i])<0.001));
      const out=Buffer.from(res.exports[0],'base64');
      assert.equal(report.sourceChecksum,sha(source));
      assert.equal(report.outputChecksum,sha(out));
      assert.notEqual(report.outputChecksum,report.sourceChecksum);
      digest ??= report.outputChecksum;
      assert.equal(report.outputChecksum,digest);
    }
    console.log(label+' — six requests, one verified field on page 2, both pages compared.');
    const bad=await run({source:source.toString('base64'),timeoutMs:60000,cellVerification:2,
      cell:{page_number:2,row_key:'QA-202',column,old:old.slice(0,-1)+(old.endsWith('٨')?'٩':'9'),new:replacement}});
    assert.equal(bad.ok,false);
    assert.equal(bad.text,'PDF_CELL_VALUE_MISMATCH');
    assert.deepEqual(bad.exports,[]);
  }
  console.log('PDF_NUMBER_MULTILINGUAL_RENDER_OK');
}

if (require.main===module) smoke().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={smoke};
