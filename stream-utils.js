(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GDriveStreamUtils = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const RANGE_PARAM_NAMES = new Set(['range', 'bytestart', 'byteend']);

  const MUXED_ITAG_EXTENSIONS = Object.freeze({
    5: 'flv',
    6: 'flv',
    17: '3gp',
    18: 'mp4',
    22: 'mp4',
    34: 'flv',
    35: 'flv',
    36: '3gp',
    37: 'mp4',
    38: 'mp4',
    43: 'webm',
    44: 'webm',
    45: 'webm',
    46: 'webm',
    59: 'mp4',
    78: 'mp4'
  });

  const VIDEO_ONLY_ITAG_EXTENSIONS = Object.freeze({
    133: 'mp4',
    134: 'mp4',
    135: 'mp4',
    136: 'mp4',
    137: 'mp4',
    160: 'mp4',
    212: 'mp4',
    213: 'mp4',
    214: 'mp4',
    215: 'mp4',
    216: 'mp4',
    217: 'mp4',
    242: 'webm',
    243: 'webm',
    244: 'webm',
    245: 'webm',
    246: 'webm',
    247: 'webm',
    248: 'webm',
    264: 'mp4',
    266: 'mp4',
    271: 'webm',
    272: 'webm',
    278: 'webm',
    298: 'mp4',
    299: 'mp4',
    302: 'webm',
    303: 'webm',
    308: 'webm',
    313: 'webm',
    315: 'webm',
    330: 'webm',
    331: 'webm',
    332: 'webm',
    333: 'webm',
    334: 'webm',
    335: 'webm',
    336: 'webm',
    337: 'webm',
    394: 'mp4',
    395: 'mp4',
    396: 'mp4',
    397: 'mp4',
    398: 'mp4',
    399: 'mp4',
    400: 'mp4',
    401: 'mp4',
    571: 'mp4',
    694: 'mp4',
    695: 'mp4',
    696: 'mp4',
    697: 'mp4',
    698: 'mp4',
    699: 'mp4',
    700: 'mp4',
    701: 'mp4'
  });

  const AUDIO_ITAG_EXTENSIONS = Object.freeze({
    139: 'mp4',
    140: 'mp4',
    141: 'mp4',
    171: 'webm',
    172: 'webm',
    249: 'webm',
    250: 'webm',
    251: 'webm',
    256: 'mp4',
    258: 'mp4',
    325: 'mp4',
    328: 'mp4',
    380: 'mp4',
    599: 'mp4',
    600: 'webm',
    774: 'webm'
  });

  const MIME_EXTENSIONS = Object.freeze({
    'video/mp4': 'mp4',
    'audio/mp4': 'mp4',
    'video/webm': 'webm',
    'audio/webm': 'webm',
    'video/x-flv': 'flv',
    'video/flv': 'flv',
    'video/3gpp': '3gp',
    'audio/3gpp': '3gp',
    'video/ogg': 'ogg',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'video/quicktime': 'mov'
  });

  const ALLOWED_EXTENSIONS = new Set(['mp4', 'webm', 'flv', '3gp', 'ogg', 'mp3', 'mov', 'mkv', 'm4a']);
  const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

  function safeDecodeURIComponent(value) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function decodeQueryComponent(value) {
    return safeDecodeURIComponent(value.replace(/\+/g, '%20'));
  }

  function splitUrl(url) {
    const hashIndex = url.indexOf('#');
    const hash = hashIndex !== -1 ? url.slice(hashIndex) : '';
    const withoutHash = hashIndex !== -1 ? url.slice(0, hashIndex) : url;
    const queryIndex = withoutHash.indexOf('?');

    if (queryIndex === -1) {
      return { base: withoutHash, hasQuery: false, query: '', hash };
    }

    return {
      base: withoutHash.slice(0, queryIndex),
      hasQuery: true,
      query: withoutHash.slice(queryIndex + 1),
      hash
    };
  }

  function parseQuerySegment(segment) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex !== -1) {
      const rawKey = segment.slice(0, eqIndex);
      const rawValue = segment.slice(eqIndex + 1);
      return {
        raw: segment,
        key: decodeQueryComponent(rawKey).toLowerCase(),
        value: decodeQueryComponent(rawValue),
        encodedSeparator: false
      };
    }

    // Handle segments whose '=' separator itself was percent-encoded (e.g. mime%3Dvideo%2Fmp4, range%3D0-100).
    const decoded = safeDecodeURIComponent(segment);
    const decodedEqIndex = decoded.indexOf('=');
    if (decodedEqIndex !== -1) {
      return {
        raw: segment,
        key: decoded.slice(0, decodedEqIndex).toLowerCase(),
        value: safeDecodeURIComponent(decoded.slice(decodedEqIndex + 1)),
        encodedSeparator: true
      };
    }

    return {
      raw: segment,
      key: decodeQueryComponent(segment).toLowerCase(),
      value: '',
      encodedSeparator: false
    };
  }

  function parseQuerySegments(query) {
    if (!query) return [];
    const parts = query.split('&');
    const segments = [];
    for (const part of parts) {
      segments.push(parseQuerySegment(part));
    }
    return segments;
  }

  function collectSignedParams(segments) {
    const signed = new Set();
    for (const seg of segments) {
      if ((seg.key !== 'sparams' && seg.key !== 'lsparams') || !seg.value) continue;
      for (const item of seg.value.split(',')) {
        const trimmed = item.trim().toLowerCase();
        if (trimmed) signed.add(trimmed);
      }
    }
    return signed;
  }

  function isTruthyFlag(value) {
    if (!value) return false;
    const normalized = String(value).trim().toLowerCase();
    return normalized !== '0' && normalized !== 'false' && normalized !== 'no';
  }

  function isHttpUrl(url) {
    if (typeof url !== 'string' || !url) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function isVideoPlaybackUrl(url) {
    if (!isHttpUrl(url)) return false;
    try {
      const parsed = new URL(url);
      const normalizedPath = parsed.pathname.toLowerCase().replace(/\/+$/, '');
      return normalizedPath === '/videoplayback' || normalizedPath.endsWith('/videoplayback');
    } catch {
      return false;
    }
  }

  function extensionFromMime(mimeType) {
    if (!mimeType) return null;
    return MIME_EXTENSIONS[mimeType] || null;
  }

  function classifyPlaybackStream(url) {
    if (!isVideoPlaybackUrl(url)) {
      return {
        isVideoPlayback: false,
        kind: null,
        source: null,
        mimeType: null,
        itag: null,
        extension: 'mp4',
        isSabr: false,
        isUmp: false,
        hasRangeParam: false,
        rangeParams: [],
        paramKeys: []
      };
    }

    const { query } = splitUrl(url);
    const segments = parseQuerySegments(query);
    const signedParams = collectSignedParams(segments);

    let mediaId = null;
    let mimeType = null;
    let itag = null;
    let isSabr = false;
    let isUmp = false;
    const rangeParams = [];
    const seenRangeParams = new Set();
    const paramKeys = [];
    const seenKeys = new Set();

    for (const seg of segments) {
      if (seg.key && !seenKeys.has(seg.key)) {
        seenKeys.add(seg.key);
        paramKeys.push(seg.key);
      }

      if (seg.key === 'id' && seg.value && !mediaId) mediaId = seg.value;
      if (seg.key === 'mime' && !mimeType && seg.value) {
        const baseMime = seg.value.split(';')[0].trim().toLowerCase();
        if (baseMime) mimeType = baseMime;
      } else if (seg.key === 'itag' && itag === null && /^\d+$/.test(seg.value.trim())) {
        itag = Number.parseInt(seg.value.trim(), 10);
      } else if (seg.key === 'sabr' && isTruthyFlag(seg.value)) {
        isSabr = true;
      } else if (seg.key === 'ump' && isTruthyFlag(seg.value)) {
        isUmp = true;
      }

      if (RANGE_PARAM_NAMES.has(seg.key) && !signedParams.has(seg.key) && !seenRangeParams.has(seg.key)) {
        seenRangeParams.add(seg.key);
        rangeParams.push(seg.key);
      }
    }

    let kind = 'unknown';
    let source = 'none';
    let extension = 'mp4';

    if (mimeType && mimeType.startsWith('video/')) {
      kind = 'video';
      source = 'mime';
      extension = extensionFromMime(mimeType) || 'mp4';
    } else if (mimeType && mimeType.startsWith('audio/')) {
      kind = 'audio';
      source = 'mime';
      extension = extensionFromMime(mimeType) || 'mp4';
    } else if (itag !== null) {
      if (Object.prototype.hasOwnProperty.call(AUDIO_ITAG_EXTENSIONS, itag)) {
        kind = 'audio';
        source = 'itag';
        extension = AUDIO_ITAG_EXTENSIONS[itag];
      } else if (Object.prototype.hasOwnProperty.call(VIDEO_ONLY_ITAG_EXTENSIONS, itag)) {
        kind = 'video';
        source = 'itag';
        extension = VIDEO_ONLY_ITAG_EXTENSIONS[itag];
      } else if (Object.prototype.hasOwnProperty.call(MUXED_ITAG_EXTENSIONS, itag)) {
        kind = 'muxed';
        source = 'itag';
        extension = MUXED_ITAG_EXTENSIONS[itag];
      }
    }

    return {
      isVideoPlayback: true,
      mediaId,
      kind,
      source,
      mimeType,
      itag,
      extension,
      isSabr,
      isUmp,
      hasRangeParam: rangeParams.length > 0,
      rangeParams,
      paramKeys
    };
  }

  function cleanPlaybackURL(url) {
    if (!url || typeof url !== 'string') {
      return { url: null, removedParams: [], changed: false };
    }

    const { base, hasQuery, query, hash } = splitUrl(url);
    if (!hasQuery || !query) {
      return { url, removedParams: [], changed: false };
    }

    const segments = parseQuerySegments(query);
    const signedParams = collectSignedParams(segments);

    const kept = [];
    const removedParams = [];
    const seenRemoved = new Set();

    for (const seg of segments) {
      if (RANGE_PARAM_NAMES.has(seg.key) && !signedParams.has(seg.key)) {
        if (!seenRemoved.has(seg.key)) {
          seenRemoved.add(seg.key);
          removedParams.push(seg.key);
        }
        continue;
      }
      kept.push(seg.raw);
    }

    if (removedParams.length === 0) {
      return { url, removedParams: [], changed: false };
    }

    const rebuilt = base + (kept.length > 0 ? `?${kept.join('&')}` : '') + hash;
    return { url: rebuilt, removedParams, changed: true };
  }

  function cleanURL(url) {
    return cleanPlaybackURL(url).url;
  }

  function sanitizeFilename(filename) {
    if (!filename || typeof filename !== 'string') {
      return 'gdrive-video';
    }

    let cleaned = filename
      // Remove control chars and path separators / Windows-reserved filename characters.
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[._\s]+|[._\s]+$/g, '')
      .slice(0, 100)
      .replace(/[._\s]+$/g, '');

    if (!cleaned) {
      return 'gdrive-video';
    }

    if (WINDOWS_RESERVED_NAMES.test(cleaned.split('.')[0])) {
      cleaned = cleaned.replace(/^[^.]+/, '$&_file');
    }

    return cleaned;
  }

  function buildDownloadFilename(baseFilename, kind, extension = 'mp4') {
    const safeBase = sanitizeFilename(baseFilename);
    const suffix = kind === 'audio' ? 'audio' : 'video';
    const normalizedExt = typeof extension === 'string' ? extension.toLowerCase().replace(/^\./, '') : 'mp4';
    const safeExt = ALLOWED_EXTENSIONS.has(normalizedExt) ? normalizedExt : 'mp4';
    return `${safeBase}_${suffix}.${safeExt}`;
  }

  function getRedactedDiagnostic(url, details = {}) {
    const classification = classifyPlaybackStream(url);
    let host = null;
    let path = null;

    if (isHttpUrl(url)) {
      try {
        const parsed = new URL(url);
        host = parsed.host;
        path = classification.isVideoPlayback ? '/videoplayback' : null;
      } catch {
        host = null;
        path = null;
      }
    }

    return {
      host,
      path,
      method: details.method ? String(details.method).toUpperCase() : 'GET',
      kind: classification.kind,
      source: classification.source,
      mimeType: Object.hasOwn(MIME_EXTENSIONS, classification.mimeType) ? classification.mimeType : null,
      itag: classification.itag,
      extension: classification.extension,
      isSabr: classification.isSabr,
      isUmp: classification.isUmp,
      hasRangeParam: classification.hasRangeParam,
      rangeParams: classification.rangeParams,
      paramKeys: classification.paramKeys.filter(key =>
        ['mime', 'itag', 'sabr', 'ump', 'sig', 'lsig', 'sparams', 'lsparams', 'expire', 'pot'].includes(key) ||
        RANGE_PARAM_NAMES.has(key)
      ),
      hadRangeHeader: Boolean(details.hadRangeHeader)
    };
  }

  function parseDriveLink(input) {
    try {
      const url = new URL(input.trim());
      if (url.origin !== 'https://drive.google.com' || url.username || url.password) return null;
      const path = url.pathname.match(/^\/file\/(?:u\/(\d+)\/)?d\/([\w-]+)(?:\/(?:view|preview|edit))?\/?$/);
      const fileId = path?.[2] || (url.pathname === '/open' && url.searchParams.get('id'));
      if (!fileId || !/^[\w-]+$/.test(fileId)) return null;
      const clean = new URL('https://drive.google.com/file/d/' + fileId + '/view');
      const key = url.searchParams.get('resourcekey');
      if (key && /^[\w-]+$/.test(key)) clean.searchParams.set('resourcekey', key);
      // Keep the signed-in account so Drive does not open the default one.
      const account = path?.[1] ?? url.searchParams.get('authuser');
      if (account && /^\d{1,2}$/.test(account)) clean.searchParams.set('authuser', account);
      return { fileId, url: clean.href };
    } catch {
      return null;
    }
  }

  function hostPattern(input) {
    try {
      const raw = input.trim();
      if (!raw || /[\\\s]/.test(raw) || raw.startsWith('/')) return null;
      const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
      const host = url.hostname;
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          !host.includes('.') || host.length > 253 || /\.\d+$/.test(host) ||
          !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
      return 'https://' + host + '/*';
    } catch {
      return null;
    }
  }

  function isDefaultHost(host, patterns) {
    return patterns.some(pattern => {
      const name = pattern.slice('https://'.length, -2);
      return name.startsWith('*.') ? host === name.slice(2) || host.endsWith(name.slice(1)) : host === name;
    });
  }

  function customOrigins(origins, defaults) {
    return origins.filter(origin => hostPattern(origin) === origin &&
      !isDefaultHost(new URL(origin).hostname, defaults));
  }

  return {
    parseDriveLink, hostPattern, isDefaultHost, customOrigins,
    RANGE_PARAM_NAMES,
    safeDecodeURIComponent,
    isHttpUrl,
    isVideoPlaybackUrl,
    classifyPlaybackStream,
    cleanPlaybackURL,
    cleanURL,
    sanitizeFilename,
    buildDownloadFilename,
    getRedactedDiagnostic
  };
});
