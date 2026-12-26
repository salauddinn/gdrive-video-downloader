const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isHttpUrl,
  isVideoPlaybackUrl,
  classifyPlaybackStream,
  cleanPlaybackURL,
  cleanURL,
  sanitizeFilename,
  buildDownloadFilename,
  getRedactedDiagnostic
} = require('../stream-utils.js');

test('isVideoPlaybackUrl matches http(s) videoplayback paths and rejects false positives', () => {
  assert.equal(isVideoPlaybackUrl('https://rr1---sn-abc.googlevideo.com/videoplayback?itag=18'), true);
  assert.equal(isVideoPlaybackUrl('https://youtube.googleapis.com/videoplayback?mime=video/mp4'), true);
  assert.equal(isVideoPlaybackUrl('https://lh3.googleusercontent.com/api/videoplayback/?mime=audio/mp4'), true);
  assert.equal(isVideoPlaybackUrl('http://localhost:8080/videoplayback?itag=140'), true);

  assert.equal(isVideoPlaybackUrl('https://example.com/?q=videoplayback'), false);
  assert.equal(isVideoPlaybackUrl('https://drive.google.com/drive/my-drive#videoplayback'), false);
  assert.equal(isVideoPlaybackUrl('https://example.com/videoplayback-help'), false);
  assert.equal(isVideoPlaybackUrl('blob:https://youtube.googleapis.com/videoplayback'), false);
  assert.equal(isVideoPlaybackUrl('chrome-extension://abc/videoplayback'), false);
  assert.equal(isVideoPlaybackUrl('not a url'), false);
  assert.equal(isVideoPlaybackUrl(null), false);
});

test('isHttpUrl accepts only http and https protocols', () => {
  assert.equal(isHttpUrl('https://example.com/file'), true);
  assert.equal(isHttpUrl('http://example.com/file'), true);
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('data:text/plain,hi'), false);
  assert.equal(isHttpUrl('file:///etc/passwd'), false);
  assert.equal(isHttpUrl(''), false);
});

test('cleanPlaybackURL strips only range/bytestart/byteend and preserves trailing signed params verbatim', () => {
  const middleRange =
    'https://rr1.googlevideo.com/videoplayback?expire=1700000000&mime=video%2Fmp4&range=0-524287&sig=A%2FB%3D&pot=xyz%2B1';
  assert.deepEqual(cleanPlaybackURL(middleRange), {
    url: 'https://rr1.googlevideo.com/videoplayback?expire=1700000000&mime=video%2Fmp4&sig=A%2FB%3D&pot=xyz%2B1',
    removedParams: ['range'],
    changed: true
  });

  // First query param (?range=...)
  assert.deepEqual(
    cleanPlaybackURL('https://rr1.googlevideo.com/videoplayback?range=0-100&mime=audio/mp4&sig=abc'),
    {
      url: 'https://rr1.googlevideo.com/videoplayback?mime=audio/mp4&sig=abc',
      removedParams: ['range'],
      changed: true
    }
  );

  // Last query param (&range=...)
  assert.equal(
    cleanURL('https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=abc&range=100-200'),
    'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=abc'
  );

  // Only query param (?range=...) removes dangling '?'
  assert.equal(
    cleanURL('https://rr1.googlevideo.com/videoplayback?range=0-100'),
    'https://rr1.googlevideo.com/videoplayback'
  );

  // Preserves hash fragment
  assert.equal(
    cleanURL('https://rr1.googlevideo.com/videoplayback?mime=video/mp4&range=0-100&sig=abc#t=10'),
    'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=abc#t=10'
  );

  // Case-insensitive and duplicate range params
  assert.deepEqual(
    cleanPlaybackURL('https://rr1.googlevideo.com/videoplayback?Range=0-10&mime=video/mp4&range=11-20&sig=abc'),
    {
      url: 'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=abc',
      removedParams: ['range'],
      changed: true
    }
  );

  // Percent-encoded separator (range%3D0-100)
  assert.deepEqual(
    cleanPlaybackURL('https://rr1.googlevideo.com/videoplayback?mime=video%2Fmp4&range%3D0-100&sig=abc'),
    {
      url: 'https://rr1.googlevideo.com/videoplayback?mime=video%2Fmp4&sig=abc',
      removedParams: ['range'],
      changed: true
    }
  );

  // bytestart / byteend params
  assert.deepEqual(
    cleanPlaybackURL('https://rr1.googlevideo.com/videoplayback?mime=video/mp4&bytestart=0&byteend=9999&sig=abc'),
    {
      url: 'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=abc',
      removedParams: ['bytestart', 'byteend'],
      changed: true
    }
  );
});

