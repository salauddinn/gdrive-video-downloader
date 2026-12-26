const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('Drive original requires one visible enabled control on the same file and an explicit click', () => {
  let listener;
  let clicks = 0;
  const button = {
    closest: () => null, checkVisibility: () => true, getClientRects: () => [1],
    getAttribute: key => key === 'aria-label' ? 'Download' : null,
    click: () => clicks++
  };
  const controls = [button];
  const context = {
    location: {pathname: '/file/d/abc/view'},
    document: {body: {}, querySelector: () => null, querySelectorAll: () => controls},
    MutationObserver: class { observe() {} }, setTimeout() {}, clearTimeout() {},
    chrome: {
      storage: {local: {get: async () => ({})}},
      runtime: {onMessage: {addListener(fn) { listener = fn; }}}
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../content.js'), 'utf8'), context);
  function send(action, fileId = 'abc') {
    let ok;
    listener({action, fileId}, {}, response => { ok = response.success; });
    return ok;
  }
  assert.equal(send('checkOriginal'), true);
  assert.equal(clicks, 0);
  assert.equal(send('downloadOriginal'), true);
  assert.equal(send('downloadOriginal', 'xyz'), false);
  button.disabled = true;
  assert.equal(send('downloadOriginal'), false);
  button.disabled = false;
  controls.push(button);
  assert.equal(send('downloadOriginal'), false);
  controls.length = 0;
  assert.equal(send('downloadOriginal'), false);
  assert.equal(clicks, 1);
});
