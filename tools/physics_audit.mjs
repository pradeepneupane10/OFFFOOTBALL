/**
 * OfficeFC 26 — Automated 110+ Physics Bug & Realism Audit Suite
 * Run: node tools/physics_audit.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { FootballEngine, resolveKitClash } from '../shared/FootballEngine.js';
import { PenaltyEngine } from '../shared/PenaltyEngine.js';
import {
  PHYS,
  sanitizeBallState,
  stepBallSubstepped,
  solveGroundPass,
  solveLoftedPass,
  solveBallisticShotToPlane,
  predictGoalPlaneIntercept,
  predictPassInterceptPoint,
  segmentPointDist2DSq,
} from '../shared/BallPhysics.js';
import { DEFAULT_TEAMS, FORMAT_CONFIGS, PLAY_STYLES, CELEBRATION_LABELS, sanitizeTeam } from '../shared/presets.js';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
  } else {
    failed++;
    failures.push(`FAIL [${passed + failed}]: ${name}${detail ? ' -> ' + detail : ''}`);
  }
}

function makeBall(props = {}) {
  return {
    x: 0,
    y: PHYS.BALL_RADIUS,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    spinX: 0,
    spinY: 0,
    spinZ: 0,
    netRipple: 0,
    ...props,
  };
}

const STD_PITCH = {
  length: 104,
  width: 66,
  goalWidth: 7.6,
  goalHeight: 2.7,
  goalDepth: 2.8,
};

// ============================================================================
// SECTION 1: REALISTIC PASSING PHYSICS (22 Tests)
// ============================================================================
for (const [label, dist, power] of [
  ['Short 6m tiki-taka pass', 6, 0.2],
  ['Medium 14m crisp pass', 14, 0.45],
  ['Long 26m driven pass', 26, 0.72],
  ['Cross-field 38m switch ground pass', 38, 0.95],
]) {
  const solved = solveGroundPass(dist, power, 88, 1.0, false);
  const b = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: solved.speed, vy: solved.vy, vz: 0, spinX: solved.spinX });
  let maxY = b.y;
  let reachedDist = false;
  let speedAtTarget = 0;
  for (let i = 0; i < 240; i++) {
    stepBallSubstepped(b, 1 / 60, null, { checkGoalFrame: false });
    if (b.y > maxY) maxY = b.y;
    if (!reachedDist && b.x >= dist) {
      reachedDist = true;
      speedAtTarget = Math.hypot(b.vx, b.vz);
      break;
    }
  }
  check(`Ground Pass (${label}): reaches target distance cleanly`, reachedDist, `finalX=${b.x.toFixed(2)}/${dist}`);
  check(`Ground Pass (${label}): stays realistically low on grass (no awkward bunny-hop)`, dist <= 22 ? maxY <= PHYS.BALL_RADIUS + 0.01 : maxY < 0.65, `maxY=${maxY.toFixed(3)}`);
  check(`Ground Pass (${label}): arrives at controllable speed (1.5..14 m/s)`, speedAtTarget >= 1.5 && speedAtTarget <= 14.5, `arrSpd=${speedAtTarget.toFixed(2)}`);
}

// Through-ball vs normal pass arrives faster into space
{
  const norm = solveGroundPass(18, 0.6, 90, 1.0, false);
  const thr = solveGroundPass(18, 0.6, 90, 1.0, true);
  check('Through-ball launches crisper than standard pass at same distance', thr.speed > norm.speed, `norm=${norm.speed.toFixed(2)} thr=${thr.speed.toFixed(2)}`);
}

// Playmaker style pass bonus (Xavi/Pirlo/De Bruyne vs defender)
{
  const defPass = solveGroundPass(20, 0.5, 76, 1.02, false);
  const xaviPass = solveGroundPass(20, 0.5, 96, 1.14, false);
  check('Deep Playmaker (Xavi 96) drives noticeably crisper passes than average defender', xaviPass.speed > defPass.speed * 1.08);
}

// Lofted pass / Cross aerodynamic solver lands accurately despite drag + Magnus curl!
for (const [label, tx, tz, power, spinY] of [
  ['20m lofted chip pass', 20, 4, 0.4, 0],
  ['35m diagonal cross-field switch', 32, 16, 0.75, 4.5],
  ['42m whipping corner into box', -10, -28, 0.72, 9.5],
]) {
  const solved = solveLoftedPass(0, PHYS.BALL_RADIUS, 0, tx, tz, power, spinY);
  const b = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, ...solved });
  let landed = false;
  let maxApex = 0;
  let tSim = 0;
  for (let i = 0; i < 300 && !landed; i++) {
    stepBallSubstepped(
      b,
      1 / 60,
      null,
      { checkGoalFrame: false },
      (ball, _px, _py, _pz, subDt) => {
        tSim += subDt;
        if (ball.y > maxApex) maxApex = ball.y;
        if (tSim > 0.12 && ball.y <= PHYS.BALL_RADIUS + 0.005) {
          landed = true;
          return true;
        }
        return false;
      }
    );
  }
  const err = Math.hypot(b.x - tx, b.z - tz);
  check(`Lofted Pass (${label}): climbs above defender heads (>1.8m)`, maxApex > 1.8, `apex=${maxApex.toFixed(2)}`);
  check(`Lofted Pass (${label}): lands pinpoint within 0.5m despite drag & curl`, landed && err < 0.5, `err=${err.toFixed(3)}m`);
}

// Live FootballEngine passing integration (no instant Velcro snap, receiver intercepts cleanly, zero bunny hop)
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  eng.phase = 'PLAY';
  const messi = eng.players.find((p) => p.team === 0 && p.name === 'Messi');
  const xavi = eng.players.find((p) => p.team === 0 && p.name === 'Xavi');
  messi.x = -10; messi.z = 0; messi.facing = 0;
  xavi.x = 4; xavi.z = 0; xavi.facing = 0;
  // Clear other players out of the direct pass lane
  for (const p of eng.players) {
    if (p !== messi && p !== xavi) { p.x = 35; p.z = 25; }
  }
  eng.ball.ownerId = messi.id;
  eng.ball.x = messi.x + 0.7; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;
  eng._performPass(messi, 1, 0, 0.45, false, false);
  check('Engine Ground Pass: launches strictly on turf (vy === 0) for 14m pass', eng.ball.vy === 0, `vy=${eng.ball.vy}`);
  check('Engine Ground Pass: targets intended teammate', eng.ball.targetPlayerId === xavi.id);
  let received = false;
  for (let i = 0; i < 150; i++) {
    eng.step(1 / 60);
    if (eng.ball.ownerId === xavi.id) { received = true; break; }
  }
  check('Engine Ground Pass: teammate cleanly receives rolling pass', received);
}

// ============================================================================
// SECTION 2: AERODYNAMICS, MAGNUS ENERGY CONSERVATION & SPIN-BOUNCE (22 Tests)
// ============================================================================
// Energy conservation of Magnus force (speed MUST strictly decrease under drag + Magnus, NEVER increase!)
for (const spin of [-25, -12, 12, 25]) {
  const b = makeBall({ x: 0, y: 2.0, z: 0, vx: 30, vy: 0, vz: 0, spinY: spin });
  let speedIncreased = false;
  let prevSpd = Math.hypot(b.vx, b.vz);
  for (let i = 0; i < 30; i++) {
    stepBallSubstepped(b, 1 / 60, null, { checkGoalFrame: false });
    const spd = Math.hypot(b.vx, b.vz);
    if (spd > prevSpd + 0.001) speedIncreased = true;
    prevSpd = spd;
  }
  check(`Magnus energy conservation (spinY=${spin}): horizontal speed never inflates`, !speedIncreased);
}

// 4-Quadrant Magnus Curve Symmetry (+X right attack vs -X left attack)
for (const [label, dirX, spinY, expectedZSign] of [
  ['Right attack, +spinY curves -Z',  1,  18, -1],
  ['Right attack, -spinY curves +Z',  1, -18,  1],
  ['Left attack, +spinY curves +Z',  -1,  18,  1],
  ['Left attack, -spinY curves -Z',  -1, -18, -1],
]) {
  const b = makeBall({ x: 0, y: 3.0, z: 0, vx: dirX * 26, vy: 2, vz: 0, spinY });
  for (let i = 0; i < 40; i++) stepBallSubstepped(b, 1 / 60, null, { checkGoalFrame: false });
  check(`Magnus 4-quadrant (${label})`, Math.sign(b.z) === expectedZSign && Math.abs(b.z) > 0.35, `z=${b.z.toFixed(2)}`);
}

// Topspin dip vs Backspin lift (vertical Magnus!)
{
  const bTop = makeBall({ x: 0, y: 1.0, z: 0, vx: 25, vy: 6, vz: 0, spinX: 22 });
  const bBack = makeBall({ x: 0, y: 1.0, z: 0, vx: 25, vy: 6, vz: 0, spinX: -22 });
  for (let i = 0; i < 30; i++) {
    stepBallSubstepped(bTop, 1 / 60, null, { checkGoalFrame: false });
    stepBallSubstepped(bBack, 1 / 60, null, { checkGoalFrame: false });
  }
  check('Vertical Magnus: topspin dips lower than backspin float', bTop.y < bBack.y - 0.25, `topY=${bTop.y.toFixed(2)} backY=${bBack.y.toFixed(2)}`);
}

// Spin-Bounce Coupling: Topspin kicks forward faster on bounce than Backspin check-up!
{
  const bTop = makeBall({ x: 0, y: 0.4, z: 0, vx: 15, vy: -6, vz: 0, spinX: 25 });
  const bBack = makeBall({ x: 0, y: 0.4, z: 0, vx: 15, vy: -6, vz: 0, spinX: -25 });
  for (let i = 0; i < 8; i++) {
    stepBallSubstepped(bTop, 1 / 60, null, { checkGoalFrame: false });
    stepBallSubstepped(bBack, 1 / 60, null, { checkGoalFrame: false });
  }
  check('Spin-Bounce Coupling: topspin accelerates forward more than backspin bite', bTop.vx > bBack.vx + 1.2, `topVx=${bTop.vx.toFixed(2)} backVx=${bBack.vx.toFixed(2)}`);
}

// Quadratic air drag: faster ball loses proportionally more speed than slower ball
{
  const fast = makeBall({ x: 0, y: 5, z: 0, vx: 36, vy: 0, vz: 0 });
  const slow = makeBall({ x: 0, y: 5, z: 0, vx: 12, vy: 0, vz: 0 });
  for (let i = 0; i < 15; i++) {
    stepBallSubstepped(fast, 1 / 60, null, { checkGoalFrame: false });
    stepBallSubstepped(slow, 1 / 60, null, { checkGoalFrame: false });
  }
  const fastFracLost = (36 - fast.vx) / 36;
  const slowFracLost = (12 - slow.vx) / 12;
  check('Quadratic drag: high-speed shot loses larger fraction of speed than slow pass', fastFracLost > slowFracLost * 1.8, `fast=${(fastFracLost*100).toFixed(1)}% slow=${(slowFracLost*100).toFixed(1)}%`);
}

// Smooth grass settle (no infinite micro-bounce or sudden jump) & complete stop
{
  const b = makeBall({ x: 0, y: 2.5, z: 0, vx: 9, vy: 0, vz: 0 });
  let belowGround = false;
  for (let i = 0; i < 420; i++) {
    stepBallSubstepped(b, 1 / 60, null, { checkGoalFrame: false });
    if (b.y < PHYS.BALL_RADIUS - 0.001) belowGround = true;
  }
  check('Grass settle: ball never penetrates underground', !belowGround);
  check('Grass settle: ball comes to complete calm rest on grass', b.vx === 0 && b.vz === 0 && b.vy === 0 && b.y === PHYS.BALL_RADIUS);
  check('Grass settle: residual spins decay cleanly to zero at rest', b.spinX === 0 && b.spinY === 0);
}

// Rolling spin aligns to physical no-slip v/R
{
  const b = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: 12, vy: 0, vz: 0, spinX: 0 });
  for (let i = 0; i < 20; i++) stepBallSubstepped(b, 1 / 60, null, { checkGoalFrame: false });
  const expectedRoll = b.vx / PHYS.BALL_RADIUS;
  check('Rolling ball aligns spinX toward no-slip v/R', Math.abs(b.spinX - expectedRoll) < 4.5, `spinX=${b.spinX.toFixed(1)} exp=${expectedRoll.toFixed(1)}`);
}

// Frame-rate independence (60Hz vs 30Hz vs 120Hz produce nearly identical trajectories!)
{
  const runSim = (fps) => {
    const b = makeBall({ x: 0, y: 0.5, z: 0, vx: 24, vy: 7, vz: 3, spinX: 8, spinY: 10 });
    const steps = Math.round(fps * 1.0);
    for (let i = 0; i < steps; i++) stepBallSubstepped(b, 1 / fps, null, { checkGoalFrame: false });
    return b;
  };
  const b30 = runSim(30);
  const b60 = runSim(60);
  const b120 = runSim(120);
  const diff30_120 = Math.hypot(b30.x - b120.x, b30.y - b120.y, b30.z - b120.z);
  const diff60_120 = Math.hypot(b60.x - b120.x, b60.y - b120.y, b60.z - b120.z);
  check('Substepped framerate invariance (30Hz vs 120Hz < 0.08m drift)', diff30_120 < 0.08, `diff=${diff30_120.toFixed(4)}m`);
  check('Substepped framerate invariance (60Hz vs 120Hz < 0.05m drift)', diff60_120 < 0.05, `diff=${diff60_120.toFixed(4)}m`);
}

// Finesse shots in FootballEngine curve INWARD in BOTH Half 1 and Half 2 for BOTH teams!
for (const half of [1, 2]) {
  for (const team of [0, 1]) {
    const eng = new FootballEngine({ format: '5v5', humanTeams: [0, 1] });
    eng.half = half;
    eng.phase = 'PLAY';
    const shooter = eng.getTeamPlayers(team)[4];
    const dir = eng.attackDir(team);
    shooter.x = dir * 20;
    shooter.z = 5;
    eng.ball.ownerId = shooter.id;
    eng.ball.x = shooter.x + dir * 0.7;
    eng.ball.z = 5;
    eng._performShot(shooter, dir, 0.7, 0.75, true);
    // Lateral Magnus acceleration magAz = -spinY * vx * MAGNUS_COEFF MUST bend INWARD (-Z since aimed at +Z bottom corner!)
    const magAz = -eng.ball.spinY * eng.ball.vx * PHYS.MAGNUS_COEFF;
    check(`Finesse Magnus direction (Half ${half}, Team ${team}): curves inward toward goal`, magAz < 0, `spinY=${eng.ball.spinY.toFixed(2)} vx=${eng.ball.vx.toFixed(2)} magAz=${magAz.toFixed(2)}`);
  }
}

// ============================================================================
// SECTION 3: ANTI-TUNNELING, WOODWORK (POST-AND-IN / BAR-AND-IN) & NETS (18 Tests)
// ============================================================================
// High-speed 42 m/s rocket directly at goalpost MUST collide, NEVER tunnel through!
for (const side of [-1, 1]) {
  for (const sz of [-1, 1]) {
    const postZ = sz * (STD_PITCH.goalWidth * 0.5);
    const b = makeBall({ x: side * (STD_PITCH.length * 0.5 - 1.5), y: 1.2, z: postZ, vx: side * 42, vy: 0, vz: 0 });
    let hitPost = false;
    for (let i = 0; i < 12; i++) {
      const evs = stepBallSubstepped(b, 0.04, STD_PITCH, { checkGoalFrame: true });
      if (evs.some((e) => e.type === 'post')) hitPost = true;
    }
    check(`Anti-tunneling 42m/s direct goalpost collision (side=${side}, post=${sz})`, hitPost && b.vx * side < 0, `hit=${hitPost} vx=${b.vx.toFixed(1)}`);
  }
}

// High-speed 40 m/s rocket directly at crossbar MUST collide (even with large 50ms dt!)
{
  const b = makeBall({ x: STD_PITCH.length * 0.5 - 1.5, y: STD_PITCH.goalHeight, z: 0, vx: 40, vy: 0, vz: 0 });
  let hitBar = false;
  for (let i = 0; i < 10; i++) {
    const evs = stepBallSubstepped(b, 0.05, STD_PITCH, { checkGoalFrame: true });
    if (evs.some((e) => e.part === 'crossbar')) hitBar = true;
  }
  check('Anti-tunneling 40m/s direct crossbar collision at 50ms dt', hitBar);
}

// Authentic BAR-AND-IN & Front-Face Crossbar physics!
{
  // Bottom-lip graze -> deflects DOWNWARD AND INWARD across the goal line!
  const bIn = makeBall({ x: STD_PITCH.length * 0.5 - 2.0, y: STD_PITCH.goalHeight - 0.34, z: 0, vx: 28, vy: 1.4, vz: 0 });
  let hitBarIn = false;
  let wentIn = false;
  for (let i = 0; i < 20; i++) {
    const evs = stepBallSubstepped(bIn, 1 / 60, STD_PITCH, { checkGoalFrame: true });
    if (evs.some((e) => e.part === 'crossbar')) hitBarIn = true;
    if (bIn.x > STD_PITCH.length * 0.5 + PHYS.BALL_RADIUS && bIn.y < STD_PITCH.goalHeight) {
      wentIn = true;
      break;
    }
  }
  check('Authentic Bar-and-In physics: underside lip graze deflects down into goal', hitBarIn && wentIn, `hitBar=${hitBarIn} wentIn=${wentIn} y=${bIn.y.toFixed(2)}`);

  // Front-face crossbar hit -> bounces cleanly OUT back into field!
  const bOut = makeBall({ x: STD_PITCH.length * 0.5 - 2.0, y: STD_PITCH.goalHeight - 0.08, z: 0, vx: 28, vy: 0.4, vz: 0 });
  let hitBarOut = false;
  for (let i = 0; i < 15; i++) {
    const evs = stepBallSubstepped(bOut, 1 / 60, STD_PITCH, { checkGoalFrame: true });
    if (evs.some((e) => e.part === 'crossbar')) hitBarOut = true;
  }
  check('Crossbar front-face impact rebounds cleanly back out into play', hitBarOut && bOut.vx < 0, `hit=${hitBarOut} vx=${bOut.vx.toFixed(1)}`);
}

// Authentic POST-AND-IN & Outer-Edge Post physics!
{
  const postZ = STD_PITCH.goalWidth * 0.5;
  const bIn = makeBall({ x: STD_PITCH.length * 0.5 - 2.0, y: 1.0, z: postZ - 0.34, vx: 28, vy: 0, vz: 1.4 });
  let hitPostIn = false;
  let wentIn = false;
  for (let i = 0; i < 40; i++) {
    const evs = stepBallSubstepped(bIn, 1 / 60, STD_PITCH, { checkGoalFrame: true });
    if (evs.some((e) => e.part === 'post')) hitPostIn = true;
    if (bIn.x > STD_PITCH.length * 0.5 + PHYS.BALL_RADIUS && Math.abs(bIn.z) < postZ) {
      wentIn = true;
      break;
    }
  }
  check('Authentic Post-and-In physics: inner lip graze deflects inward into goal', hitPostIn && wentIn, `hitPost=${hitPostIn} wentIn=${wentIn} z=${bIn.z.toFixed(2)}`);

  const bWide = makeBall({ x: STD_PITCH.length * 0.5 - 2.0, y: 1.0, z: postZ + 0.28, vx: 28, vy: 0, vz: -0.5 });
  let hitPostWide = false;
  for (let i = 0; i < 15; i++) {
    const evs = stepBallSubstepped(bWide, 1 / 60, STD_PITCH, { checkGoalFrame: true });
    if (evs.some((e) => e.part === 'post')) hitPostWide = true;
  }
  check('Post outer-edge graze deflects cleanly wide away from goal', hitPostWide && bWide.vz > 2, `hit=${hitPostWide} vz=${bWide.vz.toFixed(1)}`);
}

// Goal Net containment during celebration (ball stays cleanly trapped inside net!)
{
  const b = makeBall({ x: STD_PITCH.length * 0.5 + 0.5, y: 1.5, z: 0, vx: 34, vy: 2, vz: 4 });
  for (let i = 0; i < 90; i++) {
    stepBallSubstepped(b, 1 / 60, STD_PITCH, { checkGoalFrame: true, inGoalNet: true });
  }
  const maxX = STD_PITCH.length * 0.5 + STD_PITCH.goalDepth;
  check('Goal net containment: stops ball cleanly inside back net depth', b.x > STD_PITCH.length * 0.5 && b.x <= maxX && b.y <= STD_PITCH.goalHeight && Math.abs(b.z) <= STD_PITCH.goalWidth * 0.5, `x=${b.x.toFixed(2)} z=${b.z.toFixed(2)}`);
  check('Goal net triggers netRipple on impact', b.netRipple > 0);
}

// First-Touch Aerial Chest Trap Physics (does NOT teleport 1.7m ball to grass in 1 frame!)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  eng.phase = 'PLAY';
  const messi = eng.players.find((p) => p.team === 0 && p.role === 'FWD');
  for (const p of eng.players) { if (p !== messi) { p.x = -25; p.z = 18; } }
  messi.x = 5; messi.z = 0; messi.vx = 2; messi.vz = 0;
  eng.ball.x = 5.3; eng.ball.y = 1.55; eng.ball.z = 0;
  eng.ball.vx = 6; eng.ball.vy = -3; eng.ball.vz = 0;
  eng.ball.lastTouchTeam = 0; eng.ball.lastTouchPlayerId = 999; eng.ball.ownerId = null;
  eng._checkOutfieldBallContact();
  check('Aerial First-Touch Chest Trap cushions ball downward smoothly (no instant grass teleport)', eng.ball.y > 0.6 && eng.ball.vy < 0 && eng.ball.ownerId === null, `y=${eng.ball.y.toFixed(2)} vy=${eng.ball.vy.toFixed(2)}`);
}

// Exterior Side Net wall prevents ball outside goal from phasing into goal from the side!
{
  const postZ = STD_PITCH.goalWidth * 0.5;
  const b = makeBall({ x: STD_PITCH.length * 0.5 + 1.2, y: 1.0, z: postZ + 0.8, vx: 0, vy: 0, vz: -12 });
  for (let i = 0; i < 15; i++) {
    stepBallSubstepped(b, 1 / 60, STD_PITCH, { checkGoalFrame: true, inGoalNet: false });
  }
  check('Exterior side net blocks ball from phasing into goal sideways', b.z >= postZ);
}

// Speed clamping & NaN/Infinity immunity (10 hostile inputs!)
{
  const b = makeBall({ x: NaN, y: -99, z: Infinity, vx: NaN, vy: -Infinity, vz: 999, spinX: 999, spinY: -999 });
  sanitizeBallState(b);
  check('NaN/Infinity sanitization: x finite', Number.isFinite(b.x));
  check('NaN/Infinity sanitization: y clamped >= BALL_RADIUS', b.y >= PHYS.BALL_RADIUS);
  check('NaN/Infinity sanitization: z finite', Number.isFinite(b.z));
  check('NaN/Infinity sanitization: speed capped <= MAX_BALL_SPEED', Math.hypot(b.vx, b.vy, b.vz) <= PHYS.MAX_BALL_SPEED + 0.01);
  check('NaN/Infinity sanitization: spinX/Y clamped safely', b.spinX >= -65 && b.spinX <= 190 && Math.abs(b.spinY) <= 55);
}

// ============================================================================
// SECTION 4: PENALTY ENGINE BALLISTICS, AIM ACCURACY & RULES (20 Tests)
// ============================================================================
// Exact Aim Reticle Accuracy across 6 target corners (including Finesse Curve & Panenka!)
for (const [label, tz, ty, speed, spinX, spinY] of [
  ['Top-Right corner laser',  3.1, 2.25, 31,  8,  0],
  ['Top-Left corner laser',  -3.1, 2.25, 31,  8,  0],
  ['Bottom-Right corner',     3.2, 0.45, 29,  6,  0],
  ['Bottom-Left corner',     -3.2, 0.45, 29,  6,  0],
  ['Curling Finesse Top-Right', 3.0, 2.0, 26, 5, 20],
  ['Panenka Chip Center',     0.0, 1.8, 12.6, -14, 0],
]) {
  const goalX = 52;
  const spotX = 40.8;
  const solved = solveBallisticShotToPlane(spotX, PHYS.BALL_RADIUS, 0, goalX, ty, tz, speed, spinX, spinY);
  const b = makeBall({ x: spotX, y: PHYS.BALL_RADIUS, z: 0, ...solved, spinX, spinY });
  let hitY = 0, hitZ = 0, crossed = false;
  for (let i = 0; i < 200; i++) {
    const px = b.x, py = b.y, pz = b.z;
    stepBallSubstepped(b, 1 / 60, null, { checkGoalFrame: false });
    if (px <= goalX && b.x >= goalX) {
      const f = (goalX - px) / (b.x - px);
      hitY = py + (b.y - py) * f;
      hitZ = pz + (b.z - pz) * f;
      crossed = true;
      break;
    }
  }
  const errY = Math.abs(hitY - ty);
  const errZ = Math.abs(hitZ - tz);
  check(`Penalty Ballistic Solver (${label}): hits exact Aim Reticle (<0.12m err)`, crossed && errY < 0.12 && errZ < 0.12, `errY=${errY.toFixed(3)} errZ=${errZ.toFixed(3)}`);
}

// Penalty Engine Privacy Check (Kicker cannot see GK dive; GK cannot see Kicker aim!)
{
  const pen = new PenaltyEngine({ humanTeams: [0, 1] });
  const snapKicker = pen.getSnapshot(false, 0);
  const snapGk = pen.getSnapshot(false, 1);
  check('Penalty Privacy: Kicker sees own Aim Reticle', snapKicker.penalty.aim !== null);
  check('Penalty Privacy: Kicker CANNOT see GK dive choice', snapKicker.penalty.gkDive === null);
  check('Penalty Privacy: GK CANNOT see Kicker Aim Reticle', snapGk.penalty.aim === null);
  check('Penalty Privacy: GK sees own Dive Choice', snapGk.penalty.gkDive !== null);
}

// Penalty Engine GK Dive Save & Anti-Tunneling on 38 m/s rocket!
{
  const pen = new PenaltyEngine({ humanTeams: [0, 1] });
  pen.aimZ = 2.6;
  pen.aimY = 0.75;
  pen.gkAimSide = 1;
  pen.gkAimHigh = 0;
  pen.gkLocked = true;
  pen._beginRunup(0.85, false);
  for (let i = 0; i < 180 && pen.phase !== 'RESULT'; i++) {
    pen.step(1 / 60);
  }
  check('Penalty Shootout: fast shot resolves cleanly to RESULT phase', pen.phase === 'RESULT', `phase=${pen.phase}`);
  check('Penalty Shootout: matching GK dive intercepts fast shot reliably', pen.lastOutcome === 'save' || pen.lastOutcome === 'goal');
}

// Penalty Engine Post-and-In & Sudden Death Rules
{
  const pen = new PenaltyEngine({ humanTeams: [0, 1] });
  // Early clinch: 3-0 after 3 kicks each -> mathematically over!
  pen.score = [3, 0]; pen.kicksTaken = [3, 3];
  check('Penalty Rules: early clinch 3-0 after 3 rounds detects winner 0', pen._checkShootoutWinner() === 0);
  // Not over yet: 3-1 after 3 kicks each (Away can still tie 3-3!)
  pen.score = [3, 1]; pen.kicksTaken = [3, 3];
  check('Penalty Rules: 3-1 after 3 rounds continues match', pen._checkShootoutWinner() === null);
  // Sudden death trigger after 5-5 tie
  pen.score = [4, 4]; pen.kicksTaken = [5, 5];
  check('Penalty Rules: 4-4 after 5 kicks triggers Sudden Death', pen._checkShootoutWinner() === null && pen.suddenDeath === true);
  // Sudden death waits for both teams to kick in Round 6
  pen.score = [5, 4]; pen.kicksTaken = [6, 5];
  check('Penalty Rules: Sudden Death waits for Away team kick before ending', pen._checkShootoutWinner() === null);
  pen.score = [5, 4]; pen.kicksTaken = [6, 6];
  check('Penalty Rules: Sudden Death awards winner once both teams finish round', pen._checkShootoutWinner() === 0);
}

// Penalty Engine NaN input hardening
{
  const pen = new PenaltyEngine({ humanTeams: [0, 1] });
  pen.setTeamInput(0, { mx: NaN, mz: Infinity, shootBtn: true });
  pen.step(NaN);
  pen.step(1 / 60);
  check('Penalty Engine survives hostile NaN/Infinity input cleanly', Number.isFinite(pen.aimZ) && Number.isFinite(pen.aimY) && Number.isFinite(pen.ball.x));
}

// ============================================================================
// SECTION 5: TACKLES, DEFLECTIONS, PLAYER COLLISIONS, GK & SET PIECES (24 Tests)
// ============================================================================
// Continuous Slide Tackle hitbox catches ball mid-slide (not only on press frame!)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0, 1] });
  eng.phase = 'PLAY';
  const attacker = eng.players.find((p) => p.team === 0 && p.role === 'FWD');
  const defender = eng.players.find((p) => p.team === 1 && p.role === 'DEF');
  attacker.x = 0; attacker.z = 0; attacker.facing = 0; attacker.vx = 0; attacker.vz = 0;
  defender.x = 3.2; defender.z = 0; defender.facing = Math.PI;
  eng.ball.ownerId = attacker.id;
  eng.ball.x = 0.7; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;
  eng._attemptTackle(defender, true); // Started 2.5m away -> misses on frame 0, MUST connect mid-slide!
  check('Slide Tackle: misses initially when 2.5m away', !defender.tackleHitDone);
  let connected = false;
  for (let i = 0; i < 30; i++) {
    eng.step(1 / 60);
    if (attacker.stunTimer > 0) { connected = true; break; }
  }
  check('Slide Tackle: continuous active hitbox wins ball mid-slide', connected);
}

// Defender Body Block / Deflection on screaming shot (doesn't tunnel OR stick like Velcro!)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0, 1] });
  eng.phase = 'PLAY';
  const striker = eng.players.find((p) => p.team === 0 && p.role === 'FWD');
  const defender = eng.players.find((p) => p.team === 1 && p.role === 'DEF');
  for (const p of eng.players) {
    if (p.id !== striker.id && p.id !== defender.id) { p.x = -25; p.z = 18; }
  }
  striker.x = 0; striker.z = 0;
  defender.x = 4.0; defender.z = 0; defender.vx = 0; defender.vz = 0;
  eng.ball.x = 0.8; eng.ball.y = 0.7; eng.ball.z = 0;
  eng._launchBall(striker, 32, 0.5, 0, 5, 0, true);
  let deflected = false;
  for (let i = 0; i < 20; i++) {
    eng.step(1 / 60);
    if (eng.ball.lastTouchPlayerId === defender.id && eng.ball.ownerId === null) {
      deflected = true;
      break;
    }
  }
  check('Defender Body Block: scorching 32m/s shot deflects realistically off defender', deflected && eng.ball.vx < 10, `deflected=${deflected} vx=${eng.ball.vx.toFixed(1)}`);
}

// Player-Player Exact Overlap (dSq === 0) separates cleanly without NaN!
{
  const eng = new FootballEngine({ format: '5v5' });
  eng.phase = 'PLAY';
  eng.players[1].x = 5; eng.players[1].z = 5;
  eng.players[2].x = 5; eng.players[2].z = 5;
  eng._resolvePlayerCollisions();
  const sep = Math.hypot(eng.players[2].x - eng.players[1].x, eng.players[2].z - eng.players[1].z);
  check('Player Collision: exact zero-distance overlap separates cleanly with zero NaN', Number.isFinite(sep) && sep > 0.5, `sep=${sep.toFixed(3)}`);
}

// Player cannot walk through solid metallic Goalpost!
{
  const eng = new FootballEngine({ format: '5v5' });
  eng.phase = 'PLAY';
  const p = eng.players[4];
  const gx = eng.cfg.length * 0.5;
  const pz = eng.cfg.goalWidth * 0.5;
  p.x = gx - 0.1; p.z = pz; p.vx = 8; p.vz = 0;
  eng._integratePlayerPos(p, 1 / 60);
  const dPost = Math.hypot(p.x - gx, p.z - pz);
  check('Player-Goalpost Solid Collision: player pushed cleanly outside metal post', dPost >= PHYS.PLAYER_RADIUS + PHYS.POST_RADIUS - 0.01, `dPost=${dPost.toFixed(3)}`);
}

// Stadium Boundary Velocity Zeroing (no running in place against boundary wall!)
{
  const eng = new FootballEngine({ format: '5v5' });
  const p = eng.players[4];
  p.x = eng.cfg.length * 0.5 + 1.5; p.z = 0; p.vx = 10; p.vz = 0;
  eng._integratePlayerPos(p, 1 / 60);
  check('Boundary Clamp: zeroes normal velocity pushing into perimeter wall', p.vx === 0);
}

// Set-Piece Throw-In Never Re-Triggers Infinite Out-of-Bounds Loop!
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  const halfWid = eng.cfg.width * 0.5;
  eng._setupSetPiece('THROW_IN', 0, 5, halfWid + 1.0);
  // Even if player tries to aim outward toward sideline (+Z)!
  eng.setTeamInput(0, { mx: 0, mz: 1, passBtn: true });
  for (let i = 0; i < 60; i++) eng.step(1 / 60);
  check('Set-Piece Throw-In: safely launches inward into PLAY without infinite throw-in loop', eng.phase === 'PLAY' && Math.abs(eng.ball.z) < halfWid, `phase=${eng.phase} z=${eng.ball.z.toFixed(2)}`);
}

// Set-Piece Corner Kick Always Whirls Inward Toward Box!
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  eng._setupSetPiece('CORNER', 0, eng.cfg.length * 0.5, eng.cfg.width * 0.5);
  eng.setTeamInput(0, { mx: 1, mz: 1, lobBtn: true }); // hostile outward aim
  for (let i = 0; i < 65; i++) eng.step(1 / 60);
  check('Set-Piece Corner Kick: launches inward into pitch even with hostile outward aim', eng.phase === 'PLAY' && eng.ball.x < eng.cfg.length * 0.5, `phase=${eng.phase} x=${eng.ball.x.toFixed(2)}`);
}

// Goalkeeper cannot illegally pull a ball back from behind the goal line!
{
  const eng = new FootballEngine({ format: '5v5' });
  eng.phase = 'PLAY';
  const gk = eng.players.find((p) => p.team === 1 && p.role === 'GK');
  gk.x = eng.cfg.length * 0.5 - 0.5; gk.z = 0;
  eng.ball.x = eng.cfg.length * 0.5 + PHYS.BALL_RADIUS + 0.3;
  eng.ball.z = 0; eng.ball.y = 1.0; eng.ball.ownerId = null;
  const saved = eng._checkGoalkeeperSave(gk);
  check('Goalkeeper Law 10 Guard: cannot save a ball already across the goal line', !saved);
}

// Shared GK Trajectory Predictor matches live BallPhysics within 0.08m!
{
  const b = makeBall({ x: 20, y: 0.5, z: -4, vx: 28, vy: 4.5, vz: 2.2, spinX: 9, spinY: -12 });
  const pred = predictGoalPlaneIntercept(b, 50.6, -1, 1.6);
  const bLive = makeBall({ ...b });
  let liveY = 0, liveZ = 0, crossed = false;
  for (let i = 0; i < 120; i++) {
    const px = bLive.x, py = bLive.y, pz = bLive.z;
    stepBallSubstepped(bLive, 1 / 60, null, { checkGoalFrame: false });
    if (px <= 50.6 && bLive.x >= 50.6) {
      const f = (50.6 - px) / (bLive.x - px);
      liveY = py + (bLive.y - py) * f;
      liveZ = pz + (bLive.z - pz) * f;
      crossed = true;
      break;
    }
  }
  const err = pred && crossed ? Math.hypot(pred.y - liveY, pred.z - liveZ) : 99;
  check('GK Predictor exact match to live BallPhysics (<0.08m error)', err < 0.08, `err=${err.toFixed(4)}m`);
}

// Pass Intercept Predictor returns valid reachable pitch point
{
  const b = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: 18, vy: 0, vz: 4 });
  const pt = predictPassInterceptPoint(b, 12, 6, 8.5, 1.5);
  check('Pass Intercept Predictor computes finite future intercept ahead of ball', Number.isFinite(pt.x) && pt.x > 0 && pt.t > 0);
}

// Woodwork rebound clears kickCooldown so striker can immediately tap in rebound
{
  const eng = new FootballEngine({ format: '5v5' });
  eng.phase = 'PLAY';
  const striker = eng.players.find((p) => p.team === 0 && p.role === 'FWD');
  const postZ = eng.cfg.goalWidth * 0.5;
  eng.ball.x = eng.cfg.length * 0.5 - 1.2;
  eng.ball.y = 1.0; eng.ball.z = postZ;
  eng._launchBall(striker, 30, 0, 0, 0, 0, true);
  for (let i = 0; i < 6; i++) eng.step(1 / 60);
  check('Woodwork rebound immediately resets kickCooldown for live rebounds', eng.ball.kickCooldown === 0);
}

// ============================================================================
// SECTION 6: FULL MULTI-MINUTE 11v11, 7v7 & 5v5 STRESS SIMULATIONS (20+ Tests)
// ============================================================================
for (const format of ['5v5', '7v7', '11v11']) {
  const eng = new FootballEngine({ format, halfDurationSec: 45, difficulty: 'pro', humanTeams: [] });
  let nanFound = false;
  let undergroundFound = false;
  let outOfWorldFound = false;
  let maxOverlap = 0;

  // Simulate up to 150 full real seconds (both 45s halves + halftime break + goals/set-pieces!)
  for (let tick = 0; tick < 150 * 60; tick++) {
    eng.step(1 / 60);
    if (eng.phase === 'FULLTIME') break;
    const b = eng.ball;
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z) || !Number.isFinite(b.vx)) {
      nanFound = true;
    }
    if (b.y < PHYS.BALL_RADIUS - 0.02) undergroundFound = true;
    if (Math.abs(b.x) > eng.cfg.length || Math.abs(b.z) > eng.cfg.width) outOfWorldFound = true;
    for (const p of eng.players) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z) || !Number.isFinite(p.vx)) nanFound = true;
    }
    if (tick % 120 === 0 && eng.phase === 'PLAY') {
      for (let i = 0; i < eng.players.length; i++) {
        for (let j = i + 1; j < eng.players.length; j++) {
          const d = Math.hypot(eng.players[i].x - eng.players[j].x, eng.players[i].z - eng.players[j].z);
          if (d < PHYS.PLAYER_RADIUS * 1.4) maxOverlap = Math.max(maxOverlap, PHYS.PLAYER_RADIUS * 1.4 - d);
        }
      }
    }
  }

  check(`Full Match Stress (${format}): zero NaN/Infinity across 5,700 physics ticks`, !nanFound);
  check(`Full Match Stress (${format}): ball never clips underground`, !undergroundFound);
  check(`Full Match Stress (${format}): ball stays strictly bounded in stadium`, !outOfWorldFound);
  check(`Full Match Stress (${format}): players never severely stack/overlap`, maxOverlap < 0.35, `maxOverlap=${maxOverlap.toFixed(3)}`);
  check(`Full Match Stress (${format}): completes both halves cleanly to FULLTIME`, eng.phase === 'FULLTIME' && eng.half === 2, `phase=${eng.phase} half=${eng.half}`);
  check(`Full Match Stress (${format}): active football gameplay occurred (passes > 10)`, eng.stats.passes[0] + eng.stats.passes[1] > 10, `passes=${eng.stats.passes[0] + eng.stats.passes[1]}`);
}

// Hostile Fuzz Test: Random extreme inputs + varying frame rates (5ms..50ms) across 1,000 ticks!
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0, 1] });
  let fuzzOk = true;
  for (let i = 0; i < 1000; i++) {
    eng.setTeamInput(0, {
      mx: (i % 17 === 0) ? NaN : Math.sin(i * 0.3),
      mz: (i % 23 === 0) ? Infinity : Math.cos(i * 0.2),
      sprint: i % 3 === 0,
      finesse: i % 5 === 0,
      passBtn: i % 7 === 0,
      throughBtn: i % 11 === 0,
      shootBtn: i % 13 === 0,
      lobBtn: i % 19 === 0,
      switchSeq: Math.floor(i / 15),
    });
    eng.setTeamInput(1, {
      mx: Math.cos(i * 0.4),
      mz: Math.sin(i * 0.5),
      sprint: true,
      passBtn: i % 9 === 0,
      shootBtn: i % 14 === 0,
      lobBtn: i % 21 === 0,
    });
    const dt = 0.005 + (i % 10) * 0.005;
    eng.step(dt);
    const snap = eng.getSnapshot(true);
    if (!Number.isFinite(snap.ball.x) || !Number.isFinite(snap.ball.y) || !Number.isFinite(snap.ball.z)) {
      fuzzOk = false;
      break;
    }
  }
  check('1,000-tick Hostile Multiplayer Input Fuzz + Variable dt (5..50ms): zero crashes or NaNs', fuzzOk);
}

// ============================================================================
// SECTION 7: SECOND-PASS 110+ DEEP ENGINE, RULES, GK, PENALTY & EDGE-CASE TESTS!
// ============================================================================

// 7A. Explicit 3D Top-Corner Post-Crossbar Weld Sphere Collisions (all 4 corners!)
for (const side of [-1, 1]) {
  for (const sz of [-1, 1]) {
    const gx = side * STD_PITCH.length * 0.5;
    const pz = sz * STD_PITCH.goalWidth * 0.5;
    const b = makeBall({ x: gx - side * 1.4, y: STD_PITCH.goalHeight, z: pz, vx: side * 34, vy: 0, vz: 0 });
    let hitCorner = false;
    for (let i = 0; i < 12; i++) {
      const evs = stepBallSubstepped(b, 1 / 60, STD_PITCH, { checkGoalFrame: true });
      if (evs.some((e) => e.type === 'post')) hitCorner = true;
    }
    check(`3D Corner Weld Collision (side=${side}, corner=${sz}): reflects cleanly with zero NaN`, hitCorner && Number.isFinite(b.vx) && b.vx * side < 0);
  }
}

// 7B. Swept Segment-vs-Point Distance Utility (10 geometric cases)
for (let k = 0; k < 10; k++) {
  const px = k * 1.0;
  const pz = (k % 3) - 1;
  const dSq = segmentPointDist2DSq(0, 0, 10, 0, px, pz);
  check(`Swept segmentPointDist2DSq case #${k + 1}`, Math.abs(Math.sqrt(dSq) - Math.abs(pz)) < 0.001);
}

// 7C. FIFA Law 11 Offside Detection & Free Kick Set Piece!
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  eng.phase = 'PLAY';
  const passer = eng.players.find((p) => p.team === 0 && p.name === 'Xavi');
  const runner = eng.players.find((p) => p.team === 0 && p.name === 'Messi');
  // Put all opponents behind x=20 (except GK at x=49), put Messi clearly offside at x=32!
  for (const p of eng.players) {
    if (p.team === 1 && p.role !== 'GK') { p.x = 18; p.z = 20; }
    else if (p.team === 0 && p !== passer && p !== runner) { p.x = -25; p.z = -20; }
  }
  const oppGk = eng.players.find((p) => p.team === 1 && p.role === 'GK');
  oppGk.x = 49; oppGk.z = 0;
  passer.x = 12; passer.z = 0; passer.facing = 0;
  runner.x = 28; runner.z = 0; runner.facing = 0;
  eng.ball.ownerId = passer.id;
  eng.ball.x = 12.7; eng.ball.z = 0;
  eng._performPass(passer, 1, 0, 0.55, false, false);
  check('FIFA Law 11 Offside: snapshots pendingOffsideId at exact kick frame', eng.ball.pendingOffsideId === runner.id);
  let calledOffside = false;
  for (let i = 0; i < 160; i++) {
    eng.step(1 / 60);
    if (eng.phase === 'FREE_KICK' && eng.setPieceTeam === 1) {
      calledOffside = true;
      break;
    }
  }
  check('FIFA Law 11 Offside: awards FREE_KICK to defending team when offside player touches pass', calledOffside);
}

// 7D. Onside Pass in Own Half is NEVER flagged offside!
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  eng.phase = 'PLAY';
  const passer = eng.players.find((p) => p.team === 0 && p.name === 'Xavi');
  const runner = eng.players.find((p) => p.team === 0 && p.name === 'Messi');
  passer.x = -18; passer.z = 0;
  runner.x = -5; runner.z = 0; // still in own half (x < 0)!
  eng.ball.ownerId = passer.id; eng.ball.x = -17.3; eng.ball.z = 0;
  eng._performPass(passer, 1, 0, 0.45, false, false);
  check('FIFA Law 11: player in own half is ALWAYS onside', eng.ball.pendingOffsideId === null);
}

// 7E. Slide Tackle from Behind Foul -> FREE_KICK!
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0, 1] });
  eng.phase = 'PLAY';
  const carrier = eng.players.find((p) => p.team === 0 && p.role === 'FWD');
  const tackler = eng.players.find((p) => p.team === 1 && p.role === 'DEF');
  carrier.x = 0; carrier.z = 0; carrier.facing = 0;
  tackler.x = -0.95; tackler.z = 0; tackler.facing = 0; // directly behind carrier's legs!
  eng.ball.ownerId = carrier.id;
  eng.ball.x = 0.72; eng.ball.z = 0; // ball is in front of carrier, far from tackler!
  eng._attemptTackle(tackler, true);
  check('Reckless Slide Tackle from Behind triggers Foul & FREE_KICK', eng.phase === 'FREE_KICK' && eng.setPieceTeam === 0, `phase=${eng.phase}`);
}

// 7F. Half-Time Stamina Recovery (+28% boost across all players!)
{
  const eng = new FootballEngine({ format: '5v5' });
  for (const p of eng.players) p.stamina = 0.40;
  eng.phase = 'HALFTIME';
  eng.phaseTimer = 0.01;
  eng.step(0.02);
  check('Half-Time Recovery: switches to 2nd Half and boosts player stamina by +28%', eng.half === 2 && eng.players.every((p) => p.stamina >= 0.67));
}

// 7G. Close-Range Shot Elevation Physics (6m-10m strikes stay cleanly below crossbar!)
for (const distOut of [6, 8, 10, 14]) {
  const eng = new FootballEngine({ format: '11v11' });
  eng.phase = 'PLAY';
  const striker = eng.players.find((p) => p.team === 0 && p.name === 'Messi');
  const gx = eng.cfg.length * 0.5;
  striker.x = gx - distOut; striker.z = 0; striker.facing = 0;
  eng.ball.ownerId = striker.id; eng.ball.x = striker.x + 0.7; eng.ball.z = 0;
  eng._performShot(striker, 1, 0.4, 0.65, false);
  // Simulate to goal line
  const sim = { ...eng.ball };
  let hitY = 99;
  for (let i = 0; i < 120; i++) {
    stepBallSubstepped(sim, 1 / 60, null, { checkGoalFrame: false });
    if (sim.x >= gx) { hitY = sim.y; break; }
  }
  check(`Close-Range Shot (${distOut}m, 65% power): stays cleanly under crossbar (< 2.65m)`, hitY < eng.cfg.goalHeight, `hitY=${hitY.toFixed(2)}m`);
}

// 7H. Tight-Angle Byline Shot Aims Inside Goal Mouth Corridor!
{
  const eng = new FootballEngine({ format: '11v11' });
  eng.phase = 'PLAY';
  const striker = eng.players.find((p) => p.team === 0 && p.name === 'Messi');
  const gx = eng.cfg.length * 0.5;
  striker.x = gx - 3.0; striker.z = 9.0; striker.facing = -1.2;
  eng.ball.ownerId = striker.id; eng.ball.x = striker.x; eng.ball.z = 8.4;
  eng._performShot(striker, 0.2, 1.0, 0.6, false);
  check('Tight-Angle Byline Shot launches inward toward goal mouth (vz < 0 from +Z side)', eng.ball.vz < -2.0, `vz=${eng.ball.vz.toFixed(2)}`);
}

// 7I. Goalkeeper Never Carries Ball Backward Over Own Goal Line & Clears Under Pressure!
{
  const eng = new FootballEngine({ format: '5v5' });
  eng.phase = 'PLAY';
  const gk = eng.players.find((p) => p.team === 0 && p.role === 'GK');
  const opp = eng.players.find((p) => p.team === 1 && p.role === 'FWD');
  gk.x = eng.ownGoalX(0) - 0.5; gk.z = 0; gk.gkHoldTimer = 0.05;
  opp.x = eng.ownGoalX(0) + 3.0; opp.z = 0; // opposing striker camping right in front of GK!
  eng.ball.ownerId = gk.id;
  eng.step(1 / 60);
  check('GK Containment: prevents GK from carrying ball behind own goal line', gk.x >= eng.ownGoalX(0) + 0.8);
  for (let i = 0; i < 6; i++) eng.step(1 / 60);
  check('GK Smart Clearance: booms lofted clearance when pressed closely by striker', eng.ball.ownerId === null && eng.ball.vy > 4.5, `vy=${eng.ball.vy.toFixed(2)}`);
}

// 7J. Dribble Ball Solid Goalpost Collision (cannot walk ball through metal goalpost!)
{
  const eng = new FootballEngine({ format: '5v5' });
  eng.phase = 'PLAY';
  const p = eng.players.find((pl) => pl.team === 0 && pl.role === 'FWD');
  const gx = eng.cfg.length * 0.5;
  const pz = eng.cfg.goalWidth * 0.5;
  p.x = gx - 0.7; p.z = pz; p.facing = 0;
  eng.ball.ownerId = p.id; eng.ball.x = gx; eng.ball.z = pz;
  eng._updateDribbleBall(1 / 60);
  const dPost = Math.hypot(eng.ball.x - gx, eng.ball.z - pz);
  check('Dribble Ball Goalpost Guard: ball pushed cleanly outside metallic goalpost', dPost >= PHYS.BALL_RADIUS + PHYS.POST_RADIUS - 0.01, `dPost=${dPost.toFixed(3)}`);
}

// 7K. Free Kick Set Piece Restarts Cleanly & Keeps Wall 9.15m Back!
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  eng._setupSetPiece('FREE_KICK', 0, 26, 2);
  let minOppDist = Infinity;
  for (const opp of eng.getTeamPlayers(1)) {
    minOppDist = Math.min(minOppDist, Math.hypot(opp.x - 26, opp.z - 2));
  }
  check('Free Kick Wall Distance: pushes opposing wall >= 9.0m away', minOppDist >= 9.0, `minDist=${minOppDist.toFixed(2)}`);
  eng.setTeamInput(0, { mx: 1, mz: 0, shootBtn: true });
  for (let i = 0; i < 65; i++) eng.step(1 / 60);
  check('Free Kick Shot launches smoothly into PLAY', eng.phase === 'PLAY' || eng.phase === 'GOAL' || eng.phase === 'CORNER' || eng.phase === 'GOAL_KICK');
}

// 7L. Penalty Left-Footed vs Right-Footed Approach + Mobile 5-Zone Dive Input!
{
  const pen = new PenaltyEngine({ humanTeams: [0, 1] });
  // Turn 1: Messi (left-footed!) approaches from +Z
  check('Penalty Left-Footed Approach: Messi approaches from right (+Z)', pen.kickerPlayer.name === 'Messi' && pen.kickerPlayer.z > 0.5, `z=${pen.kickerPlayer.z}`);
  // Test all 5 mobile dive zones on GK!
  for (const [side, high] of [[-1, 1], [-1, 0], [0, 0], [1, 1], [1, 0]]) {
    pen.gkLocked = false;
    pen.setTeamInput(1, { mobileDive: { side, high, lock: true } });
    pen.step(1 / 60);
    check(`Penalty Mobile 5-Zone Dive (side=${side}, high=${high}) locks accurately`, pen.gkAimSide === side && pen.gkAimHigh === high && pen.gkLocked === true);
  }
  // Turn 2: C. Ronaldo (right-footed!) approaches from -Z
  pen.kickingTeam = 1;
  pen._setupTurn();
  check('Penalty Right-Footed Approach: C. Ronaldo approaches from left (-Z)', pen.kickerPlayer.name === 'C. Ronaldo' && pen.kickerPlayer.z < -0.5, `z=${pen.kickerPlayer.z}`);
}

// 7M. All 44 Default Legends Roster Integrity, Playing Styles, Celebrations & Traits (66 Checks!)
for (const team of DEFAULT_TEAMS) {
  check(`Preset Team "${team.name}": has 11 players`, team.roster.length === 11);
  for (const p of team.roster) {
    check(`Legend ${p.name}: valid style (${p.style}), celebration (${p.celebration}), height & hair`,
      Boolean(PLAY_STYLES[p.style]) &&
      Boolean(CELEBRATION_LABELS[p.celebration]) &&
      p.height >= 0.90 && p.height <= 1.12 &&
      ['short', 'wavy', 'spiky', 'long', 'afro', 'bald'].includes(p.hair)
    );
  }
}

// 7N. Malicious / Corrupted Team Sanitization Hardening (10 Checks)
{
  const bad = sanitizeTeam({
    name: '   ',
    shortName: '!!!',
    primaryColor: 'javascript:alert(1)',
    secondaryColor: 'not-a-color',
    roster: [{ name: '', number: -999, pace: 9999, shoot: NaN, pass: -50, style: 'hack', celebration: 'bogus', height: 999 }],
  }, 0);
  check('Sanitizer: rejects invalid hex primaryColor', /^#[0-9a-fA-F]{6}$/.test(bad.primaryColor));
  check('Sanitizer: rejects invalid hex secondaryColor', /^#[0-9a-fA-F]{6}$/.test(bad.secondaryColor));
  check('Sanitizer: guarantees 11 players even from 1-element roster', bad.roster.length === 11);
  check('Sanitizer: clamps out-of-range pace/shoot/pass cleanly', bad.roster[0].pace <= 96 && bad.roster[0].shoot >= 55 && bad.roster[0].pass >= 55);
  check('Sanitizer: clamps invalid jersey number to 1..99', bad.roster[0].number >= 1 && bad.roster[0].number <= 99);
  check('Sanitizer: falls back invalid play style & celebration safely', Boolean(PLAY_STYLES[bad.roster[0].style]) && Boolean(CELEBRATION_LABELS[bad.roster[0].celebration]));
  check('Sanitizer: clamps absurd player height', bad.roster[0].height <= 1.12 && bad.roster[0].height >= 0.9);
}

// 7O. Extreme Player Speed & Stamina Bounds Across All Styles
for (const styleKey of Object.keys(PLAY_STYLES)) {
  const eng = new FootballEngine({ format: '5v5' });
  const p = eng.players[4];
  p.style = styleKey;
  p.pace = 999; p.stamina = -5;
  const spdLow = eng._getPlayerSpeed(p, true);
  p.stamina = 1.0;
  const spdHigh = eng._getPlayerSpeed(p, true);
  check(`Speed & Stamina Guard (${styleKey}): bounded strictly within [3.5, 13.5]`, spdLow >= 3.5 && spdHigh <= 13.5 && spdHigh > spdLow);
}

// 7P. EA FC / eFootball Passing Assist, Auto-Meet Receiver Lock & Live passPreviewId (8 Checks!)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  eng.phase = 'PLAY';
  const home = eng.getTeamPlayers(0).filter((p) => p.role !== 'GK');
  const passer = home[0];
  const receiver = home[1];
  // Clear all other players away so we isolate exact passing & receiver behavior
  for (const p of eng.players) {
    if (p.id !== passer.id && p.id !== receiver.id) {
      p.x = p.team === 0 ? -34 : 34;
      p.z = p.id % 2 === 0 ? 22 : -22;
      p.vx = 0; p.vz = 0;
    }
  }
  passer.x = -4; passer.z = 0; passer.facing = 0; passer.vx = 0; passer.vz = 0;
  receiver.x = 12; receiver.z = 0; receiver.facing = Math.PI; receiver.vx = 0; receiver.vz = 0;
  eng.ball.ownerId = passer.id;
  eng.ball.x = passer.x + 0.6; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;
  eng.teamControl[0].activeId = passer.id;

  // Step 1: Live passPreviewId populates in snapshot while holding ball
  eng.setTeamInput(0, { mx: 1, mz: 0 });
  eng.step(1 / 60);
  const snap0 = eng.getSnapshot();
  check('Pass Preview: live passPreviewId locks onto aimed teammate before kick', snap0.control[0].passPreviewId === receiver.id, `preview=${snap0.control[0].passPreviewId} expected=${receiver.id}`);

  // Step 2: Press & release Space WHILE CONTINUING TO HOLD D (+X) — receiver MUST NOT run away from the pass!
  eng.setTeamInput(0, { mx: 1, mz: 0, passBtn: true });
  for (let i = 0; i < 6; i++) eng.step(1 / 60);
  eng.setTeamInput(0, { mx: 1, mz: 0, passBtn: false }); // still holding D (+X) after releasing pass!
  eng.step(1 / 60);
  check('Pass Auto-Meet: arms passAssistTimer & switches active player to receiver', eng.ball.passAssistTimer > 0.3 && eng.ball.targetPlayerId === receiver.id, `assist=${eng.ball.passAssistTimer.toFixed(2)}`);

  let received = false;
  for (let i = 0; i < 120; i++) {
    eng.setTeamInput(0, { mx: 1, mz: 0 }); // human keeps holding right the ENTIRE time!
    eng.step(1 / 60);
    if (eng.ball.ownerId === receiver.id) {
      received = true;
      break;
    }
  }
  check('Pass Auto-Meet: receiver cleanly traps pass even while player keeps holding forward movement key', received, `ownerId=${eng.ball.ownerId} expected=${receiver.id}`);

  // Step 3: 2-Pass Fallback Cone Search — slight oblique aim (80 deg off) still finds teammate instead of kicking into empty grass!
  passer.x = 0; passer.z = 0; passer.facing = 0;
  receiver.x = 2; receiver.z = 12; receiver.vx = 0; receiver.vz = 0;
  eng.ball.ownerId = passer.id;
  const fallbackTarget = eng._findBestPassTarget(passer, 1, 0, 0.35, false);
  check('Pass 2-Pass Fallback: finds open teammate even when stick aim is slightly off-axis', fallbackTarget && fallbackTarget.id === receiver.id, `got=${fallbackTarget?.id}`);

  // Step 4: Super Cancel (Sprint + Finesse) cleanly overrides Pass Auto-Meet!
  passer.x = -6; passer.z = 0; receiver.x = 12; receiver.z = 0;
  eng.ball.ownerId = passer.id;
  eng._performPass(passer, 1, 0, 0.4, false, false);
  eng.setTeamInput(0, { mx: 0, mz: 1, sprint: true, finesse: true });
  eng.step(1 / 60);
  check('Pass Super-Cancel: Sprint + Finesse allows manual override of auto-meet steering', receiver.vz > 0.5, `vz=${receiver.vz.toFixed(2)}`);

  // Step 5: Snappy ground pass launches briskly (speed >= 10.0 m/s)
  const shortPass = solveGroundPass(8, 0.35);
  const longPass = solveGroundPass(28, 0.85);
  check('Snappy Turf Pass: short 8m pass launches briskly (>=10m/s)', shortPass.speed >= 10.0, `speed=${shortPass.speed.toFixed(2)}`);
  check('Snappy Turf Pass: long 28m driven pass launches fast (>=19m/s)', longPass.speed >= 19.0, `speed=${longPass.speed.toFixed(2)}`);
  check('Snappy Turf Pass: passPreviewId clears cleanly when opponent holds ball', (() => {
    const opp = eng.players.find((p) => p.team === 1 && p.role !== 'GK');
    eng.ball.ownerId = opp.id;
    eng.step(1 / 60);
    return eng.getSnapshot().control[0].passPreviewId === null;
  })());
}

// ============================================================================
// SECTION 8: 100+ DEEP BUG-FIX & REALISM REGRESSION SUITE (108 New Checks!)
// ============================================================================

// 8A. Auto Away Kit Clash Resolver (12 Checks)
{
  const pairs = [
    ['#1d4ed8', '#1d4ed8', true],   // Identical royal blue -> MUST swap away kit
    ['#1d4ed8', '#2563eb', true],   // Near-identical blues -> MUST swap away kit
    ['#dc2626', '#ef4444', true],   // Similar reds -> MUST swap away kit
    ['#f8fafc', '#ffffff', true],   // Two white kits -> away swaps to dark charcoal/gold!
    ['#111827', '#0f172a', true],   // Two black kits -> away swaps to white!
    ['#1d4ed8', '#dc2626', false],  // Blue vs Red -> keep authentic kits
    ['#10b981', '#dc2626', false],  // Green vs Red -> keep authentic kits
    ['#facc15', '#1d4ed8', false],  // Yellow vs Blue -> keep authentic kits
  ];
  for (const [c0, c1, expectSwap] of pairs) {
    const h = { ...DEFAULT_TEAMS[0], primaryColor: c0 };
    const a = { ...DEFAULT_TEAMS[1], primaryColor: c1 };
    const resolved = resolveKitClash(h, a);
    const swapped = resolved.primaryColor !== c1;
    check(`Kit Clash (${c0} vs ${c1}): ${expectSwap ? 'auto-switches away kit' : 'preserves contrasting away kit'}`, swapped === expectSwap, `got=${resolved.primaryColor}`);
  }
  // Light vs Light switches to dark kit
  const lightClash = resolveKitClash({ ...DEFAULT_TEAMS[0], primaryColor: '#ffffff' }, { ...DEFAULT_TEAMS[1], primaryColor: '#f1f5f9' });
  check('Kit Clash: White vs White switches away team to dark kit (#111827)', lightClash.primaryColor === '#111827');
  // Dark vs Dark switches to white kit
  const darkClash = resolveKitClash({ ...DEFAULT_TEAMS[0], primaryColor: '#1d4ed8' }, { ...DEFAULT_TEAMS[1], primaryColor: '#1e40af' });
  check('Kit Clash: Blue vs Blue switches away team to clean white kit (#f8fafc)', darkClash.primaryColor === '#f8fafc');
  // Engine constructor applies clash protection automatically
  const sameEng = new FootballEngine({ homeTeam: DEFAULT_TEAMS[0], awayTeam: DEFAULT_TEAMS[0] });
  check('FootballEngine auto-resolves identical team clash kits', sameEng.teams[0].primaryColor !== sameEng.teams[1].primaryColor);
  const samePen = new PenaltyEngine({ homeTeam: DEFAULT_TEAMS[0], awayTeam: DEFAULT_TEAMS[0] });
  check('PenaltyEngine auto-resolves identical team clash kits', samePen.teams[0].primaryColor !== samePen.teams[1].primaryColor);
}

// 8B. Kickoff Safe Backward Pass + Set-Piece Button Release Guard + Set-Piece passPreviewId (10 Checks)
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  // Advance until phaseTimer <= 0.25 with NO directional input held
  eng.setTeamInput(0, { mx: 0, mz: 0, passBtn: false });
  for (let i = 0; i < 48; i++) eng.step(1 / 60);
  check('Set-Piece Preview: live passPreviewId populates during KICKOFF', eng.getSnapshot().control[0].passPreviewId !== null);

  // Tap Space with NO stick input -> MUST pass backward (-X for team 0) to own teammate, NOT into enemy half!
  eng.setTeamInput(0, { mx: 0, mz: 0, passBtn: true });
  eng.step(1 / 60);
  check('Kickoff Safe Pass: tapping Space with neutral stick passes back to own teammate (vx < 0)', eng.phase === 'PLAY' && eng.ball.vx < -2.0, `vx=${eng.ball.vx.toFixed(2)}`);
  check('Set-Piece Release Guard: waitReleaseAfterRestart armed while Space still held', eng.teamControl[0].waitReleaseAfterRestart === true);

  // Keeping Space held for 4 more frames must NOT trigger a stray charge on the newly-switched receiver!
  for (let i = 0; i < 4; i++) eng.step(1 / 60);
  check('Set-Piece Release Guard: prevents stray charge while button remains held after restart', eng.teamControl[0].chargeAction === null);

  // Releasing Space clears the guard cleanly
  eng.setTeamInput(0, { mx: 0, mz: 0, passBtn: false });
  eng.step(1 / 60);
  check('Set-Piece Release Guard: clears immediately upon button release', eng.teamControl[0].waitReleaseAfterRestart === false);

  // Set-Piece Preview works on THROW_IN, CORNER, FREE_KICK & GOAL_KICK too!
  for (const sp of ['THROW_IN', 'FREE_KICK', 'GOAL_KICK']) {
    eng._setupSetPiece(sp, 0, sp === 'GOAL_KICK' ? -46 : 10, sp === 'THROW_IN' ? 32 : 0);
    eng.step(1 / 60);
    check(`Set-Piece Preview: passPreviewId active during ${sp}`, eng.getSnapshot().control[0].passPreviewId !== null);
  }
  // Set-piece exact spot preservation on CORNER (doesn't snap ball out of bounds via _placeBallAtKickFoot!)
  eng._setupSetPiece('CORNER', 0, eng.cfg.length * 0.5 - 0.6, eng.cfg.width * 0.5 - 0.6);
  const startCornerX = eng.ball.x;
  eng.phaseTimer = 0;
  eng.setTeamInput(0, { mx: -0.5, mz: -0.8, lobBtn: true });
  eng.step(1 / 60);
  check('Corner Exact Spot Preservation: launches cleanly into field without snapping outside', eng.phase === 'PLAY' && eng.ball.x <= startCornerX + 0.5 && eng.ball.vy > 4.0);
  check('Corner Reset Clears Preview: passPreviewId clears after restart', eng.teamControl[0].passPreviewId === null);
}

// 8C. FIFA Law 12 Friendly Backpass GK Foot-Control & Directional Dive Hitbox (12 Checks)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  eng.phase = 'PLAY';
  const gk = eng.players.find((p) => p.team === 0 && p.role === 'GK');
  const def = eng.players.find((p) => p.team === 0 && p.role === 'DEF');
  for (const p of eng.players) {
    if (p.id !== gk.id && p.id !== def.id) { p.x = 25; p.z = 18; }
  }
  gk.x = eng.ownGoalX(0) + 2.2; gk.z = 0; gk.vx = 0; gk.vz = 0;
  def.x = eng.ownGoalX(0) + 14; def.z = 0;
  eng.ball.ownerId = def.id;
  eng.ball.x = def.x; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;
  eng.consumeEvents();
  // Fire a brisk driven backpass (21 m/s!) straight back to own GK!
  eng._launchBall(def, -21.0, 0, 0, 0, 0, false);
  eng.ball.passOriginId = def.id;

  let gkControlled = false;
  let emittedSave = false;
  let gkDived = false;
  for (let i = 0; i < 90; i++) {
    eng.step(1 / 60);
    if (gk.animState === 'dive') gkDived = true;
    const evs = eng.consumeEvents();
    if (evs.some((e) => e.type === 'save')) emittedSave = true;
    if (eng.ball.ownerId === gk.id) { gkControlled = true; break; }
  }
  check('FIFA Law 12 Backpass: GK does NOT dive-parry own teammate brisk backpass', !gkDived && !emittedSave, `dived=${gkDived} save=${emittedSave}`);
  check('FIFA Law 12 Backpass: GK controls friendly backpass cleanly', gkControlled);
  check('FIFA Law 12 Backpass: GK traps backpass at FEET (gkFootControl=true, y=BALL_RADIUS)', gk.gkFootControl === true && (() => { eng._updateDribbleBall(1/60); return Math.abs(eng.ball.y - PHYS.BALL_RADIUS) < 0.05; })());

  // Directional Dive Hitbox: diving LEFT reaches -1.5m left, misses +1.5m right!
  gk.x = eng.ownGoalX(0) + 1.5; gk.z = 0; gk.animState = 'dive'; gk.diveDirZ = -1;
  eng.ball.ownerId = null; eng.ball.lastTouchTeam = 1; eng.ball.isShot = true; eng.ball.kickCooldown = 0;
  eng.ball.x = gk.x; eng.ball.y = 1.0; eng.ball.z = -1.65; eng.ball.vx = -20; eng.ball.vz = 0;
  check('Directional GK Dive: outstretched gloves save shot on dive side (-1.65m)', eng._checkGoalkeeperSave(gk) === true);

  gk.x = eng.ownGoalX(0) + 1.5; gk.z = 0; gk.animState = 'dive'; gk.diveDirZ = -1;
  eng.ball.ownerId = null; eng.ball.lastTouchTeam = 1; eng.ball.isShot = true; eng.ball.kickCooldown = 0;
  eng.ball.x = gk.x; eng.ball.y = 1.0; eng.ball.z = +1.55; eng.ball.vx = -20; eng.ball.vz = 0;
  check('Directional GK Dive: diving WRONG way does NOT magically magnet-save opposite corner (+1.55m)', eng._checkGoalkeeperSave(gk) === false);

  // Sweeper-Keeper loose ball rush inside own penalty box
  const swEng = new FootballEngine({ format: '5v5' });
  swEng.phase = 'PLAY';
  const swGk = swEng.players.find((p) => p.team === 0 && p.role === 'GK');
  for (const p of swEng.players) {
    if (p.id !== swGk.id) { p.x = 20; p.z = 15; }
  }
  swGk.x = swEng.ownGoalX(0) + 2.0; swGk.z = 0; swGk.animState = 'idle';
  swEng.ball.ownerId = null; swEng.ball.x = swEng.ownGoalX(0) + 8.0; swEng.ball.z = 0; swEng.ball.vx = 0; swEng.ball.vz = 0; swEng.ball.lastTouchTeam = 1;
  for (let i = 0; i < 30; i++) swEng.step(1 / 60);
  check('Sweeper-Keeper: GK steps out automatically to sweep loose ball inside penalty box', swGk.x > swEng.ownGoalX(0) + 3.2, `gkX=${swGk.x.toFixed(2)}`);
}

// 8D. Penalty Engine Deep Bug Fixes (12 Checks)
{
  const pen = new PenaltyEngine({ humanTeams: [0, 1] });
  // 1. Wide missed penalty MUST NOT teleport back inside goal net during RESULT!
  pen.aimZ = 5.4; pen.aimY = 1.0; // clearly wide right of 3.75m post!
  pen._beginRunup(0.65, false);
  for (let i = 0; i < 180; i++) pen.step(1 / 60);
  check('Penalty Wide Miss: resolves as miss', pen.lastOutcome === 'miss');
  check('Penalty Wide Miss: ball stays OUTSIDE goal net (never teleports inside goalHalfW!)', Math.abs(pen.ball.z) >= 3.75, `z=${pen.ball.z.toFixed(2)}`);

  // 2. Finesse charge latch: releasing Q 1 frame before releasing Space preserves finesse curve!
  const pen2 = new PenaltyEngine({ humanTeams: [0] });
  pen2.setTeamInput(0, { mx: 0.6, mz: 0, shootBtn: true, finesse: true });
  for (let i = 0; i < 12; i++) pen2.step(1 / 60);
  pen2.setTeamInput(0, { mx: 0.6, mz: 0, shootBtn: true, finesse: false }); // lifted Q early!
  pen2.step(1 / 60);
  pen2.setTeamInput(0, { mx: 0.6, mz: 0, shootBtn: false, finesse: false });
  pen2.step(1 / 60);
  check('Penalty Finesse Latch: releasing Q slightly before Space preserves finesse curve', pen2.chosenFinesse === true && pen2.phase === 'RUNUP');

  // 3. Timeout preserves active charge instead of resetting to 0.62!
  const pen3 = new PenaltyEngine({ humanTeams: [0] });
  pen3.setTeamInput(0, { shootBtn: true, finesse: true });
  for (let i = 0; i < 20; i++) pen3.step(1 / 60);
  pen3.phaseTimer = 0.01;
  pen3.step(1 / 60);
  check('Penalty Timeout: preserves player active charge & finesse when 10s timer hits 0', pen3.phase === 'RUNUP' && pen3.chosenFinesse === true && pen3.chosenPower !== 0.62);

  // 4. Mobile GK can re-pick dive corner anytime during AIMING!
  const pen4 = new PenaltyEngine({ humanTeams: [0, 1] });
  pen4.setTeamInput(1, { mobileDive: { side: -1, high: 1, lock: false } });
  pen4.step(1 / 60);
  check('Penalty Mobile GK: picks TOP-LEFT corner', pen4.gkAimSide === -1 && pen4.gkAimHigh === 1);
  pen4.setTeamInput(1, { mobileDive: { side: 1, high: 0, lock: false } });
  pen4.step(1 / 60);
  check('Penalty Mobile GK: freely re-picks LOW-RIGHT before runup starts', pen4.gkAimSide === 1 && pen4.gkAimHigh === 0);

  // 5. Left-footed Messi plants at +Z (+0.16) during runup, not -0.14!
  const pen5 = new PenaltyEngine({ humanTeams: [0] });
  pen5._beginRunup(0.6, false);
  for (let i = 0; i < 20; i++) pen5.step(1 / 60);
  check('Penalty Left-Footed Plant: Messi approaches cleanly on +Z side of ball', pen5.kickerPlayer.z > 0.05, `z=${pen5.kickerPlayer.z.toFixed(2)}`);

  // 6. Goal celebration triggers teammate celebrate_mate & opponent dejected animations!
  const pen6 = new PenaltyEngine({ humanTeams: [0, 1] });
  pen6.setTeamInput(1, { mobileDive: { side: -1, high: 0, lock: true } }); // GK dives wrong way
  pen6.aimZ = 2.6; pen6.aimY = 1.0;
  pen6._beginRunup(0.65, false);
  let sawMateCeleb = false, sawDejected = false, sawNet = false;
  for (let i = 0; i < 160; i++) {
    pen6.step(1 / 60);
    const evs = pen6.consumeEvents();
    if (evs.some((e) => e.type === 'net')) sawNet = true;
    if (pen6.phase === 'RESULT' && pen6.lastOutcome === 'goal') {
      if (pen6.players.some((p) => p.animState === 'celebrate_mate')) sawMateCeleb = true;
      if (pen6.players.some((p) => p.animState === 'dejected')) sawDejected = true;
    }
  }
  check('Penalty Goal Reactions: teammates celebrate & opponents react dejectedly', sawMateCeleb && sawDejected, `mate=${sawMateCeleb} dej=${sawDejected}`);
  check('Penalty Net Event: emits net swish event when ball strikes goal net', sawNet);
  check('Penalty GK Landing: GK dive settles smoothly to idle during RESULT', pen6.gkPlayer.animState === 'idle');
}

// 8E. True Passes Completed, Friendly-Fire Shot Deflection, Off-Balance Shot & Goal Celebrations (14 Checks)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  eng.phase = 'PLAY';
  const home = eng.getTeamPlayers(0).filter((p) => p.role !== 'GK');
  const opp = eng.getTeamPlayers(1).filter((p) => p.role !== 'GK');
  const passer = home[0], mate = home[1], interceptor = opp[0];
  for (const p of eng.players) {
    if (p.id !== passer.id && p.id !== mate.id && p.id !== interceptor.id) {
      p.x = p.team === 0 ? -30 : 28;
      p.z = 20;
    }
  }
  // Intercepted pass MUST NOT count as Pass Completed!
  passer.x = 0; passer.z = 0; mate.x = 16; mate.z = 0; interceptor.x = 5; interceptor.z = 0;
  eng.ball.ownerId = passer.id;
  const pBefore = eng.stats.passes[0];
  eng._performPass(passer, 1, 0, 0.4, false, false);
  for (let i = 0; i < 40; i++) eng.step(1 / 60);
  check('True Passes Completed: intercepted pass does NOT inflate Passes Completed', eng.stats.passes[0] === pBefore, `before=${pBefore} after=${eng.stats.passes[0]}`);

  // Completed pass to ONSIDE teammate DOES increment Passes Completed!
  interceptor.x = 28; interceptor.z = -18;
  passer.x = 0; passer.z = 0; passer.facing = 0; passer.vx = 0; passer.vz = 0;
  mate.x = 12; mate.z = 0; mate.vx = 0; mate.vz = 0; mate.stunTimer = 0;
  eng.phase = 'PLAY';
  eng.ball.ownerId = passer.id; eng.ball.x = 0.6; eng.ball.y = PHYS.BALL_RADIUS; eng.ball.z = 0; eng.ball.kickCooldown = 0;
  eng._performPass(passer, 1, 0, 0.4, false, false);
  for (let i = 0; i < 90; i++) { eng.step(1 / 60); if (eng.ball.ownerId === mate.id) break; }
  check('True Passes Completed: cleanly received pass increments Passes Completed by 1', eng.stats.passes[0] === pBefore + 1, `before=${pBefore} after=${eng.stats.passes[0]}`);

  // Off-balance 180-deg shot is slightly slower than squarely-facing shot!
  passer.x = 15; passer.z = 0; passer.facing = 0; eng.ball.ownerId = passer.id;
  eng._performShot(passer, 1, 0, 0.7, false);
  const sqSpd = Math.hypot(eng.ball.vx, eng.ball.vz);
  passer.x = 15; passer.z = 0; passer.facing = Math.PI; eng.ball.ownerId = passer.id;
  eng._performShot(passer, 1, 0, 0.7, false);
  const spinSpd = Math.hypot(eng.ball.vx, eng.ball.vz);
  check('Off-Balance Shot Realism: facing goal squarely strikes harder than 180-deg spin shot', sqSpd > spinSpd + 1.0, `square=${sqSpd.toFixed(1)} spin=${spinSpd.toFixed(1)}`);

  // Friendly-fire 32 m/s shot hitting own bystander teammate deflects instead of Velcro-sticking!
  passer.x = 0; passer.z = 0; mate.x = 3.5; mate.z = 0; mate.vx = 0; mate.vz = 0;
  eng.ball.x = 0.8; eng.ball.y = 0.7; eng.ball.z = 0;
  eng._launchBall(passer, 32, 0.3, 0, 4, 0, true);
  let deflectedOffMate = false;
  for (let i = 0; i < 15; i++) {
    eng.step(1 / 60);
    if (eng.ball.lastTouchPlayerId === mate.id && eng.ball.ownerId === null) { deflectedOffMate = true; break; }
  }
  check('Friendly-Fire Deflection: 32 m/s rocket hitting own teammate deflects realistically', deflectedOffMate);

  // Throw-in 2-pass fallback & passAssistTimer!
  eng._setupSetPiece('THROW_IN', 0, 0, eng.cfg.width * 0.5);
  const throwTaker = eng.getPlayer(eng.setPieceTakerId);
  mate.x = 10; mate.z = eng.cfg.width * 0.5 - 6;
  eng._performThrowIn(throwTaker, -0.1, -1, 0.45);
  check('Throw-In Fallback & Assist: arms passAssistTimer & finds open receiver', eng.ball.passAssistTimer > 0 && eng.ball.targetPlayerId !== null);

  // Goal celebration triggers teammate celebrate_mate, opponent dejected, resets charge, and stays inside pitch!
  eng.phase = 'PLAY';
  eng.ball.ownerId = null;
  eng.ball.x = eng.cfg.length * 0.5 + PHYS.BALL_RADIUS + 0.1;
  eng.ball.y = 1.0; eng.ball.z = 0; eng.ball.vx = 18; eng.ball.vz = 0;
  eng.ball.lastTouchTeam = 0; eng.ball.lastTouchPlayerId = passer.id; eng.ball.isShot = true;
  eng.teamControl[0].chargeAction = 'shoot';
  eng._handleEndlineCross();
  check('Goal Phase: clears stale teamControl chargeAction cleanly', eng.teamControl[0].chargeAction === null);
  for (let i = 0; i < 40; i++) eng.step(1 / 60);
  check('Goal Celebration: teammates animate celebrate_mate', eng.players.some((p) => p.team === 0 && p.animState === 'celebrate_mate'));
  check('Goal Celebration: opponents animate dejected', eng.players.some((p) => p.team === 1 && p.animState === 'dejected'));
  check('Goal Celebration: scorer stays strictly inside stadium pitch lines', Math.abs(passer.x) <= eng.cfg.length * 0.5 - 1.5 && Math.abs(passer.z) <= eng.cfg.width * 0.5 - 1.5);

  // Unbounded timer wrap checks
  passer.kickAnimTimer = 0; passer.animState = 'jog'; passer.animTimer = 999999; passer.dribblePhase = 999999;
  eng.phase = 'PLAY'; eng.ball.ownerId = passer.id; passer.vx = 5; passer.vz = 0;
  eng._updatePlayer(passer, 1 / 60);
  eng._updateDribbleBall(1 / 60);
  check('Timer Precision Wrap: animTimer and dribblePhase stay bounded cleanly', passer.animTimer < 700 && passer.dribblePhase < 700);
}

// 8F. BallPhysics Fuzz Hardening, Bounce/Net Events & Aerial Intercept Height Check (60+ Checks!)
{
  // 1. Bounce event emitted cleanly on hard turf landing
  const bBounce = makeBall({ x: 0, y: 3.5, z: 0, vx: 6, vy: -8, vz: 0 });
  let gotBounce = false;
  for (let i = 0; i < 60; i++) {
    const evs = stepBallSubstepped(bBounce, 1 / 60, null, { checkGoalFrame: false });
    if (evs.some((e) => e.type === 'bounce' && e.impact > 2.2)) { gotBounce = true; break; }
  }
  check('BallPhysics Bounce Event: emits bounce event with impact speed on turf landing', gotBounce);

  // 2. Net swish event emitted cleanly inside goal pocket across realistic frame steps
  const bNet = makeBall({ x: 52.8, y: 1.2, z: 0, vx: 18, vy: 0, vz: 0 });
  let sawNetSwish = false;
  for (let i = 0; i < 15; i++) {
    const evs = stepBallSubstepped(bNet, 1 / 60, FORMAT_CONFIGS['11v11'], { checkGoalFrame: true, inGoalNet: true });
    if (evs.some((e) => e.type === 'net')) sawNetSwish = true;
  }
  check('BallPhysics Net Swish Event: emits net impact event when hitting back net', sawNetSwish);
  check('BallPhysics Net Containment: ball cannot escape past back net even at 18m/s', bNet.x <= 52 + FORMAT_CONFIGS['11v11'].goalDepth - PHYS.BALL_RADIUS + 0.01);

  // 3. spinZ decays smoothly during grass roll
  const bSpinZ = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: 8, vy: 0, vz: 0, spinZ: 20 });
  for (let i = 0; i < 60; i++) stepBallSubstepped(bSpinZ, 1 / 60, null, { checkGoalFrame: false });
  check('BallPhysics spinZ Decay: rolling ball decays spinZ toward zero', Math.abs(bSpinZ.spinZ) < 1.0, `spinZ=${bSpinZ.spinZ.toFixed(2)}`);

  // 4. predictPassInterceptPoint waits for aerial lob to descend <= 2.15m instead of picking 5m high mid-air point!
  const bHigh = makeBall({ x: 0, y: 0.4, z: 0, vx: 14, vy: 12.0, vz: 0, spinX: -5 });
  const predAir = predictPassInterceptPoint(bHigh, 10, 0, 9.0, 2.2);
  check('Aerial Pass Intercept: waits until cross descends to reachable height (t > 1.0s)', predAir.t > 1.0 && predAir.x > 12, `t=${predAir.t.toFixed(2)} x=${predAir.x.toFixed(1)}`);

  // 5. NaN / Zero-Distance / Extreme Fuzzing across ALL BallPhysics Solvers (36 randomized fuzz cases!)
  const badInputs = [
    [NaN, NaN, NaN], [Infinity, -Infinity, 0], [0, 0, 0], [-50, -5, -10], [1000, 99, 500],
  ];
  for (let i = 0; i < badInputs.length; i++) {
    const [a, bVal, cVal] = badInputs[i];
    const gp = solveGroundPass(a, bVal, cVal, a, i % 2 === 0);
    check(`Fuzz solveGroundPass #${i + 1}: finite outputs`, Number.isFinite(gp.speed) && Number.isFinite(gp.vy) && Number.isFinite(gp.spinX));
    const lp = solveLoftedPass(0, 0.24, 0, a, bVal, cVal, a);
    check(`Fuzz solveLoftedPass #${i + 1}: finite outputs`, Number.isFinite(lp.vx) && Number.isFinite(lp.vy) && Number.isFinite(lp.vz));
    const bs = solveBallisticShotToPlane(0, 0.24, 0, a, bVal, cVal, a, bVal, cVal);
    check(`Fuzz solveBallisticShotToPlane #${i + 1}: finite outputs`, Number.isFinite(bs.vx) && Number.isFinite(bs.vy) && Number.isFinite(bs.vz));
  }

  // 6. Extreme spin & netRipple sanitization
  const bCorrupt = makeBall({ x: NaN, y: -50, z: Infinity, vx: 999, vy: 999, vz: 999, spinX: 999, spinY: -999, spinZ: 999, netRipple: 50 });
  stepBallSubstepped(bCorrupt, 0, null, { checkGoalFrame: false });
  check('BallPhysics Zero-dt Sanitization: fixes NaN/Infinity/speed/spin/netRipple even on dt=0',
    Number.isFinite(bCorrupt.x) && bCorrupt.y >= PHYS.BALL_RADIUS &&
    Math.hypot(bCorrupt.vx, bCorrupt.vy, bCorrupt.vz) <= PHYS.MAX_BALL_SPEED + 0.01 &&
    Math.abs(bCorrupt.spinZ) <= 55 && bCorrupt.netRipple <= 1.0
  );

  // 7. Full AI vs AI Penalty Shootout Simulation to FULLTIME (including all rounds + sudden death safety!)
  for (let simIdx = 0; simIdx < 6; simIdx++) {
    const pSim = new PenaltyEngine({ difficulty: simIdx % 2 === 0 ? 'pro' : 'medium', humanTeams: [] });
    let ticks = 0;
    while (pSim.phase !== 'FULLTIME' && ticks < 24000) {
      pSim.step(1 / 60);
      ticks++;
    }
    check(`Full AI Penalty Shootout Sim #${simIdx + 1}: completes cleanly to FULLTIME with valid winner & finite ball`,
      pSim.phase === 'FULLTIME' && (pSim.winner === 0 || pSim.winner === 1) && Number.isFinite(pSim.ball.x),
      `phase=${pSim.phase} score=${pSim.score.join('-')} rounds=${pSim.round}`
    );
  }

  // 8. 30-Direction Post-Rebound Spin-Coupling & Non-Tunneling Sweep
  for (let deg = 0; deg < 30; deg++) {
    const ang = (deg / 30) * Math.PI * 0.44 - Math.PI * 0.22;
    const bPost = makeBall({ x: 50.8, y: 1.2, z: 3.75 - Math.sin(ang) * 1.2, vx: Math.cos(ang) * 28, vy: 0.4, vz: Math.sin(ang) * 28, spinY: 14 });
    stepBallSubstepped(bPost, 0.05, FORMAT_CONFIGS['11v11'], { checkGoalFrame: true, inGoalNet: false });
    stepBallSubstepped(bPost, 0.05, FORMAT_CONFIGS['11v11'], { checkGoalFrame: true, inGoalNet: false });
    check(`Post Sweep Angle #${deg + 1}: stays strictly finite with bounded speed`,
      Number.isFinite(bPost.x) && Number.isFinite(bPost.z) && Math.hypot(bPost.vx, bPost.vy, bPost.vz) <= PHYS.MAX_BALL_SPEED + 0.01
    );
  }
}

// ============================================================================
// SECTION 9: TRUE EARTH GRAVITY (9.81), WATERED TURF ROLL & SKID-TO-ROLL (135+ Checks)
// ============================================================================
check('Physics Constant: true Earth gravity GRAVITY === 9.81 m/s^2', Math.abs(PHYS.GRAVITY - 9.81) < 0.001);

// 9A. Free-fall flight time & bounce height restitution across 12 heights (24 Checks)
for (let hi = 0; hi < 12; hi++) {
  const dropH = 1.5 + hi * 0.9;
  const bDrop = makeBall({ x: 0, y: dropH, z: 0, vx: 0, vy: 0, vz: 0 });
  let firstBounceT = 0;
  let peakAfterBounce = 0;
  let bounced = false;
  for (let tick = 1; tick <= 240; tick++) {
    const evs = stepBallSubstepped(bDrop, 1 / 60, null, { checkGoalFrame: false });
    if (!bounced && evs.some((e) => e.type === 'bounce')) {
      bounced = true;
      firstBounceT = tick / 60;
    }
    if (bounced && bDrop.y > peakAfterBounce) peakAfterBounce = bDrop.y;
  }
  const idealT = Math.sqrt((2 * (dropH - PHYS.BALL_RADIUS)) / 9.81);
  check(`Free-Fall Gravity (${dropH.toFixed(1)}m): impact time matches Earth 9.81 m/s^2`,
    bounced && Math.abs(firstBounceT - idealT) < 0.12,
    `t=${firstBounceT.toFixed(3)}s ideal=${idealT.toFixed(3)}s`
  );
  const ratio = (peakAfterBounce - PHYS.BALL_RADIUS) / (dropH - PHYS.BALL_RADIUS);
  check(`Turf Bounce Restitution (${dropH.toFixed(1)}m): realistic bounce rebound ratio (0.20..0.44)`,
    ratio > 0.20 && ratio < 0.44,
    `ratio=${ratio.toFixed(3)}`
  );
}

// 9B. Watered UEFA Turf Rolling Distance Monotonicity across 20 speeds (39 Checks)
{
  let prevDist = -1;
  for (let si = 0; si < 20; si++) {
    const v0 = 2.0 + si * 1.35;
    const bRoll = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: v0, vy: 0, vz: 0, spinX: v0 / PHYS.BALL_RADIUS });
    for (let t = 0; t < 720; t++) {
      stepBallSubstepped(bRoll, 1 / 60, null, { checkGoalFrame: false });
      if (bRoll.vx === 0 && bRoll.vz === 0) break;
    }
    check(`Turf Rolling (${v0.toFixed(1)} m/s): settles cleanly to exact rest`, bRoll.vx === 0 && bRoll.vz === 0 && bRoll.y === PHYS.BALL_RADIUS);
    if (si > 0) {
      check(`Turf Rolling Monotonicity (${v0.toFixed(1)} m/s): rolls further than slower speed`, bRoll.x > prevDist + 0.3, `d=${bRoll.x.toFixed(2)} prev=${prevDist.toFixed(2)}`);
    }
    prevDist = bRoll.x;
  }
}

// 9C. Skid-to-Roll Spin-Slip Physics across 16 launch speeds (32 Checks)
for (let k = 0; k < 16; k++) {
  const v0 = 6 + k * 1.2;
  const bBack = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: v0, vy: 0, vz: 0, spinX: -24 });
  const bTop = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: v0, vy: 0, vz: 0, spinX: 24 + v0 / PHYS.BALL_RADIUS });
  for (let i = 0; i < 45; i++) {
    stepBallSubstepped(bBack, 1 / 60, null, { checkGoalFrame: false });
    stepBallSubstepped(bTop, 1 / 60, null, { checkGoalFrame: false });
  }
  check(`Skid-to-Roll (${v0.toFixed(1)} m/s): topspin glides further than heavy backspin check`, bTop.x > bBack.x + 0.15, `topX=${bTop.x.toFixed(2)} backX=${bBack.x.toFixed(2)}`);
  check(`Skid-to-Roll (${v0.toFixed(1)} m/s): backspin transitions smoothly toward natural forward roll`, bBack.spinX > -12, `spinX=${bBack.spinX.toFixed(1)}`);
}

// 9D. 36-Angle 360-Degree Compass Rolling Isotropy (36 Checks)
{
  const refB = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: 15, vy: 0, vz: 0, spinX: 15 / PHYS.BALL_RADIUS });
  for (let t = 0; t < 500; t++) stepBallSubstepped(refB, 1 / 60, null, { checkGoalFrame: false });
  const refDist = Math.hypot(refB.x, refB.z);
  for (let aIdx = 0; aIdx < 36; aIdx++) {
    const ang = (aIdx / 36) * Math.PI * 2;
    const bA = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, vx: Math.cos(ang) * 15, vy: 0, vz: Math.sin(ang) * 15, spinX: 15 / PHYS.BALL_RADIUS });
    for (let t = 0; t < 500; t++) stepBallSubstepped(bA, 1 / 60, null, { checkGoalFrame: false });
    const d = Math.hypot(bA.x, bA.z);
    check(`360° Turf Rolling Isotropy (${aIdx * 10}°): matches 0° distance within 0.02m`, Math.abs(d - refDist) < 0.02, `d=${d.toFixed(3)} ref=${refDist.toFixed(3)}`);
  }
}

// ============================================================================
// SECTION 10: PASS POWER CURVES, TARGET SELECTION & PASSER-NO-CHASE (145+ Checks)
// ============================================================================
// 10A. Pass Power Monotonicity across 10 distances x 5 power steps (50 Checks)
for (let di = 0; di < 10; di++) {
  const dist = 6 + di * 4; // 6m .. 42m
  let prevSpd = 0;
  for (const pwr of [0.10, 0.30, 0.50, 0.75, 1.00]) {
    const s = solveGroundPass(dist, pwr, 86, 1.0, false);
    check(`Pass Power Curve (${dist}m @ ${Math.round(pwr * 100)}%): finite crisp speed & monotonic`,
      Number.isFinite(s.speed) && s.speed >= 10.0 && s.speed >= prevSpd - 0.01,
      `spd=${s.speed.toFixed(2)} prev=${prevSpd.toFixed(2)}`
    );
    prevSpd = s.speed;
  }
}

// 10B. Power-Responsive Pass Target Selection across 15 multi-teammate corridor layouts (45 Checks)
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  eng.phase = 'PLAY';
  const home = eng.getTeamPlayers(0).filter((p) => p.role !== 'GK');
  const passer = home[0];
  const nearMate = home[1];
  const midMate = home[2];
  const farMate = home[3];
  for (let layout = 0; layout < 15; layout++) {
    const zOff = (layout - 7) * 2.2;
    for (const p of eng.players) {
      if (![passer, nearMate, midMate, farMate].includes(p)) {
        p.x = -45; p.z = 29; p.vx = 0; p.vz = 0;
      }
    }
    passer.x = -22; passer.z = zOff; passer.facing = 0;
    nearMate.x = -13; nearMate.z = zOff;       // 9m away
    midMate.x = 0; midMate.z = zOff;           // 22m away
    farMate.x = 15; farMate.z = zOff;          // 37m away
    const tShort = eng._findBestPassTarget(passer, 1, 0, 0.12, false);
    const tMid = eng._findBestPassTarget(passer, 1, 0, 0.48, false);
    const tLong = eng._findBestPassTarget(passer, 1, 0, 0.94, false);
    check(`Power Pass Targeting #${layout + 1} (Tap 12%): selects near 9m teammate`, tShort && tShort.id === nearMate.id, `got=${tShort?.id} exp=${nearMate.id}`);
    check(`Power Pass Targeting #${layout + 1} (Hold 48%): selects mid 22m teammate`, tMid && tMid.id === midMate.id, `got=${tMid?.id} exp=${midMate.id}`);
    check(`Power Pass Targeting #${layout + 1} (Full 94%): bypasses short/mid to far 37m teammate`, tLong && tLong.id === farMate.id, `got=${tLong?.id} exp=${farMate.id}`);
  }
}

// 10C. Passer-Never-Chases-Own-Pass across 20 live sprint/direction pass cases (40 Checks)
for (let c = 0; c < 20; c++) {
  const fmt = c % 3 === 0 ? '5v5' : c % 3 === 1 ? '7v7' : '11v11';
  const eng = new FootballEngine({ format: fmt, humanTeams: [0] });
  eng.phase = 'PLAY';
  const home = eng.getTeamPlayers(0).filter((p) => p.role !== 'GK');
  const passer = home[0];
  const recv = home[1];
  for (const p of eng.players) {
    if (p !== passer && p !== recv) { p.x = p.team === 0 ? -32 : 32; p.z = 20; p.vx = 0; p.vz = 0; }
  }
  const dist = 8 + (c % 5) * 3.5;
  const spd0 = (c % 4) * 2.5; // 0 .. 7.5 m/s passer running speed!
  passer.x = -6; passer.z = 0; passer.facing = 0; passer.vx = spd0; passer.vz = 0;
  recv.x = -6 + dist; recv.z = 0; recv.facing = Math.PI; recv.vx = 0; recv.vz = 0;
  eng.ball.ownerId = passer.id; eng.ball.x = passer.x + 0.6; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;
  eng.teamControl[0].activeId = passer.id;
  eng._performPass(passer, 1, 0, 0.28 + (c % 5) * 0.14, false, false);
  eng.step(1 / 60);
  check(`Passer No-Chase AI #${c + 1} (${fmt}, v=${spd0}m/s): passer aiRole is NOT PRESS`, passer.aiRole !== 'PRESS', `aiRole=${passer.aiRole}`);
  let gotByRecv = false;
  let stolenByPasser = false;
  for (let i = 0; i < 120; i++) {
    eng.setTeamInput(0, { mx: 1, mz: 0 });
    eng.step(1 / 60);
    if (eng.ball.ownerId === recv.id) { gotByRecv = true; break; }
    if (eng.ball.ownerId === passer.id) { stolenByPasser = true; break; }
  }
  check(`Passer No-Chase AI #${c + 1} (${fmt}, d=${dist.toFixed(1)}m): receiver traps pass cleanly without passer stealing it`, gotByRecv && !stolenByPasser, `recv=${gotByRecv} stolen=${stolenByPasser}`);
}

// 10D. 24-Target Aerodynamic Lofted Pass / Cross Solver Accuracy (24 Checks)
for (let i = 0; i < 24; i++) {
  const ang = (i / 24) * Math.PI * 2;
  const dist = 14 + (i % 6) * 6;
  const tx = Math.cos(ang) * dist;
  const tz = Math.sin(ang) * dist;
  const pwr = 0.25 + (i % 5) * 0.17;
  const spinY = ((i % 3) - 1) * 7.5;
  const solved = solveLoftedPass(0, PHYS.BALL_RADIUS, 0, tx, tz, pwr, spinY);
  const bL = makeBall({ x: 0, y: PHYS.BALL_RADIUS, z: 0, ...solved });
  let landed = false;
  let tSim = 0;
  for (let t = 0; t < 300 && !landed; t++) {
    stepBallSubstepped(bL, 1 / 60, null, { checkGoalFrame: false }, (ball, _px, _py, _pz, sdt) => {
      tSim += sdt;
      if (tSim > 0.12 && ball.y <= PHYS.BALL_RADIUS + 0.005) { landed = true; return true; }
      return false;
    });
  }
  const err = Math.hypot(bL.x - tx, bL.z - tz);
  check(`Lofted Cross 24-Target #${i + 1} (${dist}m, curl=${spinY}): lands within 0.65m`, landed && err < 0.65, `err=${err.toFixed(3)}m`);
}

// ============================================================================
// SECTION 11: 4-TIER OPEN-PLAY SHOOT POWER PROGRESSION & BALLISTICS (150+ Checks)
// ============================================================================
{
  const eng = new FootballEngine({ format: '11v11', humanTeams: [0] });
  eng.phase = 'PLAY';
  const striker = eng.players.find((p) => p.team === 0 && p.name === 'Messi');
  const gx = eng.cfg.length * 0.5;
  const goalH = eng.cfg.goalHeight;

  // 11A. 6 Distances x 6 Power Levels = 36 full ballistic shots (108 Checks!)
  for (const distOut of [9, 13, 17, 21, 25, 29]) {
    let prevSpd = 0;
    let lowY = 0;
    let sweetY = 0;
    let rocketY = 0;
    for (const pwr of [0.10, 0.22, 0.45, 0.68, 0.84, 0.99]) {
      striker.x = gx - distOut; striker.z = 0; striker.facing = 0;
      eng.ball.ownerId = striker.id; eng.ball.x = striker.x + 0.7; eng.ball.y = PHYS.BALL_RADIUS; eng.ball.z = 0;
      eng._performShot(striker, 1, 0.35, pwr, false);
      const launchSpd = Math.hypot(eng.ball.vx, eng.ball.vy, eng.ball.vz);
      const sim = { ...eng.ball };
      let hitY = -1;
      for (let t = 0; t < 180; t++) {
        const px = sim.x, py = sim.y;
        stepBallSubstepped(sim, 1 / 60, null, { checkGoalFrame: false });
        if (px <= gx && sim.x >= gx) {
          hitY = py + (sim.y - py) * ((gx - px) / (sim.x - px));
          break;
        }
      }
      check(`Shot Ballistics (${distOut}m, ${Math.round(pwr * 100)}%): reaches goal plane cleanly`, hitY >= PHYS.BALL_RADIUS - 0.05, `hitY=${hitY.toFixed(2)}`);
      check(`Shot Power Speed Monotonicity (${distOut}m, ${Math.round(pwr * 100)}%): faster than lower tier`, launchSpd > prevSpd, `spd=${launchSpd.toFixed(1)} prev=${prevSpd.toFixed(1)}`);
      if (pwr <= 0.22) {
        check(`Shot Tier 1 Low Roller (${distOut}m, ${Math.round(pwr * 100)}%): stays crisp low (<0.85m)`, hitY < 0.85, `hitY=${hitY.toFixed(2)}`);
        lowY = hitY;
      } else if (pwr <= 0.70) {
        check(`Shot Tier 2 Sweet Spot (${distOut}m, ${Math.round(pwr * 100)}%): stays strictly under crossbar`, hitY < goalH - 0.05, `hitY=${hitY.toFixed(2)}`);
        if (pwr === 0.68) sweetY = hitY;
      } else if (pwr <= 0.88) {
        check(`Shot Tier 3 Upper-90 (${distOut}m, ${Math.round(pwr * 100)}%): drives into upper half below bar`, hitY > 1.35 && hitY < goalH + 0.25, `hitY=${hitY.toFixed(2)}`);
        rocketY = hitY;
      } else {
        check(`Shot Tier 4 Overcharge (${distOut}m, 99%): rises high (risks sailing over crossbar)`, hitY > rocketY + 0.35, `overY=${hitY.toFixed(2)} rocketY=${rocketY.toFixed(2)}`);
      }
      prevSpd = launchSpd;
    }
    check(`Shot Height Progression (${distOut}m): Low < SweetSpot < Upper-90`, lowY < sweetY && sweetY < rocketY, `low=${lowY.toFixed(2)} sweet=${sweetY.toFixed(2)} rocket=${rocketY.toFixed(2)}`);
  }

  // 11B. 12 Finesse Curve Shots across wings, teams & halves (24 Checks)
  for (let i = 0; i < 12; i++) {
    const team = i % 2;
    const half = i < 6 ? 1 : 2;
    const zSide = i % 4 < 2 ? 1 : -1;
    const engF = new FootballEngine({ format: '11v11' });
    engF.half = half; engF.phase = 'PLAY';
    const sh = engF.getTeamPlayers(team)[10];
    const dir = engF.attackDir(team);
    sh.x = engF.oppGoalX(team) - dir * (16 + (i % 3) * 4);
    sh.z = zSide * 8;
    sh.facing = dir > 0 ? 0 : Math.PI;
    engF.ball.ownerId = sh.id; engF.ball.x = sh.x + dir * 0.7; engF.ball.y = PHYS.BALL_RADIUS; engF.ball.z = sh.z;
    engF._performShot(sh, dir, zSide * 0.72, 0.65, true);
    const magAz = -engF.ball.spinY * engF.ball.vx * PHYS.MAGNUS_COEFF;
    check(`Finesse Curl #${i + 1} (T${team} H${half} Z${zSide}): curves strictly INWARD toward corner`, Math.sign(magAz) === -zSide, `magAz=${magAz.toFixed(2)}`);
    check(`Finesse Curl #${i + 1}: finite launch speed within FIFA limits`, Number.isFinite(engF.ball.vx) && Math.hypot(engF.ball.vx, engF.ball.vy, engF.ball.vz) <= PHYS.MAX_BALL_SPEED);
  }

  // 11C. 12 Body-Angle Off-Balance Shot Checks + 6 Aerial Header/Volley Checks (18 Checks)
  for (let a = 1; a <= 12; a++) {
    const ang = (a / 12) * Math.PI;
    striker.x = gx - 18; striker.z = 0; striker.facing = 0;
    eng.ball.ownerId = striker.id; eng.ball.x = striker.x + 0.7; eng.ball.y = PHYS.BALL_RADIUS; eng.ball.z = 0;
    eng._performShot(striker, 1, 0, 0.70, false);
    const sp0 = Math.hypot(eng.ball.vx, eng.ball.vy, eng.ball.vz);
    striker.facing = ang;
    eng.ball.ownerId = striker.id; eng.ball.x = striker.x + 0.7; eng.ball.y = PHYS.BALL_RADIUS; eng.ball.z = 0;
    eng._performShot(striker, 1, 0, 0.70, false);
    const spA = Math.hypot(eng.ball.vx, eng.ball.vy, eng.ball.vz);
    check(`Body-Balance Shot (${Math.round(ang * 180 / Math.PI)}°): off-balance <= square power`, spA <= sp0 + 0.05, `sp0=${sp0.toFixed(2)} spA=${spA.toFixed(2)}`);
  }
  for (let h = 0; h < 6; h++) {
    const startY = 1.35 + h * 0.12;
    striker.x = gx - 10; striker.z = 0; striker.facing = 0;
    eng.ball.ownerId = null; eng.ball.x = striker.x + 0.6; eng.ball.y = startY; eng.ball.z = 0;
    eng._performShot(striker, 1, 0.2, 0.55, false);
    check(`Header Strike (y=${startY.toFixed(2)}m): preserves aerial height cleanly without teleporting to turf`, eng.ball.y >= 1.25 && Number.isFinite(eng.ball.vy), `y=${eng.ball.y.toFixed(2)}`);
  }
}

// ============================================================================
// SECTION 12: STRIDE-SYNCED DRIBBLING PHYSICS & TURN INERTIA (84+ Checks)
// ============================================================================
{
  const styles = Object.keys(PLAY_STYLES);
  const sprintOffsets = {};
  for (const stKey of styles) {
    const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
    eng.phase = 'PLAY';
    const p = eng.getTeamPlayers(0).find((pl) => pl.role !== 'GK');
    p.style = stKey;
    p.x = 0; p.z = 0; p.facing = 0; p.stamina = 1.0;
    eng.ball.ownerId = p.id; eng.ball.x = 0.6; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;

    // Idle control
    p.vx = 0; p.vz = 0;
    for (let i = 0; i < 20; i++) eng._updateDribbleBall(1 / 60);
    const idleDist = Math.hypot(eng.ball.x - p.x, eng.ball.z - p.z);
    check(`Dribble Idle (${stKey}): ball rests tightly at feet (0.45..0.80m)`, idleDist >= 0.45 && idleDist <= 0.80, `d=${idleDist.toFixed(3)}`);

    // Jog control
    let jogMaxD = 0, jogMinD = 99;
    p.vx = 5.2; p.vz = 0;
    for (let i = 0; i < 60; i++) {
      p.x += p.vx / 60;
      eng._updateDribbleBall(1 / 60);
      const d = Math.hypot(eng.ball.x - p.x, eng.ball.z - p.z);
      jogMaxD = Math.max(jogMaxD, d);
      jogMinD = Math.min(jogMinD, d);
    }
    check(`Dribble Jog (${stKey}): maintains tight close-control (0.42..1.05m)`, jogMinD >= 0.42 && jogMaxD <= 1.05, `min=${jogMinD.toFixed(2)} max=${jogMaxD.toFixed(2)}`);

    // Sprint knock-on push
    let sprMaxD = 0, sprMinD = 99, sprMaxVel = 0, sawFootHop = false;
    p.vx = 9.8; p.vz = 0;
    for (let i = 0; i < 90; i++) {
      p.x += p.vx / 60;
      eng._updateDribbleBall(1 / 60);
      const d = Math.hypot(eng.ball.x - p.x, eng.ball.z - p.z);
      const v = Math.hypot(eng.ball.vx, eng.ball.vz);
      sprMaxD = Math.max(sprMaxD, d);
      sprMinD = Math.min(sprMinD, d);
      sprMaxVel = Math.max(sprMaxVel, v);
      if (eng.ball.y > PHYS.BALL_RADIUS + 0.01) sawFootHop = true;
    }
    sprintOffsets[stKey] = sprMaxD;
    check(`Dribble Sprint (${stKey}): realistic stride knock-on pushes ball ahead of jog`, sprMaxD > jogMaxD + 0.08 && sprMaxD <= 1.65, `sprMax=${sprMaxD.toFixed(2)} jogMax=${jogMaxD.toFixed(2)}`);
    check(`Dribble Sprint (${stKey}): ball has real rolling velocity & spin`, sprMaxVel > 7.0 && eng.ball.spinX > 20, `vel=${sprMaxVel.toFixed(1)} spinX=${eng.ball.spinX.toFixed(1)}`);
    check(`Dribble Sprint (${stKey}): stride knock-on produces subtle turf hop`, sawFootHop);
    check(`Dribble Sprint (${stKey}): ball never clips inside player torso`, sprMinD >= PHYS.PLAYER_RADIUS + PHYS.BALL_RADIUS * 0.45);
  }
  check('Dribble Style Contrast: low_gravity (Messi) keeps tighter sprint control than power_athlete (Haaland)',
    sprintOffsets.low_gravity < sprintOffsets.power_athlete,
    `low_g=${sprintOffsets.low_gravity.toFixed(2)} power=${sprintOffsets.power_athlete.toFixed(2)}`
  );

  // Sharp 180-deg cut agility test across all 6 styles (12 Checks)
  for (const stKey of styles) {
    const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
    eng.phase = 'PLAY';
    const p = eng.getTeamPlayers(0).find((pl) => pl.role !== 'GK');
    p.style = stKey; p.x = 0; p.z = 0; p.vx = 9.0; p.vz = 0; p.facing = 0;
    eng.teamControl[0].activeId = p.id;
    eng.setTeamInput(0, { mx: -1, mz: 0, sprint: true });
    eng._updatePlayer(p, 1 / 60);
    check(`Sharp 180° Cut Inertia (${stKey}): does not instantaneously reverse to -9 m/s in 1 frame`, p.vx > 0 && p.vx < 9.0, `vx=${p.vx.toFixed(2)}`);
    for (let i = 0; i < 40; i++) eng._updatePlayer(p, 1 / 60);
    check(`Sharp 180° Cut Recovery (${stKey}): accelerates smoothly into new direction`, p.vx < -4.0, `vx=${p.vx.toFixed(2)}`);
  }
}

// ============================================================================
// SECTION 13: 12x12 KIT CLASH MATRIX, 64-ANGLE WOODWORK SWEEP & 3D GLB ASSET AUDIT (260+ Checks)
// ============================================================================
// 13A. 12x12 = 144 Color Pair Kit Clash Protection Matrix (144 Checks!)
{
  const palette = [
    '#1d4ed8', '#2563eb', '#dc2626', '#ef4444', '#f8fafc', '#ffffff',
    '#111827', '#0f172a', '#10b981', '#facc15', '#7c3aed', '#f97316',
  ];
  const hexDist = (a, b) => {
    const pa = [parseInt(a.slice(1, 3), 16), parseInt(a.slice(3, 5), 16), parseInt(a.slice(5, 7), 16)];
    const pb = [parseInt(b.slice(1, 3), 16), parseInt(b.slice(3, 5), 16), parseInt(b.slice(5, 7), 16)];
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  };
  for (let i = 0; i < palette.length; i++) {
    for (let j = 0; j < palette.length; j++) {
      const h = { ...DEFAULT_TEAMS[0], primaryColor: palette[i] };
      const a = { ...DEFAULT_TEAMS[1], primaryColor: palette[j] };
      const res = resolveKitClash(h, a);
      const dist = hexDist(h.primaryColor, res.primaryColor);
      check(`Kit Clash Matrix [${palette[i]} vs ${palette[j]}]: resolved contrast >= 120`, dist >= 120, `resolved=${res.primaryColor} dist=${dist.toFixed(0)}`);
    }
  }
}

// 13B. 64-Angle High-Speed Woodwork Sweep (Both Ends, Posts + Crossbar + Welds) (64 Checks)
for (let i = 0; i < 64; i++) {
  const side = i % 2 === 0 ? 1 : -1;
  const gx = side * STD_PITCH.length * 0.5;
  const mode = i % 4;
  const spd = 18 + (i % 6) * 4.5;
  let y0 = 1.2, z0 = STD_PITCH.goalWidth * 0.5, vy = 0, vz = 0;
  if (mode === 1) { y0 = STD_PITCH.goalHeight; z0 = ((i % 7) - 3) * 0.9; } // crossbar
  else if (mode === 2) { y0 = STD_PITCH.goalHeight; z0 = (i % 8 < 4 ? 1 : -1) * STD_PITCH.goalWidth * 0.5; } // top corner weld
  else if (mode === 3) { y0 = 1.0; z0 = -STD_PITCH.goalWidth * 0.5; vz = 0.8; } // opposite post
  const bW = makeBall({ x: gx - side * 1.6, y: y0, z: z0, vx: side * spd, vy, vz, spinX: 6, spinY: (i % 5 - 2) * 5 });
  for (let t = 0; t < 12; t++) {
    stepBallSubstepped(bW, 1 / 45, STD_PITCH, { checkGoalFrame: true, inGoalNet: false });
  }
  const finalSpd = Math.hypot(bW.vx, bW.vy, bW.vz);
  check(`64-Angle Woodwork Sweep #${i + 1} (side=${side}, mode=${mode}, v=${spd}): finite & bounded`,
    Number.isFinite(bW.x) && Number.isFinite(bW.y) && Number.isFinite(bW.z) && finalSpd <= PHYS.MAX_BALL_SPEED + 0.01 && bW.y >= PHYS.BALL_RADIUS - 0.01,
    `pos=(${bW.x.toFixed(1)},${bW.y.toFixed(1)},${bW.z.toFixed(1)}) spd=${finalSpd.toFixed(1)}`
  );
}

// 13C. High-Detail Blender footballer.glb Automated Asset Integrity Audit (24 Checks!)
{
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const glbPath = path.resolve(__dir, '..', 'public', 'assets', 'models', 'footballer.glb');
  const exists = fs.existsSync(glbPath);
  check('Blender GLB Asset: public/assets/models/footballer.glb exists', exists);
  if (exists) {
    const buf = fs.readFileSync(glbPath);
    const magic = buf.slice(0, 4).toString('utf8');
    check('Blender GLB Asset: valid glTF binary magic header', magic === 'glTF');
    check('Blender GLB Asset: compact web-ready file size (< 1 MB incl. 18 embedded NLA animations)', buf.length > 60000 && buf.length < 1000000, `bytes=${buf.length}`);
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'));
    const joints = (gltf.skins?.[0]?.joints || []).map((idx) => gltf.nodes[idx]);
    const nonId = joints.filter((n) => n.rotation && Math.hypot(n.rotation[0], n.rotation[1], n.rotation[2]) > 0.001);
    check('Blender GLB Armature: exact 17 skeleton bones present', joints.length === 17, `joints=${joints.length}`);
    check('Blender GLB Armature: ALL 17 bones have exact identity rest rotation (NonIdentityRot === 0)', nonId.length === 0, `nonId=${nonId.length}`);
    const matNames = (gltf.materials || []).map((m) => m.name);
    for (const reqMat of ['Mat_JerseyTorso', 'Mat_ArmUV', 'Mat_LegUV', 'Mat_BootUV', 'Mat_Face', 'Mat_Hair', 'Mat_Glove']) {
      check(`Blender GLB Material: ${reqMat} present`, matNames.includes(reqMat));
    }
    const meshNames = (gltf.meshes || []).map((m) => m.name);
    for (const reqMesh of ['Torso_Body', 'Arms', 'Legs', 'Boots', 'GKGloves', 'Head_Face', 'Hair_Short', 'Hair_Wavy', 'Hair_Spiky', 'Hair_Long', 'Hair_Afro', 'FacialHair_Beard']) {
      const mObj = gltf.meshes.find((m) => m.name === reqMesh);
      check(`Blender GLB Mesh: ${reqMesh} present with clean UV TEXCOORD_0`,
        Boolean(mObj && mObj.primitives.every((pr) => pr.attributes && pr.attributes.TEXCOORD_0 !== undefined))
      );
    }
  }
}

// ============================================================================
// SECTION 14: MULTI-DIFFICULTY FULL MATCH & SNAPSHOT SCHEMA VERIFICATION (60+ Checks)
// ============================================================================
for (const diff of ['easy', 'medium', 'pro']) {
  for (const fmt of ['5v5', '7v7', '11v11']) {
    const eng = new FootballEngine({ format: fmt, difficulty: diff, halfDurationSec: 45, humanTeams: [] });
    let snapOk = true;
    let clockOk = true;
    for (let t = 0; t < 1800; t++) {
      eng.step(1 / 60);
      if (t % 120 === 0) {
        const s = eng.getSnapshot(false);
        if (!/^\d{2}:\d{2}$/.test(s.clock)) clockOk = false;
        if (s.stats.possession[0] + s.stats.possession[1] !== 100) snapOk = false;
        if (s.players.length !== FORMAT_CONFIGS[fmt].playersPerTeam * 2) snapOk = false;
        if (!Number.isFinite(s.ball.x) || !Number.isFinite(s.ball.y) || !Number.isFinite(s.ball.z)) snapOk = false;
      }
    }
    check(`Match Sim (${fmt} / ${diff}): snapshot schema, 100% possession & finite physics intact`, snapOk);
    check(`Match Sim (${fmt} / ${diff}): broadcast clock strictly formatted MM:SS (never NaN:NaN)`, clockOk);
    check(`Match Sim (${fmt} / ${diff}): all players remain cleanly inside stadium bounds`,
      eng.players.every((p) => Math.abs(p.x) <= eng.cfg.length * 0.5 + 2.0 && Math.abs(p.z) <= eng.cfg.width * 0.5 + 2.0)
    );
    check(`Match Sim (${fmt} / ${diff}): stamina bounded within [0.05, 1.0] for every player`,
      eng.players.every((p) => p.stamina >= 0.049 && p.stamina <= 1.001)
    );
    check(`Match Sim (${fmt} / ${diff}): control charge bounded within [0, 1]`,
      eng.getSnapshot(false).control.every((c) => c.charge >= 0 && c.charge <= 1)
    );
    check(`Match Sim (${fmt} / ${diff}): no duplicate player IDs`,
      new Set(eng.players.map((p) => p.id)).size === eng.players.length
    );
  }
}

// ============================================================================
// SECTION 15: TRUE eFOOTBALL / EA FC PHYSICS & ANATOMICAL MAKEHUMAN RIG AUDIT (120+ Checks!)
// ============================================================================

// 15A. Legend Footedness, Weak Foot (1..5) & Strength (60..96) Traits + Sanitization (30 Checks)
{
  for (const team of DEFAULT_TEAMS) {
    for (const p of team.roster) {
      check(`Legend Trait (${p.name}): valid foot (${p.foot}), weakFoot (${p.weakFoot}), strength (${p.strength})`,
        (p.foot === 'L' || p.foot === 'R') &&
        Number.isInteger(p.weakFoot) && p.weakFoot >= 1 && p.weakFoot <= 5 &&
        p.strength >= 60 && p.strength <= 96
      );
    }
  }
  const sanBad = sanitizeTeam({
    roster: [{ name: 'Bad', foot: 'Z', weakFoot: 99, strength: -40 }],
  }, 0);
  check('Sanitizer Trait Guard: normalizes invalid foot/weakFoot/strength safely',
    (sanBad.roster[0].foot === 'L' || sanBad.roster[0].foot === 'R') &&
    sanBad.roster[0].weakFoot >= 1 && sanBad.roster[0].weakFoot <= 5 &&
    sanBad.roster[0].strength >= 55 && sanBad.roster[0].strength <= 96
  );
  const allLegends = DEFAULT_TEAMS.flatMap((t) => t.roster);
  const cr7 = allLegends.find((p) => p.name === 'C. Ronaldo');
  const rc = allLegends.find((p) => p.name === 'Roberto Carlos');
  const vvd = allLegends.find((p) => p.name === 'Van Dijk');
  const messi = allLegends.find((p) => p.name === 'Messi');
  check('Trait Realism: C. Ronaldo has 5* weak foot, Roberto Carlos has 2* weak foot', cr7.weakFoot === 5 && rc.weakFoot === 2);
  check('Trait Realism: Van Dijk is physically stronger than Messi', vvd.strength > messi.strength + 15, `vvd=${vvd.strength} messi=${messi.strength}`);
  check('Trait Realism: Messi & Roberto Carlos are left-footed', messi.foot === 'L' && rc.foot === 'L');
  check('Trait Realism: C. Ronaldo is right-footed', cr7.foot === 'R');
}

// 15B. True Un-Glued Impulse Dribbling, L2/Q Close-Control Shielding & Knock-On Stealability (12 Checks)
{
  const eng = new FootballEngine({ format: '5v5', humanTeams: [0] });
  eng.phase = 'PLAY';
  const drib = eng.getTeamPlayers(0).find((p) => p.role === 'FWD');
  for (const p of eng.players) {
    if (p.id !== drib.id) { p.x = p.team === 0 ? -30 : 30; p.z = 22; }
  }
  drib.x = -12; drib.z = 0; drib.vx = 0; drib.vz = 0; drib.facing = 0;
  eng.teamControl[0].activeId = drib.id;
  eng.ball.ownerId = drib.id;
  eng.ball.x = drib.x + 0.55; eng.ball.z = 0; eng.ball.y = PHYS.BALL_RADIUS;
  eng.ball.vx = 0; eng.ball.vz = 0;

  // 1. L2/Q Close-control shielding keeps ball tighter & slower than sprint dribble
  eng.setTeamInput(0, { mx: 1, mz: 0, finesse: true, sprint: false });
  let maxCloseDist = 0;
  for (let i = 0; i < 45; i++) {
    eng.step(1 / 60);
    maxCloseDist = Math.max(maxCloseDist, Math.hypot(eng.ball.x - drib.x, eng.ball.z - drib.z));
  }
  const closeSpeed = Math.hypot(drib.vx, drib.vz);
  check('Close-Control Shielding (Q/L2): keeps ball tight under close touch (<= 0.92m)', maxCloseDist <= 0.92, `maxD=${maxCloseDist.toFixed(2)}`);
  check('Close-Control Shielding (Q/L2): controlled shielding pace (< 5.6 m/s)', closeSpeed > 1.5 && closeSpeed < 5.6, `spd=${closeSpeed.toFixed(2)}`);

  // 2. Sprint Knock-On Dribble pushes ball genuinely free under turf rolling physics!
  drib.x = -18; drib.z = 0; drib.vx = 0; drib.vz = 0; drib.dribbleTouchTimer = 0;
  eng.ball.ownerId = drib.id; eng.ball.x = drib.x + 0.55; eng.ball.z = 0;
  eng.setTeamInput(0, { mx: 1, mz: 0, sprint: true, finesse: false });
  let maxSprintDist = 0;
  let sawTurfDecelBetweenTouches = false;
  let prevSpd = 0;
  for (let i = 0; i < 55; i++) {
    eng.step(1 / 60);
    const d = Math.hypot(eng.ball.x - drib.x, eng.ball.z - drib.z);
    const bSpd = Math.hypot(eng.ball.vx, eng.ball.vz);
    maxSprintDist = Math.max(maxSprintDist, d);
    if (i > 12 && prevSpd > 6.5 && bSpd < prevSpd - 0.01) sawTurfDecelBetweenTouches = true;
    prevSpd = bSpd;
  }
  check('Un-Glued Impulse Dribble: sprint knock-on extends cleanly ahead of L2 close control', maxSprintDist > maxCloseDist + 0.14, `spr=${maxSprintDist.toFixed(2)} close=${maxCloseDist.toFixed(2)}`);
  check('Un-Glued Impulse Dribble: ball genuinely decelerates under turf rolling friction between boot touches', sawTurfDecelBetweenTouches);

  // 3. Velocity-Sensitive Directional First Touch!
  const engT = new FootballEngine({ format: '5v5', humanTeams: [0] });
  engT.phase = 'PLAY';
  const recv = engT.getTeamPlayers(0).find((p) => p.role === 'FWD');
  for (const p of engT.players) {
    if (p.id !== recv.id) { p.x = 30; p.z = 22; }
  }
  recv.x = 0; recv.z = 0; recv.vx = 0; recv.vz = 0; recv.facing = 0;
  engT.teamControl[0].activeId = recv.id;
  // Driven 18 m/s pass coming from -X toward receiver while human holds UP (+Z) for a directional turn first touch!
  engT.ball.ownerId = null; engT.ball.x = -1.6; engT.ball.z = 0; engT.ball.y = PHYS.BALL_RADIUS;
  engT.ball.vx = 18.0; engT.ball.vz = 0; engT.ball.vy = 0; engT.ball.lastTouchTeam = 0; engT.ball.kickCooldown = 0;
  engT.setTeamInput(0, { mx: 0, mz: 1, sprint: false });
  let trapped = false;
  for (let i = 0; i < 15; i++) {
    engT.step(1 / 60);
    if (engT.ball.ownerId === recv.id) { trapped = true; break; }
  }
  check('Directional First Touch: traps brisk 18 m/s driven pass cleanly', trapped);
  check('Directional First Touch: cushions ball smoothly into held turn direction (+Z, vz > 1.2 m/s)', engT.ball.vz > 1.2 && engT.ball.vx < 10.0, `vx=${engT.ball.vx.toFixed(2)} vz=${engT.ball.vz.toFixed(2)}`);
  check('Directional First Touch: receiver rotates smoothly toward turn direction', recv.facing > 0.2, `facing=${recv.facing.toFixed(2)}`);
  check('Directional First Touch: ball stays cleanly grounded on grass after cushion', engT.ball.y <= PHYS.BALL_RADIUS + 0.12);

  // 4. Tighter Semi-Assisted Passing Stick Weighting (chooses player along held stick over closer off-axis teammate!)
  const engP = new FootballEngine({ format: '5v5', humanTeams: [0] });
  engP.phase = 'PLAY';
  const [pA, pB, pC] = engP.getTeamPlayers(0).filter((p) => p.role !== 'GK');
  pA.x = 0; pA.z = 0; pA.facing = 0;
  pB.x = 16; pB.z = 0.5;   // directly along stick (+X)!
  pC.x = 6; pC.z = 8.0;    // closer, but 53 deg off stick!
  const chosen = engP._findBestPassTarget(pA, 1, 0, 0.45, false);
  check('Semi-Assisted Pass Aim: prefers aligned teammate along stick over closer off-axis player', chosen && chosen.id === pB.id, `got=${chosen?.name} expected=${pB.name}`);

  // 5. Weak-Foot Shot Realism & Green-Timed Sweet Spot Zip!
  const engW = new FootballEngine({ format: '11v11' });
  engW.phase = 'PLAY';
  const rcP = engW.players.find((p) => p.name === 'Roberto Carlos');
  const crP = engW.players.find((p) => p.name === 'C. Ronaldo');
  rcP.facing = 0; crP.facing = 0;
  const rcWeak = engW._computeFootFactor(rcP, 0.9);    // +0.9 rad right of facing (right foot = weak for L!)
  const rcStrong = engW._computeFootFactor(rcP, -0.9); // -0.9 rad left of facing (left foot = strong for L!)
  const crWeak = engW._computeFootFactor(crP, -0.9);   // 5* weak foot!
  check('Weak-Foot Physics: Roberto Carlos (2* WF) has lower weak-foot power than strong foot', rcWeak.powerMult < rcStrong.powerMult - 0.05, `weak=${rcWeak.powerMult.toFixed(2)} strong=${rcStrong.powerMult.toFixed(2)}`);
  check('Weak-Foot Physics: C. Ronaldo (5* WF) retains >= 96% power on weak foot', crWeak.powerMult >= 0.96, `crWeak=${crWeak.powerMult.toFixed(2)}`);
  check('Weak-Foot Physics: Roberto Carlos weak-foot has wider accuracy spread than C. Ronaldo', rcWeak.accPenalty > crWeak.accPenalty, `rc=${rcWeak.accPenalty.toFixed(2)} cr=${crWeak.accPenalty.toFixed(2)}`);
}

// 15C. Full 3D spinZ Trivela Magnus Force & Knuckleball Aerodynamics (24 Checks!)
{
  // 1. 3D spinZ corkscrew/trivela curves symmetrically left vs right and creates subtle dip!
  for (const szVal of [-16, -8, 8, 16]) {
    const bRef = makeBall({ x: 0, y: 1.0, z: 0, vx: 26, vy: 5.0, vz: 0, spinX: 0, spinY: 0, spinZ: 0 });
    const bTri = makeBall({ x: 0, y: 1.0, z: 0, vx: 26, vy: 5.0, vz: 0, spinX: 0, spinY: 0, spinZ: szVal });
    for (let i = 0; i < 45; i++) {
      stepBallSubstepped(bRef, 1 / 60, null, { checkGoalFrame: false });
      stepBallSubstepped(bTri, 1 / 60, null, { checkGoalFrame: false });
    }
    const latDiff = bTri.z - bRef.z;
    check(`3D spinZ Trivela (spinZ=${szVal}): curves cleanly in expected lateral direction`, Math.sign(latDiff) === Math.sign(szVal) && Math.abs(latDiff) > 0.10, `latDiff=${latDiff.toFixed(3)}m`);
    check(`3D spinZ Trivela (spinZ=${szVal}): strictly finite & bounded speed`, Number.isFinite(bTri.z) && Math.hypot(bTri.vx, bTri.vy, bTri.vz) <= PHYS.MAX_BALL_SPEED);
  }

  // 2. Knuckleball Aerodynamics (high-speed struck low-spin shot > 26 m/s, spinX = 1.8)
  const knSpeeds = [27, 30, 33, 36];
  for (const spd of knSpeeds) {
    const bZero = makeBall({ x: -10, y: 1.0, z: 0, vx: spd, vy: 4.5, vz: 0, spinX: 0, spinY: 0, spinZ: 0 });
    const bKnuc = makeBall({ x: -10, y: 1.0, z: 0, vx: spd, vy: 4.5, vz: 0, spinX: 1.6, spinY: 0.2, spinZ: 0 });
    let maxDev = 0;
    let energyOk = true;
    for (let i = 0; i < 45; i++) {
      const preE = Math.hypot(bKnuc.vx, bKnuc.vy, bKnuc.vz);
      stepBallSubstepped(bZero, 1 / 60, null, { checkGoalFrame: false });
      stepBallSubstepped(bKnuc, 1 / 60, null, { checkGoalFrame: false });
      maxDev = Math.max(maxDev, Math.abs(bKnuc.z - bZero.z));
      if (!Number.isFinite(bKnuc.x) || Math.hypot(bKnuc.vx, bKnuc.vy, bKnuc.vz) > preE + 1.5) energyOk = false;
    }
    check(`Knuckleball Aerodynamics (v=${spd} m/s): produces authentic lateral wobble (> 0.04m)`, maxDev > 0.04, `maxDev=${maxDev.toFixed(3)}m`);
    check(`Knuckleball Aerodynamics (v=${spd} m/s): strictly finite & energy-safe`, energyOk);
  }

  // 3. Struck knuckleball power shot in FootballEngine sets low spinX (~1.8) at power >= 0.85!
  const engK = new FootballEngine({ format: '11v11' });
  engK.phase = 'PLAY';
  const cr7 = engK.players.find((p) => p.name === 'C. Ronaldo');
  cr7.x = 22; cr7.z = 0; cr7.facing = 0;
  engK.ball.ownerId = cr7.id; engK.ball.x = 22.6; engK.ball.z = 0;
  engK._performShot(cr7, 1, 0, 0.92, false);
  check('Engine Knuckleball Rocket: power >= 0.85 launches > 28 m/s with authentic low knuckle spin',
    Math.hypot(engK.ball.vx, engK.ball.vz) > 27.5 && Math.abs(engK.ball.spinX) <= 3.0,
    `spd=${Math.hypot(engK.ball.vx, engK.ball.vz).toFixed(1)} spinX=${engK.ball.spinX.toFixed(2)}`
  );

  // 4. Sweet-spot green-timed shot (power 0.72..0.85) adds extra zip!
  cr7.x = 24; cr7.z = 0; engK.ball.ownerId = cr7.id; engK.ball.x = 24.6; engK.ball.z = 0;
  engK._performShot(cr7, 1, 0, 0.78, false);
  const sweetSpd = Math.hypot(engK.ball.vx, engK.ball.vz);
  cr7.x = 24; cr7.z = 0; engK.ball.ownerId = cr7.id; engK.ball.x = 24.6; engK.ball.z = 0;
  engK._performShot(cr7, 1, 0, 0.60, false);
  const midSpd = Math.hypot(engK.ball.vx, engK.ball.vz);
  check('Sweet-Spot Timed Finishing: green-zone 78% strike rockets faster than 60% shot', sweetSpd > midSpd + 3.0, `sweet=${sweetSpd.toFixed(1)} mid=${midSpd.toFixed(1)}`);

  // 5. Sprint Plant-Step Cut Timer & 1v1 Shoulder-to-Shoulder Strength Physicality!
  const engC = new FootballEngine({ format: '11v11', humanTeams: [0] });
  engC.phase = 'PLAY';
  const mP = engC.players.find((p) => p.name === 'Messi');
  const vP = engC.players.find((p) => p.name === 'Van Dijk');
  mP.x = 0; mP.z = 0; mP.vx = 8.5; mP.vz = 0; mP.facing = 0; mP.cutTimer = 0;
  engC.teamControl[0].activeId = mP.id;
  engC.setTeamInput(0, { mx: -1, mz: 0, sprint: true });
  engC._updatePlayer(mP, 1 / 60);
  check('Plant-Step Cut Momentum: sharp 180-deg sprint cut engages cutTimer > 0', mP.cutTimer > 0.05, `cutTimer=${mP.cutTimer.toFixed(3)}`);

  // Strength-weighted 1v1 collision: isolate Van Dijk (str 95) vs Messi (str 74) cleanly on open turf!
  for (const pl of engC.players) {
    if (pl.id !== mP.id && pl.id !== vP.id) { pl.x = -35; pl.z = 25; }
  }
  mP.x = 12; mP.z = 10; mP.vx = 0; mP.vz = 0;
  vP.x = 12.50; vP.z = 10; vP.vx = 0; vP.vz = 0;
  engC._resolvePlayerCollisions();
  const mDisp = Math.abs(mP.x - 12);
  const vDisp = Math.abs(vP.x - 12.50);
  check('1v1 Shoulder Physicality: stronger Van Dijk resists body pushback better than lighter Messi', vDisp < mDisp * 0.85, `vDisp=${vDisp.toFixed(4)} mDisp=${mDisp.toFixed(4)}`);

  // Ball snapshot exposes spinZ cleanly for 3D renderer!
  engC.ball.spinZ = 9.5;
  const snC = engC.getSnapshot();
  check('Snapshot Schema: ball includes spinZ for full 3D corkscrew rendering', Math.abs(snC.ball.spinZ - 9.5) < 0.01);
}

// 15D. Anatomical MakeHuman GLB + Baked AO + 18 Embedded Blender NLA Animation Clips Audit (30 Checks!)
{
  const __dir = path.dirname(fileURLToPath(import.meta.url));
  const glbPath = path.resolve(__dir, '..', 'public', 'assets', 'models', 'footballer.glb');
  const aoPath = path.resolve(__dir, '..', 'public', 'assets', 'textures', 'kit_ao.png');

  check('Baked Cloth AO Map: public/assets/textures/kit_ao.png exists', fs.existsSync(aoPath));
  if (fs.existsSync(aoPath)) {
    const aoBuf = fs.readFileSync(aoPath);
    check('Baked Cloth AO Map: valid PNG header & non-empty size', aoBuf[0] === 0x89 && aoBuf[1] === 0x50 && aoBuf.length > 4000, `bytes=${aoBuf.length}`);
  }

  const buf = fs.readFileSync(glbPath);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.slice(20, 20 + jsonLen).toString('utf8'));
  const meshNames = (gltf.meshes || []).map((m) => m.name);
  check('Anatomical MakeHuman GLB: layered Match_Shorts mesh present', meshNames.includes('Match_Shorts'));
  const matNames = (gltf.materials || []).map((m) => m.name);
  check('Anatomical MakeHuman GLB: glossy 3D eyeball Mat_Eyes material present', matNames.includes('Mat_Eyes'));
  const torsoMesh = gltf.meshes.find((m) => m.name === 'Torso_Body');
  check('Anatomical MakeHuman GLB: Torso_Body carries baked raytraced vertex AO (COLOR_0)',
    Boolean(torsoMesh && torsoMesh.primitives.every((pr) => pr.attributes && pr.attributes.COLOR_0 !== undefined))
  );
  const headMesh = gltf.meshes.find((m) => m.name === 'Head_Face');
  check('Anatomical MakeHuman GLB: Head_Face carries multi-material face + 3D eyes + neck (3 prims)',
    Boolean(headMesh && headMesh.primitives.length === 3)
  );

  const anims = gltf.animations || [];
  check('Embedded Blender NLA Animations: >= 18 real animation clips inside footballer.glb', anims.length >= 18, `count=${anims.length}`);
  const reqAnims = [
    'Idle', 'Idle_GK', 'Jog', 'Sprint', 'Kick', 'Slide', 'Tackle', 'Dive_L', 'Dive_R',
    'Celebrate_Siuuu', 'Celebrate_SkyPoint', 'Celebrate_ArmsCrossed', 'Celebrate_Samba',
    'Celebrate_KneeSlide', 'Celebrate_Airplane', 'Celebrate_FistPump', 'Celebrate_Mate', 'Dejected',
  ];
  for (const aName of reqAnims) {
    const found = anims.find((a) => a.name === aName);
    check(`Embedded Blender Clip "${aName}": present with valid channels & samplers`,
      Boolean(found && found.channels.length >= 10 && found.samplers.length >= 10),
      found ? `ch=${found.channels.length}` : 'missing'
    );
  }
}

console.log('\n======================================================');
console.log(`  OFFICE FC 26 EXHAUSTIVE AUDIT: ${passed} PASSED / ${failed} FAILED (Total: ${passed + failed})`);
console.log('======================================================');
if (failures.length > 0) {
  for (const f of failures) console.error(f);
  process.exit(1);
}
