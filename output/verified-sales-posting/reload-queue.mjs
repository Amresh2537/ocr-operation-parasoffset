import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';

const root = new URL('../../', import.meta.url);
registerHooks({ resolve(specifier, context, next) {
  // This CLI executes server code in Node; the marker has no runtime services.
  if (specifier === 'server-only') return { url: 'data:text/javascript,export{}', shortCircuit: true };
  if (specifier.startsWith('@/') || specifier.startsWith('.')) {
    const url = specifier.startsWith('@/') ? new URL(`src/${specifier.slice(2)}`, root) : new URL(specifier, context.parentURL);
    if (url.protocol === 'file:' && !/\.[a-z]+$/i.test(url.pathname)) {
      for (const extension of ['.js', '.mjs']) if (existsSync(fileURLToPath(url) + extension)) {
        return { url: pathToFileURL(fileURLToPath(url) + extension).href, shortCircuit: true };
      }
    }
  }
  return next(specifier, context);
} });

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);




const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000});
try{await client.connect();const db=client.db('parasoffset');
let stopped=null;const deadline=Date.now()+50000;
while(!stopped&&Date.now()<deadline){
 stopped=await db.collection('dispatch_push_runs').findOneAndUpdate({_id:'user-approved-sep-oct-2026-11-14',status:'RUNNING'},{$set:{status:'STOPPED',endedBy:'reload-corrected-document-matcher',updatedAt:new Date()}},{returnDocument:'after',projection:{runId:1,status:1,cursor:1,totals:1}});
}
console.log(JSON.stringify({stopped}));
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message}));process.exitCode=1;}finally{await client.close();}
