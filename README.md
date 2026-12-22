# reserva-garaje

Command-line tool that books a parking space and a desk on [iOffice](https://www.eptura.com/)
for the days you go to the office. It fires the booking request at the instant the booking window
opens, watches for cancellations when everything is taken, and checks you in on the day.

> **Unofficial tool.** It is not affiliated with, endorsed by or supported by iOffice or Eptura.
> It signs in as you and does what you could do by hand in the web application. Use it within your
> company's policies, and book only what you are going to use.

## What it does

- **Books at opening time.** iOffice lets you book a space a fixed time in advance (for example six
  days before the start). `garaje` prepares ten minutes early, corrects for the clock difference
  with the server and sends the request as the window opens.
- **Picks a space your car fits in.** You choose the size labels you accept, in order of
  preference, and optionally a minimum length and width. Dimensions are measured from the floor
  plan, so a space labelled "large" that is too short is skipped.
- **Books your usual desk** for the same day, through the same booking centre and with the same
  advance window as the parking space. A desk in another centre, or one with a different window,
  is not supported.
- **Watches for cancellations** and takes the first suitable space that frees up.
- **Checks you in** to the day's reservations.

## Getting started

### Requirements

- Node.js 22 or later.
- An iOffice account at your company (`https://<company>.iofficeconnect.com`).
- Linux, macOS or Windows through WSL. Desktop notifications are optional.

### Install

```sh
git clone https://github.com/Endika/reserva-garaje.git
cd reserva-garaje
npm install
npx playwright install chromium
```

To call it as `garaje` from anywhere, link the launcher into a directory on your `PATH`:

```sh
ln -s "$PWD/bin/garaje" ~/.local/bin/garaje
```

### Set up

```sh
garaje --init
```

The wizard first asks for your iOffice address and how you sign in, and optionally the extra CA
file and SPKI hashes your network needs. Then it signs you in and asks, offering what it finds on
your iOffice:

1. Your building, its time zone, the room type used for parking and the floors you prefer, in order.
2. The sizes that fit your car and, optionally, a minimum length and width in metres.
3. The days you go to the office and the hours to book.
4. Optionally, a fixed desk to book as well.

It reads how far in advance spaces can be booked from your iOffice rules and writes `config.json`
in the project directory. Nothing is booked during set-up.

## Usage

```text
garaje                     Book the next target date, waiting for the booking window to open
garaje --date 2026-12-09   Book that date instead
garaje --now               Do not wait for the window (use it when the window is already open)
garaje --dry-run           Do everything except the booking request
garaje --status            Show the free spaces for the next target date (or --date)
garaje --watch             Watch every open date for cancellations (or one, with --date)
garaje --watch --every 30  Seconds between watch rounds (default 60)
garaje --checkin           Check in to today's reservations
garaje --checkin --max-min 30   Minutes to keep retrying the check-in (default 90)
garaje --login             Check or renew the session
garaje --help
```

A typical week, going to the office on Monday with a six-day booking window: run `garaje` on
Tuesday shortly before the start time, and `garaje --checkin` on Monday morning.

`garaje` does not run in the background by itself. Start it a few minutes before the window opens
and leave the terminal open, or schedule it with cron or a systemd timer.

### Exit codes

`0` success, `1` nothing was booked or something stayed pending (it also covers an unexpected error
and a declined overwrite in `--init`), `2` session or configuration problem, `64` wrong usage.
A running `--watch` ends with exit code 2 when the session expires in `manual` mode. If a space is
already held for the `--date` of a `--watch`, it exits `0`, like the booking command.

## Layout

The code is layered, and ESLint enforces the dependency direction for the domain and application
layers:

- `src/domain` — pure rules: time zones and booking windows, lead-time rules, floor-plan
  footprints, candidate selection, configuration. No I/O and no clock.
- `src/application` — use cases. They depend on the domain and on ports (`ports.js`); everything
  else is injected.
- `src/infrastructure` — adapters for the ports: iOffice over HTTP, the browser session,
  notifications, files.
- `src/cli` — argument parsing and the composition root (`main.js`), the only place where real
  adapters are created.

## Configuration

`garaje --init` writes this file for you; edit it by hand only to adjust a value. The path can be
changed with the `GARAJE_CONFIG` environment variable. See [`config.example.json`](config.example.json).

For runs with nobody at the screen (timers, loops), set `GARAJE_UNATTENDED=1`: an expired session
then ends the run with exit code 2 and a notification, instead of sending a sign-in request to
your phone. Run `garaje --login` to sign in again.

| Field | Meaning |
|---|---|
| `baseUrl` | Your company's iOffice address. Must be `https`. |
| `login.mode` | `manual` (you sign in in a browser window) or `okta-push`. |
| `login.email` | Work e-mail, only for `okta-push`. |
| `tls.extraCaFile` | Extra CA certificate file, for networks that inspect TLS. |
| `tls.spkiAllowlist` | SPKI hashes (base64 SHA-256) the browser should also trust. |
| `timeZone` | IANA time zone of the building, for example `Europe/Madrid`. |
| `weekdays` | Days to book: `0` Sunday … `6` Saturday. |
| `start`, `end` | Hours to book, `HH:MM`. |
| `parking.centerId`, `parking.roomTypeId`, `parking.floorIds` | iOffice ids; floors in order of preference. |
| `parking.leadMinutes` | How far in advance a space can be booked. |
| `parking.sizeLabels` | Accepted size labels, in order of preference. Empty means any. |
| `parking.skipIfDescription` | Skip spaces that carry a description (reserved uses such as reduced mobility). |
| `parking.minLengthM`, `parking.minWidthM` | Minimum dimensions in metres, or `null`. |
| `desk` | `{ "roomId": …, "name": "…" }`, or `null`. Booked in the parking centre, with the parking advance window. |
| `notify` | `auto` or `none`. |
| `retryWindowSeconds` | Upper bound on how long to keep trying after the window opens; the run stops earlier when nothing suitable is free. |

### Signing in

- **`manual`** works with any identity provider. When the session has expired, a browser window
  opens; sign in as usual and the window closes by itself.
- **`okta-push`** needs no window: the tool submits your e-mail, ticks "keep me signed in" on the
  identity provider's page, requests an Okta Verify push and prints the number to tap on your phone.

The session is kept in `.session.json`, readable only by you. Your password is never asked for,
stored or seen by the tool.

### Networks that inspect TLS

If your company replaces certificates on the way, give the wizard the CA certificate file and, for
the browser, the SPKI hashes of that CA. Certificate checking is never switched off.

## What reaches you

With `"notify": "auto"` the tool uses what the system offers: Windows toasts from WSL,
`notify-send` on Linux, Notification Center on macOS. These are announced:

- a parking booking, and a failed parking booking;
- a desk booking, and a failed desk booking;
- a completed check-in, and a failed check-in;
- failures of a `--watch`, announced by the watch itself: an expired session, or a watch that
  stopped on an unexpected error;
- any other failed run, announced once as "garaje failed" with the error message. Wrong usage,
  configuration errors and failures during `--init` are not announced, because you are at the
  terminal;
- the prompt to approve an Okta push or to sign in in the browser window.

A watch round that finds nothing is not announced.

## Cron

Run `garaje --login` from a terminal first. A scheduled run cannot show a sign-in window, so in
`manual` mode it fails once the session has expired; in `okta-push` mode it sends a push and waits
for you to approve it. Desktop notifications usually do not work
without a desktop session. Failures are written to `logs/` and announced when a notifier works.

## Quality gates

```sh
npm run format:check   # Prettier
npm run lint           # ESLint
npm run type:check     # tsc over the JSDoc types
npm run knip           # unused files, exports and dependencies
npm run test:coverage  # tests, failing below the coverage thresholds
npm run mutation       # mutation testing; no surviving mutant is accepted
```

A pre-commit hook runs the first four checks and the tests, and commit messages follow
Conventional Commits. On a pull request the pipeline runs the mutation tests only on the logic that
pull request changes (`mutation-include` in `.github/workflows/ci.yml`); `main` does not repeat them.

Tests use in-memory fakes of the ports instead of mocks, so they assert outcomes: what was stored,
what was announced, when the request was sent.

## What this stores, and where

- `config.json`: your settings (or the path in `GARAJE_CONFIG`).
- `.session.json`: the session cookies, readable only by you.
- `logs/`: one file per day, named by UTC date. It contains your name and your iOffice user id. It
  is never rotated; delete old files yourself.

`.session.json` and `logs/` live in the project directory even when `GARAJE_CONFIG` points
elsewhere.

## Limitations

Run for real against one iOffice tenant (Okta sign-in, from WSL): the wizard, sign-in, status and
a dry-run booking.

Not yet run for real: an actual booking request, check-in, the cancellation watch, the desk
booking, `manual` sign-in, and `notify-send` and macOS notifications.

Not covered by automated tests either: the browser session adapter and the composition root
(`main.js`, including the restart for the extra CA file). Those are checked by hand. The rest is
tested against an in-memory iOffice and a local HTTP server.

## License

[MIT](LICENSE)
