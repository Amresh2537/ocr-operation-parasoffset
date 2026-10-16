import test from 'node:test';
import assert from 'node:assert/strict';
import {applicationModule} from './helpers/phase10-module-loader.mjs';
import {memorySaveDb} from './helpers/memory-save-db.mjs';

let oauthGate,adminGate;
const started=[];
const db=memorySaveDb({files:[],entries:[],app_settings:[],pdf_automation_sources:[],learned_rules:[]});
const services={
  erpSession:async()=>({user:{userId:'reviewer'}}),
  isErpAdminConfigured:()=>true,
  isErpAdminSession:async()=>{started.push('admin');await adminGate;return false;},
  hasGoogleOAuthSession:async()=>{started.push('oauth');await oauthGate;return true;},
  database:async()=>db,
  publicConfig:()=>({mongodb:true,driveAuth:false}),
  getAiPublicState:async()=>({enabled:true,model:'test'}),
  getWorkspaceSkills:async()=>({}),
  recoverStaleExtractions:async()=>{},
  MAX_EXTRACTION_ATTEMPTS:3,EXTRACTION_STALE_AFTER_MS:900000,
  errorResponse:error=>Response.json({error:error.message},{status:500}),
};
const overrides=new Set(['src/lib/erp.js','src/lib/mongodb.js','src/lib/config.js','src/lib/google-oauth.js','src/lib/ai-settings.js','src/lib/workspace-skills.js','src/lib/extraction-policy.js','src/lib/http.js']);
const {GET}=await applicationModule('src/app/api/imports/route.js',services,overrides);

test('workspace authorization metadata loads in parallel and remains correct in the response',async()=>{
  let releaseOauth,releaseAdmin;
  oauthGate=new Promise(resolve=>{releaseOauth=resolve;});
  adminGate=new Promise(resolve=>{releaseAdmin=resolve;});
  const pending=GET(new Request('http://mock/api/imports?entries=none'));
  try{
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(started,['oauth','admin']);
  }finally{releaseOauth();releaseAdmin();}
  const response=await pending;
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.configured.googleConnected,true);
  assert.equal(body.configured.erpAdmin,false);
  assert.deepEqual(body.entries,[]);
});
