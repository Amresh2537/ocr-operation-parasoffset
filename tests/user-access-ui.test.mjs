import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc'); await loadBindings();
let active;
globalThis.__accessUi = { useState: initial => active.useState(initial), useEffect: fn => active.effects.push(fn), useCallback: fn => fn, useRef: initial => active.useRef(initial), useRouter: () => active.router };
const savedFetch = globalThis.fetch;
after(() => { globalThis.fetch = savedFetch; delete globalThis.__accessUi; });
async function component(file) {
  const source = readFileSync(new URL(file, root), 'utf8')
    .replace(/import \{([^}]+)\} from ['"]react['"];/g, (_, names) => `const {${names}} = globalThis.__accessUi;`)
    .replace(/import \{([^}]+)\} from ['"]next\/navigation['"];/g, (_, names) => `const {${names}} = globalThis.__accessUi;`)
    .replace(/import (\w+) from ['"]next\/(?:link|image)['"];/g, (_, name) => `const ${name} = '${name}';`)
    .replace("'@/lib/workspace-access-rules.mjs'", JSON.stringify(new URL('src/lib/workspace-access-rules.mjs', root).href));
  const compiled = await transform(source, { filename: file.replace('.js', '.jsx'), jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
  const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
}
const Admin = await component('src/components/UserAccessAdmin.js'), Selector = await component('src/components/ModeSelector.js');
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const flush = () => new Promise(resolve => setImmediate(resolve));
const owner = { phone: '919580380165', name: 'Primary Admin', enabled: true, admin: true, owner: true, assignedModes: ['pdf', 'plates', 'dispatch'], history: [], version: 0, erpActive: true };
const person = { phone: '919876543210', name: 'Team Member', enabled: false, admin: false, owner: false, assignedModes: [], history: [], version: 0, erpActive: true };
function harness(Component = Admin, props = {}, { failure = false, currentPhone = owner.phone, member = person } = {}) {
  const states = [], refs = [], effects = [], calls = [], navigation = []; let index, refIndex;
  const ctx = { effects, router: { replace: url => navigation.push(url), refresh() {} },
    useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
    useState(initial) { const slot = index++; if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial; return [states[slot], value => { states[slot] = typeof value === 'function' ? value(states[slot]) : value; }]; },
  };
  const users = [structuredClone(owner), structuredClone(member)];
  globalThis.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null; calls.push({ url, method: options?.method || 'GET', body });
    if (options?.method === 'PUT') {
      if (failure) return Response.json({ error: 'Permission changed. Refresh and review.' }, { status: 409 });
      const user = { ...users.find(user => user.phone === body.phone), ...body, assignedModes: body.modes, version: body.version + 1, history: [] };
      return Response.json({ user, message: 'Access updated. The new permissions apply immediately.' });
    }
    return Response.json({ users, currentPhone, dispatchEnabled: true });
  };
  const h = { calls, navigation,
    render() { index = 0; refIndex = 0; effects.length = 0; active = ctx; return Component(props); },
    nodes() { return nodes(this.render()); },
    button(label) { const node = this.nodes().find(node => node.type === 'button' && text(node).includes(label)); assert.ok(node, label); return node; },
    control(label) { const node = this.nodes().find(node => node.type === 'label' && text(node).startsWith(label)); assert.ok(node, label); return nodes(node).find(node => node.type === 'input'); },
    async submit() { this.nodes().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await flush(); },
    async mount() { this.render(); for (const effect of [...effects]) effect(); await flush(); await flush(); },
  };
  return h;
}

test('Switch mode shows only assigned workspaces and no administration link to ordinary users', () => {
  const h = harness(Selector, { phone: person.phone, allowedModes: ['plates'], admin: false });
  const options = h.nodes().filter(node => node.type === 'button' && String(node.props.className).includes('mode-option'));
  assert.equal(options.length, 1); assert.match(text(options[0]), /Plate Processing/);
  assert.ok(!h.nodes().some(node => node.props?.href === '/admin/access'));
  const empty = harness(Selector, { allowedModes: [] });
  assert.ok(empty.nodes().some(node => text(node).includes('No workspace assigned')));
  assert.ok(!empty.nodes().some(node => String(node.props?.className).startsWith('mode-option ')));
  const admin = harness(Selector, { allowedModes: ['pdf', 'plates', 'dispatch'], admin: true });
  assert.ok(admin.nodes().some(node => node.props?.href === '/admin/access'));
});

test('admin panel finds a mobile number and saves only the selected workspace permissions', async () => {
  const h = harness(); await h.mount();
  h.nodes().find(node => node.props?.id === 'access-search').props.onChange({ target: { value: '9876543210' } });
  const people = h.nodes().filter(node => node.type === 'button' && String(node.props.className).startsWith('access-person '));
  assert.equal(people.length, 1); h.button('Team Member').props.onClick();
  h.control('Allow workspace access').props.onChange({ target: { checked: true } });
  h.control('Plate Processing').props.onChange({ target: { checked: true } });
  assert.equal(h.button('Save access').props.disabled, false); await h.submit();
  assert.deepEqual(h.calls.find(call => call.method === 'PUT').body, { phone: person.phone, version: 0, enabled: true, admin: false, modes: ['plates'] });
  assert.ok(h.nodes().some(node => node.props?.role === 'status' && text(node).includes('Access updated')));
  assert.equal(h.button('Save access').props.disabled, true);
});

test('administrator promotion waits for explicit confirmation before writing privileges', async () => {
  const h = harness(); await h.mount(); h.button('Team Member').props.onClick();
  h.control('Allow workspace access').props.onChange({ target: { checked: true } }); h.control('Administrator').props.onChange();
  await h.submit();
  assert.ok(h.nodes().some(node => node.type === 'dialog' && text(node).includes('Grant administrator access')));
  assert.ok(!h.calls.some(call => call.method === 'PUT'));
  h.button('Cancel').props.onClick(); assert.ok(!h.calls.some(call => call.method === 'PUT'));
  await h.submit(); await h.button('Confirm changes').props.onClick();
  assert.equal(h.calls.filter(call => call.method === 'PUT').length, 1);
  assert.equal(h.calls.find(call => call.method === 'PUT').body.admin, true);
});

test('primary admin controls remain locked and failed saves never claim success', async () => {
  const h = harness(); await h.mount(); h.button('Primary Admin').props.onClick();
  assert.equal(h.control('Allow workspace access').props.disabled, true); assert.equal(h.button('Save access').props.disabled, true);
  await h.submit(); assert.ok(!h.calls.some(call => call.method === 'PUT'));
  const failure = harness(Admin, {}, { failure: true }); await failure.mount(); failure.button('Team Member').props.onClick();
  failure.control('Allow workspace access').props.onChange({ target: { checked: true } }); await failure.submit();
  assert.ok(failure.nodes().some(node => node.props?.role === 'alert' && text(node).includes('Permission changed')));
  assert.ok(!failure.nodes().some(node => node.props?.role === 'status'));
});

test('self-demotion warns about loss of admin access and returns to the allowed workspaces', async () => {
  const h = harness(Admin, {}, { currentPhone: person.phone, member: { ...person, admin: true, enabled: true, assignedModes: ['pdf', 'plates', 'dispatch'] } });
  await h.mount(); h.button('Team Member').props.onClick(); h.control('Team member').props.onChange(); await h.submit();
  assert.ok(h.nodes().some(node => node.type === 'dialog' && text(node).includes('immediately lose access')));
  await h.button('Confirm changes').props.onClick(); assert.deepEqual(h.navigation, ['/choose-mode']);
});
