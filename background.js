// ============================================================================
// GOOGLE DRIVE DOWNLOADER - BACKGROUND SERVICE WORKER
// ============================================================================

importScripts('stream-utils.js');

const {
  isVideoPlaybackUrl, parseDriveLink, isDefaultHost, customOrigins,
  classifyPlaybackStream,
  cleanPlaybackURL,
  sanitizeFilename,
  buildDownloadFilename,
  getRedactedDiagnostic
} = globalThis.GDriveStreamUtils;

// 1. STATE & UTILITIES
// ============================================================================

const SERVICE_WORKER_START_TIME = Date.now();
const runtimeDiagnostics = {
  videoplaybackRequestsSeen: 0,
  ignoredNonGetRequests: 0,
  hadRangeHeader: false,
  lastError: null,
  lastStreamMeta: null
};

// Serialize storage read-modify-write operations so concurrent video/audio
// webRequest callbacks and popup actions never overwrite each other.
let storageQueue = Promise.resolve();

function createEmptyStreams() {
  return {
    video: null,
    audio: null,
    videoExt: 'mp4',
    audioExt: 'mp4',
    videoSource: null,
    audioSource: null,
    videoRemovedParams: [],
    audioRemovedParams: [],
    videoWarning: null,
    audioWarning: null,
    filename: 'gdrive-video',
    timestamp: null
  };
}

// Helper to check if user enabled debug logging in the popup
async function shouldLog() {
  try {
    const result = await chrome.storage.local.get(['debugMode']);
    return result.debugMode === true;
  } catch (error) {
    return false;
  }
}

// Wrapper for console.log that respects the debug setting
async function logDebug(message, data = null) {
  if (await shouldLog()) {
    if (data !== null) {
      console.log(`[GDrive SW] ${message}`, data);
    } else {
      console.log(`[GDrive SW] ${message}`);
    }
  }
}

async function getStoredStreams() {
  const { capturedStreams } = await chrome.storage.local.get('capturedStreams');
  return { ...createEmptyStreams(), ...capturedStreams };
}

// A popup action can arrive while the preceding webRequest is still being saved.
function readStreams() {
  return storageQueue.then(getStoredStreams);
}

function enqueue(operation) {
  const task = storageQueue.then(operation);
  storageQueue = task.catch((error) => {
    runtimeDiagnostics.lastError = error.message;
    console.error('[GDrive SW] Stream update failed:', error);
  });
  return task;
}

function enqueueStreamUpdate(mutator) {
  return enqueue(async () => {
    const currentData = await getStoredStreams();
    const result = await mutator(currentData);
    if (result && result.updated) {
      await chrome.storage.local.set({ capturedStreams: result.data });
      return result.data;
    }
    return currentData;
  });
}

function buildStreamWarning(classification) {
  const flags = [];
  if (classification.isSabr) flags.push('sabr');
  if (classification.isUmp) flags.push('ump');
  if (flags.length > 0) {
    return `Stream uses ${flags.join('/').toUpperCase()} parameters; a plain GET download may fail or return framed data.`;
  }
  if (classification.source === 'none') {
    return 'No mime or known itag parameter found; classified as video fallback.';
  }
  return null;
}

