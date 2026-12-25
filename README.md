# Mailpit Reader

Mailpit Reader displays captured Mailpit messages as reply trees in a single-column inbox. Search by subject, email address, or plain-text body, and click a message to read it inline. Click the opened body to collapse it; links and text selection remain usable. You can delete individual messages or an entire displayed thread after confirmation.

The reader loads at most the latest 500 messages in Mailpit’s listing order. Search and recipient views apply within those messages. Older messages are excluded from thread construction.

Collapsed messages show up to five lines of plain-text body. Previews load as messages approach the viewport, with up to four preview requests at a time, and share the cache used by search and opened messages.

Search also loads unopened message bodies, showing progress and reporting incomplete results if a request fails. Open messages stay open when filtering or changing thread mode. Use the **Headers** button to the right of the body preview or opened body to inspect captured header fields in a dialog. The **Delete** button below it deletes the message. Use **Open Mailpit** to open the Mailpit web UI in another tab for HTML and attachments.

Open the menu beside an address in a message’s **From**, **To**, or **Cc** and choose **View as** to see only messages whose **To** or **Cc** includes that address. The choices come from the captured messages, and address matching ignores case. Threads are rebuilt using only these messages: references to invisible Message-IDs do not link threads, even when multiple visible messages reference the same invisible parent. A visible ancestor in `References` can still connect replies. Each message chooses its own parent from its `In-Reply-To`, then its nearest visible `References` entry. Relationships between other messages are not inferred from that ancestor list, so missing headers are not repaired by the reader. Header inspection retains the original values so you can check how the messages were addressed and threaded. Search and Gmail compatibility mode apply within this view, and **Delete thread** deletes only the displayed messages. The highlighted banner shows the active recipient; choose **Clear View as** to return to the complete inbox.

Messages with contradictory threading headers show a warning even while collapsed. Checks cover a single `In-Reply-To` disagreeing with the end of `References`, a `References` ancestor list differing from an unambiguous visible parent's inherited list, self references, and duplicate IDs in `References`. Invisible parents are not inspected. Missing fields and multiple-parent replies are not flagged by these consistency checks; absence of a warning is not full header validation. Warnings preserve the existing grouping and original headers.

## Run locally

With Node.js and pnpm installed, run:

```sh
make install
make
```

`make` starts the Vite development server at <http://127.0.0.1:8000/>, with automatic reloading when source files change. Stop it with Ctrl+C.

The source and tests use TypeScript with strict type checking. `make check` runs formatting checks, lint, type checking, and tests. Production builds also run type checking before generating files.

## Connect to Mailpit

In **Settings**, enter the URL you use to open Mailpit itself in the browser, for example `http://localhost:8025/`. Include any path prefix, such as `https://mail.example.com/mailpit/`.

The reader automatically appends `api/v1/` to that URL for API requests. For example, entering `https://mail.example.com/mailpit/` connects to `https://mail.example.com/mailpit/api/v1/`. Enter the Mailpit web URL without the API suffix.

The browser saves the Mailpit URL locally. You can change it later in **Settings**, and **Open Mailpit** opens that URL in another tab.

## Mailpit CORS setup

When the reader and Mailpit are served from different origins, Mailpit must allow the reader's origin through CORS. For local development, allow `http://localhost:8000` or `http://127.0.0.1:8000`, matching the address you use in the browser. To allow both, start Mailpit with:

```sh
mailpit --api-cors "localhost:8000,127.0.0.1:8000"
```

You can also set `MP_API_CORS` to the same comma-separated value. Include the port, and update the allowed host and port if you use a different reader URL. See the [Mailpit CORS documentation](https://mailpit.axllent.org/docs/configuration/http/#cors-configuration). Use HTTPS for a remote Mailpit server when the reader is served over HTTPS.

## Build and deploy

```sh
make build
```

Serve the contents of `dist/` as static files, preserving its directory structure. Asset paths are relative, so the build can also be served under a subdirectory such as `/mailpit-reader/`. The deployed app does not require a Node.js server.

For an existing Git checkout, `make deploy` pulls the current branch with `git pull --ff-only`, runs `make install`, and then runs `make build`. If any step fails, the remaining steps do not run.

To check the production build locally, stop the development server and run `make preview`. This rebuilds the app and serves it at <http://127.0.0.1:8000/>.

## Thread grouping

Threads are grouped using `Message-ID`, `In-Reply-To`, and `References`. Replies are nested under their parent, falling back to the nearest available ancestor in `References` when a parent is missing. Messages without an available ancestor appear at the top level, and replies are ordered by date.

**Gmail compatibility mode** additionally splits groups when the subject changes (ignoring `Re:`) or a group exceeds 100 messages. This is an approximation of Gmail's grouping behavior. The mode is saved in the current browser.
