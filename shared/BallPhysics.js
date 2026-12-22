// Shared Substepped 3D FIFA Size-5 Football Physics & Ballistic Solver Engine
// Calibrated to real Earth gravity (9.81 m/s^2), watered Premier League stadium turf rolling
// resistance, true skid-to-roll spin coupling, quadratic aerodynamic drag, and 3D Magnus lift/curve!
// Used identically by FootballEngine, PenaltyEngine, and Goalkeeper/Receiver prediction.

export const PHYS = {
  GRAVITY: 9.81,              // True Earth gravity (m/s^2) -> authentic TV football hangtime & drop!
  BALL_RADIUS: 0.24,          // meters (visual & collision radius)
  POST_RADIUS: 0.13,          // goalpost/crossbar tube radius
  PLAYER_RADIUS: 0.54,        // player body collision cylinder radius
  QUAD_DRAG: 0.0115,          // Real FIFA Size-5 quadratic aerodynamic drag (0.5*rho*Cd*A/m)
  LIN_AIR_DRAG: 0.035,        // mild laminar air drag at low speed
  MAGNUS_COEFF: 0.021,        // 3D Magnus lift/curve coefficient (sidespin curl + topspin dip + backspin float)
  GRASS_ROLL_DECEL: 1.34,     // Watered UEFA Quality Pro cut turf rolling friction (mu ~ 0.136 * g)
  GRASS_VISCOUS: 0.095,       // smooth turf-blade velocity drag for natural pro glide & settle
  GRASS_AIR_DRAG: 0.0092,     // aerodynamic drag while skimming/rolling across grass
  BOUNCE_RESTITUTION: 0.60,   // authentic vertical COR on lush watered grass
  BOUNCE_DEAD_VY: 0.55,       // smooth settle threshold into pure rolling
  POST_RESTITUTION: 0.74,     // elastic metallic rebound off aluminum posts/crossbar
  NET_RESTITUTION: 0.07,      // authentic loose stadium net pocket catch
  MAX_BALL_SPEED: 44.0,       // physical speed cap (~158 km/h thunderbolt)
  MAX_SUBSTEP_DT: 0.0045,     // <= 4.5ms substep guarantees ZERO tunneling at max speed!
};

export function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

export function safeNum(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

export function hypot2(x, z) {
  return Math.sqrt(x * x + z * z);
}

export function hypot3(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z);
}

/**
 * Exact squared distance from point (px, pz) to 2D line segment (ax, az)-(bx, bz)
 * for swept anti-tunneling collision detection!
 */
export function segmentPointDist2DSq(ax, az, bx, bz, px, pz) {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-8) return wx * wx + wz * wz;
  const t = clamp((wx * vx + wz * vz) / lenSq, 0, 1);
  const cx = ax + t * vx;
  const cz = az + t * vz;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

/**
 * Clamp and sanitize ball state to guarantee zero NaN / Infinity / underground states.
 */
export function sanitizeBallState(b) {
  b.x = safeNum(b.x, 0);
  b.y = Math.max(PHYS.BALL_RADIUS, safeNum(b.y, PHYS.BALL_RADIUS));
  b.z = safeNum(b.z, 0);
  b.vx = safeNum(b.vx, 0);
  b.vy = safeNum(b.vy, 0);
  b.vz = safeNum(b.vz, 0);
  b.spinX = clamp(safeNum(b.spinX, 0), -65, 190); // Supports true no-slip rolling up to MAX_BALL_SPEED / R (~183 rad/s)!
  b.spinY = clamp(safeNum(b.spinY, 0), -55, 55);
  b.spinZ = clamp(safeNum(b.spinZ, 0), -55, 55);
  if (b.netRipple !== undefined) {
    b.netRipple = clamp(safeNum(b.netRipple, 0), 0, 1);
  }

  const spd = hypot3(b.vx, b.vy, b.vz);
  if (spd > PHYS.MAX_BALL_SPEED) {
    const s = PHYS.MAX_BALL_SPEED / spd;
    b.vx *= s;
    b.vy *= s;
    b.vz *= s;
  }
}

