# Slot Companion

A Windows app that looks after a Slot card in a card reader: CDs, songs,
playlists, audiobooks, games, and the artwork for all of them.

- `core/` reads and changes the card, by the same rules as slot's own
  `library.rs`, `index.rs`, `books.rs` and `scan.rs`. It uses nothing but Node.
- `ui/` is the window. It can only ask for what `core/api.js` lists in `CALLS`.
- `main.js` and `preload.js` join the two with Electron.

Each file is copied under a hidden name, read back and compared before it gets
its own. Nothing already on the card is written over by a copy. Playlists and
pictures that are changed or removed are kept in
`%APPDATA%\Slot Companion\Replaced`.

    npm test                                    the card, without a window
    node test/fake.js <folder>                  makes a small card to try things on
    node dev.js <folder> [files to "choose"]    the window in a browser
    npm start                                   the app
