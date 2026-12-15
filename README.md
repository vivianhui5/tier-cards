# tier-cards

Flashcards that sort themselves by how well you know each card.

Live: https://vivianhui5.github.io/tier-cards/

- Swipe or use the arrow keys to rate each card: knew it, barely, mostly didn't, didn't know
- Each card keeps a score, and a round can study only the cards below a chosen score
- Import cards by pasting CSV, or term/definition pairs
- Undo, shuffle, and sort by score or A–Z
- Syncs across devices with Supabase, or runs in local demo mode with no setup
- Sign in with any username to get your own sets and progress. Everyone shares one password: ask the owner for it

## Stack

- Plain HTML, CSS and JavaScript (no build step)
- Supabase for auth and storage, with row-level security

## Run locally

- Serve the folder with any static server, e.g. `python3 -m http.server`
- To sync, paste `schema.sql` into the Supabase SQL editor and set the URL and key in `config.js`
