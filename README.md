# Eyes Up Here

Photo viewing parties with shared eye tracking. A host uploads photos and sends friends a link.
Everyone sees where everyone else is looking, live. Afterwards there is a replay, a heatmap for
each photo, and an award for each person based on how they looked.

## How it is built

- `public/` is the whole front end: plain HTML and JavaScript modules, no build step.
  - `app.js` runs the party, `tracker.js` does camera eye and head tracking (MediaPipe, in the browser),
    `awards.js` turns recorded looks into awards, highlights and replay timelines.
  - `styles.css` is generated Tailwind. To regenerate after changing class names:
    `npx tailwindcss@3.4.17 -i <file with the three @tailwind lines> -o public/styles.css --content "public/*.{html,js}" --minify`
- `netlify/functions/api.mjs` is the API (one Netlify Function at `/api/*`), storing everything in Netlify Blobs.

Camera video never leaves the browser. Only the point each person is looking at is sent.

## Run it locally

    npm install
    node test/dev-server.mjs     # http://localhost:8787, data kept in memory
    npm test                     # API tests

## Deploy

Link this repository to a Netlify project. `netlify.toml` sets the publish folder and functions folder; the build command only acts on the karaoke project (see `scripts/pick-site.sh`).

## Karaoke Joe Roulette

`public/karaoke/index.html` is a separate, self-contained party game served at `/karaoke/`. It picks songs for each
singer by Spotify age, ability, vocal range and favorite songs. It uses no API; everything is saved in the player's own browser.