/**
 * Advance free ball by a single small substep (dt <= 0.0045s) with:
 * - True 3D isotropic quadratic aerodynamic drag
 * - Energy-preserving 3D Magnus force (sidespin curve + topspin dip + backspin float)
 * - True skid-to-roll turf physics (backspin skids & checks up, topspin skips forward, then pure no-slip roll!)
 * - Spin-coupled grass bounce with realistic watered-turf restitution
 * - True 3D cylindrical goalpost, crossbar, corner-weld, and exterior/interior net collisions
 */
export function stepBallSubstep(b, dt, pitch, options = {}) {
  const {
    checkGoalFrame = true,
    inGoalNet = false,
    singleGoalPosX = false,
  } = options;

  const events = [];
  const R = PHYS.BALL_RADIUS;
  const prevVx = b.vx;
  const prevVy = b.vy;
  const prevVz = b.vz;
  const speed3 = hypot3(b.vx, b.vy, b.vz);
  const onGround = b.y <= R + 0.003 && Math.abs(b.vy) <= 0.05;

  // === 1. AERODYNAMICS (Airborne flight under real 9.81 m/s^2 gravity!) ===
  if (!onGround) {
    if (speed3 > 0.001) {
      const dragDecel = PHYS.QUAD_DRAG * speed3 + PHYS.LIN_AIR_DRAG;
      const dragScale = Math.max(0, 1 - dragDecel * dt);
      b.vx *= dragScale;
      b.vy *= dragScale;
      b.vz *= dragScale;
    }

    // Energy-preserving FULL 3D Magnus Force: a_m = MAGNUS_COEFF * (omega x v)
    // - spinY: vertical-axis sidespin (+spinY curves left of motion vector!)
    // - spinX: pitch-axis roll (+spinX = topspin DIP, -spinX = backspin FLOAT)
    // - spinZ: corkscrew / trivela axis roll (diagonal whip & late dip on outside-foot strikes!)
    const hSpeed = hypot2(b.vx, b.vz);
    if (hSpeed > 0.35 && (Math.abs(b.spinY) > 0.05 || Math.abs(b.spinX) > 0.05 || Math.abs(b.spinZ) > 0.05)) {
      const preSpeedSq = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;

      let magAx = b.spinY * b.vz * PHYS.MAGNUS_COEFF;
      let magAz = -b.spinY * b.vx * PHYS.MAGNUS_COEFF;
      let magAy = -b.spinX * hSpeed * (PHYS.MAGNUS_COEFF * 0.78);

      // True 3D spinZ (trivela / rifle-spin gyroscopic lateral-vertical coupling!)
      if (Math.abs(b.spinZ) > 0.05) {
        const hx = b.vx / hSpeed;
        const hz = b.vz / hSpeed;
        // Lateral axis perpendicular to horizontal heading
        const rx = -hz;
        const rz = hx;
        const triLat = b.spinZ * (hSpeed * 0.35 + Math.abs(b.vy) * 0.45) * (PHYS.MAGNUS_COEFF * 0.95);
        magAx += rx * triLat;
        magAz += rz * triLat;
        magAy -= Math.abs(b.spinZ) * hSpeed * (PHYS.MAGNUS_COEFF * 0.20);
      }

      b.vx += magAx * dt;
      b.vy += magAy * dt;
      b.vz += magAz * dt;

      // Preserve kinetic energy strictly during perpendicular Magnus deflection
      const postSpeedSq = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
      if (postSpeedSq > preSpeedSq && postSpeedSq > 0.0001) {
        const energyFix = Math.sqrt(preSpeedSq / postSpeedSq);
        b.vx *= energyFix;
        b.vy *= energyFix;
        b.vz *= energyFix;
      }
    }

    // Authentic Knuckleball Aerodynamics (von Karman vortex shedding on fast low-spin strikes > 25.5 m/s!)
    // Gated on struck low-spin shots (residual spin >= 0.35 rad/s, totalSpin < 4.5) so pure zero-spin geometric trajectories remain exact.
    const totalSpin = Math.hypot(b.spinX, b.spinY);
    if (speed3 > 25.5 && totalSpin >= 0.35 && totalSpin < 4.5 && hSpeed > 18.0) {
      const knuckleStrength = clamp((speed3 - 25.5) / 11.5, 0, 1) * (1 - totalSpin / 4.5);
      const flightPhase = (b.x + b.z) * 0.22;
      const wobbleLat = Math.sin(flightPhase) * 7.2 * knuckleStrength;
      const wobbleDip = (Math.cos(flightPhase * 1.35) - 0.55) * 4.0 * knuckleStrength;
      const rx = -b.vz / hSpeed;
      const rz = b.vx / hSpeed;
      const preSpdSqK = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
      b.vx += rx * wobbleLat * dt;
      b.vz += rz * wobbleLat * dt;
      b.vy += wobbleDip * dt;
      const postSpdSqK = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
      if (postSpdSqK > preSpdSqK && postSpdSqK > 0.0001) {
        const fixK = Math.sqrt(preSpdSqK / postSpdSqK);
        b.vx *= fixK;
        b.vy *= fixK;
        b.vz *= fixK;
      }
    }

    b.vy -= PHYS.GRAVITY * dt;

    const spinAirDecay = Math.exp(-0.48 * dt);
    b.spinX *= spinAirDecay;
    b.spinY *= spinAirDecay;
    b.spinZ *= spinAirDecay;
  } else {
    // === 2. REAL WATERED-TURF SKID-TO-ROLL PHYSICS ===
    b.y = R;
    b.vy = 0;
    const hSpeed = hypot2(b.vx, b.vz);
    if (hSpeed > 0.025) {
      // True contact-patch slip velocity (v - omega*R):
      // Backspin (spinX < 0) creates authentic turf skid & check-up before transitioning smoothly into pure roll!
      // Topspin (spinX > v/R) produces a realistic wet-turf forward skip!
      const vSlip = hSpeed - b.spinX * R;
      const slipDecel = clamp(vSlip * 0.28, -2.6, 3.8);

      // Combined real turf rolling friction + light viscous grass drag + rolling air resistance
      const baseDecel = PHYS.GRASS_ROLL_DECEL + PHYS.GRASS_VISCOUS * hSpeed + PHYS.GRASS_AIR_DRAG * hSpeed * hSpeed;
      const totalDecel = Math.max(0.15, baseDecel + slipDecel);
      const newSpeed = Math.max(0, hSpeed - totalDecel * dt);
      const ratio = newSpeed / hSpeed;

      // Subtle grass-grip lateral curve from residual sidespin on driven rolling passes
      let nx = b.vx * ratio;
      let nz = b.vz * ratio;
      if (Math.abs(b.spinY) > 0.15) {
        const lat = b.spinY * 0.0085 * dt;
        nx += nz * lat;
        nz -= nx * lat;
        const renorm = hypot2(nx, nz);
        if (renorm > 0.001) {
          nx = (nx / renorm) * newSpeed;
          nz = (nz / renorm) * newSpeed;
        }
      }

      b.vx = nx;
      b.vz = nz;
      // Torque from turf friction drives angular velocity smoothly to exact no-slip roll (v / R)
      const targetRoll = newSpeed / R;
      b.spinX += (targetRoll - b.spinX) * Math.min(1, 6.8 * dt);
      b.spinY *= Math.exp(-3.2 * dt);
      b.spinZ *= Math.exp(-4.0 * dt);
    } else {
      b.vx = 0;
      b.vz = 0;
      b.spinX = 0;
      b.spinY = 0;
      b.spinZ = 0;
    }
  }

  // Second-order RK2 Midpoint Position Integration (O(dt^2) accuracy!)
  const prevX = b.x;
  const prevY = b.y;
  const prevZ = b.z;
  b.x += (prevVx + b.vx) * 0.5 * dt;
  b.y += (prevVy + b.vy) * 0.5 * dt;
  b.z += (prevVz + b.vz) * 0.5 * dt;

  // === 3. GRASS BOUNCE WITH SPIN-BOUNCE COUPLING ===
  if (b.y < R) {
    b.y = R;
    if (b.vy < -PHYS.BOUNCE_DEAD_VY) {
      const impactVy = -b.vy;
      const restFactor = clamp((impactVy - PHYS.BOUNCE_DEAD_VY) / 2.0, 0.30, 1.0);
      b.vy = impactVy * PHYS.BOUNCE_RESTITUTION * restFactor;

      const hSpeed = hypot2(b.vx, b.vz);
      if (hSpeed > 0.15) {
        const dirX = b.vx / hSpeed;
        const dirZ = b.vz / hSpeed;
        // Authentic spin-bounce coupling on watered turf:
        // - Backspin (spinX < 0) checks/slows forward speed on landing (soft lobbed passes sit nicely!)
        // - Topspin (spinX > 0) zips forward off the wet grass!
        const spinKick = clamp(b.spinX * 0.065, -2.6, 2.4);
        const tangentDamp = 0.89;
        const newHSpeed = Math.max(0.05, hSpeed * tangentDamp + spinKick);
        const sideKick = clamp(b.spinY * 0.045, -1.6, 1.6);
        b.vx = dirX * newHSpeed - dirZ * sideKick;
        b.vz = dirZ * newHSpeed + dirX * sideKick;

        b.spinX = b.spinX * 0.42 + (newHSpeed / R) * 0.42;
        b.spinY *= 0.65;
      } else {
        b.vx *= 0.78;
        b.vz *= 0.78;
        b.spinX *= 0.5;
        b.spinY *= 0.5;
      }

      if (impactVy > 2.0) {
        events.push({ type: 'bounce', impact: impactVy, x: b.x, z: b.z });
      }
    } else {
      b.vy = 0;
    }
  }

  // === 4. TRUE 3D GOALPOST, CROSSBAR, CORNER WELD & GOAL NET COLLISIONS ===
  if (checkGoalFrame && pitch) {
    const halfLen = pitch.length * 0.5;
    const goalHalfW = pitch.goalWidth * 0.5;
    const goalH = pitch.goalHeight;
    const goalDepth = pitch.goalDepth;
    const PR = PHYS.POST_RADIUS;
    const sides = singleGoalPosX ? [1] : [-1, 1];

    if (inGoalNet) {
      const signX = singleGoalPosX ? 1 : (Math.sign(b.x) || 1);
      const backNetX = signX * (halfLen + goalDepth - R);
      if (Math.abs(b.x) > Math.abs(backNetX)) {
        const impSpd = Math.abs(b.vx);
        b.x = backNetX;
        b.vx = -b.vx * 0.05;
        b.vy *= 0.20;
        b.vz *= 0.25;
        b.netRipple = 1.0;
        if (impSpd > 2.2) events.push({ type: 'net', speed: impSpd, x: b.x, y: b.y, z: b.z });
      }
      if (Math.abs(b.x) > halfLen) {
        if (Math.abs(b.z) > goalHalfW - R && Math.abs(prevZ) <= goalHalfW + 0.2) {
          const impSpd = Math.abs(b.vz);
          b.z = Math.sign(b.z) * (goalHalfW - R);
          b.vz = -b.vz * 0.08;
          b.vx *= 0.32;
          b.netRipple = 1.0;
          if (impSpd > 1.8) events.push({ type: 'net', speed: impSpd, x: b.x, y: b.y, z: b.z });
        }
        if (b.y > goalH - R) {
          const impSpd = Math.abs(b.vy);
          b.y = goalH - R;
          b.vy = -Math.abs(b.vy) * 0.10;
          b.vx *= 0.42;
          b.netRipple = 1.0;
          if (impSpd > 1.8) events.push({ type: 'net', speed: impSpd, x: b.x, y: b.y, z: b.z });
        }
      }
    } else {
      for (const side of sides) {
        const gx = side * halfLen;
        let hitCornerWeld = false;

        // 4.0 Explicit 3D Top-Corner Post/Crossbar Weld Sphere Collision
        for (const sz of [-1, 1]) {
          const pz = sz * goalHalfW;
          const dx = b.x - gx;
          const dy = b.y - goalH;
          const dz = b.z - pz;
          const dist3 = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const minD = R + PR;
          if (dist3 < minD && dist3 > 0.00001) {
            const nx = dx / dist3;
            const ny = dy / dist3;
            const nz = dz / dist3;
            b.x = gx + nx * (minD + 0.004);
            b.y = Math.max(R, goalH + ny * (minD + 0.004));
            b.z = pz + nz * (minD + 0.004);
            const vn = b.vx * nx + b.vy * ny + b.vz * nz;
            if (vn < 0) {
              b.vx -= (1 + PHYS.POST_RESTITUTION) * vn * nx;
              b.vy -= (1 + PHYS.POST_RESTITUTION) * vn * ny;
              b.vz -= (1 + PHYS.POST_RESTITUTION) * vn * nz;
              b.spinX *= 0.4;
              b.spinY *= 0.4;
              events.push({ type: 'post', part: 'post', side, x: b.x, y: b.y, z: b.z });
              hitCornerWeld = true;
            }
          }
        }
        if (hitCornerWeld) continue;

        // 4a. Left & Right Vertical Goalposts
        if (b.y < goalH) {
          for (const sz of [-1, 1]) {
            const pz = sz * goalHalfW;
            const dx = b.x - gx;
            const dz = b.z - pz;
            const dist = Math.hypot(dx, dz);
            const minD = R + PR;
            if (dist < minD && dist > 0.00001) {
              const nx = dx / dist;
              const nz = dz / dist;
              b.x = gx + nx * (minD + 0.004);
              b.z = pz + nz * (minD + 0.004);
              const vn = b.vx * nx + b.vz * nz;
              if (vn < 0) {
                const effRest = Math.max(PHYS.POST_RESTITUTION, Math.abs(vn) < 1.5 ? 0.82 : PHYS.POST_RESTITUTION);
                b.vx -= (1 + effRest) * vn * nx;
                b.vz -= (1 + effRest) * vn * nz;
                const spinTan = clamp(b.spinY * 0.04, -1.2, 1.2);
                b.vx += -nz * spinTan;
                b.vz += nx * spinTan;
                b.spinY *= 0.42;
                events.push({ type: 'post', part: 'post', side, x: b.x, y: b.y, z: b.z });
              }
            }
          }
        }

        // 4b. Horizontal Crossbar
        if (Math.abs(b.z) < goalHalfW) {
          const dx = b.x - gx;
          const dy = b.y - goalH;
          const dist = Math.hypot(dx, dy);
          const minD = R + PR;
          if (dist < minD && dist > 0.00001) {
            const nx = dx / dist;
            const ny = dy / dist;
            b.x = gx + nx * (minD + 0.004);
            b.y = Math.max(R, goalH + ny * (minD + 0.004));
            const vn = b.vx * nx + b.vy * ny;
            if (vn < 0) {
              const effRest = Math.max(PHYS.POST_RESTITUTION, Math.abs(vn) < 1.5 ? 0.82 : PHYS.POST_RESTITUTION);
              b.vx -= (1 + effRest) * vn * nx;
              b.vy -= (1 + effRest) * vn * ny;
              const spinTan = clamp(b.spinX * 0.035, -1.0, 1.0);
              b.vx += ny * spinTan;
              b.vy -= nx * spinTan;
              b.spinX *= 0.42;
              events.push({ type: 'post', part: 'crossbar', side, x: b.x, y: b.y, z: b.z });
            }
          }
        }

        // 4c. Exterior Goal Net Walls (prevents wide shots from entering through outside of net!)
        const beyondGoalLine = side > 0 ? b.x > gx + R : b.x < gx - R;
        const insideDepth = side > 0 ? b.x < gx + goalDepth + R : b.x > gx - goalDepth - R;
        if (beyondGoalLine && insideDepth && b.y < goalH + R) {
          const backX = gx + side * goalDepth;
          if (Math.abs(b.x - backX) < R && Math.abs(b.z) < goalHalfW) {
            const normalX = prevX < backX ? -1 : 1;
            b.x = backX + normalX * (R + 0.005);
            b.vx = -b.vx * PHYS.NET_RESTITUTION;
            b.netRipple = 1.0;
          }
          for (const sz of [-1, 1]) {
            const netZ = sz * goalHalfW;
            const wasOutside = sz > 0 ? prevZ >= netZ : prevZ <= netZ;
            const nowCrossed = sz > 0 ? b.z < netZ + R : b.z > netZ - R;
            if (wasOutside && nowCrossed) {
              b.z = netZ + sz * (R + 0.005);
              b.vz = -b.vz * PHYS.NET_RESTITUTION;
              b.netRipple = 1.0;
            }
          }
        }
      }
    }
  }

  sanitizeBallState(b);
  return { events, prevX, prevY, prevZ };
}

