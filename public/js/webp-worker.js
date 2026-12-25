// Reads a scan's images away from the page's own thread, so the picture and the loading bar keep moving.
import { readWebP } from './webp-lossless.js';

self.onmessage = ({ data: { id, bytes } }) => {
    try {
        const image = readWebP(bytes);
        self.postMessage({ id, image }, image ? [image.data.buffer] : []);
    } catch (err) {
        self.postMessage({ id, error: String(err?.message ?? err) });
    }
};
