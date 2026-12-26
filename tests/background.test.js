const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function createBackgroundHarness() {
  const storage = {};
  const listeners = {
    onBeforeRequest: null,
    onBeforeSendHeaders: null,
    onMessage: null,
    onDownloadChanged: null
  };
  const downloads = [];
  const createdTabs = [];
  let storageSetCount = 0;

  const chrome = {
    runtime: {
      id: 'test-ext-id',
      getManifest: () => require('../manifest.json'),
      getURL: file => 'chrome-extension://test-ext-id/' + file,
      lastError: null,
      onMessage: {
        addListener(fn) {
          listeners.onMessage = fn;
        }
      }
    },
    storage: {
      local: {
        get(keys, cb) {
          const result = {};
          const keyList = Array.isArray(keys) ? keys : [keys];
          for (const key of keyList) {
            if (Object.prototype.hasOwnProperty.call(storage, key)) {
              result[key] = structuredClone(storage[key]);
            }
          }
          if (cb) {
            setImmediate(() => cb(result));
            return undefined;
          }
          return Promise.resolve(result);
        },
        set(items, cb) {
          storageSetCount += 1;
          for (const [k, v] of Object.entries(items)) {
            storage[k] = structuredClone(v);
          }
          if (cb) {
            setImmediate(cb);
            return undefined;
          }
          return Promise.resolve();
        }
      }
    },
    permissions: {
      getAll: async () => ({ origins: [] }),
      onRemoved: { addListener(fn) { listeners.onRemoved = fn; } }
    },
    webRequest: {
      onBeforeRequest: {
        addListener(fn) {
          listeners.onBeforeRequest = details => fn({ tabId: 1, ...details });
        }
      },
      onBeforeSendHeaders: {
        addListener(fn) {
          listeners.onBeforeSendHeaders = fn;
        }
      }
    },
    downloads: {
      download(options, cb) {
        downloads.push(options);
        if (cb) cb(downloads.length);
      },
      search({ id }, cb) {
        cb([{ id, byExtensionId: 'test-ext-id' }]);
      },
      onChanged: {
        addListener(fn) {
          listeners.onDownloadChanged = fn;
        }
      }
    },
    tabs: {
      async get(id) { return { id, url: id === 99 ? 'https://example.org/' : 'https://drive.google.com/drive/' }; },
      create(options, cb) {
        createdTabs.push(options);
        if (cb) cb({ id: createdTabs.length });
      }
    },
    action: {
      setBadgeText() {},
      setBadgeBackgroundColor() {}
    }
  };

  const context = {
    chrome,
    console: { log() {}, warn() {}, error() {} },
    URL,
    Date,
    Promise,
    Set,
    Object,
    Array,
    Number,
    String,
    Boolean,
    JSON,
    setTimeout,
    clearTimeout,
    setImmediate
  };
  context.globalThis = context;
  context.importScripts = (scriptName) => {
    const code = fs.readFileSync(path.join(ROOT, scriptName), 'utf8');
    vm.runInContext(code, context, { filename: scriptName });
  };

  vm.createContext(context);
  const bgCode = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  vm.runInContext(bgCode, context, { filename: 'background.js' });

  function sendMessage(msg, tabId = 1) {
    return new Promise((resolve) => {
      let responded = false;
      let syncResp;
      let asyncResolved = false;
      const keepOpen = listeners.onMessage(msg, { tab: { id: tabId } }, (resp) => {
        responded = true;
        if (asyncResolved) {
          resolve({ keepOpen: true, response: resp });
        } else {
          syncResp = resp;
        }
      });
      asyncResolved = true;
      if (responded) {
        resolve({ keepOpen, response: syncResp });
      } else if (!keepOpen) {
        resolve({ keepOpen, response: undefined });
      }
    });
  }

  async function flushAsync() {
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
  }

  return {
    chrome,
    context,
    storage,
    listeners,
    downloads,
    createdTabs,
    getStorageSetCount: () => storageSetCount,
    sendMessage,
    flushAsync
  };
}