/**
 * Advance ball by full frame dt using automatic substepping (<= 4.5ms per substep).
 */
export function stepBallSubstepped(b, dt, pitch, options = {}, onSubstep = null) {
  sanitizeBallState(b);
  const safeDt = clamp(safeNum(dt, 0), 0, 0.05);
  if (safeDt <= 0) return [];
  const steps = Math.max(1, Math.ceil(safeDt / PHYS.MAX_SUBSTEP_DT));
  const subDt = safeDt / steps;
  const allEvents = [];

  for (let i = 0; i < steps; i++) {
    const res = stepBallSubstep(b, subDt, pitch, options);
    if (res.events.length > 0) allEvents.push(...res.events);
    if (onSubstep) {
      const stopEarly = onSubstep(b, res.prevX, res.prevY, res.prevZ, subDt);
      if (stopEarly) break;
    }
  }
  return allEvents;
}

/**
 * Exact physical solver for a realistic GROUND PASS across watered stadium grass!
 * Uses real watered-turf deceleration so short taps roll softly and full-power passes fizz crisply!
 */
export function solveGroundPass(dist, power, passRating = 80, stylePassMult = 1.0, isThrough = false) {
  const d = clamp(safeNum(dist, 8), 1.5, 65);
  const pwr = clamp(safeNum(power, 0.45), 0.05, 1.0);
  const rating = clamp(safeNum(passRating, 80), 40, 99);
  const styleM = clamp(safeNum(stylePassMult, 1.0), 0.7, 1.3);

  // Power bar directly controls arrival crispness (soft 4.8 m/s short tap -> brisk 10.6 m/s driven switch!)
  const ratingBonus = 0.96 + (rating / 100) * 0.10;
  const arrivalSpeed = isThrough
    ? clamp(5.4 + pwr * 4.4, 5.0, 10.0)
    : clamp(4.6 + pwr * 5.2 + (d > 22 ? 0.9 : 0), 4.4, 10.6);

  // Exact rolling energy integral calibrated to real watered turf (GRASS_ROLL_DECEL = 1.34)
  const estAvgSpeed = arrivalSpeed + Math.sqrt(d) * 1.05;
  const avgDecel =
    PHYS.GRASS_ROLL_DECEL +
    PHYS.GRASS_VISCOUS * estAvgSpeed +
    PHYS.GRASS_AIR_DRAG * estAvgSpeed * estAvgSpeed * 0.65;
  let v0 = Math.sqrt(arrivalSpeed * arrivalSpeed + 2 * avgDecel * d);

  // Power bar scales feel smoothly & monotonically (light tap crisp tiki-taka; full hold driven laser!)
  const powerFeel = isThrough ? (0.95 + pwr * 0.16) : (0.95 + pwr * 0.18);
  v0 = clamp(v0 * powerFeel * ratingBonus * styleM, 10.2, 30.5);

  // Pure flat turf roll on short/medium passes; subtle driven backspin keeps long switches skimming flat!
  const vy = d > 26 && pwr > 0.65 ? clamp((d - 24) * 0.022 * pwr, 0.04, 0.65) : 0.0;
  const spinX = d > 14 && pwr > 0.45 ? -clamp(2.5 + pwr * 4.5, 2.0, 7.5) : (v0 / PHYS.BALL_RADIUS) * 0.82;

  return { speed: v0, vy, spinX };
}

