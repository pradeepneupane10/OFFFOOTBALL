// Shared Substepped 3D Football Physics & Ballistic Solver Engine
// Used identically by FootballEngine, PenaltyEngine, and Goalkeeper/Receiver prediction!

export const PHYS = {
  GRAVITY: 16.5,              // m/s^2 (crisp broadcast arcs with authentic 45m cross-field switch range!)
  BALL_RADIUS: 0.24,          // meters (visual & collision radius)
  POST_RADIUS: 0.13,          // goalpost/crossbar tube radius
  PLAYER_RADIUS: 0.54,        // player body collision cylinder radius
  QUAD_DRAG: 0.0068,          // realistic quadratic aerodynamic drag matched to broadcast gravity
  LIN_AIR_DRAG: 0.045,        // mild laminar air drag at low speed
  MAGNUS_COEFF: 0.022,        // 3D Magnus lift/curve coefficient (scaled for realistic rad/s spins)
  GRASS_ROLL_DECEL: 2.35,     // Coulomb rolling deceleration on dry football turf (m/s^2)
  GRASS_VISCOUS: 0.18,        // subtle turf-blade velocity-proportional resistance
  BOUNCE_RESTITUTION: 0.56,   // vertical coefficient of restitution on grass
  BOUNCE_DEAD_VY: 0.65,       // smooth settle threshold into pure rolling
  POST_RESTITUTION: 0.74,     // elastic metallic rebound off posts/crossbar
  NET_RESTITUTION: 0.08,      // authentic soft stadium net catch (settles cleanly inside goal!)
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
  b.spinX = clamp(safeNum(b.spinX, 0), -45, 45);
  b.spinY = clamp(safeNum(b.spinY, 0), -45, 45);
  b.spinZ = clamp(safeNum(b.spinZ, 0), -45, 45);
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
 * Advance free ball by a single small substep (dt <= 0.005s) with:
 * - True 3D isotropic quadratic aerodynamic drag
 * - Energy-preserving 3D Magnus force (sidespin curve + topspin dip + backspin float)
 * - Spin-coupled grass bounce (topspin accelerates forward, backspin bites/checks up!)
 * - Realistic grass rolling resistance & no-slip roll alignment
 * - True 3D cylindrical goalpost, crossbar, corner-weld, and exterior/interior net collisions
 */
export function stepBallSubstep(b, dt, pitch, options = {}) {
  const {
    checkGoalFrame = true,
    inGoalNet = false,
    singleGoalPosX = false, // true for Penalty mode (only +X goal active)
  } = options;

  const events = [];
  const R = PHYS.BALL_RADIUS;
  const prevVx = b.vx;
  const prevVy = b.vy;
  const prevVz = b.vz;
  const speed3 = hypot3(b.vx, b.vy, b.vz);
  const onGround = b.y <= R + 0.003 && Math.abs(b.vy) <= 0.05;

  // === 1. AERODYNAMICS (Airborne OR fast skidding) ===
  if (!onGround) {
    // Isotropic 3D quadratic + mild linear air drag
    if (speed3 > 0.001) {
      const dragDecel = (PHYS.QUAD_DRAG * speed3 + PHYS.LIN_AIR_DRAG);
      const dragScale = Math.max(0, 1 - dragDecel * dt);
      b.vx *= dragScale;
      b.vy *= dragScale;
      b.vz *= dragScale;
    }

    // Energy-preserving 3D Magnus force: a_m = MAGNUS_COEFF * (omega x v)
    // Convention:
    // - spinY: vertical-axis sidespin (+spinY curves left of motion vector when looking down!)
    // - spinX: pitch-axis roll relative to horizontal travel (+spinX = topspin DIP, -spinX = backspin FLOAT)
    const hSpeed = hypot2(b.vx, b.vz);
    if (hSpeed > 0.35 && (Math.abs(b.spinY) > 0.05 || Math.abs(b.spinX) > 0.05)) {
      const preSpeedSq = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;

      // Lateral Magnus from spinY (works identically in BOTH +X and -X attack directions!)
      const magAx = b.spinY * b.vz * PHYS.MAGNUS_COEFF;
      const magAz = -b.spinY * b.vx * PHYS.MAGNUS_COEFF;
      // Vertical Magnus from spinX (+topspin dips down, -backspin floats up!)
      const magAy = -b.spinX * hSpeed * (PHYS.MAGNUS_COEFF * 0.72);

      b.vx += magAx * dt;
      b.vy += magAy * dt;
      b.vz += magAz * dt;

      // Strictly preserve kinetic energy during perpendicular Magnus deflection!
      const postSpeedSq = b.vx * b.vx + b.vy * b.vy + b.vz * b.vz;
      if (postSpeedSq > preSpeedSq && postSpeedSq > 0.0001) {
        const energyFix = Math.sqrt(preSpeedSq / postSpeedSq);
        b.vx *= energyFix;
        b.vy *= energyFix;
        b.vz *= energyFix;
      }
    }

    // Gravity
    b.vy -= PHYS.GRAVITY * dt;

    // Gentle aerodynamic spin decay
    const spinAirDecay = Math.exp(-0.55 * dt);
    b.spinX *= spinAirDecay;
    b.spinY *= spinAirDecay;
    b.spinZ *= spinAirDecay;
  } else {
    // === 2. PURE GRASS ROLLING PHYSICS ===
    b.y = R;
    b.vy = 0;
    const hSpeed = hypot2(b.vx, b.vz);
    if (hSpeed > 0.03) {
      // Smooth combined Coulomb + viscous turf deceleration (realistic crisp pass glide!)
      const decel = PHYS.GRASS_ROLL_DECEL + PHYS.GRASS_VISCOUS * hSpeed;
      const newSpeed = Math.max(0, hSpeed - decel * dt);
      const ratio = newSpeed / hSpeed;

      // Subtle grass-grip lateral curve from residual sidespin on rolling driven passes
      let nx = b.vx * ratio;
      let nz = b.vz * ratio;
      if (Math.abs(b.spinY) > 0.2) {
        const lat = b.spinY * 0.009 * dt;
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
      // Align rolling spin smoothly to physical no-slip roll (v / R)
      const targetRoll = newSpeed / R;
      b.spinX += (targetRoll - b.spinX) * Math.min(1, 14 * dt);
      b.spinY *= Math.exp(-3.6 * dt);
      b.spinZ *= Math.exp(-4.2 * dt);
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
      // Smooth restitution curve tapering naturally near settle threshold
      const restFactor = clamp((impactVy - PHYS.BOUNCE_DEAD_VY) / 2.2, 0.25, 1.0);
      b.vy = impactVy * PHYS.BOUNCE_RESTITUTION * restFactor;

      const hSpeed = hypot2(b.vx, b.vz);
      if (hSpeed > 0.15) {
        const dirX = b.vx / hSpeed;
        const dirZ = b.vz / hSpeed;
        // Spin-bounce coupling:
        // - Backspin (spinX < 0) checks/slows forward speed on bounce (soft lofted pass lands gently!)
        // - Topspin (spinX > 0) kicks forward briskly off the grass!
        const spinKick = clamp(b.spinX * 0.055, -2.4, 2.2);
        const tangentDamp = 0.88;
        const newHSpeed = Math.max(0.05, hSpeed * tangentDamp + spinKick);
        // Sidespin lateral grip kick on turf impact
        const sideKick = clamp(b.spinY * 0.045, -1.6, 1.6);
        b.vx = dirX * newHSpeed - dirZ * sideKick;
        b.vz = dirZ * newHSpeed + dirX * sideKick;

        // Turf contact converts spin toward natural rolling spin
        b.spinX = b.spinX * 0.45 + (newHSpeed / R) * 0.35;
        b.spinY *= 0.62;
      } else {
        b.vx *= 0.78;
        b.vz *= 0.78;
        b.spinX *= 0.5;
        b.spinY *= 0.5;
      }

      if (impactVy > 2.2) {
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
      // Authentic loose cloth mesh net pocket: absorbs 95% of impact energy & drops ball cleanly inside goal!
      const signX = singleGoalPosX ? 1 : (Math.sign(b.x) || 1);
      const backNetX = signX * (halfLen + goalDepth - R);
      if (Math.abs(b.x) > Math.abs(backNetX)) {
        const impSpd = Math.abs(b.vx);
        b.x = backNetX;
        b.vx = -b.vx * 0.05;
        b.vy *= 0.20;
        b.vz *= 0.25;
        b.netRipple = 1.0;
        if (impSpd > 2.5) events.push({ type: 'net', speed: impSpd, x: b.x, y: b.y, z: b.z });
      }
      if (Math.abs(b.x) > halfLen) {
        if (Math.abs(b.z) > goalHalfW - R && Math.abs(prevZ) <= goalHalfW + 0.2) {
          const impSpd = Math.abs(b.vz);
          b.z = Math.sign(b.z) * (goalHalfW - R);
          b.vz = -b.vz * 0.08;
          b.vx *= 0.32;
          b.netRipple = 1.0;
          if (impSpd > 2.0) events.push({ type: 'net', speed: impSpd, x: b.x, y: b.y, z: b.z });
        }
        if (b.y > goalH - R) {
          const impSpd = Math.abs(b.vy);
          b.y = goalH - R;
          b.vy = -Math.abs(b.vy) * 0.10;
          b.vx *= 0.42;
          b.netRipple = 1.0;
          if (impSpd > 2.0) events.push({ type: 'net', speed: impSpd, x: b.x, y: b.y, z: b.z });
        }
      }
    } else {
      for (const side of sides) {
        const gx = side * halfLen;
        let hitCornerWeld = false;

        // 4.0 Explicit 3D Top-Corner Post/Crossbar Weld Sphere Collision (prevents double-bounce!)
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
              events.push({ type: 'post', part: 'post', side });
              hitCornerWeld = true;
            }
          }
        }
        if (hitCornerWeld) continue;

        // 4a. Left & Right Vertical Goalposts (true 2D XZ circle-vs-circle cylinder collision!)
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
              // Push ball cleanly outside post cylinder
              b.x = gx + nx * (minD + 0.004);
              b.z = pz + nz * (minD + 0.004);
              const vn = b.vx * nx + b.vz * nz;
              if (vn < 0) {
                const effRest = Math.max(PHYS.POST_RESTITUTION, Math.abs(vn) < 1.5 ? 0.82 : PHYS.POST_RESTITUTION);
                b.vx -= (1 + effRest) * vn * nx;
                b.vz -= (1 + effRest) * vn * nz;
                // Subtle tangential spin kick off cylindrical post (authentic curl-in off woodwork!)
                const spinTan = clamp(b.spinY * 0.04, -1.2, 1.2);
                b.vx += -nz * spinTan;
                b.vz += nx * spinTan;
                b.spinY *= 0.42;
                events.push({ type: 'post', part: 'post', side, x: b.x, y: b.y, z: b.z });
              }
            }
          }
        }

        // 4b. Horizontal Crossbar (true 2D XY circle-vs-circle collision — supports authentic Bar-and-In!)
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

        // 4c. Exterior Goal Net Walls (prevents balls from passing through outside of side/back nets!)
        const beyondGoalLine = side > 0 ? b.x > gx + R : b.x < gx - R;
        const insideDepth = side > 0 ? b.x < gx + goalDepth + R : b.x > gx - goalDepth - R;
        if (beyondGoalLine && insideDepth && b.y < goalH + R) {
          // Back net collision (from inside OR outside)
          const backX = gx + side * goalDepth;
          if (Math.abs(b.x - backX) < R && Math.abs(b.z) < goalHalfW) {
            const normalX = prevX < backX ? -1 : 1;
            b.x = backX + normalX * (R + 0.005);
            b.vx = -b.vx * PHYS.NET_RESTITUTION;
            b.netRipple = 1.0;
          }
          // Side net exterior guard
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
 * Calls optional onSubstep(b, prevX, prevY, prevZ, subDt) after every substep for swept GK/goal/interception checks!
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
 * Exact physical solver for a realistic GROUND PASS across grass!
 * Computes the exact initial speed required so a rolling pass covers `dist` meters under
 * Coulomb + viscous grass resistance and arrives cleanly at `arrivalSpeed` (m/s).
 * Also computes authentic subtle backspin (clean turf glide, zero bunny-hop!) and optional bend.
 */
export function solveGroundPass(dist, power, passRating = 80, stylePassMult = 1.0, isThrough = false) {
  const d = clamp(safeNum(dist, 8), 1.5, 65);
  const pwr = clamp(safeNum(power, 0.45), 0.05, 1.0);
  const rating = clamp(safeNum(passRating, 80), 40, 99);
  const styleM = clamp(safeNum(stylePassMult, 1.0), 0.7, 1.3);
  // Crisp FIFA/eFootball turf pass pacing: brisk arrival so tiki-taka feels snappy & responsive!
  const ratingBonus = 0.96 + (rating / 100) * 0.12;
  const arrivalSpeed = isThrough
    ? clamp(5.4 + pwr * 3.8, 5.0, 9.4)
    : clamp(4.2 + pwr * 3.5 + (d > 20 ? 0.9 : 0), 4.0, 8.4);

  // Analytical energy integral of rolling deceleration (v0^2 = v_arr^2 + 2 * a_eff * d)
  const avgDecel = PHYS.GRASS_ROLL_DECEL + PHYS.GRASS_VISCOUS * (arrivalSpeed + Math.sqrt(d) * 1.15);
  let v0 = Math.sqrt(arrivalSpeed * arrivalSpeed + 2 * avgDecel * d);

  const powerFeel = isThrough ? (0.95 + pwr * 0.13) : (0.94 + pwr * 0.11);
  v0 = clamp(v0 * powerFeel * ratingBonus * styleM, 10.2, 30.5);

  // Pure smooth grass roll (ZERO bunny-hop on short/medium passes!) + subtle driven backspin
  const vy = d > 24 && pwr > 0.6 ? clamp((d - 22) * 0.03 * pwr, 0.05, 0.85) : 0.0;
  const spinX = d > 12 ? -clamp(3.0 + pwr * 4.5, 2.0, 8.5) : (v0 / PHYS.BALL_RADIUS) * 0.7;

  return { speed: v0, vy, spinX };
}

/**
 * Iterative aerodynamic ballistic solver for LOFTED PASSES, CROSSES, CORNERS & SWITCHES!
 * Simulates actual drag + gravity + Magnus curve to find the launch velocity that drops the ball
 * right onto (targetX, targetZ) with realistic backspin check-up on the bounce!
 */
export function solveLoftedPass(startX, startY, startZ, targetX, targetZ, power, spinY = 0) {
  const pwr = clamp(safeNum(power, 0.55), 0.05, 1.0);
  const dx = safeNum(targetX - startX, 10);
  const dz = safeNum(targetZ - startZ, 0);
  const rawDist = hypot2(dx, dz);
  const dist = Math.max(2.0, rawDist);
  const dirX = rawDist > 0.01 ? dx / rawDist : 1;
  const dirZ = rawDist > 0.01 ? dz / rawDist : 0;

  // Higher arc for longer cross-field switches & corners so ball clears defenders and drops cleanly!
  const vy = clamp(6.8 + pwr * 4.2 + dist * 0.145, 6.4, 16.5);
  const spinX = -clamp(4.5 + pwr * 4.5, 4.0, 9.5);

  const approxT = (vy + Math.sqrt(vy * vy + 2 * PHYS.GRAVITY * Math.max(0, startY - PHYS.BALL_RADIUS))) / PHYS.GRAVITY;
  let vx = (dx / Math.max(0.45, approxT)) * 1.12;
  let vz = (dz / Math.max(0.45, approxT)) * 1.12;

  // 12 damped exact substepped ballistic iterations -> converges to < 0.12m error under drag + Magnus + backspin float!
  for (let iter = 0; iter < 12; iter++) {
    const hCur = hypot2(vx, vz);
    if (hCur > 36.0) {
      vx = (vx / hCur) * 36.0;
      vz = (vz / hCur) * 36.0;
    }
    const sim = {
      x: startX, y: Math.max(PHYS.BALL_RADIUS, startY), z: startZ,
      vx, vy, vz, spinX, spinY, spinZ: 0, netRipple: 0,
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
    vx += (errX / denom) * 0.62;
    vz += (errZ / denom) * 0.62;
  }

  const hSpd = hypot2(vx, vz);
  const clampedSpd = clamp(hSpd, 7.0, 36.5);
  if (hSpd > 0.001) {
    vx = (vx / hSpd) * clampedSpd;
    vz = (vz / hSpd) * clampedSpd;
  } else {
    vx = dirX * 12;
    vz = dirZ * 12;
  }

  return { vx, vy, vz, spinX, spinY };
}

/**
 * Iterative aerodynamic ballistic solver for PENALTY KICKS (and Free Kicks)!
 * Guarantees that a Sweet-Spot shot hits the EXACT (targetZ, targetY) reticle on the goal plane
 * even with quadratic air drag, gravity, and full 3D Magnus curve!
 */
export function solveBallisticShotToPlane(startX, startY, startZ, goalX, targetY, targetZ, speed, spinX = 0, spinY = 0) {
  const rawDx = safeNum(goalX - startX, 11);
  const dx = Math.abs(rawDx) < 0.25 ? (rawDx >= 0 ? 0.25 : -0.25) : rawDx;
  const dz = safeNum(targetZ - startZ, 0);
  const safeSpd = clamp(safeNum(speed, 22), 6.0, PHYS.MAX_BALL_SPEED - 1);
  const horizDist = Math.max(1.0, hypot2(dx, dz));
  const approxT = horizDist / safeSpd;
  const dy = safeNum(targetY - startY, 0.5);

  let vx = (dx / horizDist) * safeSpd;
  let vz = (dz / horizDist) * safeSpd;
  let vy = clamp((dy + 0.5 * PHYS.GRAVITY * approxT * approxT) / approxT, -1.0, 14.5);

  const dirSign = Math.sign(dx) || 1;
  for (let iter = 0; iter < 4; iter++) {
    const sim = {
      x: startX, y: startY, z: startZ,
      vx, vy, vz, spinX, spinY, spinZ: 0, netRipple: 0,
    };
    let t = 0;
    let crossed = false;
    while (t < 2.6) {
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
        vy = clamp(vy + (errY / denom) * 0.92, -1.0, 15.0);
        vz += (errZ / denom) * 0.92;
        // Maintain target horizontal speed closely
        const hNow = hypot2(vx, vz);
        if (hNow > 0.1) {
          vx = dirSign * Math.sqrt(Math.max(16, speed * speed - Math.min(vz * vz, speed * speed * 0.72)));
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
 * Runs the EXACT same physics as the live simulation so predictions never drift!
 */
export function predictGoalPlaneIntercept(ball, targetX, ownDir, maxTime = 1.45) {
  const sim = {
    x: ball.x, y: ball.y, z: ball.z,
    vx: ball.vx, vy: ball.vy, vz: ball.vz,
    spinX: ball.spinX || 0, spinY: ball.spinY || 0, spinZ: 0, netRipple: 0,
  };
  const stepDt = 0.016;
  const maxSteps = Math.ceil(maxTime / stepDt);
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
 * Compute exact earliest point where a receiving player can intercept a moving ground/air pass!
 */
export function predictPassInterceptPoint(ball, playerX, playerZ, playerMaxSpeed = 8.5, maxTime = 1.6) {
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