test('concurrent video and audio requests do not clobber each other and deduplicate range chunks', async () => {
  const h = createBackgroundHarness();

  const videoChunk1 =
    'https://rr1.googlevideo.com/videoplayback?mime=video%2Fwebm&range=0-100&sig=vsig1';
  const videoChunk2 =
    'https://rr1.googlevideo.com/videoplayback?mime=video%2Fwebm&range=101-200&sig=vsig1';
  const audioChunk1 =
    'https://rr1.googlevideo.com/videoplayback?mime=audio%2Fmp4&range=0-50&sig=asig1';
  const unknownFallback =
    'https://rr1.googlevideo.com/videoplayback?foo=bar&sig=other';

  h.listeners.onBeforeRequest({ method: 'GET', url: videoChunk1 });
  h.listeners.onBeforeRequest({ method: 'GET', url: audioChunk1 });
  await h.flushAsync();

  const afterInitial = h.getStorageSetCount();
  assert.equal(afterInitial, 2);

  // Second range chunk for same cleaned URL should not trigger a storage write.
  h.listeners.onBeforeRequest({ method: 'GET', url: videoChunk2 });
  // Unknown URL must not overwrite a confirmed mime=video stream.
  h.listeners.onBeforeRequest({ method: 'GET', url: unknownFallback });
  await h.flushAsync();

  assert.equal(h.getStorageSetCount(), 2);

  const { response } = await h.sendMessage({ action: 'getStreams' });
  assert.equal(response.streams.video, 'https://rr1.googlevideo.com/videoplayback?mime=video%2Fwebm&sig=vsig1');
  assert.equal(response.streams.videoExt, 'webm');
  assert.equal(response.streams.audio, 'https://rr1.googlevideo.com/videoplayback?mime=audio%2Fmp4&sig=asig1');
  assert.equal(response.streams.audioExt, 'mp4');
});

test('OPTIONS/HEAD are ignored, POST selects Drive original without saving playback URLs', async () => {
  const h = createBackgroundHarness();

  h.listeners.onBeforeRequest({
    method: 'OPTIONS',
    url: 'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=opt'
  });
  h.listeners.onBeforeRequest({
    method: 'HEAD',
    url: 'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=head'
  });
  h.listeners.onBeforeRequest({
    method: 'POST',
    url: 'https://rr1.googlevideo.com/videoplayback?sabr=1&ump=1&sig=SECRET_VAL'
  });
  await h.flushAsync();

  const streamsRes = await h.sendMessage({ action: 'getStreams' });
  assert.equal(streamsRes.response.streams.video, null);
  assert.equal(streamsRes.response.streams.audio, null);

  const diagRes = await h.sendMessage({ action: 'getDiagnostics' });
  assert.equal(diagRes.response.diagnostics.ignoredNonGetRequests, 3);
  assert.equal(streamsRes.response.streams.originalOnly, true);
  assert.equal(diagRes.response.diagnostics.lastStreamMeta.method, 'POST');
  assert.doesNotMatch(JSON.stringify(h.storage), /SECRET_VAL/);
  assert.equal(JSON.stringify(diagRes.response.diagnostics).includes('SECRET_VAL'), false);
});

test('download, openVideoTab/openAudioTab, Range header observer, and unknown actions behave cleanly', async () => {
  const h = createBackgroundHarness();

  await h.sendMessage({ action: 'updateFilename', filename: '../my:lecture?.mp4' });
  const videoUrl = 'https://rr1.googlevideo.com/videoplayback?itag=248&range=0-99&sig=vid1';
  h.listeners.onBeforeRequest({ method: 'GET', url: videoUrl });
  h.listeners.onBeforeSendHeaders({
    url: videoUrl,
    requestHeaders: [{ name: 'Range', value: 'bytes=0-99' }]
  });
  await h.flushAsync();

  const dlVideo = await h.sendMessage({ action: 'downloadVideo' });
  assert.equal(dlVideo.response.success, true);
  assert.equal(h.downloads[0].url, 'https://rr1.googlevideo.com/videoplayback?itag=248&sig=vid1');
  assert.equal(h.downloads[0].filename.endsWith('_video.webm'), true);
  assert.equal(h.downloads[0].filename.includes('..'), false);

  const openVideo = await h.sendMessage({ action: 'openVideoTab' });
  assert.equal(openVideo.response.success, true);
  assert.equal(h.createdTabs[0].url, 'https://rr1.googlevideo.com/videoplayback?itag=248&sig=vid1');

  const openAudio = await h.sendMessage({ action: 'openAudioTab' });
  assert.equal(openAudio.response.success, false);
  assert.match(openAudio.response.error, /No audio captured/);

  const diagRes = await h.sendMessage({ action: 'getDiagnostics' });
  assert.equal(diagRes.response.diagnostics.hadRangeHeader, true);

  h.listeners.onDownloadChanged({
    id: 1,
    state: { current: 'interrupted' },
    error: { current: 'SERVER_FORBIDDEN' }
  });
  await h.flushAsync();
  const diagAfterError = await h.sendMessage({ action: 'getDiagnostics' });
  assert.match(diagAfterError.response.diagnostics.lastError, /SERVER_FORBIDDEN/);

  const unknown = await h.sendMessage({ action: 'doesNotExist' });
  assert.equal(unknown.keepOpen, false);
  assert.equal(unknown.response.success, false);
});