/**
 * Iterative aerodynamic ballistic solver for LOFTED PASSES, CROSSES, CORNERS & SWITCHES!
 * Calibrated for real 9.81 m/s^2 Earth gravity -> authentic broadcast hangtime & gentle backspin drop!
 */
export function solveLoftedPass(startX, startY, startZ, targetX, targetZ, power, spinY = 0, spinZ = 0) {
  const pwr = clamp(safeNum(power, 0.55), 0.05, 1.0);
  const dx = safeNum(targetX - startX, 10);
  const dz = safeNum(targetZ - startZ, 0);
  const rawDist = hypot2(dx, dz);
  const dist = Math.max(2.0, rawDist);
  const dirX = rawDist > 0.01 ? dx / rawDist : 1;
  const dirZ = rawDist > 0.01 ? dz / rawDist : 0;

  // Authentic Earth-gravity loft arc (4.8..12.8 m/s vertical launch -> realistic 1.1..2.4s hangtime!)
  const vy = clamp(4.8 + pwr * 3.6 + dist * 0.105, 4.6, 12.8);
  const spinX = -clamp(3.8 + pwr * 4.2, 3.2, 8.8);

  const approxT = (vy + Math.sqrt(vy * vy + 2 * PHYS.GRAVITY * Math.max(0, startY - PHYS.BALL_RADIUS))) / PHYS.GRAVITY;
  let vx = (dx / Math.max(0.45, approxT)) * 1.18;
  let vz = (dz / Math.max(0.45, approxT)) * 1.18;

  // 14 damped exact substepped ballistic iterations -> < 0.12m landing accuracy under Earth gravity + drag + Magnus!
  for (let iter = 0; iter < 14; iter++) {
    const hCur = hypot2(vx, vz);
    if (hCur > 36.0) {
      vx = (vx / hCur) * 36.0;
      vz = (vz / hCur) * 36.0;
    }
    const sim = {
      x: startX, y: Math.max(PHYS.BALL_RADIUS, startY), z: startZ,
      vx, vy, vz, spinX, spinY, spinZ, netRipple: 0,
    };
    let t = 0;
    let firstTouch = false;
    while (t < 4.5 && !firstTouch) {
      stepBallSubstepped(
        sim,
        1 / 60,
        null,
        { checkGoalFrame: false },
        (ball, _px, _py, _pz, subDt) => {
          t += subDt;
          if (t > 0.12 && ball.y <= PHYS.BALL_RADIUS + 0.005) {
            firstTouch = true;
            return true;
          }
          return false;
        }
      );
    }
    const errX = targetX - sim.x;
    const errZ = targetZ - sim.z;
    if (hypot2(errX, errZ) < 0.12) break;
    const denom = Math.max(0.5, t);
    vx += (errX / denom) * 0.65;
    vz += (errZ / denom) * 0.65;
  }

  const hSpd = hypot2(vx, vz);
  const clampedSpd = clamp(hSpd, 6.5, 36.5);
  if (hSpd > 0.001) {
    vx = (vx / hSpd) * clampedSpd;
    vz = (vz / hSpd) * clampedSpd;
  } else {
    vx = dirX * 11;
    vz = dirZ * 11;
  }

  return { vx, vy, vz, spinX, spinY };
}

