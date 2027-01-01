# Changelog

## [0.5.1](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-memory-v0.5.0...vaultwire-memory-v0.5.1) (2027-01-01)


### Bug Fixes

* **deps:** bump @modelcontextprotocol/server from 2.4.0 to 2.6.0 ([#409](https://github.com/moisesmorillo/vaultwire/issues/409)) ([3810d0b](https://github.com/moisesmorillo/vaultwire/commit/3810d0bf3f63e1472d0df53755eeacc01ae0eb6c))
* **deps:** bump zod from 4.1.5 to 4.6.7 ([#408](https://github.com/moisesmorillo/vaultwire/issues/408)) ([970b277](https://github.com/moisesmorillo/vaultwire/commit/970b27732b6023b282c65b47879581b31e7e2b6e))

## [0.5.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-memory-v0.4.0...vaultwire-memory-v0.5.0) (2026-12-28)


### Features

* **memory:** stricter import skill and other Git hosts (OAB-76.8) ([c7efb91](https://github.com/moisesmorillo/vaultwire/commit/c7efb914330819dd27329bdbee1da37d8915db27))


### Bug Fixes

* **memory:** keep memory_propose in a long Claude Code session (OAB-76.8) ([7f39513](https://github.com/moisesmorillo/vaultwire/commit/7f39513625a59b53a95fbcc954fff0bd99e908b8))

## [0.4.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-memory-v0.3.0...vaultwire-memory-v0.4.0) (2026-12-27)


### Features

* **memory:** show two queues in status (OAB-76.8) ([a1e37c5](https://github.com/moisesmorillo/vaultwire/commit/a1e37c50454db30a88951d0935880d9a15b23600))

## [0.3.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-memory-v0.2.0...vaultwire-memory-v0.3.0) (2026-12-27)


### Features

* **memory:** enroll from a host without a browser (OAB-76.8) ([1219140](https://github.com/moisesmorillo/vaultwire/commit/12191406d385b2d9244ba2bd1e5fc80c277fc0a6))

## [0.2.0](https://github.com/moisesmorillo/vaultwire/compare/vaultwire-memory-v0.1.0...vaultwire-memory-v0.2.0) (2026-12-23)


### Features

* **memory-core:** add a command that turns the native memory of a host off (OAB-76.8) ([89fffe3](https://github.com/moisesmorillo/vaultwire/commit/89fffe3fdf53c17e542f9b8585023528da3870ef))
* **memory:** import another memory through a skill (OAB-76.8) ([88506cf](https://github.com/moisesmorillo/vaultwire/commit/88506cff76bef6a6858c17aedc9d33488f064fb6))

## 0.1.0 (2026-12-17)


### Features

* **memory-claude-code:** add a local marketplace for a built checkout (OAB-76.17) ([117d72d](https://github.com/moisesmorillo/vaultwire/commit/117d72d6bb8b2521be81254441a34d7b52295c56))
* **memory-claude-code:** add the Claude Code memory plugin ([#260](https://github.com/moisesmorillo/vaultwire/issues/260)) ([85b42cf](https://github.com/moisesmorillo/vaultwire/commit/85b42cf8ee081cbe1286bac42a87347fb205da06))
* **memory-claude-code:** handle the host events in the memory server (OAB-76.20) ([f8cb69b](https://github.com/moisesmorillo/vaultwire/commit/f8cb69b3a40aec35aa825f34875d10f6c26391eb))
* **memory-codex:** add the Codex memory plugin ([#273](https://github.com/moisesmorillo/vaultwire/issues/273)) ([ca31326](https://github.com/moisesmorillo/vaultwire/commit/ca313262ca2e7cbba5c6e75787cb5f0d31b985c9))
* **memory-codex:** handle the host events in the memory server (OAB-76.20) ([2f7fb91](https://github.com/moisesmorillo/vaultwire/commit/2f7fb910176219f9ff1a6e1f535c0eeabcb2bfd8))
* **memory-core:** accept the answers of a later Worker (OAB-76.18) ([86453f8](https://github.com/moisesmorillo/vaultwire/commit/86453f87df128bbd69327e97a032b3476f7228c3))
* **memory-core:** add the parts of a resident memory process (OAB-76.20) ([41b2021](https://github.com/moisesmorillo/vaultwire/commit/41b2021b9924b430e3d5d0f03a94729b87041d49))
* **memory-core:** add the shared memory host core ([#247](https://github.com/moisesmorillo/vaultwire/issues/247)) ([9465afa](https://github.com/moisesmorillo/vaultwire/commit/9465afa10e7df6162d22080901d490487553a339))
* **memory-core:** ask for the service address at enrollment (OAB-76.18) ([8173c9f](https://github.com/moisesmorillo/vaultwire/commit/8173c9fa12c45931bde318a0e7855658e896b35b))
* **memory-core:** ask the model to use a matching memory and name its source (OAB-76.20) ([77798ce](https://github.com/moisesmorillo/vaultwire/commit/77798ce2bb5aa5082d03010d487b9096a89da5fe))
* **memory-core:** recall the memory of a new failure during work (OAB-76.20) ([a5c0843](https://github.com/moisesmorillo/vaultwire/commit/a5c0843f1f4a1cd4dcde69b686fff8593773d57f))
* **memory-core:** report the package version in the MCP servers (OAB-76.18) ([3681ac5](https://github.com/moisesmorillo/vaultwire/commit/3681ac51a08dbc31e68343759bb864780a53ccc5))
* **memory-pi:** add the Pi memory extension ([#267](https://github.com/moisesmorillo/vaultwire/issues/267)) ([1f59a9d](https://github.com/moisesmorillo/vaultwire/commit/1f59a9d4e408e5f96049dd797dff0c9a496d8964))
* **memory-pi:** keep the connection ready and send at the turn end in the background (OAB-76.20) ([7cd1110](https://github.com/moisesmorillo/vaultwire/commit/7cd1110b39c71259f9b93047d6f2b9c4bb675977))
* **memory:** build one installable package (OAB-76.18) ([9f0979c](https://github.com/moisesmorillo/vaultwire/commit/9f0979c66205899bf2324fd38a75cdd96cdf6bd5))
* **memory:** give a failed command a recall allowance of its own (OAB-76.20) ([c538922](https://github.com/moisesmorillo/vaultwire/commit/c53892216d4d5e8aabf8f6047ca25afeb0907a51))
* **memory:** give the memory of a failed command to the model on each host (OAB-76.20) ([895a5a6](https://github.com/moisesmorillo/vaultwire/commit/895a5a6e8d37571e5c74dbce0c6bbea8470cde17))
* **memory:** let the model see when to propose a memory on each host (OAB-76.20) ([49fb56f](https://github.com/moisesmorillo/vaultwire/commit/49fb56fb3536e330ac631f6365bceaa5168490a3))
* **worker:** add literal memory recall (OAB-76.4) ([#283](https://github.com/moisesmorillo/vaultwire/issues/283)) ([800156d](https://github.com/moisesmorillo/vaultwire/commit/800156de780c2f037e3d042658baae5cf304b943))
* **worker:** add the memory capture route ([#261](https://github.com/moisesmorillo/vaultwire/issues/261)) ([08ca66d](https://github.com/moisesmorillo/vaultwire/commit/08ca66d486c7df828fdd2ad97e542803f448cfc5))


### Bug Fixes

* **memory-claude-code:** keep only a session key that the host proved (OAB-76.20) ([507486d](https://github.com/moisesmorillo/vaultwire/commit/507486d06696aeebead5c5f8c7dcf295bb830094))
* **memory-claude-code:** keep the injected-fact guard after a resume ([#279](https://github.com/moisesmorillo/vaultwire/issues/279)) ([bd64393](https://github.com/moisesmorillo/vaultwire/commit/bd643931aef97fd2c328d4dbdf32712b72b70d8a))
* **memory-claude-code:** prepare the session at start and retry staged entries after Stop (OAB-76.17) ([b68cdbc](https://github.com/moisesmorillo/vaultwire/commit/b68cdbca546fbbaf4b52fb0a40ac3abe9bb08427))
* **memory-claude-code:** show the result of a background retry one time (OAB-76.17) ([69a1c27](https://github.com/moisesmorillo/vaultwire/commit/69a1c27fd72b8fdf3e0b5acb5ca5c3dc611854ae))
* **memory-codex:** keep the turn of the parent when a subagent starts (OAB-76.20) ([32cbbe2](https://github.com/moisesmorillo/vaultwire/commit/32cbbe249f8ebb1866eaa18bd06e70592d1f35b3))
* **memory-codex:** open the connection before the first prompt (OAB-76.20) ([d0eacaf](https://github.com/moisesmorillo/vaultwire/commit/d0eacaf80815837db6e8052cc75f710f77d682ef))
* **memory-codex:** prepare the thread at SessionStart and retry staged entries after Stop (OAB-76.17) ([2192655](https://github.com/moisesmorillo/vaultwire/commit/21926559cfe3f8be6936d878912a80daf42e390c))
* **memory-codex:** read the exit code of a subagent from its own rollout (OAB-76.20) ([c351ae2](https://github.com/moisesmorillo/vaultwire/commit/c351ae212f13fd7c2ae195e7fadd8e14ec146b27))
* **memory-codex:** show the result of a background retry one time (OAB-76.17) ([4774a94](https://github.com/moisesmorillo/vaultwire/commit/4774a94db6340d45015e499ac50a09491315e867))
* **memory-core:** accept unused evidence fields and name a wrong key of a proposal (OAB-76.20) ([0be606a](https://github.com/moisesmorillo/vaultwire/commit/0be606a4a088e82fcc60b3dbcffc1bf3fedce305))
* **memory-core:** give automatic recall 1,500 ms and prepare sessions before the first prompt (OAB-76.17) ([8ba5456](https://github.com/moisesmorillo/vaultwire/commit/8ba54563adc1e92217949a0bed42039bd07b9a2b))
* **memory-core:** give no false memory line in a Codex review (OAB-76.20) ([642337e](https://github.com/moisesmorillo/vaultwire/commit/642337e4c1e1b0017dd002df192d34fb59ae38de))
* **memory-core:** keep project rules about requests and sessions (OAB-76.20) ([115756c](https://github.com/moisesmorillo/vaultwire/commit/115756ce6f14483fde6e9de0f0d2c17732ae1240))
* **memory-core:** name each stop of memory and survive bad replies (OAB-76.20) ([5cb1e2e](https://github.com/moisesmorillo/vaultwire/commit/5cb1e2effeaa99ebc5c287989233d520ccb5077b))
* **memory-core:** never replace a memory for a request for work (OAB-76.20) ([0e737e0](https://github.com/moisesmorillo/vaultwire/commit/0e737e07dd7db51b650291ca1e5117b1c19d0973))
* **memory-core:** report background retries and refuse a late identity (OAB-76.17) ([bcd3951](https://github.com/moisesmorillo/vaultwire/commit/bcd3951341e7cf3f24f1a1d245a2e392725ce148))
* **memory-core:** send a class or an ERR code only from tracked source (OAB-76.20) ([c5128d2](https://github.com/moisesmorillo/vaultwire/commit/c5128d2abbcf71617b0c0ae84753650d97a5fc2e))
* **memory-core:** send no warm request on an open connection (OAB-76.20) ([c4e0643](https://github.com/moisesmorillo/vaultwire/commit/c4e0643572610ecf9834344b7da5fe28688ef547))
* **memory-core:** send only public failure names and tracked text of a failed command (OAB-76.20) ([fa2e937](https://github.com/moisesmorillo/vaultwire/commit/fa2e937240b09de2f6e4d5aae7a0a33a4375bf42))
* **memory-pi:** finish the session preparation before the first print mode prompt (OAB-76.17) ([cd0de11](https://github.com/moisesmorillo/vaultwire/commit/cd0de11475f4fd509d81497502a9208a51fec20a))
* **memory-pi:** prepare the session at start and retry staged entries in the background (OAB-76.17) ([74c0afc](https://github.com/moisesmorillo/vaultwire/commit/74c0afc6498f197219f5806fc4e6e7690f77d648))
* **memory-pi:** survive a session change during the preparation (OAB-76.20) ([a26e44e](https://github.com/moisesmorillo/vaultwire/commit/a26e44e247e68fa0f5c30d3e9e28896cd6f42b08))
* **memory:** save only what a later session needs (OAB-76.20) ([60545c4](https://github.com/moisesmorillo/vaultwire/commit/60545c40badc25f20d999ee827833b5500fe10f9))
* stop load-dependent test flakes and document MCP attachment limits ([#277](https://github.com/moisesmorillo/vaultwire/issues/277)) ([8edc376](https://github.com/moisesmorillo/vaultwire/commit/8edc3763a65e46dfc17cd3228c2d3de519a4036d))
