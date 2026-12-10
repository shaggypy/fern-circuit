// Original battle.training Armor controller.
// Prefer holding a scoring lead, then use the tank's range to contest the
// remaining point. Path fields keep the same plan usable on each map family.
(() => {
  const FP = 65536;
  const fullTurn = 4096;
  const infinity = 0xffff;
  let map, rules, side, points, plans;

  const tile = (x, y) => (y >> 16) * map.width + (x >> 16);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const angle = (x, y) => Math.round(Math.atan2(y, x) * fullTurn / (2 * Math.PI));
  const signedAngle = (a) => ((a + 6144) & 4095) - 2048;
  const mix = (a, b, f) => Math.round(a + (b - a) * f);
  const stop = (id) => ({ id, throttle: 0, steer: 0 });

  function direction(index, step) {
    const x = index % map.width;
    if (step === 0) return x > 0 ? index - 1 : -1;
    if (step === 1) return x + 1 < map.width ? index + 1 : -1;
    if (step === 2) return index >= map.width ? index - map.width : -1;
    return index + map.width < map.terrain.length ? index + map.width : -1;
  }

  function field(point) {
    const size = map.terrain.length;
    const dist = new Uint16Array(size);
    dist.fill(infinity);
    const queue = new Int32Array(size);
    let head = 0;
    let tail = 0;
    const px = point.x >> 16;
    const py = point.y >> 16;
    for (let y = Math.max(0, py - 1); y <= Math.min(map.height - 1, py + 1); y++) {
      for (let x = Math.max(0, px - 1); x <= Math.min(map.width - 1, px + 1); x++) {
        const i = y * map.width + x;
        if (!rules.terrainSpeed[map.terrain[i]]) continue;
        dist[i] = 0;
        queue[tail++] = i;
      }
    }
    while (head < tail) {
      const i = queue[head++];
      const next = dist[i] + 1;
      for (let step = 0; step < 4; step++) {
        const j = direction(i, step);
        if (j < 0 || dist[j] !== infinity || !rules.terrainSpeed[map.terrain[j]]) continue;
        dist[j] = next;
        queue[tail++] = j;
      }
    }
    return dist;
  }

  function openLine(x, y, targetX, targetY) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x - targetX), Math.abs(y - targetY)) / (FP / 2)));
    for (let step = 1; step <= steps; step++) {
      const i = tile(mix(x, targetX, step / steps), mix(y, targetY, step / steps));
      if (!rules.terrainSpeed[map.terrain[i]]) return false;
    }
    return true;
  }

  function destination(u, plan) {
    if (distance(u, plan) <= 7 * FP && openLine(u.x, u.y, plan.x, plan.y)) return plan;
    let best = tile(u.x, u.y);
    let x = u.x;
    let y = u.y;
    for (let depth = 0; depth < 5; depth++) {
      let next = best;
      let cost = Infinity;
      for (let step = 0; step < 4; step++) {
        const j = direction(best, step);
        if (j < 0 || plan.dist[j] >= plan.dist[best]) continue;
        const targetX = (j % map.width) * FP + FP / 2;
        const targetY = Math.floor(j / map.width) * FP + FP / 2;
        if (!openLine(u.x, u.y, targetX, targetY)) continue;
        const speed = rules.terrainSpeed[map.terrain[j]] / FP;
        const value = plan.dist[j] - speed * 0.4 + Math.abs(signedAngle(angle(targetX - u.x, targetY - u.y) - u.heading)) / 8192;
        if (value >= cost) continue;
        cost = value;
        next = j;
        x = targetX;
        y = targetY;
      }
      if (next === best) break;
      best = next;
    }
    return { x, y };
  }

  function drive(u, to, near) {
    const order = stop(u.id);
    const d = distance(u, to);
    if (d <= near) return order;
    const config = rules.units[u.kind];
    const delta = signedAngle(angle(to.x - u.x, to.y - u.y) - u.heading);
    order.steer = Math.max(-FP, Math.min(FP, Math.round(delta * FP / config.turnRate)));
    if (Math.abs(delta) < 470) {
      order.throttle = Math.min(FP, Math.round(Math.max(d - near, FP * 0.3) * 1.2));
    }
    return order;
  }

  function targeting(u, o) {
    const config = rules.units[u.kind];
    const gun = config.gun;
    let best = null;
    let value = -Infinity;
    for (const enemy of o.contacts) {
      if (enemy.kind === "drone" && rules.airCannotCapture && !gun.antiAir) continue;
      const d = distance(u, enemy);
      if (d < gun.minRange || d > gun.maxRange || !enemy.seenBy.includes(u.id)) continue;
      const priority = enemy.hpFrac / FP < 0.25 ? 6 : 0;
      const danger = enemy.kind === "artillery" || enemy.kind === "missile" ? 4 : 0;
      const armoured = u.kind !== "mbt" && enemy.kind === "mbt" ? -5 : 0;
      const score = priority + danger + armoured - d / FP * 0.5;
      if (score <= value) continue;
      best = enemy;
      value = score;
    }
    return best;
  }

  function aim(u, target, o, order) {
    const gun = rules.units[u.kind].gun;
    const flight = distance(u, target) / gun.shellSpeed;
    const heading = target.heading * (2 * Math.PI / fullTurn);
    const x = Math.round(target.x + Math.cos(heading) * target.speed * flight);
    const y = Math.round(target.y + Math.sin(heading) * target.speed * flight);
    order.aimAt = [x, y];
    if (u.reload > 4 || u.ammo === 0) return;
    const direction = angle(x - u.x, y - u.y);
    if (Math.abs(signedAngle(direction - u.turret)) > gun.aimTolerance * 1.4) return;
    if (rules.friendlyFire) {
      const denom = (x - u.x) ** 2 + (y - u.y) ** 2;
      for (const ally of o.units) {
        if (ally.id === u.id || !ally.alive || denom === 0) continue;
        const f = ((ally.x - u.x) * (x - u.x) + (ally.y - u.y) * (y - u.y)) / denom;
        if (f <= 0 || f >= 1.05) continue;
        if (Math.hypot(ally.x - mix(u.x, x, f), ally.y - mix(u.y, y, f)) < 1.5 * FP) return;
      }
      if (gun.moveDispersion) {
        order.throttle = 0;
        if (u.kind !== "scout") order.steer = 0;
      }
    }
    if (u.reload === 0) order.fire = [x, y];
  }

  globalThis.controller = {
    draft(h) {
      const roster = ["mbt", "apc", "apc", "scout"];
      return roster.every(kind => h.draft.costs[kind]) &&
        roster.reduce((total, kind) => total + h.draft.costs[kind], 0) <= h.draft.budget
        ? roster : h.draft.default;
    },
    hello(h) {
      map = h.map;
      rules = h.rules;
      side = h.side;
      const spawn = h.units[0];
      points = h.objectives.map(point => ({ ...point, dist: field(point) }));
      const starting = tile(spawn.x, spawn.y);
      points.sort((a, b) => a.dist[starting] - b.dist[starting]);
      const primary = points.reduce((a, b) => a.weight > b.weight ? a : b);
      const near = points[0];
      const far = points.at(-1);
      plans = new Map(h.units.map((u, index) => {
        if (u.kind === "mbt") return [u.id, { point: primary, reserve: near }];
        if (u.kind === "scout") return [u.id, { point: far, reserve: near }];
        if (index === 1) return [u.id, { point: near, reserve: primary }];
        return [u.id, { point: primary === near ? far : primary, reserve: near }];
      }));
    },
    tick(o) {
      if (!o.canMove) return { units: [] };
      const orders = [];
      for (const u of o.units) {
        if (!u.alive || !plans.has(u.id) || !points.length) continue;
        const plan = plans.get(u.id);
        let point = plan.point;
        if (u.kind === "scout" && u.hp < u.maxHp / 3 && o.score[side] > o.score[1 - side]) {
          point = plan.reserve;
        }
        let order = stop(u.id);
        if (distance(u, point) > point.radius * 0.65) {
          order = drive(u, destination(u, point), FP * 0.25);
        }
        const target = targeting(u, o);
        if (target) aim(u, target, o, order);
        orders.push(order);
      }
      return { units: orders };
    },
  };
})();