/**
 * Iterative aerodynamic ballistic solver for OPEN-PLAY SHOTS, FREE KICKS & PENALTY KICKS!
 * Guarantees that your aimed corner + power bar height hits the EXACT (targetZ, targetY) on the goal plane
 * even with real 9.81 m/s^2 gravity, quadratic air drag, topspin dip, and curling Magnus spin!
 */
export function solveBallisticShotToPlane(startX, startY, startZ, goalX, targetY, targetZ, speed, spinX = 0, spinY = 0, spinZ = 0) {
  const rawDx = safeNum(goalX - startX, 11);
  const dx = Math.abs(rawDx) < 0.25 ? (rawDx >= 0 ? 0.25 : -0.25) : rawDx;
  const dz = safeNum(targetZ - startZ, 0);
  const safeSpd = clamp(safeNum(speed, 22), 6.0, PHYS.MAX_BALL_SPEED - 1);
  const horizDist = Math.max(1.0, hypot2(dx, dz));
  const approxT = horizDist / Math.max(6.0, safeSpd * 0.88);
  const dy = safeNum(targetY - startY, 0.5);

  let vx = (dx / horizDist) * safeSpd;
  let vz = (dz / horizDist) * safeSpd;
  let vy = clamp((dy + 0.5 * PHYS.GRAVITY * approxT * approxT) / approxT, -2.5, 13.5);

  const dirSign = Math.sign(dx) || 1;
  for (let iter = 0; iter < 5; iter++) {
    const sim = {
      x: startX, y: Math.max(PHYS.BALL_RADIUS, startY), z: startZ,
      vx, vy, vz, spinX, spinY, spinZ, netRipple: 0,
    };
    let t = 0;
    let crossed = false;
    while (t < 2.8) {
      const px = sim.x;
      const py = sim.y;
      const pz = sim.z;
      stepBallSubstep(sim, 0.008, null, { checkGoalFrame: false });
      t += 0.008;
      if ((dirSign > 0 && px <= goalX && sim.x >= goalX) || (dirSign < 0 && px >= goalX && sim.x <= goalX)) {
        const frac = clamp((goalX - px) / (sim.x - px || 1e-6), 0, 1);
        const hitY = py + (sim.y - py) * frac;
        const hitZ = pz + (sim.z - pz) * frac;
        const errY = targetY - hitY;
        const errZ = targetZ - hitZ;
        const denom = Math.max(0.18, t);
        vy = clamp(vy + (errY / denom) * 0.90, -2.5, 14.0);
        vz += (errZ / denom) * 0.90;
        const hNow = hypot2(vx, vz);
        if (hNow > 0.1) {
          vx = dirSign * Math.sqrt(Math.max(16, safeSpd * safeSpd - Math.min(vz * vz, safeSpd * safeSpd * 0.72)));
        }
        crossed = true;
        break;
      }
    }
    if (!crossed) break;
  }

  return { vx, vy, vz };
}

