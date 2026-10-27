import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const id = new ObjectId();
let failure, denied, downloaded;
let filename = 'Production.pdf';
const bytes = Buffer.from('%PDF-1.7 source');
const services = {
  requireErpSession: async () => { if (denied) throw Object.assign(new Error('Login required'), {status:401}); },
  database: async () => ({collection:()=>({findOne:async()=>({_id:id,driveFileId:'source-drive',name:filename})})}),
  downloadDrivePdf: async (fileId, options) => { downloaded={fileId,options}; if(failure) throw failure; return bytes; },
};
const {GET}=await applicationModule('src/app/api/imports/[id]/pdf/route.js',services,new Set(['src/lib/erp.js','src/lib/mongodb.js','src/lib/drive.js']));
const open=()=>GET(new Request('http://localhost/api/imports/pdf'),{params:Promise.resolve({id:String(id)})});

test('PDF preview uses verified reuse and allows a slow source download while preserving PDF bytes', async()=>{
  failure=null;denied=false;
  const response=await open();
  assert.equal(response.status,200);
  assert.equal(downloaded.fileId,'source-drive');
  assert.equal(downloaded.options.reuseVerified,true);
  assert.ok(downloaded.options.timeoutMs>30_000);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  assert.equal(response.headers.get('content-length'),String(bytes.length));
  assert.equal(response.headers.get('content-type'),'application/pdf');
  assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('PDF timeouts are retryable gateway errors, not missing documents; authentication remains required', async()=>{
  failure=new DOMException('Download expired','TimeoutError');denied=false;
  const response=await open();
  assert.equal(response.status,504);
  assert.equal((await response.json()).reasonCode,'pdf_download_timeout');
  denied=true;downloaded=null;
  assert.equal((await open()).status,401);
  assert.equal(downloaded,null);
  failure=null;denied=false;
});

test('Unicode PDF filenames produce valid response headers and retain the original name', async () => {
  filename = 'प्रोडक्शन रजिस्टर.pdf';
  try {
    const response = await open();
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-disposition').includes(`filename*=UTF-8''${encodeURIComponent(filename)}`));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  } finally { filename = 'Production.pdf'; }
});
