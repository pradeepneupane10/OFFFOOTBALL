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

    this.commentaryTimeout = null;
    this.goalTimeout = null;
    this.setPieceTimeout = null;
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
    const assistText = info.assistName ? ` • Assist: ${info.assistName}` : '';
    const ogText = info.isOwnGoal ? ' (OG)' : '';
    this.elGoalMeta.textContent = `${info.minute}${ogText}${assistText} • ${info.speedKmh} km/h`;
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
    this.elHalf.textContent = snapshot.half === 1 ? '1ST' : '2ND';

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

    // 3. Live 2D Tactical Pitch Radar
    this._drawRadar(snapshot, myTeamIndex);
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

    // Players
    for (const p of snapshot.players) {
      const rx = mapX(p.x);
      const ry = mapZ(p.z);
      ctx.beginPath();
      ctx.arc(rx, ry, p.id === myActiveId ? 4.8 : 3.6, 0, Math.PI * 2);
      ctx.fillStyle = p.role === 'GK' ? snapshot.teams[p.team].gkColor : snapshot.teams[p.team].primaryColor;
      ctx.fill();
      ctx.lineWidth = p.id === myActiveId ? 1.8 : 1;
      ctx.strokeStyle = p.id === myActiveId ? '#00f5a0' : '#ffffff';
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
