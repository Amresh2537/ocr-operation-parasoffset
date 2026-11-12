import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const root=new URL('../../',import.meta.url);
let moduleLoadSequence = 0;
// Execute unchanged application functions with substituted I/O boundaries. All
// network/auth/database services are mock objects; .env.local is never loaded.
export function applicationModule(path, services, overrides) {
  const loadId = ++moduleLoadSequence;
  globalThis.__phase10Services=services;
  const cache=new Map();
  function urlFor(path) {
    if(cache.has(path))return cache.get(path);
    const file=new URL(path,root);
    let source=readFileSync(file,'utf8').replace(/import "server-only";\s*/g,'');
    source=source.replace(/import (.+?) from ['"]([^'"\n]+)['"];/g,(full,names,spec)=>{
      const local=spec.startsWith('@/')?`src/${spec.slice(2)}`:spec.startsWith('.')?new URL(spec,file).pathname.slice(root.pathname.length):null;
      const resolved=local && !/\.(mjs|js|json)$/.test(local)?`${local}.js`:local;
      if(overrides.has(resolved) || overrides.has(spec))return `const ${names.replace(/^\{/, '{').replace(/ as /g,': ')} = globalThis.__phase10Services;`;
      if(resolved?.endsWith('.json'))return `const ${names} = ${readFileSync(new URL(resolved,root),'utf8')};`;
      return `import ${names} from "${resolved?urlFor(resolved):spec.startsWith('node:')?spec:new URL(`file://${require.resolve(spec)}`)}";`;
    });
    const url=`data:text/javascript;base64,${Buffer.from(`${source}\n//# sourceURL=phase10/${loadId}/${path}`).toString('base64')}`;
    cache.set(path,url);return url;
  }
  return import(urlFor(path));
}
