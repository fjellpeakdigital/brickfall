# Brickfall

A ball-shooter brick game — aim, fire a stream of balls, knock the numbers off the
bricks before the wall reaches the bottom.

No ads. No tracking. No network. It is about 1,100 lines of plain HTML, CSS and
JavaScript with zero dependencies.

## Playing it right now

On this computer, from the project folder:

```powershell
python -m http.server 8123
```

Then open `http://localhost:8123` in a browser. (You can also just double-click
`index.html`, but the offline/installable part needs a real server.)

## Getting it onto your Android phone

Chrome will only install a web app as a real app if it is served over HTTPS, so
the game needs to live at some URL. Any free static host works — GitHub Pages,
Netlify, Vercel, Cloudflare Pages. Upload the whole folder; there is nothing to
build and no server code.

Once it is at a URL:

1. Open that URL in Chrome on your phone.
2. Menu (⋮) → **Add to Home screen** / **Install app**.
3. Launch it from the home screen icon.

It then runs fullscreen with no browser bar, no address bar, and works with the
phone in airplane mode. After the first load it never touches the network again.

## What it does with your data

Nothing leaves the device. Specifically:

- There is no analytics, no ad SDK, no crash reporter, no font CDN, no
  third-party script of any kind. `index.html` loads exactly two local files.
- The only `fetch` in the codebase is in `sw.js`, and it is scoped to
  `self.location.origin` — it will not talk to another domain even if asked.
- The only thing stored is your best level, in-progress board and settings, via
  `localStorage` on your own device. Clearing the site data erases it.
- The app requests no Android permissions. `navigator.vibrate` is the only
  device API used, and it needs no permission.

You can verify all of this by reading the files — that is the whole point.

## How to play

Drag anywhere to aim; the dotted line previews the shot. Let go to fire. Each
hit knocks a brick's number down by one. The wall drops one row per turn.

- **+1 tokens** add a ball to your stream permanently. Prioritise them.
- **Bombs** (the round-fuse bricks) destroy everything in the 3×3 around them.
- **Triangles** deflect diagonally — handy for reaching awkward corners.
- Flat shots into a gap beside a wall are the big scorers.
- The `1×` button in the corner fast-forwards a slow turn, up to `3×`.

## Tweaking it

Everything worth adjusting is near the top of `game.js`:

| Constant | Does |
| --- | --- |
| `COLS`, `ROWS` | Playfield size |
| `MAX_BALLS` | Ceiling on your stream |
| `TURN_TIMEOUT` | Seconds before stray balls get pulled home |

Difficulty lives in `spawnRow()` — `density` controls how many bricks appear per
row, `hp` how tough they are, and `drops` how often `+1` tokens appear. The
starting ball count is set in `newGame()`.

Ball speed is `SPEED` in `layout()`, expressed as a multiple of cell size so it
feels the same on any screen.

## Files

```
index.html               markup, HUD and the dialog templates
app.css                  theming (light/dark), HUD, dialogs
game.js                  the entire game: physics, rendering, state
sw.js                    offline cache
manifest.webmanifest     makes it installable
icon-*.png               app icons
```

If you change the game after installing it, the service worker serves the old
copy once and picks up the new one on the next launch.
