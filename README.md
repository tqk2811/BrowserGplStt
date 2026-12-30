# BrowserGplStt

A web page to try small speech recognition models that run entirely in the browser. Pick a model, speak or open an
audio file, and watch the text, the speed, the lag and (given a reference text) the word error rate. Audio never leaves
the page: the server only sends files, and the content security policy allows no other connection. The interface is in
Vietnamese, and so is the recognized language for now.

Other pages can embed the lab in an iframe and stream audio to it.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). The project distributes [TinyASR](https://github.com/dkaraush/tinyasr),
whose code and models are under that license. The other models and libraries keep their own licenses, listed
with their sources in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md); the page shows them too. Whoever hosts the page passes these files on, so set `sourceUrl` in
`src/public/config.json` to where the source of your copy can be had.

## Run it

Needs Node.js 22 or newer.

```sh
cd src
npm run setup     # installs packages, downloads the models into public/ and checks their hashes
npm start         # http://localhost:8787
```

One model only: `npm install`, then `node scripts/fetch-assets.mjs --only tinyasr-vi`.

`PORT`, `HOST` (default `127.0.0.1`) and `ASR_CONFIG` (another `config.json`) are read from the environment. A
microphone needs `https` or `localhost`. Any other server has to send the headers that `src/serve.mjs` sends; without
them the engines run on one thread, and models that need isolation cannot be chosen.

## Embed it

Add the origin of your page to `allowedParentOrigins` in `src/public/config.json`, and put
`<iframe src="https://lab.example/embed.html">` on the page. The messages are described in
[docs/EmbedProtocol.md](docs/EmbedProtocol.md), and [src/embed-demo/demo.js](src/embed-demo/demo.js) is a complete
parent page. To see it work:

```sh
npm run start:embed-demo    # http://localhost:8788 embeds http://localhost:8787
```

The embedding page needs no special headers. The frame isolates itself with `Document-Isolation-Policy` (tested in
Chrome 159); a browser without it runs the engines on one thread.

## Publish it on IIS

1. On the server, once, as Administrator: `src/scripts/setup-iis.ps1 -HostName stt.example.com` creates the site.
   `-LikeSite <name>` copies the bindings and certificate of another site. It needs Web Deploy with its service (WMSVC).
2. Copy `src/deploy.example.json` to `src/deploy.local.json` and fill it in. Files named `deploy.local.*` are not in git.
3. `src/scripts/deploy.ps1` (Windows PowerShell 5.1; `-WhatIf` for a dry run) checks the chosen models, downloads what is
   missing, asks once for the Web Deploy password (kept encrypted, in the format of Visual Studio's `.pubxml.user`), builds `src/dist` with its `web.config`, and sends what has changed. The models are served by your own site.

`node scripts/build-site.mjs` only builds the folder. Without `models` in the configuration it takes all but the largest.

A published site downloads a model only when it is used, and keeps it in the browser (Cache Storage) by its hash, so it is
downloaded again only when it has changed.

## Test it

```sh
npm test                                          # unit tests
npm run test:browser -- --model tinyasr-vi        # word error rate and speed in headless Chrome
npm run test:browser -- --embed --ui              # the embed protocol and the page itself
npm run test:browser -- --mic                     # recording, from Chrome's fake microphone
```

The browser tests need Chrome and recordings in `src/tests/samples` (not in the repository) with a `manifest.json` of
`[{ "file": "a.wav", "text": "what is said" }]`. Results and screenshots go to `src/tests/results`.
