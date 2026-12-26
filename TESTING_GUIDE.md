# Testing Google Drive Downloader

## Offline checks

Run `node --test` with Node.js 22. Tests use synthetic URLs and mocked Chrome APIs. They cannot establish whether a live Drive server will serve a complete file.

## Chrome verification for issue #1

1. Load this directory unpacked at `chrome://extensions/`. Reload the extension and the Drive tab after updates. Check access to the hosts in the manifest.
2. Select **Clear Streams**. Play a video you own in Drive preview for at least ten seconds. Include a preview using the `youtube.googleapis.com/embed/` iframe if available.
3. Open **Show Debug** and expand **Last playback request**. Check the method, MIME or itag, and Range flag. Compare these with DevTools Network filtered to `videoplayback`. Keep URLs private.
4. For a supported GET, check the badge and enabled buttons. A muxed stream may already include sound. Test **Open**, **Copy** and **Download** for each available stream. Clear the clipboard afterwards.
5. Verify completion in `chrome://downloads/`. Check the filename, play the file and seek near the end. Compare duration with the original. A download starting does not prove the file is complete.
6. Clear streams, play a second video and verify the old links are gone. Check that playback on unrelated sites does not populate the popup.
7. On POST/UMP or SABR previews verify the DRV badge and **Download original**. Confirm the file matches the original duration and tracks and seeks near the end. Check that a disabled or missing Drive control and a navigated tab cannot initiate a download.

Report only redacted diagnostics, versions and error codes.