test('immediate downloads wait for capture and clear operations', async () => {
  const h = createBackgroundHarness();
  const url = 'https://rr.googlevideo.com/videoplayback?itag=251';
  h.listeners.onBeforeRequest({ url, initiator: 'https://youtube.googleapis.com' });
  assert.equal((await h.sendMessage({ action: 'downloadAudio' })).response.success, true);
  assert.equal(h.downloads[0].url, url);
  const clearing = h.sendMessage({ action: 'clearStreams' });
  assert.equal((await h.sendMessage({ action: 'downloadAudio' })).response.success, false);
  await clearing;
  assert.equal(h.downloads.length, 1);
});

test('unrelated pages, navigations, invalid playback URLs and browser downloads are ignored', async () => {
  const h = createBackgroundHarness();
  const url = 'https://rr.googlevideo.com/videoplayback?itag=137';
  h.listeners.onBeforeRequest({ url, tabId: 99 });
  h.listeners.onBeforeRequest({ url, type: 'main_frame' });
  h.listeners.onBeforeRequest({ url: url.replace('https:', 'http:') });
  h.listeners.onBeforeRequest({ url: 'https://other.example/path?q=/videoplayback' });
  await h.sendMessage({action: 'ping'});
  h.chrome.tabs.get = async () => ({url: 'https://drive.google.com.example.org/'});
  h.listeners.onBeforeRequest({ url });
  h.listeners.onBeforeRequest({ url, tabId: -1 });
  h.chrome.downloads.search = (_, cb) => cb([{ id: 123 }]);
  h.listeners.onDownloadChanged({ id: 123, state: { current: 'interrupted' } });
  const { diagnostics } = (await h.sendMessage({ action: 'getDiagnostics' })).response;
  assert.equal(diagnostics.lastError, null);
  assert.equal(diagnostics.totalRequestsMonitored, 0);
  assert.equal(h.getStorageSetCount(), 0);
});

test('a new Drive tab cannot inherit another tab’s audio or filename', async () => {
  const h = createBackgroundHarness();
  await h.sendMessage({ action: 'updateFilename', filename: 'first' });
  const url = 'https://rr.googlevideo.com/videoplayback?itag=';
  h.listeners.onBeforeRequest({ url: url + '140', tabId: 1 });
  h.listeners.onBeforeRequest({ url: url + '137', tabId: 2 });
  const { streams } = (await h.sendMessage({ action: 'getStreams' })).response;
  assert.equal(streams.video, url + '137');
  assert.equal(streams.audio, null);
  assert.equal(streams.filename, 'gdrive-video');
});

test('a late Range header cannot be attributed to a different request', async () => {
  const h = createBackgroundHarness();
  const url = 'https://rr.googlevideo.com/videoplayback?itag=';
  h.listeners.onBeforeRequest({ url: url + '140', requestId: 'a' });
  h.listeners.onBeforeRequest({ url: url + '137', requestId: 'b' });
  h.listeners.onBeforeSendHeaders({ url: url + '140', requestId: 'a', requestHeaders: [{ name: 'range' }] });
  const { diagnostics } = (await h.sendMessage({ action: 'getDiagnostics' })).response;
  assert.equal(diagnostics.lastStreamMeta.hadRangeHeader, false);
});