test('cleanPlaybackURL does not corrupt unrelated params, nested values, or signed params', () => {
  const similarNames =
    'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&xrange=1&range_id=2&sig=abc';
  assert.deepEqual(cleanPlaybackURL(similarNames), {
    url: similarNames,
    removedParams: [],
    changed: false
  });

  const nestedInValue =
    'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&redir=https%3A%2F%2Fexample.com%2Fv%3Frange%3D0-9&sig=abc';
  assert.deepEqual(cleanPlaybackURL(nestedInValue), {
    url: nestedInValue,
    removedParams: [],
    changed: false
  });

  const signedRange =
    'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sparams=expire%2Cmime%2Crange&range=0-100&sig=abc';
  assert.deepEqual(cleanPlaybackURL(signedRange), {
    url: signedRange,
    removedParams: [],
    changed: false
  });

  const noQuery = 'https://rr1.googlevideo.com/videoplayback';
  assert.deepEqual(cleanPlaybackURL(noQuery), {
    url: noQuery,
    removedParams: [],
    changed: false
  });

  assert.deepEqual(cleanPlaybackURL(null), {
    url: null,
    removedParams: [],
    changed: false
  });

  // Malformed percent encoding does not throw
  const malformed =
    'https://rr1.googlevideo.com/videoplayback?bad=%E0%A4%A&range=0-10&sig=ok';
  assert.equal(
    cleanURL(malformed),
    'https://rr1.googlevideo.com/videoplayback?bad=%E0%A4%A&sig=ok'
  );
});

test('classifyPlaybackStream detects plain, encoded, uppercase, and parameterized mime types', () => {
  const video = classifyPlaybackStream(
    'https://rr1.googlevideo.com/videoplayback?mime=video%2Fwebm&itag=248&range=0-100'
  );
  assert.equal(video.kind, 'video');
  assert.equal(video.source, 'mime');
  assert.equal(video.mimeType, 'video/webm');
  assert.equal(video.extension, 'webm');
  assert.equal(video.hasRangeParam, true);
  assert.deepEqual(video.rangeParams, ['range']);

  const audioEncoded = classifyPlaybackStream(
    'https://rr1.googlevideo.com/videoplayback?mime%3Daudio%252Fmp4&itag=140'
  );
  assert.equal(audioEncoded.kind, 'audio');
  assert.equal(audioEncoded.source, 'mime');
  assert.equal(audioEncoded.mimeType, 'audio/mp4');
  assert.equal(audioEncoded.extension, 'mp4');

  const upperWithCodecs = classifyPlaybackStream(
    'https://rr1.googlevideo.com/videoplayback?MIME=AUDIO%2FWEBM%3B%20codecs%3D%22opus%22'
  );
  assert.equal(upperWithCodecs.kind, 'audio');
  assert.equal(upperWithCodecs.source, 'mime');
  assert.equal(upperWithCodecs.mimeType, 'audio/webm');
  assert.equal(upperWithCodecs.extension, 'webm');

  // Must not false-match another param name ending in mime
  const fakeMime = classifyPlaybackStream(
    'https://rr1.googlevideo.com/videoplayback?x-mime=audio/mp4'
  );
  assert.equal(fakeMime.kind, 'unknown');
  assert.equal(fakeMime.source, 'none');

  // Must not false-match mime=audio inside another param value
  const nestedMime = classifyPlaybackStream(
    'https://rr1.googlevideo.com/videoplayback?note=mime=audio/mp4'
  );
  assert.equal(nestedMime.kind, 'unknown');
  assert.equal(nestedMime.source, 'none');
});

test('classifyPlaybackStream falls back to itag when mime is absent', () => {
  const audioItag = classifyPlaybackStream('https://rr1.googlevideo.com/videoplayback?itag=251&sig=abc');
  assert.equal(audioItag.kind, 'audio');
  assert.equal(audioItag.source, 'itag');
  assert.equal(audioItag.itag, 251);
  assert.equal(audioItag.extension, 'webm');

  const videoItag = classifyPlaybackStream('https://rr1.googlevideo.com/videoplayback?itag=137&sig=abc');
  assert.equal(videoItag.kind, 'video');
  assert.equal(videoItag.source, 'itag');
  assert.equal(videoItag.itag, 137);
  assert.equal(videoItag.extension, 'mp4');

  const muxedItag = classifyPlaybackStream('https://rr1.googlevideo.com/videoplayback?itag=18&sig=abc');
  assert.equal(muxedItag.kind, 'muxed');
  assert.equal(muxedItag.source, 'itag');
  assert.equal(muxedItag.itag, 18);
  assert.equal(muxedItag.extension, 'mp4');
});

test('classifyPlaybackStream detects sabr and ump flags accurately', () => {
  const sabr = classifyPlaybackStream('https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sabr=1&ump=1');
  assert.equal(sabr.isSabr, true);
  assert.equal(sabr.isUmp, true);

  const disabled = classifyPlaybackStream('https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sabr=0&ump=false');
  assert.equal(disabled.isSabr, false);
  assert.equal(disabled.isUmp, false);
});