function setBadgeForStreams(streams) {
  const hasStream = Boolean(streams && (streams.video || streams.audio));
  if (streams?.originalOnly) {
    chrome.action.setBadgeText({ text: 'DRV' });
    chrome.action.setBadgeBackgroundColor({ color: '#1967d2' });
  } else if (hasStream) {
    chrome.action.setBadgeText({ text: 'ON' });
    chrome.action.setBadgeBackgroundColor({ color: '#4CAF50' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// 2. NETWORK LISTENERS (Captures Video/Audio URLs)
// ============================================================================

// Chrome delivers only permitted hosts. Register synchronously so an approved
// CDN can wake a suspended worker, then check the exact grant before capture.
const playbackFilter = { urls: ['https://*/*videoplayback*'] };
const defaultHosts = chrome.runtime.getManifest().host_permissions;
let lastRequestId = null;

async function isAllowedStream(url) {
  if (!isVideoPlaybackUrl(url)) return false;
  const { protocol, hostname, origin, port, username, password } = new URL(url);
  if (protocol !== 'https:' || port || username || password) return false;
  if (isDefaultHost(hostname, defaultHosts)) return true;
  const { origins } = await chrome.permissions.getAll();
  return customOrigins(origins, defaultHosts).includes(origin + '/*');
}

chrome.permissions.onRemoved.addListener(() => {
  enqueueStreamUpdate(async streams => {
    let changed = false;
    for (const kind of ['audio', 'video']) {
      if (streams[kind] && !await isAllowedStream(streams[kind])) {
        changed = true;
        for (const key of Object.keys(streams)) {
          if (key.startsWith(kind)) delete streams[key];
        }
        streams[kind] = null;
      }
    }
    return { updated: changed, data: streams };
  }).then(setBadgeForStreams).catch(() => {});
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const { url, tabId } = details;
    if (tabId < 0 || details.type === 'main_frame' || !isVideoPlaybackUrl(url)) return;

    enqueue(async () => {
      if (!await isAllowedStream(url)) return;
      // A player iframe can share a CDN with unrelated top-level sites.
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab?.url?.startsWith('https://drive.google.com/')) return;

      const method = (details.method || 'GET').toUpperCase();
      runtimeDiagnostics.videoplaybackRequestsSeen += 1;

      // Preflight and HEAD requests do not represent downloadable media streams.
      if (method === 'OPTIONS' || method === 'HEAD') {
        runtimeDiagnostics.ignoredNonGetRequests += 1;
        return;
      }

      const classification = classifyPlaybackStream(url);
      const meta = getRedactedDiagnostic(url, { method });
      lastRequestId = details.requestId;
      runtimeDiagnostics.lastStreamMeta = meta;

      // A framed response is not a media file. Never save its URL as a
      // downloadable track, even when the transport happens to be GET.
      if (method !== 'GET') runtimeDiagnostics.ignoredNonGetRequests += 1;
      if (method === 'POST' || (method === 'GET' && (classification.isUmp || classification.isSabr))) {
        const current = await getStoredStreams();
        const fileId = new URL(tab.url).pathname.match(/\/file\/(?:u\/\d+\/)?d\/([^/]+)/)?.[1] || null;
        const sameTab = current.tabId === tabId;
        if (sameTab && current.originalOnly && current.fileId === fileId &&
            current.mediaId === classification.mediaId) return;
        const next = {
          ...createEmptyStreams(), tabId, fileId, originalOnly: true,
          mediaId: classification.mediaId, timestamp: Date.now()
        };
        if (sameTab && (!current.mediaId || current.mediaId === next.mediaId)) next.filename = current.filename;
        runtimeDiagnostics.lastError = null;
        await chrome.storage.local.set({ capturedStreams: next });
        setBadgeForStreams(next);
        logDebug('Drive original download mode', meta);
        return;
      }
      if (method !== 'GET') return;

      const cleaned = cleanPlaybackURL(url);
      const warning = buildStreamWarning(classification);

      logDebug('Videoplayback request detected:', { ...meta, removedParams: cleaned.removedParams });

      const current = await getStoredStreams();
      if (classification.kind === 'unknown' && current.tabId === tabId &&
          (current.originalOnly || current.audio || (current.video && current.videoSource !== 'none'))) return;
      // A Drive tab can switch files before the delayed filename message arrives.
      // Compare playback IDs when available, including for same-named previews.
      const { mediaId } = classification;
      // Avoid combining identified and unidentified streams across previews.
      const switchedMedia = (current.video || current.audio) &&
        (current.mediaId ?? null) !== mediaId;
      const next = current.tabId === tabId && !current.originalOnly && !switchedMedia
        ? current
        : { ...createEmptyStreams(), tabId };
      if (mediaId) next.mediaId = mediaId;
      const kind = classification.kind === 'audio' ? 'audio' : 'video';
      const source = next[kind + 'Source'];
      if (classification.kind === 'unknown' && next.video && source && source !== 'none') return;
      if (next[kind] === cleaned.url && source === classification.source) return;

      next[kind + 'CapturedAt'] = details.timeStamp ?? Date.now();
      next[kind] = cleaned.url;
      next[kind + 'Ext'] = classification.extension;
      next[kind + 'Source'] = classification.source;
      next[kind + 'RemovedParams'] = cleaned.removedParams;
      next[kind + 'Warning'] = warning;
      next.timestamp = Date.now();
      await chrome.storage.local.set({ capturedStreams: next });
      setBadgeForStreams(next);
      logDebug(`New ${kind} stream captured:`, { source: classification.source, ext: classification.extension });
    });
  },
  playbackFilter
);

// Read-only header inspection to detect HTTP Range headers without modifying traffic.
if (chrome.webRequest.onBeforeSendHeaders) {
  try {
    chrome.webRequest.onBeforeSendHeaders.addListener(
      (details) => {
        if (!details || details.tabId < 0 || details.type === 'main_frame' || !isVideoPlaybackUrl(details.url)) return;
        const headers = details.requestHeaders || [];
        const hasRangeHeader = headers.some((h) => h && h.name && h.name.toLowerCase() === 'range');
        if (hasRangeHeader) {
          const { requestId } = details;
          enqueue(() => {
            if (!runtimeDiagnostics.lastStreamMeta || requestId !== lastRequestId) return;
            runtimeDiagnostics.hadRangeHeader = true;
            runtimeDiagnostics.lastStreamMeta.hadRangeHeader = true;
            logDebug('HTTP Range header observed on videoplayback request.');
          });
        }
      },
      playbackFilter,
      ['requestHeaders']
    );
  } catch (error) {
    console.warn('[GDrive SW] Unable to register onBeforeSendHeaders observer:', error.message);
  }
}

// Track interrupted downloads started by this extension to surface real server errors.
if (chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta || !delta.state || delta.state.current !== 'interrupted') return;
    chrome.downloads.search({ id: delta.id }, (results) => {
      if (chrome.runtime.lastError || !results || !results[0]) return;
      const item = results[0];
      if (item.byExtensionId !== chrome.runtime.id) return;
      const reason = delta.error?.current || item.error || 'unknown error';
      runtimeDiagnostics.lastError = `Download interrupted: ${reason}`;
      logDebug('Download interrupted:', { id: delta.id, reason });
    });
  });
}

