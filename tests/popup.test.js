const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function popup() {
  const manifest = require('../manifest.json');
  const grants = new Set(manifest.host_permissions);
  const requests = [];
  const element = () => ({
    style: {}, children: [], events: {},
    addEventListener(type, callback) { this.events[type] = callback; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren() { this.children = []; }
  });
  const html = fs.readFileSync(require.resolve('../popup.html'), 'utf8');
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], element()]));
  const event = { addListener() {} };
  const permissions = {
    onAdded: event, onRemoved: event,
    async getAll() { return { origins: [...grants] }; },
    async request({ origins }) {
      requests.push(...origins);
      if (origins.includes('https://denied.example/*')) return false;
      origins.forEach(origin => grants.add(origin));
      return true;
    },
    async remove({ origins }) {
      origins.forEach(origin => grants.delete(origin));
      return true;
    }
  };
  const context = vm.createContext({
    chrome: { runtime: { getManifest: () => manifest }, permissions, storage: { onChanged: event } },
    document: { getElementById: id => nodes[id], createElement: element, addEventListener() {} },
    URL
  });
  for (const src of html.matchAll(/<script src="([^"]+)"/g)) {
    vm.runInContext(fs.readFileSync(require.resolve('../' + src[1]), 'utf8'), context);
  }
  async function add(value) {
    nodes.domain.value = value;
    await nodes['domain-form'].events.submit({ preventDefault() {} });
    assert.equal(nodes.domain.value, '');
  }
  return { nodes, grants, requests, add, manifest };
}

test('domain UI requests exact origins and keeps built-ins on removal and reset', async () => {
  const { nodes, grants, requests, add, manifest } = popup();
  await add('https://rr.googlevideo.com/videoplayback?sig=PRIVATE');
  await add('*.example.org');
  assert.equal(requests.length, 0);
  await add('denied.example');
  assert.match(nodes['domain-status'].textContent, /declined/);
  await add('https://a.example.org/videoplayback?sig=PRIVATE');
  await add('b.example.org');
  assert.deepEqual(requests, ['https://denied.example/*', 'https://a.example.org/*', 'https://b.example.org/*']);
  const list = nodes['custom-hosts'];
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].children[0].textContent, 'a.example.org');
  await list.children[0].children[1].events.click();
  assert.equal(grants.has('https://a.example.org/*'), false);
  assert.equal(list.children.length, 1);
  await nodes['reset-hosts'].events.click();
  assert.deepEqual([...grants], manifest.host_permissions);
  assert.equal(nodes['reset-hosts'].disabled, true);
});
