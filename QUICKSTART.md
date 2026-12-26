# Quick Start Guide

Download [gdrive-video-downloader-v1.6.0.zip](https://github.com/salauddinn/gdrive-video-downloader/releases/download/v1.6.0/gdrive-video-downloader-v1.6.0.zip) and extract it into a permanent folder.

## 1. Install the Extension

1. Open Chrome and go to `chrome://extensions/`
2. Enable "Developer mode" (top right)
3. Click "Load unpacked" and select this folder (icons are already included in `icons/`)
4. Pin the extension to your toolbar

## 2. Download a Video

1. Go to Google Drive and open a video
2. Play the video for 3-5 seconds
3. Click the extension icon in your toolbar
4. With **DRV**, click **Download original** and complete any Drive prompts. This requires an enabled Drive download control.
5. With **ON**, click **Download** beside each available track.
6. Check completion in `chrome://downloads/`.

## 3. Merge only if you downloaded separate tracks

Use FFmpeg to combine the video and audio:

```bash
ffmpeg -i filename_video.mp4 -i filename_audio.mp4 -c copy filename_merged.mp4
```

Done! You now have the complete video file.

## Common Issues

**Streams not detected?**
- Play the video for at least 5 seconds
- Refresh the Google Drive page and try again

**Download button disabled?**
- For **DRV**, check that Drive allows downloads. For separate tracks, look for a green indicator.
- Try clicking "Refresh Status" in the extension

**Files not merging?**
- Make sure you have FFmpeg installed
- Verify both video and audio files downloaded successfully
- Check that file names match in your FFmpeg command

## Tips

- The extension remembers captured streams between browser sessions
- Clear streams before switching videos. Some previews provide a single file with audio included.
- Use descriptive filenames in Google Drive for easier organization
- Stream URLs expire after some time, download soon after capturing

## Need More Help?

See the full README.md for detailed documentation and troubleshooting.
