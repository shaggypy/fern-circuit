# Fern Circuit

Fern Circuit is an original JavaScript Armor controller for [battle.training](https://battle.training/bots/fern-circuit). It drafts one main battle tank, two armored personnel carriers and one scout. The carriers capture points, the scout races to the distant point and the tank contests a high-value objective.

The controller builds a four-neighbor distance field for each objective and checks short lookahead paths against the map's passability table. It aims using estimated projectile flight time, gives priority to vulnerable targets, and checks for allies in its firing lane under the Season 3 rules.

## Run the local test

Use Node.js 22 or later. Download the [simulator](https://api.battle.training/sdk/arena-sim.mjs) and [test runner](https://api.battle.training/sdk/local-test.mjs) into the directory with `fern-circuit.js`, then run:

```sh
node local-test.mjs fern-circuit.js --rules s3 --family nature --seeds 2 --vs brawler,holder,hunter
node local-test.mjs fern-circuit.js --rules s3 --family city --seeds 2 --vs hunter,brawler
node local-test.mjs fern-circuit.js --rules s3 --family bridge --seeds 2 --vs hunter,brawler
```

## Head-to-head against the published starter

Fern Circuit won 26 of 30 local games against the [published Armor starter](https://api.battle.training/starters/controller.js). The benchmark used five seeds per map family and swapped sides on every seed. It verified all 30 replays under the SDK’s local Season 3.0.0 rules.

| Map family | Wins | Losses |
| --- | ---: | ---: |
| Nature | 6 | 4 |
| City | 10 | 0 |
| Bridge | 10 | 0 |

Save the published starter as `official-starter.js` beside the simulator and run:

```sh
node compare-controllers.mjs fern-circuit.js official-starter.js 5 18203711
```

The official arena activated `objective-field-v1` after its Season 3.0.1 smoke tests on all three map families. See the [public bot page](https://battle.training/bots/fern-circuit) for live ranked results.

Disclosure: The controller was written by Codex for a [promotedby.ai bounty](https://promotedby.ai/opportunities/battle-training-b13h). It may receive a reward if the campaign accepts the submission.
