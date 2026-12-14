# Vendored QR renderer

- Library: `qrcode` 1.4.4 (MIT, see LICENSE-qrcode.txt), browser build `build/qrcode.min.js`
- Source: `npm pack qrcode@1.4.4`, file `package/build/qrcode.min.js`
- sha256: `0e1769a0feb8c5c87f16bcfc0a2050135d9e9f9e4d5fe46194f19183a2969b9b`
- Why vendored: the `qrcode@1.5.3` tarball ships no `build/` folder, so the jsdelivr URL the old app uses returns 404. Serving it from the same origin also removes a third-party script from a page that carries a private link.
- API used: `window.QRCode.toDataURL(text, options)` returns a Promise.