test('sanitizeFilename and buildDownloadFilename guard against traversal and Windows reserved names', () => {
  assert.equal(sanitizeFilename('../../secret/file:name?.mp4'), 'secret_file_name_.mp4');
  assert.equal(sanitizeFilename('CON'), 'CON_file');
  assert.equal(sanitizeFilename('   ...   '), 'gdrive-video');
  assert.equal(sanitizeFilename('lecture.part1'), 'lecture.part1');
  assert.equal(buildDownloadFilename('my video', 'video', 'webm'), 'my_video_video.webm');
  assert.equal(buildDownloadFilename('my video', 'audio', 'mp4'), 'my_video_audio.mp4');
  assert.equal(buildDownloadFilename('my video', 'video', '../exe'), 'my_video_video.mp4');
});

test('getRedactedDiagnostic strips all query parameter values and secrets', () => {
  const secretUrl = 'https://rr1.googlevideo.com/videoplayback?mime=video/mp4&sig=SUPER_SECRET&pot=TOP_SECRET&range=0-10';
  const diag = getRedactedDiagnostic(secretUrl, { method: 'post', hadRangeHeader: true });
  assert.equal(diag.host, 'rr1.googlevideo.com');
  assert.equal(diag.path, '/videoplayback');
  assert.equal(diag.method, 'POST');
  assert.equal(diag.hadRangeHeader, true);
  assert.deepEqual(diag.paramKeys, ['mime', 'sig', 'pot', 'range']);
  assert.equal(JSON.stringify(diag).includes('SUPER_SECRET'), false);
  assert.equal(JSON.stringify(diag).includes('TOP_SECRET'), false);
});

test('local signature lists protect byte fields and preserve empty query segments', () => {
  const base = 'https://rr.googlevideo.com/videoplayback?';
  assert.equal(cleanURL(base + 'lsparams=foo%2Cbytestart&bytestart=5&&range=5-10&sig=a+b%2F'),
    base + 'lsparams=foo%2Cbytestart&bytestart=5&&sig=a+b%2F');
  assert.equal(sanitizeFilename('CON.recording'), 'CON_file.recording');
});

test('diagnostics omit untrusted paths, arbitrary keys and malformed MIME values', () => {
  const diag = getRedactedDiagnostic('https://rr.googlevideo.com/private/videoplayback?private=1&mime=audio/private');
  assert.doesNotMatch(JSON.stringify(diag), /private/);
});

test('Drive links keep file identity and resource keys but discard tracking parameters', () => {
  const { parseDriveLink } = require('../stream-utils.js');
  for (const path of ['file/d/A_b-1/view', 'file/d/A_b-1/preview', 'open?id=A_b-1']) {
    const link = 'https://drive.google.com/' + path + (path.includes('?') ? '&' : '?');
    assert.deepEqual(parseDriveLink(link + 'usp=sharing&resourcekey=0-x#extra'), {
      fileId: 'A_b-1', url: 'https://drive.google.com/file/d/A_b-1/view?resourcekey=0-x'
    });
  }
  for (const input of ['https://drive.google.com.evil.org/file/d/A/view', 'http://drive.google.com/open?id=abc',
    'javascript:alert(1)', 'https://drive.google.com/drive/folders/xyz', 'https://drive.google.com/open?id=x%2Fy',
    'https://user@drive.google.com/file/d/id/view']) assert.equal(parseDriveLink(input), null);
});

test('custom permissions are exact HTTPS hosts, excluding built-ins and sensitive URL fields', () => {
  const { hostPattern, customOrigins } = require('../stream-utils.js');
  const defaults = require('../manifest.json').host_permissions;
  const grant = 'https://cdn.example.org/*';
  assert.equal(hostPattern(' CDN.Example.org '), grant);
  assert.equal(hostPattern('https://cdn.example.org/videoplayback?sig=PRIVATE#fragment'), grant);
  for (const input of ['*.example.org', 'http://example.org', 'localhost', '192.168.0.1',
    'https://a:b@example.org', 'https://cdn.example.org:3000', '<all_urls>', '']) {
    assert.equal(hostPattern(input), null, input);
  }
  assert.deepEqual(customOrigins([...defaults, 'https://rr.googlevideo.com/*', 'https://*/*', grant], defaults), [grant]);
});

test('Drive links keep a numeric account index from the path or authuser', () => {
  const { parseDriveLink } = require('../stream-utils.js');
  const view = 'https://drive.google.com/file/d/A_b-1/view';
  assert.equal(parseDriveLink('https://drive.google.com/file/u/1/d/A_b-1/preview?usp=sharing').url, view + '?authuser=1');
  assert.equal(parseDriveLink('https://drive.google.com/open?id=A_b-1&authuser=2&resourcekey=0-x').url,
    view + '?resourcekey=0-x&authuser=2');
  for (const account of ['me@example.org', '1x', '-1', '123']) {
    assert.equal(parseDriveLink(view + '?authuser=' + encodeURIComponent(account)).url, view);
  }
});
