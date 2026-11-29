---
"@avrik-ai/core-platform": minor
---

Security: console pages are served with a Content-Security-Policy. Each request gets a nonce; a page runs only the
console's own scripts, loads styles, images and fonts from the console, sends requests only to it, and can't be framed
or post a form to another site. Script that reaches a page some other way no longer runs.

This changes what a product's pages may do in the browser. A module that calls another origin from the browser,
loads a script or an image from one, or frames one, must name it in `createConsole({ contentSecurityPolicy: {
connectSrc, scriptSrc, imgSrc, fontSrc, styleSrc, frameSrc, formAction } })`. A script a module adds itself takes the
request's nonce, from the `x-nonce` request header. `contentSecurityPolicy: false` sends no policy, for a product
that sets its own (docs/console.md).
