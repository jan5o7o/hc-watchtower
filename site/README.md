# site — the front page

A single static page at **https://hc-watchtower.so7o.app**, published by GitHub
Pages from this directory. No build step, no dependencies, no framework: one
`index.html`, one `site.css`, one `app.js`, three vendored fonts, and two generated
files.

```bash
bun run site:serve     # http://127.0.0.1:5350
bun run site:themes    # regenerate the palettes from the app's theme engine
bun run site:check     # CI: fail if the generated files are stale
```

## Why it is not a docs site

The canonical docs are Markdown in [`../docs`](../docs), rendered by GitHub next to
the code they describe. A second copy on a website is a copy that rots. So this page
is a **front door**: what it is, the board, the 60-second demo, the install, the one
thing that surprises people (a machine needs *two* links), and links out.

## The themes are the app's

`themes.css` and `themes.json` are **generated** — `scripts/build-site.ts` imports
`apps/watchtower/src/lib/themes.ts` and `omarchy.ts` and writes one
`[data-theme='<id>']` block per scheme with the same token names the app sets. So:

- twenty curated schemes, ten dark and ten light, exactly as the app lists them;
- **the twenty-three-palette Omarchy shelf**, hidden behind the same easter egg —
  three taps on the word `theme` in the header;
- the app's own default palettes (`watchtower`, `watchtower light`, follow the
  system) listed before any scheme, because a scheme is an opt-in skin;
- the saved choice uses the app's own key and payload shape
  (`watchtower-theme-vars` → `{id, mode, vars}`), so the two cannot disagree about
  what "my theme" means.

Never edit `themes.css` or `themes.json` by hand; change a palette in the app and
run `bun run site:themes`. CI runs `site:check` first, so a stale copy fails the
build rather than shipping.

## Publishing

1. **Settings → Pages → Source: GitHub Actions** (this repo). The workflow is
   [`.github/workflows/pages.yml`](../.github/workflows/pages.yml); it runs on
   `main` when `site/**` changes, checks the palettes are current, uploads `site/`
   and deploys.
2. **DNS.** `site/CNAME` holds `hc-watchtower.so7o.app`, which GitHub reads to claim
   the domain. At the DNS provider, a `CNAME` record for `hc-watchtower` →
   `jan5o7o.github.io`, **DNS-only** (grey cloud) while GitHub issues the
   certificate; proxying it through a CDN before that step makes the ACME challenge
   fail. Once the certificate is live, the orange cloud is optional — and if you
   turn it on, remember the app's own rule: a proxy that rewrites `Host` breaks
   writes.
3. **Enforce HTTPS** once the certificate is issued.

The page is a public artefact: it must never contain a deployment hostname, an
address or an identity. `bun run check:public` covers it.

## What it deliberately does not have

- **No analytics, no fonts from a third party, no tracking.** The three faces are
  vendored from the app's own `public/fonts/` (OFL-1.1), the same files the app
  ships.
- **A screenshot, not a mockup.** `assets/board.png` is captured from
  `./demo/demo.sh up` at 1280 × 860 (2× DPR, dark default palette): three demo
  cards, one running on `machine-a` and one queued behind it. Never replace it with
  a picture of a real fleet — the point is that the demo is enough to show.
- **No copy of the app.** The board on this page is static markup styled with the
  app's tokens — a picture of the UI, not a second implementation.