test('a failed storage read cannot overwrite a saved stream', async () => {
  const h = createBackgroundHarness();
  h.storage.capturedStreams = { filename: 'saved' };
  const get = h.chrome.storage.local.get;
  h.chrome.storage.local.get = async () => { throw new Error('read failed'); };
  assert.equal((await h.sendMessage({ action: 'updateFilename', filename: 'lost' })).response.success, false);
  h.chrome.storage.local.get = get;
  assert.equal((await h.sendMessage({ action: 'getStreams' })).response.streams.filename, 'saved');
});

test('Drive playback on a permitted CDN can be captured, opened and downloaded', async () => {
  const h = createBackgroundHarness();
  const manifest = h.chrome.runtime.getManifest();
  assert.deepEqual(manifest.host_permissions, [
    'https://drive.google.com/*', 'https://*.c.drive.google.com/*',
    'https://youtube.googleapis.com/*', 'https://*.googlevideo.com/*',
    'https://*.googleusercontent.com/*'
  ]);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://drive.google.com/*']);
  const url = 'https://rr1.c.drive.google.com/media/videoplayback?itag=137';
  h.listeners.onBeforeRequest({ url, initiator: 'https://youtube.googleapis.com' });
  await h.sendMessage({ action: 'openVideoTab' });
  await h.sendMessage({ action: 'downloadVideo' });
  assert.equal(h.createdTabs[0].url, url);
  assert.equal(h.downloads[0].url, url);
});

test('Drive tabs reject unlisted and lookalike playback hosts for GET and POST', async () => {
  const h = createBackgroundHarness();
  for (const host of ['cdn.example', 'rr1.fakec.drive.google.com', 'googlevideo.com.example.org']) {
    const url = `https://${host}/videoplayback?itag=137`;
    h.listeners.onBeforeRequest({ url });
    h.listeners.onBeforeRequest({ url, method: 'POST' });
  }
  const { diagnostics } = (await h.sendMessage({ action: 'getDiagnostics' })).response;
  assert.equal(diagnostics.totalRequestsMonitored, 0);
  assert.equal(h.getStorageSetCount(), 0);
});

test('framed playback on a permitted CDN still uses Drive original mode', async () => {
  const h = createBackgroundHarness();
  h.listeners.onBeforeRequest({ method: 'POST', url: 'https://rr1.c.drive.google.com/videoplayback?ump=1' });
  const { streams } = (await h.sendMessage({ action: 'getStreams' })).response;
  assert.equal(streams.originalOnly, true);
  assert.equal(streams.video, null);
});

test('switching media IDs in one tab drops old audio before the next filename arrives', async () => {
  const h = createBackgroundHarness();
  const base = 'https://rr.googlevideo.com/videoplayback?';
  h.listeners.onBeforeRequest({ url: base + 'id=A&itag=140' });
  await h.sendMessage({ action: 'updateFilename', filename: 'first' });
  assert.ok((await h.sendMessage({ action: 'getStreams' })).response.streams.audio);
  h.listeners.onBeforeRequest({ url: base + 'id=B&itag=137' });
  assert.equal((await h.sendMessage({ action: 'downloadAudio' })).response.success, false);
  await h.sendMessage({ action: 'updateFilename', filename: 'second' });
  h.listeners.onBeforeRequest({ url: base + 'id=B&itag=140' });
  const { streams } = (await h.sendMessage({ action: 'getStreams' })).response;
  assert.equal(streams.filename, 'second');
  assert.ok(streams.video && streams.audio);
});

test('a changed known filename clears the previous pair when there is no media ID', async () => {
  const h = createBackgroundHarness();
  await h.sendMessage({ action: 'updateFilename', filename: 'first' });
  h.listeners.onBeforeRequest({ url: 'https://rr.googlevideo.com/videoplayback?itag=140' });
  await h.sendMessage({ action: 'updateFilename', filename: 'second' });
  assert.equal((await h.sendMessage({ action: 'downloadAudio' })).response.success, false);
});

