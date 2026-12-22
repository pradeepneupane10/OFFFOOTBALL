// Broadcast TV Scorebug, 2D Tactical Pitch Radar, Active Player Card & Goal Banner

export class BroadcastHUD {
  constructor() {
    this.elHomeColor = document.getElementById('hud-home-color');
    this.elAwayColor = document.getElementById('hud-away-color');
    this.elHomeShort = document.getElementById('hud-home-short');
    this.elAwayShort = document.getElementById('hud-away-short');
    this.elScore = document.getElementById('hud-score');
    this.elClock = document.getElementById('hud-clock');
    this.elHalf = document.getElementById('hud-half');

    this.elPlayerNum = document.getElementById('hud-player-num');
    this.elPlayerName = document.getElementById('hud-player-name');
    this.elPlayerRole = document.getElementById('hud-player-role');
    this.elStaminaFill = document.getElementById('hud-stamina-fill');
    this.elPowerFill = document.getElementById('hud-power-fill');
    this.elPowerLabel = document.getElementById('hud-power-label');

    this.elCommentary = document.getElementById('hud-commentary');
    this.elGoalBanner = document.getElementById('hud-goal-banner');
    this.elGoalScorer = document.getElementById('hud-goal-scorer');
    this.elGoalMeta = document.getElementById('hud-goal-meta');
    this.elGoalTeam = document.getElementById('hud-goal-team');
    this.elSetPiece = document.getElementById('hud-setpiece-pill');

    this.radarCanvas = document.getElementById('hud-radar');
    this.radarCtx = this.radarCanvas.getContext('2d');
    this.radarWrap = document.querySelector('.radar-wrap');
    this.keyHintEl = document.querySelector('.hud-key-hint');
    this.playerCardEl = document.querySelector('.player-card');
    this.camBtnEl = document.getElementById('btn-hud-cam');

    // Penalty Shootout dedicated HUD elements
    this.penPanel = document.getElementById('penalty-hud-panel');
    this.penHomeCode = document.getElementById('pen-home-code');
    this.penAwayCode = document.getElementById('pen-away-code');
    this.penDots0 = document.getElementById('pen-dots-0');
    this.penDots1 = document.getElementById('pen-dots-1');
    this.penRoundBadge = document.getElementById('pen-round-badge');
    this.penRoleBanner = document.getElementById('pen-role-banner');
    this.penRoleTitle = document.getElementById('pen-role-title');
    this.penRoleSub = document.getElementById('pen-role-sub');
    this.penTimerPill = document.getElementById('pen-timer-pill');
    this.penPowerWrap = document.getElementById('pen-power-wrap');
    this.penPowerFill = document.getElementById('pen-power-fill');

    this.commentaryTimeout = null;
    this.goalTimeout = null;
    this.setPieceTimeout = null;
    this._lastPenDotsKey = '';
    this._radarFrame = 0;
    this._lastHudKey = '';
  }

  showCommentary(text) {
    if (!text) return;
    this.elCommentary.textContent = text;
    this.elCommentary.classList.add('visible');
    clearTimeout(this.commentaryTimeout);
    this.commentaryTimeout = setTimeout(() => {
      this.elCommentary.classList.remove('visible');
    }, 3600);
  }

  showGoalBanner(info, teamColor) {
    if (!info) return;
    this.elGoalTeam.textContent = info.teamName;
    this.elGoalTeam.style.color = teamColor || '#00f5a0';
    this.elGoalScorer.textContent = `${info.scorerName} #${info.scorerNumber}`;
    const assistText = info.assistName ? ` • ${info.assistName}` : '';
    const celebText = info.celebrationLabel ? ` • ${info.celebrationLabel}` : '';
    const ogText = info.isOwnGoal ? ' (OG)' : '';
    this.elGoalMeta.textContent = `${info.minute}${ogText}${assistText}${celebText} • ${info.speedKmh} km/h`;
    this.elGoalBanner.classList.add('visible');
    clearTimeout(this.goalTimeout);
    this.goalTimeout = setTimeout(() => {
      this.elGoalBanner.classList.remove('visible');
    }, 3100);
  }

  showSetPiece(label) {
    this.elSetPiece.textContent = label;
    this.elSetPiece.classList.add('visible');
    clearTimeout(this.setPieceTimeout);
    this.setPieceTimeout = setTimeout(() => {
      this.elSetPiece.classList.remove('visible');
    }, 1800);
  }

