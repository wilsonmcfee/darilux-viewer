// Makes this browser unpack images the way Safari 27.3 does on an iPhone: every colour comes back multiplied by its
// opacity. For checking that public/js/scan-images.js notices and puts it right. In the console, before going in:
//
//   const { darken } = await import('./phone-test/darken.js');  darken()
export function darken() {
    const real = window.createImageBitmap.bind(window), gl = document.createElement('canvas').getContext('webgl2'), seen = { images: 0 };
    window.createImageBitmap = async (source, ...rest) => {
        const image = await real(source, ...rest);
        if (!(source instanceof Blob)) return image;
        seen.images++;
        const { width: w, height: h } = image, t = gl.createTexture(), f = gl.createFramebuffer(), px = new Uint8ClampedArray(w * h * 4);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.deleteFramebuffer(f); gl.deleteTexture(t);
        for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) px[i + c] = Math.round(px[i + c] * px[i + 3] / 255);
        return real(new ImageData(px, w, h), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    };
    return seen;
}
