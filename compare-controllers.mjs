import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { makeHouseBot, RULES_S3, runMatch, verifyReplay } from "./arena-sim.mjs";

const [candidatePath, opponentPath, countArgument = "4", seedArgument = "18203711"] = process.argv.slice(2);
const count = Number(countArgument);
const startSeed = Number(seedArgument);
if (!candidatePath || !opponentPath || !Number.isInteger(count) || count < 1 || count > 50 ||
    !Number.isInteger(startSeed)) {
  throw new Error("Usage: node compare-controllers.mjs CANDIDATE OPPONENT [sets per terrain] [seed]");
}

function load(path) {
  if (path.startsWith("house:")) return () => makeHouseBot({ style: path.slice(6), seed: 7 });
  const source = readFileSync(path, "utf8");
  const compile = new Function("globalThis", source);
  return () => {
    const globals = {};
    compile(globals);
    if (!globals.controller) throw new Error(`No controller exported by ${path}`);
    return globals.controller;
  };
}

const makeCandidate = load(candidatePath);
const makeOpponent = load(opponentPath);
const families = ["nature", "city", "bridge"];
const outcomes = families.map((family, familyIndex) => {
  const totals = { family, wins: 0, draws: 0, losses: 0, tickErrors: 0, badReplays: 0 };
  for (let i = 0; i < count; i++) {
    const seed = (startSeed + Math.imul(2654435761, 1 + i + 157 * familyIndex)) >>> 0;
    for (const side of [0, 1]) {
      const candidate = makeCandidate();
      const originalTick = candidate.tick;
      candidate.tick = function (observation) {
        try {
          return originalTick.call(this, observation);
        } catch (error) {
          totals.tickErrors++;
          if (totals.tickErrors === 1) console.error(error);
          throw error;
        }
      };
      const players = side === 0 ? [candidate, makeOpponent()] : [makeOpponent(), candidate];
      const options = { rules: RULES_S3, terrain: { family } };
      const match = runMatch(seed, ...players, options);
      if (match.final.winner === side) totals.wins++;
      else if (match.final.winner === 1 - side) totals.losses++;
      else totals.draws++;
      if (!verifyReplay(match.replay, options).ok) totals.badReplays++;
    }
  }
  console.log(JSON.stringify(totals));
  return totals;
});
const games = 2 * count * families.length;
const points = outcomes.reduce((sum, row) => sum + row.wins + row.draws / 2, 0);
console.log(JSON.stringify({ candidate: basename(candidatePath), opponent: basename(opponentPath), games, points }));
if (outcomes.some(row => row.badReplays || row.tickErrors)) process.exitCode = 1;
