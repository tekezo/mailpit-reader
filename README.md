# Mailpit Reader

A Mailpit viewer for checking reply threads and how conversations appear to individual recipients.

## Features

- **Reply trees:** Groups messages using `Message-ID`, `In-Reply-To`, and `References`. Each message selects its parent from `In-Reply-To`, falling back to the nearest available ancestor in `References`. Missing relationships are not inferred from other messages.
- **View as:** Open a From / To / Cc address menu and choose **View as** to show only messages addressed to it in To or Cc. Threads are rebuilt from those messages; invisible parents cannot connect threads. Use **Clear View as** to return to the full inbox.
- **Header warnings:** Flags conflicting reply targets, inconsistent ancestor lists, self references, and duplicate references. Checks use only visible messages and do not constitute full header validation. Use **Headers** to inspect the original values.
- **Gmail compatibility mode:** Additionally splits threads by subject (ignoring `Re:`) and at 100 messages. This approximates Gmail's grouping behavior.

Messages include a five-line body preview and open inline. Search covers subjects, addresses, and plain-text bodies within the current view. **Delete thread** deletes only messages in the displayed thread.

### Screenshots

![Threaded inbox with fictional messages](docs/screenshots/inbox.png)

![Viewing fictional messages as Alice](docs/screenshots/view-as.png)

## Run and connect

With Node.js and pnpm installed:

```sh
make install
make
```

`make` starts the development server at <http://127.0.0.1:8000/>. In **Settings**, enter the Mailpit web URL, such as `http://localhost:8025/` or `https://mail.example.com/mailpit/`, without `api/v1/`.

When using different origins, allow the reader's host and port in Mailpit's CORS settings. For local development:

```sh
mailpit --api-cors "localhost:8000,127.0.0.1:8000"
```

Use the host and port matching the reader URL. See [Mailpit's CORS configuration](https://mailpit.axllent.org/docs/configuration/http/#cors-configuration).

## Deploy

Run `make build` and serve `dist/` as static files. Subdirectory hosting, such as `/mailpit-reader/`, is supported. For an existing checkout, `make deploy` runs Git pull, dependency installation, and the build.
