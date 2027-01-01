/**
 * @file test/code-libraries-media.test.js
 * @module test/code-libraries-media
 * @purpose The media library in Code Mode: the agents of the house see the frames of GIF,
 *          WebP, APNG and JPEG XL as ready data URLs through the WebCodecs-backed facade.
 * @depends node:test, node:assert, shared/code-mode, shared/code-libraries, shared/media-apng,
 *          shared/media-jxl
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

import { createLibraryBridge, LIBRARY_NAMES } from '@u2ai/shared/code-libraries';
import { runCodeModeWorker } from '@u2ai/shared/code-mode';
import { writeApng } from '@u2ai/shared/media-apng';
import { jxlEncodeAnimation } from '@u2ai/shared/media-jxl';

async function solids(value1, value2, width = 8, height = 8) {
    const one = Buffer.alloc(width * height * 4, value1);
    const two = Buffer.alloc(width * height * 4, value2);
    const png1 = await sharp(one, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const png2 = await sharp(two, { raw: { width, height, channels: 4 } }).png().toBuffer();
    return { width, height, one, two, png1, png2 };
}

test('the catalogue of the agents names the media library and its operations', async () => {
    assert.ok(LIBRARY_NAMES.includes('media'));
    const bridge = createLibraryBridge({});
    const catalog = await bridge.catalog();
    const media = catalog.find((entry) => entry.name === 'media');
    assert.ok(media);
    assert.equal(media.available, true);
    assert.equal(media.plain, true);
    for (const operation of ['decode', 'info', 'frames', 'encode']) {
        assert.ok(media.operations.includes(operation), `media.${operation} is in the catalogue`);
    }
});

test('a program reads the frames of GIF, WebP, APNG and JPEG XL and answers with data URLs', async () => {
    const { width, height, one, two, png1, png2 } = await solids(200, 100);
    const gif = await sharp([png1, png2], { join: { across: 1, animated: true } })
        .gif({ loop: 0, delay: [120, 80] })
        .toBuffer();
    const webp = await sharp([png1, png2], { join: { across: 1, animated: true } })
        .webp({ delay: [120, 80] })
        .toBuffer();
    const apng = await writeApng({
        frames: [one, two],
        width,
        height,
        delays: [120, 80],
        loop: 0,
    });
    assert.equal(apng.ok, true, apng.error ?? 'APNG is written');
    const jxl = await jxlEncodeAnimation({
        width,
        height,
        loops: 0,
        frames: [{ data: one, duration: 120 }, { data: two, duration: 80 }],
    });
    const sources = [
        ['gif', gif.toString('base64')],
        ['webp', webp.toString('base64')],
        ['apng', apng.bytes],
        ['jxl', jxl.toString('base64')],
    ];
    for (const [name, base64] of sources) {
        const code = `
            const frames = await library.call('media.frames', [{ media: '${base64}' }]);
            const decoded = await library.call('media.decode', [{ image: '${base64}' }]);
            return {
                ok: frames.ok,
                count: frames.frames,
                images: frames.images.length,
                width: frames.images[0]?.width ?? 0,
                height: frames.images[0]?.height ?? 0,
                png: Boolean(frames.images[0]?.png),
                dataUrl: String(frames.images[0]?.dataUrl ?? '').slice(0, 22),
                decodedUrl: String(decoded.dataUrl ?? '').slice(0, 22),
            };
        `;
        const report = await runCodeModeWorker({
            spec: { code, tools: [] },
            onCall: async () => '',
        });
        assert.equal(report.ok, true, `${name}: ${report.error}`);
        assert.equal(report.value.ok, true, `${name}: frames came back`);
        assert.ok(report.value.count >= 2, `${name}: at least two frames`);
        assert.ok(report.value.images >= 2, `${name}: the frames are decoded`);
        assert.equal(report.value.width, width, `${name}: width`);
        assert.equal(report.value.height, height, `${name}: height`);
        assert.equal(report.value.png, true, `${name}: every frame carries png`);
        assert.equal(report.value.dataUrl, 'data:image/png;base64,', `${name}: every frame carries a data URL`);
        assert.equal(report.value.decodedUrl, 'data:image/png;base64,', `${name}: decode carries a data URL`);
    }
});

test('a program reads the frames of a WebM video and answers with data URLs', async () => {
    // A four-by-four VP8 WebM with two frames: the red level changes from 200 to 40.
    const webm = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIiEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEgTbuMU6uEHFO7a1OsggH77AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAaQAAAAAAABZUrmvFrgEAAAAAAAA814EBc8WIE0DFSlTEdaKcgQAitZyDdW5kiIEAhoVWX1ZQOIOBAeCGsIEEuoEEVe6BAOwBAAAAAAAAAgAAElTDZ9dzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3OyY8CLY8WIE0DFSlTEdaJnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjIwMDAwMDAwMAAfQ7Z1+ueBAKO8gQAAgPACAJ0BKgQABAAARwiFhYiFhIgCAgJ1qgP4A/oCDU0YAP75Ns//ln7B3t3/LQv/3ulekNUX/eyQo7eBAGSAcAIAnQEqBAAEAABHCIWFiIWEiAICAnWqAgy9zgD+/tBUP/vqp/76qf++qn/fVTw2qsloHFO7a6K7j7OBALeK94EB8YIBfPCBA7uPs4Fkt4r3gQHxggF88IFB';
    const report = await runCodeModeWorker({
        spec: {
            code: `
                const frames = await library.call('media.frames', [{ media: '${webm}', count: 2 }]);
                const info = await library.call('media.info', [{ media: '${webm}' }]);
                return {
                    ok: frames.ok,
                    count: frames.frames,
                    images: frames.images.length,
                    width: frames.images[0]?.width ?? 0,
                    height: frames.images[0]?.height ?? 0,
                    dataUrl: String(frames.images[0]?.dataUrl ?? '').slice(0, 22),
                    mime: info.mime,
                    duration: info.duration,
                };
            `,
            tools: [],
        },
        onCall: async () => '',
    });
    assert.equal(report.ok, true, report.error);
    assert.equal(report.value.ok, true);
    assert.equal(report.value.count, 2);
    assert.equal(report.value.images, 2);
    assert.equal(report.value.width, 4);
    assert.equal(report.value.height, 4);
    assert.equal(report.value.dataUrl, 'data:image/png;base64,');
    assert.equal(report.value.mime, 'video/webm');
    assert.equal(report.value.duration, 200);
});