// 3. MESSAGE LISTENER (Handles Popup & Content Script Actions)
// ============================================================================

function handleDownload(kind, sendResponse) {
  readStreams().then(async (streams) => {
    const streamUrl = kind === 'audio' ? streams.audio : streams.video;
    const streamExt = kind === 'audio' ? streams.audioExt : streams.videoExt;

    if (!streamUrl) {
      const label = kind === 'audio' ? 'No audio captured.' : 'No video captured. Play the video first.';
      logDebug(`Download failed: ${label}`);
      sendResponse({ success: false, error: label });
      return;
    }

    if (!await isAllowedStream(streamUrl)) {
      const err = `Invalid ${kind} stream URL.`;
      runtimeDiagnostics.lastError = err;
      sendResponse({ success: false, error: err });
      return;
    }

    const finalFilename = buildDownloadFilename(streams.filename, kind, streamExt || 'mp4');

    chrome.downloads.download({
      url: streamUrl,
      filename: finalFilename,
      saveAs: false
    }, (id) => {
      if (chrome.runtime.lastError) {
        runtimeDiagnostics.lastError = chrome.runtime.lastError.message;
        console.error('[GDrive SW] Download Error:', chrome.runtime.lastError);
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
      } else {
        logDebug(`${kind} download started. ID:`, id);
        sendResponse({ success: true, downloadId: id, filename: finalFilename });
      }
    });
  }).catch((error) => {
    runtimeDiagnostics.lastError = error.message;
    sendResponse({ success: false, error: error.message });
  });
}

function handleOpenTab(kind, sendResponse) {
  readStreams().then(async (streams) => {
    const streamUrl = kind === 'audio' ? streams.audio : streams.video;
    if (!streamUrl) {
      sendResponse({ success: false, error: `No ${kind} captured. Play the video first.` });
      return;
    }

    if (!await isAllowedStream(streamUrl)) {
      sendResponse({ success: false, error: `Invalid ${kind} stream URL.` });
      return;
    }

    chrome.tabs.create({ url: streamUrl }, (tab) => {
      if (chrome.runtime.lastError) {
        runtimeDiagnostics.lastError = chrome.runtime.lastError.message;
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ success: true, tabId: tab ? tab.id : undefined });
      }
    });
  }).catch((error) => {
    runtimeDiagnostics.lastError = error.message;
    sendResponse({ success: false, error: error.message });
  });
}