  update(snapshot, myTeamIndex) {
    if (!snapshot) return;

    // 1. Scoreboard
    this.elHomeColor.style.backgroundColor = snapshot.teams[0].primaryColor;
    this.elAwayColor.style.backgroundColor = snapshot.teams[1].primaryColor;
    this.elHomeShort.textContent = snapshot.teams[0].shortName;
    this.elAwayShort.textContent = snapshot.teams[1].shortName;
    this.elScore.textContent = `${snapshot.score[0]} - ${snapshot.score[1]}`;
    this.elClock.textContent = snapshot.clock;
    this.elHalf.textContent = snapshot.mode === 'penalty' ? 'PEN' : snapshot.half === 1 ? '1ST' : '2ND';

    // Toggle Penalty Shootout HUD vs Full Match Radar/Controls
    const isPen = snapshot.mode === 'penalty' && Boolean(snapshot.penalty);
    this.penPanel.classList.toggle('hidden', !isPen);
    if (this.radarWrap) this.radarWrap.classList.toggle('hidden', isPen);
    if (this.keyHintEl) this.keyHintEl.classList.toggle('hidden', isPen);
    if (this.playerCardEl) this.playerCardEl.classList.toggle('hidden', isPen);
    if (this.camBtnEl) this.camBtnEl.classList.toggle('hidden', isPen);

    if (isPen) {
      this._updatePenaltyHud(snapshot, myTeamIndex);
    }

    // 2. Active Player Card (Stamina + Power Bar)
    const ctrl = snapshot.control[myTeamIndex];
    const active = snapshot.players.find((p) => p.id === ctrl.activeId);
    if (active) {
      this.elPlayerNum.textContent = active.number;
      this.elPlayerName.textContent = active.name;
      this.elPlayerRole.textContent = active.role;
      const stamPct = Math.round(active.stamina * 100);
      this.elStaminaFill.style.width = `${stamPct}%`;
      this.elStaminaFill.style.backgroundColor =
        stamPct > 45 ? '#00f5a0' : stamPct > 22 ? '#facc15' : '#ff4d6d';
    }

    const chargePct = Math.round((ctrl.charge || 0) * 100);
    this.elPowerFill.style.width = `${chargePct}%`;
    this.elPowerFill.style.background =
      chargePct > 85
        ? 'linear-gradient(90deg, #facc15, #ff4d6d)'
        : 'linear-gradient(90deg, #00f5a0, #38bdf8)';
    this.elPowerLabel.textContent = ctrl.chargeAction
      ? ctrl.chargeAction.toUpperCase()
      : 'POWER';

    // 3. Live 2D Tactical Pitch Radar (throttled to ~20Hz to save canvas CPU time for 60 FPS WebGL!)
    if (!isPen && (++this._radarFrame % 3 === 0)) {
      this._drawRadar(snapshot, myTeamIndex);
    }
  }

