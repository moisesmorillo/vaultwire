# Changelog

## [1.9.1](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.9.0...vaultwire-v1.9.1) (2027-01-01)


### Bug Fixes

* **plugin:** give the 44 px touch target to each device with a coarse pointer (OAB-127.18) ([4115c07](https://github.com/moisesmorillo/vaultwire/commit/4115c071eba98feb415b3b15a112fcc55d097996))

## [1.9.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.8.0...vaultwire-v1.9.0) (2026-12-31)


### Features

* **plugin:** show the plugin version in the settings (OAB-127.17) ([d14662d](https://github.com/moisesmorillo/vaultwire/commit/d14662d06b9d50d46c6d79b84fadcc4a7d947b2e))


### Bug Fixes

* **plugin:** give the settings tabs equal parts at each width and one state shape (OAB-127.17) ([7e03e00](https://github.com/moisesmorillo/vaultwire/commit/7e03e00a073ff1176cc86e1f15c5b867e6e6b7be))
* **plugin:** hold the tab shape against theme button rules and keep the tabs equal on a narrow phone (OAB-127.17) ([7968b1e](https://github.com/moisesmorillo/vaultwire/commit/7968b1e95bd59e27e69376bfbb89b33a71a26b29))

## [1.8.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.7.1...vaultwire-v1.8.0) (2026-12-31)


### Features

* **plugin:** show clear capacity lines and a relative last sync time (OAB-127.6) ([79c094f](https://github.com/moisesmorillo/vaultwire/commit/79c094fa454eec02a3b809fa01225d7984286ca8))


### Bug Fixes

* **plugin:** accept the database limit that the server reports (OAB-127.3) ([a0234cc](https://github.com/moisesmorillo/vaultwire/commit/a0234ccf6f759bfcf3601d6d0ce5d8d592bad2a3))
* **plugin:** accept the live file limit that the server reports (OAB-127.3) ([c8c0b4d](https://github.com/moisesmorillo/vaultwire/commit/c8c0b4d31b6e26d028456a6d7f106e17e2fcc267))
* **plugin:** accept unknown attention codes and correct the capacity review findings (OAB-127.6) ([5914b02](https://github.com/moisesmorillo/vaultwire/commit/5914b02d7df134b4173ec2ebee3740ce61143976))
* **plugin:** show plain capacity warnings and a short exact time (OAB-127.6) ([132360a](https://github.com/moisesmorillo/vaultwire/commit/132360abe941bfa173835079325c8b769d0cc225))

## [1.7.1](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.7.0...vaultwire-v1.7.1) (2026-12-31)


### Bug Fixes

* **plugin:** show the capacity in megabytes or gigabytes (OAB-124) ([e59de86](https://github.com/moisesmorillo/vaultwire/commit/e59de861b47be59ced59bc68d060d343ee7aa1ed))

## [1.7.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.6.0...vaultwire-v1.7.0) (2026-12-31)


### Features

* **plugin:** redesign the settings tab with the design system (OAB-92.4) ([6a0b251](https://github.com/moisesmorillo/vaultwire/commit/6a0b251b1397f986c630be356aacc3e59d2ff077))
* **plugin:** ship styles.css with the plugin (OAB-92.4) ([47db87b](https://github.com/moisesmorillo/vaultwire/commit/47db87b274495e0d0ac345646163c9f7f6436060))
* **ui:** add interface languages and apply the design review rules (OAB-92) ([0effbf7](https://github.com/moisesmorillo/vaultwire/commit/0effbf7911671ec7730dc7f56745bef25fe51503))


### Bug Fixes

* **plugin:** correct the review findings of the settings tab (OAB-92.4) ([9b54a95](https://github.com/moisesmorillo/vaultwire/commit/9b54a95faa5ff4baa1d4fe446e7f07cfd7b9bfa5))
* **plugin:** correct touch sizes, contrast and narrow layout of the settings tab (OAB-92.4) ([469a642](https://github.com/moisesmorillo/vaultwire/commit/469a6423b84109ad5e6a24b569c41cdd2ee61222))
* **plugin:** match Obsidian control sizes and contrast in the settings tab (OAB-92.4) ([56759a7](https://github.com/moisesmorillo/vaultwire/commit/56759a7ea11106b25c34ed2695cd85326e7d69eb))

## [1.6.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.5.0...vaultwire-v1.6.0) (2026-12-15)


### Features

* **plugin:** move memory administration to the web owner console ([e0af1e6](https://github.com/moisesmorillo/vaultwire/commit/e0af1e62bfdfdcaa7c5e2117f8240879b42bb028))
* **worker:** administer memory in the web owner console and turn semantic recall on by default ([0767a07](https://github.com/moisesmorillo/vaultwire/commit/0767a07bb0ac0981180fb2c4284b936374382302))


### Bug Fixes

* **plugin:** return to connected after a temporary refresh failure (OAB-113) ([#303](https://github.com/moisesmorillo/vaultwire/issues/303)) ([6b8d524](https://github.com/moisesmorillo/vaultwire/commit/6b8d5242b0f5458ef6179e39896df96d756dd725))

## [1.5.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.4.0...vaultwire-v1.5.0) (2026-12-13)


### Features

* **plugin:** show owner memory issues in the Memory view ([#264](https://github.com/moisesmorillo/vaultwire/issues/264)) ([275ff6b](https://github.com/moisesmorillo/vaultwire/commit/275ff6b8fd81d4962a2ac96230da134bcbbd6d6a))

## [1.4.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.3.0...vaultwire-v1.4.0) (2026-12-13)


### Features

* **plugin:** add the owner memory view ([#252](https://github.com/moisesmorillo/vaultwire/issues/252)) ([3c61d28](https://github.com/moisesmorillo/vaultwire/commit/3c61d28e9429d5ea2425c570569eea9d8d9d9bd3))

## [1.3.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.2.2...vaultwire-v1.3.0) (2026-12-12)


### Features

* **plugin:** compute a device-local name and show the Server URL with /v1 ([#224](https://github.com/moisesmorillo/vaultwire/issues/224)) ([1ab9f12](https://github.com/moisesmorillo/vaultwire/commit/1ab9f12e2cf10493f9d01782bb5e1b9074c4e8ab))

## [1.2.2](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.2.1...vaultwire-v1.2.2) (2026-12-01)


### Bug Fixes

* **plugin:** preserve explicit deletes during sync ([#200](https://github.com/moisesmorillo/vaultwire/issues/200)) ([820b68a](https://github.com/moisesmorillo/vaultwire/commit/820b68afa53f30f6fab84ef3065cb5db357a2f24))

## [1.2.1](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.2.0...vaultwire-v1.2.1) (2026-12-01)


### Bug Fixes

* **plugin:** open the requested note after sync ([#194](https://github.com/moisesmorillo/vaultwire/issues/194)) ([280d6ff](https://github.com/moisesmorillo/vaultwire/commit/280d6ff0e5a8389c361b97407f0bb51c363bb7db))

## [1.2.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.1.1...vaultwire-v1.2.0) (2026-12-01)


### Features

* **plugin:** ship an iPhone link probe through BRAT ([#191](https://github.com/moisesmorillo/vaultwire/issues/191)) ([cfe0498](https://github.com/moisesmorillo/vaultwire/commit/cfe049885fcf849658d63619f427ee9cbda4e5b6))

## [1.1.1](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.1.0...vaultwire-v1.1.1) (2026-11-11)


### Bug Fixes

* **plugin:** remove folders that a remote delete or rename empties ([#179](https://github.com/moisesmorillo/vaultwire/issues/179)) ([3a0391c](https://github.com/moisesmorillo/vaultwire/commit/3a0391ca8eba1abc6dc71d324fe7815fc4fc069c))

## [1.1.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.0.3...vaultwire-v1.1.0) (2026-11-11)


### Features

* support native Obsidian Bases sync and MCP tools ([#171](https://github.com/moisesmorillo/vaultwire/issues/171)) ([fafad5b](https://github.com/moisesmorillo/vaultwire/commit/fafad5b06805fc6ec9f3d9d100ec50ea6b5af0f6))


### Bug Fixes

* **plugin:** enforce canonical reserved-root policy ([#172](https://github.com/moisesmorillo/vaultwire/issues/172)) ([1e5be3f](https://github.com/moisesmorillo/vaultwire/commit/1e5be3fb1aca503cb0208e0e87f7e6e4796e790a))

## [1.0.3](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.0.2...vaultwire-v1.0.3) (2026-11-11)


### Bug Fixes

* **worker:** release cancelled blob reads, refuse DO overload, speed up feed pages ([#166](https://github.com/moisesmorillo/vaultwire/issues/166)) ([21d04c9](https://github.com/moisesmorillo/vaultwire/commit/21d04c977c0fe3fb3a95cf4599086d341ed85fb4))

## [1.0.2](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.0.1...vaultwire-v1.0.2) (2026-11-10)


### Bug Fixes

* stop truncated feed bodies and read-slot exhaustion under MCP load ([#156](https://github.com/moisesmorillo/vaultwire/issues/156)) ([6a81f29](https://github.com/moisesmorillo/vaultwire/commit/6a81f29091f205886dc2a0b8d20dfea629fe623d))

## [1.0.1](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v1.0.0...vaultwire-v1.0.1) (2026-11-10)


### Bug Fixes

* **plugin:** restore reconnect and unsent rename flows ([#149](https://github.com/moisesmorillo/vaultwire/issues/149)) ([dc7161f](https://github.com/moisesmorillo/vaultwire/commit/dc7161f5418db36c77c36172225f9b0d91a53166))

## [1.0.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v0.3.0...vaultwire-v1.0.0) (2026-11-09)


### ⚠ BREAKING CHANGES

* complete Vaultwire rename and selectable OAuth consent ([#143](https://github.com/moisesmorillo/vaultwire/issues/143))

### Features

* complete Vaultwire rename and selectable OAuth consent ([#143](https://github.com/moisesmorillo/vaultwire/issues/143)) ([433c02f](https://github.com/moisesmorillo/vaultwire/commit/433c02f8f23d9398d3aeaee63b33069c14b9972f))

## [0.3.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-v0.2.1...vaultwire-v0.3.0) (2026-11-09)


### Features

* **plugin:** publish the plugin as Vaultwire ([#136](https://github.com/moisesmorillo/vaultwire/issues/136)) ([edf379e](https://github.com/moisesmorillo/vaultwire/commit/edf379ed8a7a8086b43e2ababed9f5261a39f408))

## [0.2.1](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/ai-bridge-v0.2.0...ai-bridge-v0.2.1) (2026-11-08)


### Bug Fixes

* **release:** make plugin compatibility tag-safe ([#117](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/117)) ([7c51ed6](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/7c51ed62284f2c2f9fc80aff2fb497d6f35a6f81))

## [0.2.0](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/ai-bridge-v0.1.6...ai-bridge-v0.2.0) (2026-11-07)


### Features

* automate plugin and Worker releases with Release Please ([#106](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/106)) ([eb35862](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/eb358625d644f99add3bd6af329a8ed0d8d70ec3))


### Bug Fixes

* **plugin:** write versions.json with tab indentation to match Biome ([#111](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/111)) ([416f699](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/416f69934559cf669c4cafcc7c4cc7b1676f6624))