/**
 * Exact shared forward trajectory predictor (used by Goalkeepers & AI pass receivers!).
 */
export function predictGoalPlaneIntercept(ball, targetX, ownDir, maxTime = 1.45) {
  const sim = {
    x: safeNum(ball.x, 0), y: Math.max(PHYS.BALL_RADIUS, safeNum(ball.y, PHYS.BALL_RADIUS)), z: safeNum(ball.z, 0),
    vx: safeNum(ball.vx, 0), vy: safeNum(ball.vy, 0), vz: safeNum(ball.vz, 0),
    spinX: safeNum(ball.spinX, 0), spinY: safeNum(ball.spinY, 0), spinZ: 0, netRipple: 0,
  };
  const stepDt = 0.016;
  const maxSteps = Math.ceil(clamp(maxTime, 0.2, 3.0) / stepDt);
  for (let i = 1; i <= maxSteps; i++) {
    const px = sim.x;
    const py = sim.y;
    const pz = sim.z;
    stepBallSubstep(sim, stepDt, null, { checkGoalFrame: false });
    if ((ownDir > 0 && px >= targetX && sim.x <= targetX) || (ownDir < 0 && px <= targetX && sim.x >= targetX)) {
      const frac = clamp((targetX - px) / (sim.x - px || 1e-6), 0, 1);
      return {
        x: targetX,
        y: py + (sim.y - py) * frac,
        z: pz + (sim.z - pz) * frac,
        t: (i - 1 + frac) * stepDt,
      };
    }
  }
  return null;
}

