// The size of the pictures as the page reads it from the stream (app/ui/video.js), against streams that ffmpeg makes, and
// what of a picture is the phone's screen.
const { execFileSync } = require('child_process'), assert = require('assert');
(async () => {
  const { pictureSize, codecString, screenPart } = await import('../app/ui/video.js');
  const make = (w, h, ...a) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=s=${w}x${h}:r=5:d=0.6`, ...a, '-'], { maxBuffer: 1 << 26 });
  let n = 0;
  for (const [w, h] of [[1180, 2556], [1080, 2400], [720, 1602], [2556, 1180], [1280, 720], [1206, 2622], [462, 1000]]) {
    for (const [codec, a] of [[1, ['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-profile:v', 'baseline', '-f', 'h264']], [1, ['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-profile:v', 'high', '-f', 'h264']],
      [1, ['-pix_fmt', 'yuv444p', '-c:v', 'libx264', '-f', 'h264']], [2, ['-pix_fmt', 'yuv420p', '-c:v', 'libx265', '-x265-params', 'log-level=none', '-f', 'hevc']],
      [2, ['-pix_fmt', 'yuv420p10le', '-c:v', 'libx265', '-x265-params', 'log-level=none:temporal-layers=3', '-f', 'hevc']]]) {
      const b = make(w, h, ...a); assert(codecString(codec, b)); assert.deepEqual(pictureSize(codec, b), [w, h], a.join(' ')); n++;
    }
  }
  console.log(`ok  the size of ${n} streams, H.264 and H.265`);
  assert.equal(pictureSize(1, new Uint8Array([0, 0, 0, 1, 0x67, 100])), null); assert.equal(pictureSize(2, new Uint8Array(9)), null); console.log('ok  a broken one has none');
  const s = { w: 1179, h: 2556 };
  assert.deepEqual(screenPart(1184, 2560, s), [1179, 2556]); assert.deepEqual(screenPart(2560, 1184, s), [2556, 1179]); assert.deepEqual(screenPart(1179, 2556, s), [1179, 2556]);
  assert.deepEqual(screenPart(1280, 2776, s), [1280, 2775]); assert.deepEqual(screenPart(592, 1280, s), [590, 1280]);
  assert.deepEqual(screenPart(1280, 720, s), [1280, 720]); assert.deepEqual(screenPart(500, 400, null), [500, 400]); console.log('ok  only the padding of the encoder is cut off');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