// The popup closes when Drive opens. Keep the pending request in the worker.
// Poll readiness only. Never retry a click whose result might have been lost.
async function downloadDriveLink(link) {
  const target = parseDriveLink(link);
  if (!target) throw new Error('Enter a Google Drive file link.');
  const tab = await chrome.tabs.create({ url: target.url });
  for (let attempt = 0; attempt < 30; attempt++) {
    if (!await chrome.tabs.get(tab.id).catch(() => null)) throw new Error('The Drive tab was closed.');
    const ready = await chrome.tabs.sendMessage(tab.id, {
      action: 'checkOriginal', fileId: target.fileId
    }, { frameId: 0 }).catch(() => null);
    if (ready?.success) {
      return chrome.tabs.sendMessage(tab.id, {
        action: 'downloadOriginal', fileId: target.fileId
      }, { frameId: 0 });
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Check the opened Drive tab for sign-in or download permissions.');
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.action) {
    sendResponse({ success: false, error: 'Missing action.' });
    return false;
  }

  if (request.action === 'downloadDriveLink' && sender.url === chrome.runtime.getURL('popup.html')) {
    downloadDriveLink(request.link).then(sendResponse).catch(() => {
      runtimeDiagnostics.lastError = 'Could not start the download. Check the opened Drive tab.';
      sendResponse({ success: false, error: runtimeDiagnostics.lastError });
    });
    return true;
  }

  // --- ACTION: Update Filename ---
  if (request.action === 'updateFilename') {
    const safeName = sanitizeFilename(request.filename);
    const tabId = sender.tab?.id;

    enqueueStreamUpdate((currentData) => {
      if (safeName === 'gdrive-video') return;
      const changedName = currentData.filename !== 'gdrive-video' && safeName !== currentData.filename;
      if (currentData.tabId !== tabId) {
        return { updated: true, data: { ...createEmptyStreams(), tabId, filename: safeName } };
      }
      if (currentData.filename === safeName) return;

      const next = { ...currentData, filename: safeName };
      if (changedName && !currentData.originalOnly) {
        // The content script waits for Drive's title to render. Retain tracks
        // that arrived during that wait, even if neither URL has a media ID.
        const empty = createEmptyStreams();
        for (const kind of ['video', 'audio']) {
          if (Number.isFinite(request.openedAt) && next[kind + 'CapturedAt'] >= request.openedAt) continue;
          for (const key of Object.keys(next)) {
            if (!key.startsWith(kind)) continue;
            if (Object.hasOwn(empty, key)) next[key] = empty[key];
            else delete next[key];
          }
        }
        if (!next.video && !next.audio) return { updated: true, data: { ...empty, tabId, filename: safeName } };
      }
      return { updated: true, data: next };
    }).then((streams) => {
      setBadgeForStreams(streams);
      sendResponse({ success: true, filename: streams.filename });
    }).catch((error) => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  // --- ACTION: Get Streams (UI Refresh) ---
  if (request.action === 'getStreams') {
    readStreams().then((streams) => {
      sendResponse({ streams });
    }).catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  // --- ACTION: Download Video ---
  if (request.action === 'downloadVideo') {
    logDebug('Received request to download VIDEO');
    handleDownload('video', sendResponse);
    return true;
  }

  // --- ACTION: Download Audio ---
  if (request.action === 'downloadAudio') {
    logDebug('Received request to download AUDIO');
    handleDownload('audio', sendResponse);
    return true;
  }

  // --- ACTION: Open Video in New Tab ---
  if (request.action === 'openVideoTab') {
    logDebug('Received request to open VIDEO tab');
    handleOpenTab('video', sendResponse);
    return true;
  }

  // --- ACTION: Open Audio in New Tab ---
  if (request.action === 'openAudioTab') {
    logDebug('Received request to open AUDIO tab');
    handleOpenTab('audio', sendResponse);
    return true;
  }

  // --- ACTION: Clear Data ---
  if (request.action === 'clearStreams') {
    logDebug('Clearing streams...');
    enqueueStreamUpdate(() => {
      runtimeDiagnostics.lastError = null;
      runtimeDiagnostics.hadRangeHeader = false;
      runtimeDiagnostics.lastStreamMeta = null;
      return { updated: true, data: createEmptyStreams() };
    }).then((cleared) => {
      setBadgeForStreams(cleared);
      sendResponse({ success: true });
    }).catch((error) => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  // --- ACTION: Ping ---
  if (request.action === 'ping') {
    readStreams().then((streams) => {
      sendResponse({
        success: true,
        serviceWorkerAlive: true,
        monitoring: {
          active: true,
          totalRequests: runtimeDiagnostics.videoplaybackRequestsSeen,
          videosCaptured: streams.video ? 1 : 0,
          audiosCaptured: streams.audio ? 1 : 0
        }
      });
    }).catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  // --- ACTION: Diagnostics ---
  if (request.action === 'getDiagnostics') {
    readStreams().then((streams) => {
      sendResponse({
        success: true,
        diagnostics: {
          serviceWorkerStartTime: SERVICE_WORKER_START_TIME,
          lastActivity: streams.timestamp || SERVICE_WORKER_START_TIME,
          totalRequestsMonitored: runtimeDiagnostics.videoplaybackRequestsSeen,
          ignoredNonGetRequests: runtimeDiagnostics.ignoredNonGetRequests,
          videoRequestsCaptured: streams.video ? 1 : 0,
          audioRequestsCaptured: streams.audio ? 1 : 0,
          hadRangeHeader: runtimeDiagnostics.hadRangeHeader,
          lastStreamMeta: runtimeDiagnostics.lastStreamMeta,
          webRequestListenerActive: true,
          lastError: runtimeDiagnostics.lastError,
          uptime: Date.now() - SERVICE_WORKER_START_TIME
        }
      });
    }).catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  sendResponse({ success: false, error: `Unknown action: ${request.action}` });
  return false;
});

chrome.runtime.onStartup?.addListener(() => readStreams().then(setBadgeForStreams));

console.log('[GDrive SW] Service Worker Initialized');
