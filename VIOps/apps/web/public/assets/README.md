# Static assets

Drop your brand files here. Everything in `public/` is served at `/<path>` — e.g.
`public/assets/logo/logo.svg` → `https://scandrix.cars24.internal/assets/logo/logo.svg`.

## Folder layout

```
assets/
├── logo/
│   ├── logo.svg            ← primary logo (used in sidebar + login)
│   ├── logo-dark.svg       ← optional dark-bg variant
│   └── logo-mark.svg       ← optional icon-only mark (square)
└── favicons/
    ├── favicon.ico
    ├── favicon-16x16.png
    ├── favicon-32x32.png
    ├── apple-touch-icon.png   (180x180)
    ├── icon-192.png           (PWA)
    └── icon-512.png           (PWA)
```

## How to generate favicons fast

1. Drop your `logo-mark.svg` into https://realfavicongenerator.net
2. Download the zip
3. Extract everything into `assets/favicons/`
4. Done — `apps/web/src/app/layout.tsx` already references the paths above

## Swapping the brand mark in code

The `<Logo />` component at `src/components/Logo.tsx` shows an image if the
file exists at `/assets/logo/logo.svg`, otherwise falls back to the inline "V"
gradient block. No code change needed once you drop the file in.
