# Changelog

## [0.1.5](https://github.com/Endika/reserva-garaje/compare/reserva-garaje-v0.1.4...reserva-garaje-v0.1.5) (2026-12-31)


### Bug Fixes

* **deps:** bump dev dependencies to clear security advisories ([cb7aa56](https://github.com/Endika/reserva-garaje/commit/cb7aa56029c51eda5ba30e4c4626fc42d9a38b49))

## [0.1.4](https://github.com/Endika/reserva-garaje/compare/reserva-garaje-v0.1.3...reserva-garaje-v0.1.4) (2026-12-11)


### Bug Fixes

* read plan areas in square feet and never ask for a sign-in in unattended runs ([949116c](https://github.com/Endika/reserva-garaje/commit/949116cfecaab04f0cecdbcd0a1ca50200e92d6c))

## [0.1.3](https://github.com/Endika/reserva-garaje/compare/reserva-garaje-v0.1.2...reserva-garaje-v0.1.3) (2026-12-10)


### Bug Fixes

* **booking:** log the parking and desk outcomes, not only notify them ([2ff11a2](https://github.com/Endika/reserva-garaje/commit/2ff11a2062dec9132fc0eeb19ad95b438e5fd2ab))

## [0.1.2](https://github.com/Endika/reserva-garaje/compare/reserva-garaje-v0.1.1...reserva-garaje-v0.1.2) (2026-12-03)


### Bug Fixes

* **desk:** name the desk in its log messages ([335f331](https://github.com/Endika/reserva-garaje/commit/335f33143b5212986718e9e6d2c3b4917ef6e0a5))

## [0.1.1](https://github.com/Endika/reserva-garaje/compare/reserva-garaje-v0.1.0...reserva-garaje-v0.1.1) (2026-12-03)


### Bug Fixes

* **notify:** send Windows toasts under the registered PowerShell app id ([d9fb222](https://github.com/Endika/reserva-garaje/commit/d9fb222aa86f1d2d8d410c7362719cde8c8ed4a7))

## 0.1.0 (2026-11-30)


### Features

* **app:** add booking use cases behind ports ([50f9697](https://github.com/Endika/reserva-garaje/commit/50f96978286e3a125ddaa3b4af15d803091d4172))
* **app:** add setup wizard ([da5b003](https://github.com/Endika/reserva-garaje/commit/da5b0037ff746f2d07f346fefb857d84e93867d2))
* **app:** add status, check-in and watch use cases ([22c6157](https://github.com/Endika/reserva-garaje/commit/22c6157a01cd6872c50806c61bdb968041f162a9))
* **cli:** add adapters, argument parser and entry point ([edf8504](https://github.com/Endika/reserva-garaje/commit/edf850489d81dae20ca2deab09df2c82f8467167))
* **domain:** add footprint and candidate selection ([4ac535c](https://github.com/Endika/reserva-garaje/commit/4ac535cd68b7cbaf4dd9dc59ff8f88879c00d532))
* **domain:** add time, lead-time and config rules ([786abc8](https://github.com/Endika/reserva-garaje/commit/786abc863cc36480a598bf398af3179286159d33))
* **infra:** add iOffice HTTP gateway ([0d00670](https://github.com/Endika/reserva-garaje/commit/0d00670df672c10844af2ac3ca47a39bf5e385cf))


### Bug Fixes

* **app:** fire the booking request first and back off on network errors ([c4d5b52](https://github.com/Endika/reserva-garaje/commit/c4d5b5254e58dcf453df35fdd561a9ed289a5825))
* **app:** keep the watch alive through server errors and report every failed run ([5f3589f](https://github.com/Endika/reserva-garaje/commit/5f3589f36875fa89e61795aae147fd3a41463e68))
* **app:** keep watching past a started day and announce late-confirmed bookings ([9cb5292](https://github.com/Endika/reserva-garaje/commit/9cb529266926cc3b19b4b5557e33442d2818a746))
* **app:** match the desk by id and share validation rules with the domain ([b425758](https://github.com/Endika/reserva-garaje/commit/b4257584d5116d559af6dd2a8e915e1558d973d9))
* **app:** validate the connection first, survive sparse directory data and test the init flow ([d4eb2a3](https://github.com/Endika/reserva-garaje/commit/d4eb2a3bb932c2b7b159d049acf3b4b0ad224b18))
* **cli:** announce each failure once and treat server refusals as refusals ([1e62f2f](https://github.com/Endika/reserva-garaje/commit/1e62f2f7cef890ee6241789880eae470951e8833))
* **cli:** reject inapplicable options, map failures in one place and write secrets atomically ([9f469f5](https://github.com/Endika/reserva-garaje/commit/9f469f5175eb4127a0d5f95395769b445d47a302))
* **domain:** honour rule scope and harden time and url validation ([de903b6](https://github.com/Endika/reserva-garaje/commit/de903b69946fc49f818baa5fe53fd97572454ac3))
* **domain:** pin footprint tie-break and drop avoidable mutant disables ([781480f](https://github.com/Endika/reserva-garaje/commit/781480fa0c6846e9866d8acd808e20843bbc9639))
* **domain:** size date horizons from the lead time ([cdb0b4a](https://github.com/Endika/reserva-garaje/commit/cdb0b4ac8f021272446418316700cec59f83ee03))
* **infra:** refuse redirects, validate responses and measure clock offset per attempt ([b12573a](https://github.com/Endika/reserva-garaje/commit/b12573afb50a33958ba740fc9772ac30e2885a0a))