  _updatePenaltyHud(snapshot, myTeamIndex) {
    const pen = snapshot.penalty;
    this.penHomeCode.textContent = snapshot.teams[0].shortName;
    this.penAwayCode.textContent = snapshot.teams[1].shortName;
    this.penRoundBadge.textContent = pen.suddenDeath
      ? `SUDDEN DEATH • RD ${pen.round}`
      : `PENALTIES • RD ${pen.round}/5`;

    const totalSlots = Math.max(5, pen.history[0].length, pen.history[1].length);
    const dotsKey = `${totalSlots}|${pen.history[0].map((h) => h.result).join(',')}|${pen.history[1].map((h) => h.result).join(',')}`;
    if (dotsKey !== this._lastPenDotsKey) {
      this._lastPenDotsKey = dotsKey;
      const renderDots = (container, arr) => {
        let html = '';
        for (let i = 0; i < totalSlots; i++) {
          const item = arr[i];
          if (!item) {
            html += `<span class="pen-dot"></span>`;
          } else if (item.result === 'goal') {
            html += `<span class="pen-dot goal">✓</span>`;
          } else {
            html += `<span class="pen-dot miss">✕</span>`;
          }
        }
        container.innerHTML = html;
      };
      renderDots(this.penDots0, pen.history[0]);
      renderDots(this.penDots1, pen.history[1]);
    }

    const amKicker = myTeamIndex === pen.kickingTeam;
    const inAim = snapshot.phase === 'AIMING' || snapshot.phase === 'RUNUP';
    this.penRoleBanner.classList.toggle('hidden', !inAim);
    this.penRoleBanner.classList.toggle('is-gk', !amKicker);

    if (inAim) {
      this.penTimerPill.textContent = snapshot.phase === 'AIMING' ? `${pen.timer.toFixed(1)}s` : 'RUN-UP!';
      if (amKicker) {
        this.penRoleTitle.textContent = `⚽ YOUR KICK — ${pen.kickerName} #${pen.kickerNumber}`;
        this.penRoleSub.textContent = 'Aim: WASD / Arrows  •  Hold Space or J: Shoot  •  Hold Q: Finesse Curve  •  Light Tap: Panenka';
      } else {
        const dive = pen.gkDive;
        const zoneLabel = !dive
          ? 'CENTER'
          : dive.side === 0
          ? 'STAY CENTER'
          : `${dive.high ? 'TOP' : 'BOTTOM'}-${dive.side < 0 ? 'LEFT' : 'RIGHT'}`;
        const lockText = dive?.locked ? ' (LOCKED!)' : '';
        this.penRoleTitle.textContent = `🧤 YOUR SAVE — ${pen.gkName} #${pen.gkNumber}  [${zoneLabel}${lockText}]`;
        this.penRoleSub.textContent = 'Hold A/D (Left/Right) + W/S (High/Low) to pick dive corner  •  Press Space or J to Lock Dive';
      }
    }

    // Dedicated bottom-center power bar for Kicker
    const showPower = amKicker && inAim && Boolean(pen.aim);
    this.penPowerWrap.classList.toggle('hidden', !showPower);
    if (showPower) {
      const pct = Math.round((pen.aim.charge || 0) * 100);
      this.penPowerFill.style.width = `${pct}%`;
      this.penPowerFill.style.background =
        pct > 88
          ? 'linear-gradient(90deg, #facc15, #ff4d6d)'
          : pct < 24 && pct > 0
          ? 'linear-gradient(90deg, #38bdf8, #60a5fa)'
          : 'linear-gradient(90deg, #00f5a0, #38bdf8)';
    }
  }

  _drawRadar(snapshot, myTeamIndex) {
    const ctx = this.radarCtx;
    const W = this.radarCanvas.width;
    const H = this.radarCanvas.height;
    const pitch = snapshot.pitch;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(13, 38, 24, 0.86)';
    ctx.fillRect(0, 0, W, H);

    // Pitch lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(4, 4, W - 8, H - 8);
    ctx.beginPath();
    ctx.moveTo(W / 2, 4);
    ctx.lineTo(W / 2, H - 4);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 13, 0, Math.PI * 2);
    ctx.stroke();
    // Penalty boxes
    ctx.strokeRect(4, H / 2 - 20, 18, 40);
    ctx.strokeRect(W - 22, H / 2 - 20, 18, 40);

    const mapX = (x) => 4 + ((x / pitch.length) + 0.5) * (W - 8);
    const mapZ = (z) => 4 + ((z / pitch.width) + 0.5) * (H - 8);

    const myActiveId = snapshot.control[myTeamIndex]?.activeId;
    const myPassId = snapshot.control[myTeamIndex]?.passPreviewId;

    // Players
    for (const p of snapshot.players) {
      const rx = mapX(p.x);
      const ry = mapZ(p.z);
      const isPassTarget = myPassId !== null && myPassId !== undefined && p.id === myPassId && p.id !== myActiveId;
      ctx.beginPath();
      ctx.arc(rx, ry, p.id === myActiveId ? 4.8 : isPassTarget ? 4.4 : 3.6, 0, Math.PI * 2);
      ctx.fillStyle = p.role === 'GK' ? snapshot.teams[p.team].gkColor : snapshot.teams[p.team].primaryColor;
      ctx.fill();
      ctx.lineWidth = p.id === myActiveId || isPassTarget ? 1.8 : 1;
      ctx.strokeStyle = p.id === myActiveId ? '#00f5a0' : isPassTarget ? '#38f2ff' : '#ffffff';
      ctx.stroke();
    }

    // Ball
    const bx = mapX(snapshot.ball.x);
    const by = mapZ(snapshot.ball.z);
    ctx.beginPath();
    ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
