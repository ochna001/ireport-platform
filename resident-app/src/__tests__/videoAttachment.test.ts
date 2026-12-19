import { videoAttachmentFromAsset, MAX_VIDEO_BYTES } from '../../lib/videoAttachment';

const clip = { uri: 'file:///clip.mp4', width: 640, height: 480, duration: 10000, fileSize: 1000, mimeType: 'video/mp4' };

describe('short video attachment validation', () => {
  it('accepts a 10-second MP4 with a stable selection id', () => {
    const result = videoAttachmentFromAsset(clip);
    expect(result.durationMs).toBe(10000);
    expect(result.mimeType).toBe('video/mp4');
    expect(result.mediaId).toMatch(/^video_/);
  });
  it.each([null, 0, -1, 10001, NaN])('rejects invalid duration %s', (duration) => {
    expect(() => videoAttachmentFromAsset({ ...clip, duration })).toThrow();
  });
  it('rejects oversized videos', () => {
    expect(() => videoAttachmentFromAsset({ ...clip, fileSize: MAX_VIDEO_BYTES + 1 })).toThrow();
  });
  it('uses the supported QuickTime MIME for MOV', () => {
    expect(videoAttachmentFromAsset({ ...clip, uri: 'file:///clip.mov', mimeType: 'video/quicktime' }).mimeType).toBe('video/quicktime');
  });
  it('rejects unsupported containers', () => {
    expect(() => videoAttachmentFromAsset({ ...clip, uri: 'file:///clip.avi', mimeType: 'video/avi' })).toThrow();
  });
});