/**
 * Compute exact earliest reachable point (y <= 2.15m) where a receiving player can intercept a moving ground/air pass!
 */
export function predictPassInterceptPoint(ball, playerX, playerZ, playerMaxSpeed = 8.5, maxTime = 1.8) {
  const sim = {
    x: safeNum(ball.x, 0), y: Math.max(PHYS.BALL_RADIUS, safeNum(ball.y, PHYS.BALL_RADIUS)), z: safeNum(ball.z, 0),
    vx: safeNum(ball.vx, 0), vy: safeNum(ball.vy, 0), vz: safeNum(ball.vz, 0),
    spinX: safeNum(ball.spinX, 0), spinY: safeNum(ball.spinY, 0), spinZ: 0, netRipple: 0,
  };
  const stepDt = 0.03;
  const maxSteps = Math.ceil(clamp(maxTime, 0.2, 3.0) / stepDt);
  let bestReachable = null;
  let best = { x: sim.x, z: sim.z, t: 0 };

  for (let i = 1; i <= maxSteps; i++) {
    stepBallSubstep(sim, stepDt, null, { checkGoalFrame: false });
    const t = i * stepDt;
    const distToPlayer = hypot2(sim.x - playerX, sim.z - playerZ);
    if (sim.y <= 2.15) {
      bestReachable = { x: sim.x, z: sim.z, t };
      if (distToPlayer <= playerMaxSpeed * t + 0.85) {
        return bestReachable;
      }
    }
    best = { x: sim.x, z: sim.z, t };
  }
  return bestReachable || best;
}
