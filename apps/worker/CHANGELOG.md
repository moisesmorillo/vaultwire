# Changelog

## [2.39.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.38.1...worker-v2.39.0) (2027-01-01)


### Features

* **worker:** turn the automatic cleanup on behind a confirmed report (OAB-127.11) ([0baddbb](https://github.com/moisesmorillo/vaultwire/commit/0baddbbfb29c12ff45ed7a82df5aa02b7a158f90))


### Bug Fixes

* **worker:** check each gate again after a guard conflict and bind a confirmation to one activation (OAB-127.11) ([9e99e14](https://github.com/moisesmorillo/vaultwire/commit/9e99e144d81abcb5dc0a8abcecbdb11b7d36bd83))
* **worker:** keep bucket requests out of the vault start when the cleanup is off (OAB-127.11) ([604d98f](https://github.com/moisesmorillo/vaultwire/commit/604d98fe7079a488ff90a3bdfef7576c78ef60ec))

## [2.38.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.38.0...worker-v2.38.1) (2027-01-01)


### Bug Fixes

* **deps:** bump hono from 5.0.5 to 5.0.8 ([#430](https://github.com/moisesmorillo/vaultwire/issues/430)) ([4be2888](https://github.com/moisesmorillo/vaultwire/commit/4be2888cdf7ba627f5dd074d65ee1a437539e98f))

## [2.38.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.37.0...worker-v2.38.0) (2027-01-01)


### Features

* **worker:** start the blob cleanup each night behind a switch, with a grace window and a retry limit (OAB-127.11) ([e831ec2](https://github.com/moisesmorillo/vaultwire/commit/e831ec2e9cc6dc8c33cd71da5020d52b4de058b8))


### Bug Fixes

* **worker:** check each mark against the references again in the delete claim (OAB-127.11) ([dced187](https://github.com/moisesmorillo/vaultwire/commit/dced1873d0dd8d73f13aeccd1ec4b273906aaed0))
* **worker:** close the data loss paths of the cleanup review (OAB-127.11) ([db9659d](https://github.com/moisesmorillo/vaultwire/commit/db9659db08c9cf578d1294aa7bbd5ca053b0a4a0))
* **worker:** close the guard races of the third cleanup review (OAB-127.11) ([7a02a4b](https://github.com/moisesmorillo/vaultwire/commit/7a02a4bbe5c93c90eb73537c9017d8cc3303cd5b))
* **worker:** keep each cleanup fence outside the database (OAB-127.11) ([6629f65](https://github.com/moisesmorillo/vaultwire/commit/6629f6567721a41e546e34d5da88ec0ca88b23aa))
* **worker:** keep each hold for its full time in the guard (OAB-127.11) ([4581db3](https://github.com/moisesmorillo/vaultwire/commit/4581db3de832ad6ffcdb84582b0fa23ddc90978a))

## [2.37.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.36.1...worker-v2.37.0) (2027-01-01)


### Features

* **worker:** start the automatic backup every 3 hours (OAB-127.19) ([ed82e0c](https://github.com/moisesmorillo/vaultwire/commit/ed82e0cc1a19049f4b75f990284fec14e9228c62))


### Bug Fixes

* **deps:** bump hono from 4.9.6 to 5.0.5 ([#407](https://github.com/moisesmorillo/vaultwire/issues/407)) ([eb37c6b](https://github.com/moisesmorillo/vaultwire/commit/eb37c6b704884b80dc78a49005b819534bfb00e7))
* **deps:** bump yaml from 2.8.1 to 2.9.1 ([#420](https://github.com/moisesmorillo/vaultwire/issues/420)) ([7b6d9f3](https://github.com/moisesmorillo/vaultwire/commit/7b6d9f34cde54b0ed6e28cd274d28032f37dbf7e))
* **deps:** bump zod from 4.1.5 to 4.6.7 ([#408](https://github.com/moisesmorillo/vaultwire/issues/408)) ([970b277](https://github.com/moisesmorillo/vaultwire/commit/970b27732b6023b282c65b47879581b31e7e2b6e))
* **worker:** count a late backup from the schedule slots (OAB-127.19) ([4b6fd15](https://github.com/moisesmorillo/vaultwire/commit/4b6fd15c9c2b8b51da5323581a10be2943cfe554))

## [2.36.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.36.0...worker-v2.36.1) (2026-12-31)


### Bug Fixes

* **deps:** bump @modelcontextprotocol/server from 2.4.0 to 2.6.0 ([#409](https://github.com/moisesmorillo/vaultwire/issues/409)) ([3810d0b](https://github.com/moisesmorillo/vaultwire/commit/3810d0bf3f63e1472d0df53755eeacc01ae0eb6c))
* **deps:** bump jose from 6.2.13 to 6.3.1 ([#419](https://github.com/moisesmorillo/vaultwire/issues/419)) ([ea6ca80](https://github.com/moisesmorillo/vaultwire/commit/ea6ca80c6bd721e6293a44c9d917018814a0bea2))

## [2.36.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.35.0...worker-v2.36.0) (2026-12-31)


### Features

* **worker:** raise the database limit to 9 GB and the alert to 7 GB (OAB-127.3) ([e616ea0](https://github.com/moisesmorillo/vaultwire/commit/e616ea04047cfd362c06a23f76584b2384e17801))


### Bug Fixes

* **deps:** bump @cloudflare/workers-oauth-provider from 1.2.4 to 1.5.0 ([#410](https://github.com/moisesmorillo/vaultwire/issues/410)) ([691405f](https://github.com/moisesmorillo/vaultwire/commit/691405f604a5d4e46e58f087a11b9dc40c165d9b))
* **worker:** record a refused export capture as a failed run (OAB-127.3) ([273d36b](https://github.com/moisesmorillo/vaultwire/commit/273d36b029510cb7127972a8b0e36c09948923a5))
* **worker:** refuse an export capture that has no database room (OAB-127.3) ([e882f2d](https://github.com/moisesmorillo/vaultwire/commit/e882f2da124ff16356be69b5e54f1b9170ea07e9))


### Performance Improvements

* **worker:** add schema 24 with the history indexes (OAB-127.3) ([f764336](https://github.com/moisesmorillo/vaultwire/commit/f764336eff4918989082e10a88e44c1fa4e39134))

## [2.35.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.34.0...worker-v2.35.0) (2026-12-31)


### Features

* backups that show what happens (OAB-127.10) ([5cfc098](https://github.com/moisesmorillo/vaultwire/commit/5cfc0981d00e680571339b9acc70d05b12df6110))
* **console:** add the Profile screen with preferences from the service (OAB-127.12) ([0a1d44c](https://github.com/moisesmorillo/vaultwire/commit/0a1d44c5d1a41e859fe8e6963275be14ccccfa1d))
* **worker:** page the client, backup and activity lists at 50 or 100 rows (OAB-127.1) ([d379d2b](https://github.com/moisesmorillo/vaultwire/commit/d379d2b4ae73bd935011cd590cb0ff663d8baec7))
* **worker:** run blob cleanup only in the configured vault object and report its totals (OAB-127.8) ([48e3c53](https://github.com/moisesmorillo/vaultwire/commit/48e3c53dc17e16595ef6a5502c3a731ce0ab3549))
* **worker:** store the owner preferences in the Vault (OAB-127.4) ([251a4c6](https://github.com/moisesmorillo/vaultwire/commit/251a4c69191fb96561b440afdbc6503be0bb5b56))


### Bug Fixes

* **console:** correct the review findings of the measurement charts (OAB-127.5) ([35e5ac0](https://github.com/moisesmorillo/vaultwire/commit/35e5ac0d6ffb1ebc79201f77e19e334ee180383c))
* **console:** give the charts the time zone of the owner (OAB-127.12) ([43a5abb](https://github.com/moisesmorillo/vaultwire/commit/43a5abbb2962c0b892612d7470b9ea79010b71e6))
* **plugin:** accept unknown attention codes and correct the capacity review findings (OAB-127.6) ([5914b02](https://github.com/moisesmorillo/vaultwire/commit/5914b02d7df134b4173ec2ebee3740ce61143976))
* **worker:** bound the cursor cleanup and set the script size bound (OAB-127.10) ([ab64a07](https://github.com/moisesmorillo/vaultwire/commit/ab64a071f7f878e6e127fc3cf9be946d67c79f76))
* **worker:** keep a safe activity cursor above the head and one order for exports with one start time (OAB-127.1) ([a8dbb37](https://github.com/moisesmorillo/vaultwire/commit/a8dbb374368a8d5789e149d004afca6c54437565))
* **worker:** keep the preferences revision in its own counter (OAB-127.4) ([920d4f4](https://github.com/moisesmorillo/vaultwire/commit/920d4f48b961250aca4449974f86cc46f501b74f))
* **worker:** measure the storage use at most each 10 minutes, count only kept backups and start no run from a continue request (OAB-127.8) ([c378433](https://github.com/moisesmorillo/vaultwire/commit/c37843324ac72405c093eb7b3689159830df33b3))

## [2.34.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.33.2...worker-v2.34.0) (2026-12-31)


### Features

* **worker:** add schema 23 with the measurement hours table (OAB-127.2) ([e6eef54](https://github.com/moisesmorillo/vaultwire/commit/e6eef54f788413699942a1a175530472e7370d14))
* **worker:** add the owner read of the measurement history (OAB-127.2) ([fa38aea](https://github.com/moisesmorillo/vaultwire/commit/fa38aea2f5c91fd328ab2ba439e47255b25ae9d2))
* **worker:** record and prune measurement hours (OAB-127.2) ([066650f](https://github.com/moisesmorillo/vaultwire/commit/066650f1508a68faec3707328147425cabc56653))


### Bug Fixes

* **worker:** bound the history read with clients and isolate the prune (OAB-127.2) ([48fa4c4](https://github.com/moisesmorillo/vaultwire/commit/48fa4c4428d23024cd77cff20861a5ca0b0533a8))
* **worker:** harden the measurement history read and prune (OAB-127.2) ([ddeb3f5](https://github.com/moisesmorillo/vaultwire/commit/ddeb3f5dc5dbdf96a387d6b75e49fd640180d3f7))

## [2.33.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.33.1...worker-v2.33.2) (2026-12-31)


### Bug Fixes

* **worker:** capture an export with many pruned text files (OAB-126) ([74b8303](https://github.com/moisesmorillo/vaultwire/commit/74b83036bddb41b2b7cbee365bbc26eba218fbef))

## [2.33.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.33.0...worker-v2.33.1) (2026-12-31)


### Bug Fixes

* **worker:** redirect the bare owner root to the path that Access covers (OAB-92.3) ([167a60d](https://github.com/moisesmorillo/vaultwire/commit/167a60deafa1094b95418dcb1545dfe7ac6b9b5b))

## [2.33.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.32.0...worker-v2.33.0) (2026-12-31)


### Features

* **console:** add the Activity screen with the client and the text diff of each change (OAB-92.5) ([c50f9bc](https://github.com/moisesmorillo/vaultwire/commit/c50f9bc8e64e459a8638c7582c7fdf8000eccc50))
* **console:** add the owner console application shell (OAB-92.3) ([fa63953](https://github.com/moisesmorillo/vaultwire/commit/fa6395379bd1c5dd5884740c61f760edd139d513))
* **ui:** add interface languages and apply the design review rules (OAB-92) ([0effbf7](https://github.com/moisesmorillo/vaultwire/commit/0effbf7911671ec7730dc7f56745bef25fe51503))
* **worker:** add the activity routes of the owner console API (OAB-92.5) ([14285ae](https://github.com/moisesmorillo/vaultwire/commit/14285ae597151babfd225f069687925a750fa6cd))
* **worker:** add the owner activity read and its Vault RPC (OAB-92.5) ([b8f81d6](https://github.com/moisesmorillo/vaultwire/commit/b8f81d602fa0878de70792e0e2201da388e4f0ff))
* **worker:** add the owner console JSON API (OAB-92.3) ([235b2ce](https://github.com/moisesmorillo/vaultwire/commit/235b2ce72bc74c4c3d983de9d245d2a8eebfd952))
* **worker:** restyle the static pages with the design system (OAB-92.2) ([904bcbe](https://github.com/moisesmorillo/vaultwire/commit/904bcbe4fb4036cbf51ca56d3c4083832b477510))
* **worker:** retire the server-rendered owner pages and their form routes (OAB-92.3) ([0f91e73](https://github.com/moisesmorillo/vaultwire/commit/0f91e73972026b3a805285366e6836ebb8fd2af6))


### Bug Fixes

* **console:** make three change states true and visible (OAB-92.3) ([bee5cf6](https://github.com/moisesmorillo/vaultwire/commit/bee5cf65a21ec0d26a3d108837c480ac993210c2))
* **console:** show the full device caption and shorten prose lines (OAB-92.3) ([b0586bc](https://github.com/moisesmorillo/vaultwire/commit/b0586bc82c65f08d5b636440ad48c4cc83693869))
* **ui:** limit the narrow identifier rule to scope rows (OAB-92.2) ([14a6cb0](https://github.com/moisesmorillo/vaultwire/commit/14a6cb095786fe54cc5ee7c4c92f24aea6d5d61f))
* **worker:** check the observed client generation in a revocation and a removal (OAB-92.3) ([624d5dc](https://github.com/moisesmorillo/vaultwire/commit/624d5dcdff6885a39912d714e4aa6622f8c1784d))
* **worker:** check the page cursor and the record selection with the protocol schemas (OAB-92.3) ([d31f622](https://github.com/moisesmorillo/vaultwire/commit/d31f622a1e763dc52d08ce03e8c095bae022c3cd))
* **worker:** give the plain body for an ambiguous Accept header (OAB-92.2) ([c4fcc29](https://github.com/moisesmorillo/vaultwire/commit/c4fcc292cc1cbb9d64fce3c035de792d55fcd1aa))
* **worker:** leave the delete permission clear at the start (OAB-92.2) ([20aaed2](https://github.com/moisesmorillo/vaultwire/commit/20aaed2828b1225d5a9143e456596ee068eb5cab))
* **worker:** make Deny the default and correct the review findings (OAB-92.2) ([4fbbe3f](https://github.com/moisesmorillo/vaultwire/commit/4fbbe3f1f85d96fbaf5a8ddb94a1d16615bdcb7d))
* **worker:** match the activity filters as plain text and check each query pair (OAB-92.5) ([a5df00f](https://github.com/moisesmorillo/vaultwire/commit/a5df00f82601db759c09563c2a91cfe018bdfe2d))
* **worker:** reject ambiguous change bodies and restore the record refusal order (OAB-92.3) ([b8ef725](https://github.com/moisesmorillo/vaultwire/commit/b8ef725a8ac98c7bcf1eba78ff126811ad564e91))

## [2.32.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.31.0...worker-v2.32.0) (2026-12-28)


### Features

* **worker:** accept each Git host for a memory project (OAB-76.8) ([a90856d](https://github.com/moisesmorillo/vaultwire/commit/a90856d43da1566d8f94a7fa38c3211186474421))

## [2.31.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.30.0...worker-v2.31.0) (2026-12-27)


### Features

* **worker:** allow 32 memory projects (OAB-76.8) ([82d2625](https://github.com/moisesmorillo/vaultwire/commit/82d2625cfdb6b98795ba264c2f3aaf7bb1b8ee3f))

## [2.30.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.29.0...worker-v2.30.0) (2026-12-27)


### Features

* **worker:** count the staged import items of a project (OAB-76.8) ([de27f03](https://github.com/moisesmorillo/vaultwire/commit/de27f03e6709f0983301903ee6bd6496f0128ed8))

## [2.29.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.28.0...worker-v2.29.0) (2026-12-27)


### Features

* **worker:** move memory to the permanent root (OAB-76.8) ([2339636](https://github.com/moisesmorillo/vaultwire/commit/2339636f0a837cefbc6b895761621a2d94908b63))

## [2.28.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.27.4...worker-v2.28.0) (2026-12-23)


### Features

* **worker:** let the owner publish staged import items (OAB-76.8) ([ed4372d](https://github.com/moisesmorillo/vaultwire/commit/ed4372dd40d085cb8d39ed63a3ae36ba640196af))
* **worker:** stage import items for the owner (OAB-76.8) ([ebefe82](https://github.com/moisesmorillo/vaultwire/commit/ebefe8287757fee90151334fa290de3bea2922f1))

## [2.27.4](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.27.3...worker-v2.27.4) (2026-12-16)


### Bug Fixes

* **worker:** let eight recalls run at the same time (OAB-76.20) ([5e2ace8](https://github.com/moisesmorillo/vaultwire/commit/5e2ace8868424daa2b41ba4db63eb41f7a9414cf))

## [2.27.3](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.27.2...worker-v2.27.3) (2026-12-16)


### Bug Fixes

* **worker:** give old memory records their local vector (OAB-76.20) ([8e67c54](https://github.com/moisesmorillo/vaultwire/commit/8e67c547cd0853ba03cb110bd1adf856493be760))

## [2.27.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.27.1...worker-v2.27.2) (2026-12-16)


### Bug Fixes

* **worker:** do not recall the memories of neighbour files (OAB-76.20) ([5ca0fa1](https://github.com/moisesmorillo/vaultwire/commit/5ca0fa1f6d6f196d5b8912a37c7968b1fb79a2c0))

## [2.27.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.27.0...worker-v2.27.1) (2026-12-16)


### Bug Fixes

* **worker:** recall without Vectorize when the local vectors are complete (OAB-76.20) ([e811bcd](https://github.com/moisesmorillo/vaultwire/commit/e811bcd62598f3e1b8d53febf87d0eaf38bc9740))

## [2.27.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.26.0...worker-v2.27.0) (2026-12-16)


### Features

* **worker:** let the owner delete memory records (OAB-76.10) ([c50f3c3](https://github.com/moisesmorillo/vaultwire/commit/c50f3c3171c3af68a8a1fbb66653e5679a4a93ec))
* **worker:** show the memory records to the owner (OAB-76.10) ([1189d46](https://github.com/moisesmorillo/vaultwire/commit/1189d462bbeaaff87247381f052daadb9b7d0d94))

## [2.26.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.25.0...worker-v2.26.0) (2026-12-16)


### Features

* **memory:** give the memory of a failed command to the model on each host (OAB-76.20) ([895a5a6](https://github.com/moisesmorillo/vaultwire/commit/895a5a6e8d37571e5c74dbce0c6bbea8470cde17))


### Bug Fixes

* **memory-core:** send a class or an ERR code only from tracked source (OAB-76.20) ([c5128d2](https://github.com/moisesmorillo/vaultwire/commit/c5128d2abbcf71617b0c0ae84753650d97a5fc2e))
* **worker:** need more than one common word in automatic recall (OAB-76.20) ([7b73827](https://github.com/moisesmorillo/vaultwire/commit/7b738272b6a842ac3bcd5130a9a563555363b379))

## [2.25.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.24.4...worker-v2.25.0) (2026-12-16)


### Features

* **worker:** let recall limits follow the use of a session (OAB-76.20) ([8e93489](https://github.com/moisesmorillo/vaultwire/commit/8e93489d14784a79d9f1e2c1d77f7780a0c4190e))


### Bug Fixes

* **memory-claude-code:** keep only a session key that the host proved (OAB-76.20) ([507486d](https://github.com/moisesmorillo/vaultwire/commit/507486d06696aeebead5c5f8c7dcf295bb830094))

## [2.24.4](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.24.3...worker-v2.24.4) (2026-12-16)


### Bug Fixes

* **worker:** find a new memory by meaning in seconds (OAB-76.19) ([52d28d0](https://github.com/moisesmorillo/vaultwire/commit/52d28d0995c1b76b36c5f6938ec25fe12b8178a8))
* **worker:** limit the retention scan of index alarms (OAB-76.19) ([366e964](https://github.com/moisesmorillo/vaultwire/commit/366e9643d5675f7d5907d9153fd6db5609ddd5db))

## [2.24.3](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.24.2...worker-v2.24.3) (2026-12-15)


### Bug Fixes

* **memory-pi:** finish the session preparation before the first print mode prompt (OAB-76.17) ([cd0de11](https://github.com/moisesmorillo/vaultwire/commit/cd0de11475f4fd509d81497502a9208a51fec20a))
* **worker:** keep an alarm that a capture requests during an index batch (OAB-76.17) ([fc853ef](https://github.com/moisesmorillo/vaultwire/commit/fc853effa6a01242548760256bd2049871f54f20))
* **worker:** lower the minimum semantic recall score to 0.50 (OAB-76.17) ([66eb973](https://github.com/moisesmorillo/vaultwire/commit/66eb973298d50d3f15c8e2d60bedf3f00a1dba2e))
* **worker:** show counts and ranges in the text of partial edits (OAB-114) ([#309](https://github.com/moisesmorillo/vaultwire/issues/309)) ([a01a7e3](https://github.com/moisesmorillo/vaultwire/commit/a01a7e3b26f89a4860e866bfb1e6c3e779ef8f8c))

## [2.24.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.24.1...worker-v2.24.2) (2026-12-15)


### Bug Fixes

* **worker:** keep an alarm that a capture requests during an index batch (OAB-76.17) ([fc853ef](https://github.com/moisesmorillo/vaultwire/commit/fc853effa6a01242548760256bd2049871f54f20))
* **worker:** lower the minimum semantic recall score to 0.50 (OAB-76.17) ([66eb973](https://github.com/moisesmorillo/vaultwire/commit/66eb973298d50d3f15c8e2d60bedf3f00a1dba2e))

## [2.24.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.24.0...worker-v2.24.1) (2026-12-15)


### Bug Fixes

* **worker:** show counts and ranges in the text of partial edits (OAB-114) ([#309](https://github.com/moisesmorillo/vaultwire/issues/309)) ([a01a7e3](https://github.com/moisesmorillo/vaultwire/commit/a01a7e3b26f89a4860e866bfb1e6c3e779ef8f8c))

## [2.24.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.23.2...worker-v2.24.0) (2026-12-15)


### Features

* **worker:** administer memory in the web owner console and turn semantic recall on by default ([0767a07](https://github.com/moisesmorillo/vaultwire/commit/0767a07bb0ac0981180fb2c4284b936374382302))

## [2.23.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.23.1...worker-v2.23.2) (2026-12-15)


### Bug Fixes

* **worker:** do not ask for a new read when only region text is cut (OAB-112) ([#302](https://github.com/moisesmorillo/vaultwire/issues/302)) ([cac77b4](https://github.com/moisesmorillo/vaultwire/commit/cac77b4ba9a440afc48db02d537dc2740218199a))

## [2.23.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.23.0...worker-v2.23.1) (2026-12-14)


### Bug Fixes

* **worker:** say that matched_query needs a search filter ([#300](https://github.com/moisesmorillo/vaultwire/issues/300)) ([4908268](https://github.com/moisesmorillo/vaultwire/commit/4908268e8c919ab339bd6286a23edc14211c48c1))

## [2.23.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.22.1...worker-v2.23.0) (2026-12-14)


### Features

* **worker:** enable agent memory in production for the pilot (OAB-76.7) ([#297](https://github.com/moisesmorillo/vaultwire/issues/297)) ([aab9253](https://github.com/moisesmorillo/vaultwire/commit/aab9253a72bbb8e620f95f091f37d1277ff14fe7))

## [2.22.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.22.0...worker-v2.22.1) (2026-12-14)


### Bug Fixes

* **worker:** run all six cross-host memory smoke pairs with the real hosts ([#295](https://github.com/moisesmorillo/vaultwire/issues/295)) ([1b5eb07](https://github.com/moisesmorillo/vaultwire/commit/1b5eb07d489613b6d1bd78a0447f8141e0a9a107))

## [2.22.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.21.0...worker-v2.22.0) (2026-12-14)


### Features

* **worker:** add hybrid memory recall (OAB-76.4) ([#289](https://github.com/moisesmorillo/vaultwire/issues/289)) ([91f7310](https://github.com/moisesmorillo/vaultwire/commit/91f7310f14a6432aefae6c50b875df96a04d0aa6))

## [2.21.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.20.0...worker-v2.21.0) (2026-12-14)


### Features

* **worker:** gate signed attachment uploads on folder guide tokens ([#291](https://github.com/moisesmorillo/vaultwire/issues/291)) ([20a07c2](https://github.com/moisesmorillo/vaultwire/commit/20a07c25ed2c384bbd1bb4a4167810041fd04edc))

## [2.20.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.19.1...worker-v2.20.0) (2026-12-14)


### Features

* **worker:** add literal memory recall (OAB-76.4) ([#283](https://github.com/moisesmorillo/vaultwire/issues/283)) ([800156d](https://github.com/moisesmorillo/vaultwire/commit/800156de780c2f037e3d042658baae5cf304b943))


### Bug Fixes

* publish MCP output schemas that tolerate additive fields ([#284](https://github.com/moisesmorillo/vaultwire/issues/284)) ([7fe3e15](https://github.com/moisesmorillo/vaultwire/commit/7fe3e1551d8be90bab37aba217cc48884d4db77c))

## [2.19.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.19.0...worker-v2.19.1) (2026-12-13)


### Bug Fixes

* stop load-dependent test flakes and document MCP attachment limits ([#277](https://github.com/moisesmorillo/vaultwire/issues/277)) ([8edc376](https://github.com/moisesmorillo/vaultwire/commit/8edc3763a65e46dfc17cd3228c2d3de519a4036d))

## [2.19.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.18.0...worker-v2.19.0) (2026-12-13)


### Features

* **worker:** gate MCP writes on folder guide tokens ([#275](https://github.com/moisesmorillo/vaultwire/issues/275)) ([7dc8a02](https://github.com/moisesmorillo/vaultwire/commit/7dc8a02dfb7ee98d9a3211c9637925fee133a903))

## [2.18.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.17.0...worker-v2.18.0) (2026-12-13)


### Features

* **worker:** return bounded edit evidence and split the vaultwire skill ([#272](https://github.com/moisesmorillo/vaultwire/issues/272)) ([28b5b28](https://github.com/moisesmorillo/vaultwire/commit/28b5b285aaebf3afd8ba1752b8aadd34e8453e80))

## [2.17.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.16.0...worker-v2.17.0) (2026-12-13)


### Features

* **worker:** add signed one-use attachment upload and download URLs ([#270](https://github.com/moisesmorillo/vaultwire/issues/270)) ([d38eebe](https://github.com/moisesmorillo/vaultwire/commit/d38eebeef42f6ba907e9951c1eac5d80fc0aa37c))

## [2.16.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.15.0...worker-v2.16.0) (2026-12-13)


### Features

* **worker:** add search_notes query lists and body-only note reads ([#263](https://github.com/moisesmorillo/vaultwire/issues/263)) ([775bd3d](https://github.com/moisesmorillo/vaultwire/commit/775bd3da5cbcc4d2a66e83d307bc30a31cd44140))

## [2.15.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.14.0...worker-v2.15.0) (2026-12-13)


### Features

* **plugin:** show owner memory issues in the Memory view ([#264](https://github.com/moisesmorillo/vaultwire/issues/264)) ([275ff6b](https://github.com/moisesmorillo/vaultwire/commit/275ff6b8fd81d4962a2ac96230da134bcbbd6d6a))

## [2.14.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.13.0...worker-v2.14.0) (2026-12-13)


### Features

* **worker:** add the memory capture route ([#261](https://github.com/moisesmorillo/vaultwire/issues/261)) ([08ca66d](https://github.com/moisesmorillo/vaultwire/commit/08ca66d486c7df828fdd2ad97e542803f448cfc5))

## [2.13.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.12.0...worker-v2.13.0) (2026-12-13)


### Features

* **worker:** add MCP attachment list, upload and read tools ([#256](https://github.com/moisesmorillo/vaultwire/issues/256)) ([2dab9d5](https://github.com/moisesmorillo/vaultwire/commit/2dab9d54a97f4f36d713f98860c019bdda48416b))

## [2.12.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.11.0...worker-v2.12.0) (2026-12-13)


### Features

* **worker:** project pilot memory notes on ordinary writes ([#251](https://github.com/moisesmorillo/vaultwire/issues/251)) ([bd28df5](https://github.com/moisesmorillo/vaultwire/commit/bd28df5f662f85703895bc34585a4b220237cab1))

## [2.11.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.10.0...worker-v2.11.0) (2026-12-13)


### Features

* **worker:** add the owner memory console resource ([#246](https://github.com/moisesmorillo/vaultwire/issues/246)) ([4eff23c](https://github.com/moisesmorillo/vaultwire/commit/4eff23cd42f14869dcae58dab7348492a5c339d7))

## [2.10.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.9.0...worker-v2.10.0) (2026-12-13)


### Features

* **worker:** add the agent memory authority and OAuth resource (OAB-76.2 PR A) ([#242](https://github.com/moisesmorillo/vaultwire/issues/242)) ([bef6ab9](https://github.com/moisesmorillo/vaultwire/commit/bef6ab967996be8cdb4fad119122584aab6bd220))

## [2.9.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.8.2...worker-v2.9.0) (2026-12-13)


### Features

* **worker:** serve a Vaultwire usage skill to MCP clients ([#238](https://github.com/moisesmorillo/vaultwire/issues/238)) ([909a7d0](https://github.com/moisesmorillo/vaultwire/commit/909a7d00d1cb5ad66c2d4f229491f95ac76487fc))

## [2.8.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.8.1...worker-v2.8.2) (2026-12-13)


### Bug Fixes

* **worker:** skip YAML frontmatter when append_under_heading finds its heading ([#236](https://github.com/moisesmorillo/vaultwire/issues/236)) ([936d741](https://github.com/moisesmorillo/vaultwire/commit/936d74101636a9b41e7ebc25f9f76cac59dc56c3))

## [2.8.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.8.0...worker-v2.8.1) (2026-12-13)


### Bug Fixes

* **worker:** keep filtered search snippets inside the requested scope ([#234](https://github.com/moisesmorillo/vaultwire/issues/234)) ([6ecc112](https://github.com/moisesmorillo/vaultwire/commit/6ecc112814a9abcc10f4958d388905a9e796d459))

## [2.8.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.7.0...worker-v2.8.0) (2026-12-13)


### Features

* **worker:** add query_notes and read_notes MCP tools ([#232](https://github.com/moisesmorillo/vaultwire/issues/232)) ([fe2ec6b](https://github.com/moisesmorillo/vaultwire/commit/fe2ec6b71da3099fc30e544a2cbd49f4941db863))

## [2.7.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.6.0...worker-v2.7.0) (2026-12-13)


### Features

* **worker:** add partial note edits, section reads, task toggles, and search filters ([#229](https://github.com/moisesmorillo/vaultwire/issues/229)) ([6761dba](https://github.com/moisesmorillo/vaultwire/commit/6761dba9abe5132b857d1f5c5f2a8be0d8ea914d))

## [2.6.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.5.0...worker-v2.6.0) (2026-12-12)


### Features

* **worker:** serve MCP 2026-07-28 next to the 2025 protocol era ([#221](https://github.com/moisesmorillo/vaultwire/issues/221)) ([b0ceba1](https://github.com/moisesmorillo/vaultwire/commit/b0ceba1aac8622f123f3b4106e8f9a6e607de663))

## [2.5.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.4.0...worker-v2.5.0) (2026-12-12)


### Features

* **worker:** serve a public home page and log MCP initialize ([#218](https://github.com/moisesmorillo/vaultwire/issues/218)) ([8cc6237](https://github.com/moisesmorillo/vaultwire/commit/8cc62370e71f20b611be7984b541e09134d8b646))

## [2.4.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.3.1...worker-v2.4.0) (2026-12-12)


### Features

* **worker:** store the client kind and serve /favicon.ico ([#215](https://github.com/moisesmorillo/vaultwire/issues/215)) ([5321a02](https://github.com/moisesmorillo/vaultwire/commit/5321a024afd927be7f9beb3d651937e6c6a9e7c5))

## [2.3.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.3.0...worker-v2.3.1) (2026-12-12)


### Bug Fixes

* **worker:** complete revoke cleanup and derive client names at consent ([#213](https://github.com/moisesmorillo/vaultwire/issues/213)) ([b2d8108](https://github.com/moisesmorillo/vaultwire/commit/b2d810885babe7d5d6ecf6f73be95b387272ba33))

## [2.3.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.2.2...worker-v2.3.0) (2026-12-12)


### Features

* **worker:** advertise Vaultwire branding to MCP clients ([#211](https://github.com/moisesmorillo/vaultwire/issues/211)) ([b2bc6e9](https://github.com/moisesmorillo/vaultwire/commit/b2bc6e90ce2eb08cc42303df9422283abac1f645))

## [2.2.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.2.1...worker-v2.2.2) (2026-12-12)


### Bug Fixes

* **worker:** make /mcp a canonical OAuth resource ([#209](https://github.com/moisesmorillo/vaultwire/issues/209)) ([d9762a2](https://github.com/moisesmorillo/vaultwire/commit/d9762a239ca94b59abba32e4556c087383d82283))

## [2.2.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.2.0...worker-v2.2.1) (2026-12-12)


### Bug Fixes

* **worker:** log sanitized invalid_target token requests ([#206](https://github.com/moisesmorillo/vaultwire/issues/206)) ([2bc817f](https://github.com/moisesmorillo/vaultwire/commit/2bc817f3287178adb04787b6a2f1e92bb2031478))
* **worker:** return MCP tool errors as text content ([#207](https://github.com/moisesmorillo/vaultwire/issues/207)) ([4fb3257](https://github.com/moisesmorillo/vaultwire/commit/4fb32579b0c998b56ea4ea368fe608a82cfaf8c6))

## [2.2.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.1.1...worker-v2.2.0) (2026-12-01)


### Features

* **worker:** activate sync-aware note links ([#198](https://github.com/moisesmorillo/vaultwire/issues/198)) ([84e4504](https://github.com/moisesmorillo/vaultwire/commit/84e45048eaafd86501c04c10c5364cdc9a0a37ae))

## [2.1.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.1.0...worker-v2.1.1) (2026-12-01)


### Bug Fixes

* **plugin:** open the requested note after sync ([#194](https://github.com/moisesmorillo/vaultwire/issues/194)) ([280d6ff](https://github.com/moisesmorillo/vaultwire/commit/280d6ff0e5a8389c361b97407f0bb51c363bb7db))

## [2.1.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v2.0.0...worker-v2.1.0) (2026-11-30)


### Features

* **worker:** match the note bridge to the Vaultwire dashboard ([#188](https://github.com/moisesmorillo/vaultwire/issues/188)) ([c04c102](https://github.com/moisesmorillo/vaultwire/commit/c04c102fe467cfd0f8415aae85794c1a364ba23f))

## [2.0.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.2.0...worker-v2.0.0) (2026-11-30)


### ⚠ BREAKING CHANGES

* **worker:** return HTTPS bridge links for MCP notes ([#186](https://github.com/moisesmorillo/vaultwire/issues/186))

### Features

* **worker:** return HTTPS bridge links for MCP notes ([#186](https://github.com/moisesmorillo/vaultwire/issues/186)) ([3dab26a](https://github.com/moisesmorillo/vaultwire/commit/3dab26aee410914ef743645a5bded5ac20c46f60))

## [1.2.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.1.0...worker-v1.2.0) (2026-11-30)


### Features

* **mcp:** return native Obsidian note links by default ([#183](https://github.com/moisesmorillo/vaultwire/issues/183)) ([6e9523c](https://github.com/moisesmorillo/vaultwire/commit/6e9523cff74aff834e4d875015fe911126bacaf0))

## [1.1.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.0.5...worker-v1.1.0) (2026-11-11)


### Features

* support native Obsidian Bases sync and MCP tools ([#171](https://github.com/moisesmorillo/vaultwire/issues/171)) ([fafad5b](https://github.com/moisesmorillo/vaultwire/commit/fafad5b06805fc6ec9f3d9d100ec50ea6b5af0f6))

## [1.0.5](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.0.4...worker-v1.0.5) (2026-11-11)


### Bug Fixes

* **worker:** release cancelled blob reads, refuse DO overload, speed up feed pages ([#166](https://github.com/moisesmorillo/vaultwire/issues/166)) ([21d04c9](https://github.com/moisesmorillo/vaultwire/commit/21d04c977c0fe3fb3a95cf4599086d341ed85fb4))

## [1.0.4](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.0.3...worker-v1.0.4) (2026-11-10)


### Bug Fixes

* **worker:** declare a 30 s CPU limit for production ([#163](https://github.com/moisesmorillo/vaultwire/issues/163)) ([9624be4](https://github.com/moisesmorillo/vaultwire/commit/9624be4a8bd1db246f2da69baf7894e23ce0155b))

## [1.0.3](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.0.2...worker-v1.0.3) (2026-11-10)


### Bug Fixes

* stop truncated feed bodies and read-slot exhaustion under MCP load ([#156](https://github.com/moisesmorillo/vaultwire/issues/156)) ([6a81f29](https://github.com/moisesmorillo/vaultwire/commit/6a81f29091f205886dc2a0b8d20dfea629fe623d))

## [1.0.2](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.0.1...worker-v1.0.2) (2026-11-10)


### Bug Fixes

* **worker:** compact consent scope layout ([#152](https://github.com/moisesmorillo/vaultwire/issues/152)) ([37ad057](https://github.com/moisesmorillo/vaultwire/commit/37ad05763ddba5548136fb7d63187f9244289eb3))

## [1.0.1](https://github.com/moisesmorillo/vaultwire/compare/worker-v1.0.0...worker-v1.0.1) (2026-11-10)


### Bug Fixes

* **worker:** recover read slots and bound burst admission ([#147](https://github.com/moisesmorillo/vaultwire/issues/147)) ([965d95a](https://github.com/moisesmorillo/vaultwire/commit/965d95a0910d7e3d1180c11ea1f31c9ecb47d07b))

## [1.0.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v0.6.0...worker-v1.0.0) (2026-11-09)


### ⚠ BREAKING CHANGES

* complete Vaultwire rename and selectable OAuth consent ([#143](https://github.com/moisesmorillo/vaultwire/issues/143))

### Features

* complete Vaultwire rename and selectable OAuth consent ([#143](https://github.com/moisesmorillo/vaultwire/issues/143)) ([433c02f](https://github.com/moisesmorillo/vaultwire/commit/433c02f8f23d9398d3aeaee63b33069c14b9972f))

## [0.6.0](https://github.com/moisesmorillo/vaultwire/compare/worker-v0.5.0...worker-v0.6.0) (2026-11-09)


### Features

* **worker:** one Vaultwire mark across console, consent and README ([#139](https://github.com/moisesmorillo/vaultwire/issues/139)) ([92edc22](https://github.com/moisesmorillo/vaultwire/commit/92edc22b0f152037d901813f4b042bc90bbaf495))

## [0.5.0](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/worker-v0.4.1...worker-v0.5.0) (2026-11-08)


### Features

* **worker:** switch the owner console to the Rosé Pine palette ([#126](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/126)) ([a0780aa](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/a0780aa72d0575c11b0aa2ea6e7387597e3d8b42))

## [0.4.1](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/worker-v0.4.0...worker-v0.4.1) (2026-11-08)


### Bug Fixes

* **worker:** inject the Worker version into the owner shell ([#123](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/123)) ([ceab8cc](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/ceab8cc3b7128d23e88a9b18c1608256b6d8ca26))

## [0.4.0](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/worker-v0.3.0...worker-v0.4.0) (2026-11-08)


### Features

* **worker:** polish owner console after live review ([#121](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/121)) ([4f5609c](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/4f5609c1bb685511d58380b3215a79c25eaf9e79))

## [0.3.0](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/worker-v0.2.0...worker-v0.3.0) (2026-11-08)


### Features

* **worker:** add owner console foundation ([#113](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/113)) ([da71681](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/da71681c047ec87a49fb7ca5d9ccec79f52ed7b2))
* **worker:** restyle OAuth consent page ([#115](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/115)) ([be8cd0c](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/be8cd0c7adfed4aad66b46279913f29569519db2))
* **worker:** restyle owner console measurements and storage ([#116](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/116)) ([bf07472](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/bf07472ac922747f8bf043ce51561eee422a436c))

## [0.2.0](https://github.com/moisesmorillo/obsidian-ai-bridge/compare/worker-v0.1.0...worker-v0.2.0) (2026-11-07)


### Features

* automate plugin and Worker releases with Release Please ([#106](https://github.com/moisesmorillo/obsidian-ai-bridge/issues/106)) ([eb35862](https://github.com/moisesmorillo/obsidian-ai-bridge/commit/eb358625d644f99add3bd6af329a8ed0d8d70ec3))
