# Google Drive Downloader Chrome Extension

> [!WARNING]
> **Legal Disclaimer:** This tool is provided strictly for educational purposes and personal use. Users are entirely responsible for ensuring they have the legal right to download any content and must comply with Google Drive's Terms of Service. The creator of this repository assumes no liability for how this tool is used, nor any consequences resulting from its use.

**Version 1.6.0** · Download [gdrive-video-downloader-v1.6.0.zip](https://github.com/salauddinn/gdrive-video-downloader/releases/download/v1.6.0/gdrive-video-downloader-v1.6.0.zip)

## New in 1.6.0

- **Download from a Drive link** accepts HTTPS Drive file links such as `https://drive.google.com/file/d/FILE_ID/view` and `https://drive.google.com/open?id=FILE_ID`. Links for a second Google account keep their `/u/N/` or `authuser` account number. Press **Download** to open the file in a new tab. The extension looks for Drive’s enabled Download button for up to 15 seconds and clicks it once. Complete any Drive prompts. If you need to sign in or the control is unavailable, use the opened tab. Folder links and non-Drive URLs are rejected. The extension finds the button by its English label, so use the opened tab if Drive is in another language.
- **Streaming domains** lets you add a trusted HTTPS media hostname. Paste a domain or URL, select **Add domain**, and review the exact host in Chrome’s permission prompt. The setting discards paths and query strings. Select **Remove** to revoke one grant or **Restore defaults** to remove all custom grants. Built-in hosts remain available. Chrome needs access to both the media host and the frame that plays it. If capture still fails after you add a media host, also add the player frame’s host.

## Overview

Play a video in Google Drive to see the available download options. For framed playback, **Download original** uses Drive’s own control and requires the owner to allow downloads. When separate tracks are available, you can save them individually and merge them with FFmpeg.

## Features

- Automatically detects video and audio streams when playing Google Drive videos
- Shows `DRV` for original downloads and `ON` for detected streams
- Simple one-click download interface
- Preserves original filenames from Google Drive

## Security & Privacy Notice

The extension observes HTTPS playback requests on Drive, the embedded player and Google media hosts, plus any custom hosts you approve. It checks that the top-level tab is on Drive before saving a stream. It stores the latest stream URLs, filename and preferences locally. Use **Clear Streams** to remove saved links. Treat copied links as sensitive because they can contain temporary access tokens.

## Installation

1. Extract the release ZIP into a permanent folder. For an existing installation, follow the [update steps](INSTALLATION.md#updating-the-extension).
2. Open Chrome and navigate to `chrome://extensions/`
3. Enable "Developer mode" using the toggle in the top right
4. Click "Load unpacked"
5. Select the folder containing this extension
6. The extension icon should appear in your Chrome toolbar

## Extension Icons

The extension icons (`icon16.png`, `icon48.png`, and `icon128.png`) are already included in the `icons/` directory. You can replace them with custom PNGs of the same dimensions if desired.

## Usage

### Step 1: Open Google Drive Video

1. Navigate to Google Drive
2. Open a video file that you want to download
3. Play the video for a few seconds

### Step 2: Choose the available download

For POST, UMP or SABR previews, the **DRV** badge indicates original-file mode. Click **Download original** to use the visible, enabled Drive download control. Complete any confirmation in Drive and check Chrome downloads. This saves the original file as supplied by Drive and does not split tracks. If the button is unavailable, open the file directly in Drive and check permissions. Localized or changed controls may require using Drive directly.

For separate GET streams follow these steps.

1. Click the extension icon in your Chrome toolbar
2. Wait for the video and audio streams to be detected (green indicators)
3. Click **Download** beside **Video Stream** to download the video stream
4. Click **Download** beside **Audio Stream** to download the audio stream
5. Both files will be saved to your Downloads folder

### Step 3: Merge with FFmpeg

After downloading both streams, use FFmpeg to merge them:

```bash
ffmpeg -i filename_video.mp4 -i filename_audio.mp4 -c copy filename_merged.mp4
```

Or use your existing batch script for merging.

## Extension Interface

The extension popup shows:

- **Filename**: Extracted from the Google Drive file name
- **Last Detected**: Timestamp of when streams were last captured
- **Video Stream**: Status and download button for video
- **Audio Stream**: Status and download button for audio
- **Refresh Status**: Manually refresh the stream status
- **Clear Streams**: Clear cached stream URLs
- **Debug Info**: Toggle to show detailed diagnostics
  - Service worker status
  - Network requests monitored
  - Streams captured count
  - Last activity timestamp
  - Test connection button

## How It Works

This extension uses a **network-based detection strategy** for maximum reliability:

1. **Content Script**:
   - Detects when the Google Drive video player opens
   - Extracts the filename from the page
   - Pings the service worker to ensure it's active

2. **Background Service Worker**:
   - Checks the built-in hosts and exact optional domain permissions
   - Filters and intercepts only HTTPS requests whose path ends in `/videoplayback`
   - Classifies streams using `mime` (including URL-encoded `mime%3D` and uppercase variants) with an `itag` fallback when `mime` is absent
   - Automatically strips unsigned `range`, `bytestart`, and `byteend` query parameters without dropping trailing signed parameters
   - Ignores `OPTIONS`/`HEAD` requests and offers Drive’s original download for `POST` or `sabr`/`ump` streams
   - Serializes storage writes so concurrent video/audio requests do not overwrite each other

3. **Network Monitoring**:
   - Tracks `videoplayback` requests seen, ignored non-GET requests, and whether an HTTP `Range` header was sent (read-only)
   - Live statistics display in popup (updates every 2 seconds)
   - Redacted metadata logging in debug mode (parameter names only, never signatures/tokens)
   - Permission verification on startup

4. **Popup Interface**:
   - Displays captured stream status with visual indicators
   - Shows live network monitoring statistics
   - Provides download, copy, and open controls
   - Comprehensive debug panel for troubleshooting

5. **Chrome Downloads API**:
   - Handles secure file downloads
   - Saves files with descriptive names
   - Reports interrupted extension downloads in Debug Info

## Troubleshooting

### Quick Diagnostics

The extension now includes comprehensive diagnostic tools:

1. **Open the extension popup**
2. **Click "Show Debug"** to see:
   - Service worker status (should be "Active")
   - Total network requests monitored
   - Number of streams captured
   - Last activity timestamp
3. **Click "Test Connection"** to verify the background service is responsive

### Detailed Troubleshooting

For comprehensive troubleshooting steps, see **[DIAGNOSTICS.md](DIAGNOSTICS.md)**.

The extension now includes extensive console logging:
- Open Chrome DevTools (F12) on the Google Drive page
- Look for messages prefixed with `[GDrive Content]`, `[GDrive SW]`, or `[Popup]`
- These logs will tell you exactly what the extension is doing

### Common Issues

**Streams Not Detected**
- Make sure you **PLAY the video** (not just open the file)
- Wait 3-5 seconds after playing
- Check Debug Info - "Total Requests" should be increasing
- See [DIAGNOSTICS.md](DIAGNOSTICS.md) for detailed steps

**Download Fails**
- Stream URLs expire after some time, capture fresh streams
- Make sure Chrome has permission to download files
- Check your Downloads folder for existing files with the same name

**Extension Not Working**
- Open Debug Info and check service worker status
- Click "Test Connection" to verify communication
- Check console logs for error messages
- See [DIAGNOSTICS.md](DIAGNOSTICS.md) for complete diagnostic procedure

**Buttons Stay Disabled**
- This means streams haven't been captured yet
- Make sure you're **playing the video**, not just viewing the file
- Check the console logs to see what's happening
- Open Debug Info to see request counts

## Known Issues

- The popup keeps one stream pair. Play one video at a time and clear old streams before switching files. A muxed file can already contain audio.
- To avoid mixing files, a change in playback ID clears the previous tracks. If only one track has an ID, the popup keeps only the latest track.
- Some previews use POST, framed SABR/UMP data or signed byte ranges. A normal download may fail or save only part of the file. Check duration and playback after Chrome finishes.
- Custom domains only support HTTPS playback requests in Drive tabs. They do not give access to files or enable downloads from other websites.

## Permissions Explained

- **webRequest** observes media requests without changing them.
- **downloads** starts downloads and checks interruptions.
- **storage** saves stream links and preferences locally.
- **Host access** covers `drive.google.com`, `youtube.googleapis.com`, `*.c.drive.google.com`, `*.googlevideo.com` and `*.googleusercontent.com` over HTTPS.
- **Optional host access** lets Chrome grant individual HTTPS hosts at your request. No additional sites are granted at installation.

## Development

- See [SECURITY.md](SECURITY.md) for vulnerability reporting and the permission/privacy model.

### Files Structure

```
gdrive-video-downloader/
├── manifest.json       # Extension configuration
├── stream-utils.js     # Pure URL parsing, classification, cleaning & filename helpers
├── background.js       # Service worker for network interception
├── content.js          # Script that runs on Google Drive pages
├── popup.html          # Extension popup interface
├── popup.js            # Popup logic and event handlers
├── popup.css           # Popup styling
├── icons/              # Extension icons (16, 48, 128 px)
├── tests/              # Zero-dependency Node unit tests (node --test)
├── SECURITY.md         # Security policy and privacy model
└── README.md           # This file
```

### Testing

Run the offline unit tests with Node.js (no `npm install` needed):

```bash
node --test
```

For manual browser testing:

1. Load the extension in Chrome
2. Open a Google Drive video
3. Play the video
4. Open the extension popup
5. Verify streams are detected
6. Test download functionality

## License

See LICENSE file for details.

## Notes

- This tool is for personal use with your own Google Drive files
- Respect copyright and terms of service
- Stream URLs are temporary and will expire
