export async function grabRecordingFrame(stream: MediaStream) {
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState !== 'live') return undefined;

  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = new MediaStream([track]);
  let timeout: number | undefined;
  try {
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error('视频帧等待超时')), 1500);
      }),
    ]);
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
      return undefined;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(video, 0, 0);
    const original = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return original ? { original, width: canvas.width, height: canvas.height } : undefined;
  } catch {
    return undefined;
  } finally {
    window.clearTimeout(timeout);
    video.pause();
    video.srcObject = null;
  }
}