for (const [previous, incoming, expected] of [
  ['id=A&', 'id%3DB&', 'B'],
  ['id=A&', '', null],
  ['', 'id=B&', 'B']
]) {
  test(`changing playback identity from "${previous}" to "${incoming}" drops stale audio`, async () => {
    const h = createBackgroundHarness();
    const base = 'https://rr.googlevideo.com/videoplayback?';
    h.listeners.onBeforeRequest({ url: base + previous + 'itag=140' });
    h.listeners.onBeforeRequest({ url: base + incoming + 'itag=137' });
    const { streams } = (await h.sendMessage({ action: 'getStreams' })).response;
    assert.equal(streams.mediaId ?? null, expected);
    assert.equal(streams.audio, null);
    assert.ok(streams.video);
  });
}

test('a delayed title retains only tracks captured since the preview opened', async () => {
  const h = createBackgroundHarness();
  const base = 'https://rr.googlevideo.com/videoplayback?itag=';
  await h.sendMessage({ action: 'updateFilename', filename: 'first' });
  h.listeners.onBeforeRequest({ url: base + '140', timeStamp: 10 });
  h.listeners.onBeforeRequest({ url: base + '137', timeStamp: 30 });
  await h.sendMessage({ action: 'updateFilename', filename: 'second', openedAt: 20 });
  const { streams } = (await h.sendMessage({ action: 'getStreams' })).response;
  assert.equal(streams.filename, 'second');
  assert.equal(streams.video, base + '137');
  assert.equal(streams.audio, null);
});

test('a fallback title from another tab cannot discard a captured stream', async () => {
  const h = createBackgroundHarness();
  const url = 'https://rr.googlevideo.com/videoplayback?id=A&itag=137';
  h.listeners.onBeforeRequest({ url });
  await h.sendMessage({ action: 'updateFilename', filename: 'gdrive-video' }, 2);
  const { streams } = (await h.sendMessage({ action: 'getStreams' })).response;
  assert.equal(streams.tabId, 1);
  assert.equal(streams.video, url);
});

test('framed previews replace stale tracks, retain only the Drive file reference and deduplicate', async () => {
  for (const flag of ['ump=1', 'sabr=1']) {
    const h = createBackgroundHarness();
    h.chrome.tabs.get = async () => ({url: 'https://drive.google.com/file/d/abc/view?key=PRIVATE'});
    const base = 'https://rr.googlevideo.com/videoplayback?itag=140';
    h.listeners.onBeforeRequest({url: base});
    h.listeners.onBeforeRequest({url: base + '&' + flag + '&sig=PRIVATE'});
    h.listeners.onBeforeRequest({url: base + '&' + flag + '&sig=OTHER'});
    const {streams} = (await h.sendMessage({action: 'getStreams'})).response;
    assert.equal(streams.fileId, 'abc');
    assert.equal(streams.originalOnly, true);
    assert.equal(streams.audio, null);
    assert.doesNotMatch(JSON.stringify(h.storage), /PRIVATE|OTHER/);
    assert.equal(h.getStorageSetCount(), 2);
    assert.equal((await h.sendMessage({action: 'downloadAudio'})).response.success, false);
  }
});

test('unknown requests without an ID cannot displace confirmed tracks', async () => {
  const h = createBackgroundHarness();
  const base = 'https://rr.googlevideo.com/videoplayback?';
  for (const query of ['id=A&itag=140', 'id=A&itag=137', 'foo=bar']) {
    h.listeners.onBeforeRequest({url: base + query});
  }
  const {streams} = (await h.sendMessage({action: 'getStreams'})).response;
  assert.ok(streams.audio && streams.video);
  assert.equal(streams.mediaId, 'A');
});

test('a granted custom host works only in Drive and revocation clears captured tracks', async () => {
  const h = createBackgroundHarness();
  const grant = 'https://cdn.example.org/*';
  const url = 'https://cdn.example.org/videoplayback?itag=137';
  h.chrome.permissions.getAll = async () => ({ origins: [grant] });
  h.listeners.onBeforeRequest({url, tabId: 99});
  h.listeners.onBeforeRequest({url: url.replace('cdn.', 'other.cdn.')});
  assert.equal((await h.sendMessage({action: 'getStreams'})).response.streams.video, null);
  h.listeners.onBeforeRequest({url});
  assert.equal((await h.sendMessage({action: 'downloadVideo'})).response.success, true);
  h.chrome.permissions.getAll = async () => ({ origins: [] });
  assert.equal((await h.sendMessage({action: 'openVideoTab'})).response.success, false);
  h.listeners.onRemoved({origins: [grant]});
  assert.equal((await h.sendMessage({action: 'getStreams'})).response.streams.video, null);
  assert.equal(h.downloads.length, 1);
});

test('only the popup can start a link download, targeting the new tab and clicking once', async () => {
  const h = createBackgroundHarness();
  const messages = [];
  h.chrome.tabs.create = async ({ url }) => {
    assert.equal(url, 'https://drive.google.com/file/d/abc/view');
    return { id: 51 };
  };
  h.chrome.tabs.sendMessage = async (id, msg, options) => {
    assert.equal(id, 51);
    assert.equal(options.frameId, 0);
    assert.equal(msg.fileId, 'abc');
    messages.push(msg.action);
    if (msg.action === 'downloadOriginal') throw new Error('lost reply');
    return { success: true };
  };
  const request = {action: 'downloadDriveLink', link: 'https://drive.google.com/open?id=abc'};
  assert.equal((await h.sendMessage(request)).response.success, false);
  assert.equal(messages.length, 0);
  const result = await new Promise(resolve => h.listeners.onMessage(request,
    {url: h.chrome.runtime.getURL('popup.html')}, resolve));
  assert.equal(result.success, false);
  assert.deepEqual(messages, ['checkOriginal', 'downloadOriginal']);
});

test('revoking a custom host keeps built-in tracks and a port never matches a grant', async () => {
  const h = createBackgroundHarness();
  h.chrome.permissions.getAll = async () => ({ origins: ['https://cdn.example.org/*'] });
  h.listeners.onBeforeRequest({url: 'https://cdn.example.org:8443/videoplayback?id=A&itag=137'});
  let {streams} = (await h.sendMessage({action: 'getStreams'})).response;
  assert.equal(streams.video, null);
  h.listeners.onBeforeRequest({url: 'https://rr.googlevideo.com/videoplayback?id=A&itag=140'});
  h.listeners.onBeforeRequest({url: 'https://cdn.example.org/videoplayback?id=A&itag=137'});
  ({streams} = (await h.sendMessage({action: 'getStreams'})).response);
  assert.ok(streams.audio && streams.video);
  h.chrome.permissions.getAll = async () => ({ origins: [] });
  h.listeners.onRemoved({origins: ['https://cdn.example.org/*']});
  ({streams} = (await h.sendMessage({action: 'getStreams'})).response);
  assert.equal(streams.video, null);
  assert.match(streams.audio, /^https:\/\/rr\.googlevideo\.com\//);
});

test('link downloads poll until Drive is ready, give up on timeout or a closed tab, and ignore other links', async () => {
  const h = createBackgroundHarness();
  h.context.setTimeout = fn => setImmediate(fn);
  const popup = {url: h.chrome.runtime.getURL('popup.html')};
  const send = link => new Promise(resolve =>
    h.listeners.onMessage({action: 'downloadDriveLink', link}, popup, resolve));
  let created = 0, checks = 0, clicks = 0, readyAt = 4, closeAfter = Infinity;
  h.chrome.tabs.create = async () => ({id: 70 + ++created});
  h.chrome.tabs.get = async id => {
    if (checks >= closeAfter) throw new Error('No tab with id');
    return {id, url: 'https://drive.google.com/'};
  };
  h.chrome.tabs.sendMessage = async (id, msg) => {
    if (msg.action === 'downloadOriginal') return {success: ++clicks > 0};
    if (++checks < 3) throw new Error('Receiving end does not exist');
    return {success: checks >= readyAt};
  };
  const link = 'https://drive.google.com/file/d/abc/view';

  assert.equal((await send(link)).success, true);
  assert.deepEqual([created, checks, clicks], [1, 4, 1]);

  checks = 0; readyAt = Infinity;
  assert.equal((await send(link)).success, false);
  assert.deepEqual([created, checks, clicks], [2, 30, 1]);

  checks = 0; closeAfter = 2;
  assert.equal((await send(link)).success, false);
  assert.deepEqual([created, checks, clicks], [3, 2, 1]);

  for (const other of ['https://example.org/file/d/abc/view', 'https://drive.google.com/drive/folders/abc']) {
    assert.equal((await send(other)).success, false);
  }
  assert.equal(created, 3);
});
