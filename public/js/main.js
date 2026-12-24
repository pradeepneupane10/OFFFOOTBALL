import { DEFAULT_TEAMS, FORMAT_CONFIGS, CELEBRATION_LABELS, sanitizeTeam } from '/shared/presets.js';
import { FootballEngine } from '/shared/FootballEngine.js';
import { PenaltyEngine } from '/shared/PenaltyEngine.js';
import { StadiumRenderer } from './renderer3d.js';
import { StadiumAudio } from './audio.js';
import { InputController } from './input.js';
import { MobileTouchController } from './mobile.js';
import { BroadcastHUD } from './hud.js';

const STORAGE_KEY = 'office_fc_custom_teams_v3';

class OfficeFCApp {
  constructor() {
    this.teams = this._loadTeams();
    this.selectedHomeIdx = 0;
    this.selectedAwayIdx = 1;
    this.editingTeamIdx = 0;

    // Mode state: 'MENU' | 'LOBBY' | 'SOLO' | 'MULTIPLAYER'
    this.mode = 'MENU';
    this.soloGameMode = 'match'; // 'match' | 'penalty'
    this.mySlot = 0;
    this.roomCode = null;
    this.roomState = null;
    this.lanUrls = [];

    // Local engine (used for Solo Match AND live Menu Background Showcase!)
    this.localEngine = null;
    this.latestSnapshot = null;
    this.processedEventSeq = 0;
    this.fulltimeShown = false;

    // WebSocket for Office Wi-Fi Multiplayer
    this.ws = null;
    this.inputSendInterval = null;

    // Subsystems
    this.renderer = new StadiumRenderer(
      document.getElementById('game-canvas'),
      document.getElementById('nameplate-layer')
    );
    this.audio = new StadiumAudio();
    this.hud = new BroadcastHUD();
    this.mobileTouch = new MobileTouchController();
    this.input = new InputController({
      mobileTouch: this.mobileTouch,
      onPause: () => this.togglePause(),
      onCamera: () => this._onCycleCamera(),
      onMute: () => this._onToggleMute(),
      onGamepadChange: (name) => this._updateGamepadBadge(name),
    });

    this._bindUI();
    // Inside native Android APK: hide APK download button & enable eFootball Touch Controls automatically!
    this.isNativeApp = Boolean(window.Capacitor?.isNativePlatform?.() || window.location.protocol === 'capacitor:');
    if (this.isNativeApp) {
      document.getElementById('btn-download-apk')?.classList.add('hidden');
      this.mobileTouch.setEnabled(true);
    }
    this._fetchNetworkInfo();
    this._renderMenuTeamSelectors();
    this._startMenuBackgroundDemo();
    this._checkUrlRoomParam();

    this._lastFrameTime = performance.now();
    requestAnimationFrame((ts) => this._mainLoop(ts));
  }

  _loadTeams() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length >= 2) {
          return parsed.map((t, i) => sanitizeTeam(t, i));
        }
      }
    } catch {
      // Fallback to defaults
    }
    return structuredClone(DEFAULT_TEAMS);
  }

  _saveTeams() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.teams));
    } catch {
      // Ignore storage quota issues
    }
  }

  async _fetchNetworkInfo() {
    try {
      const res = await fetch('/api/network');
      const data = await res.json();
      this.lanUrls = data.lanUrls || [];
      this._renderLanShareBox();
    } catch {
      this.lanUrls = [];
    }
  }

  _getPrimaryShareUrl() {
    if (this.isNativeApp) {
      return 'https://office-fc.onrender.com';
    }
    // When hosted on Render or any public domain, always share the live browser URL!
    const host = window.location.hostname;
    const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0';
    if (!isLocalHost) {
      return window.location.origin;
    }
    // When running locally on your office laptop, share the Wi-Fi LAN URL
    const wifi = this.lanUrls.find((u) => /wi-?fi|wlan/i.test(u.interface));
    if (wifi) return wifi.url;
    if (this.lanUrls.length > 0) return this.lanUrls[0].url;
    return window.location.origin;
  }

  _renderLanShareBox() {
    const base = this._getPrimaryShareUrl();
    const menuHint = document.getElementById('menu-lan-url');
    if (menuHint) menuHint.textContent = base;

    const lobbyUrl = document.getElementById('lobby-share-url');
    if (lobbyUrl && this.roomCode) {
      lobbyUrl.textContent = `${base}/?room=${this.roomCode}`;
    }
  }

  _checkUrlRoomParam() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room');
    if (code) {
      const input = document.getElementById('join-room-code');
      if (input) input.value = code.toUpperCase().slice(0, 4);
      this._showToast(`Room code ${code.toUpperCase()} ready! Click "Join Office Match" to connect.`);
    }
  }

  _startMenuBackgroundDemo() {
    // Live AI vs AI 5v5 exhibition match behind the glass menu!
    this.localEngine = new FootballEngine({
      format: '5v5',
      halfDurationSec: 180,
      difficulty: 'medium',
      humanTeams: [],
      homeTeam: this.teams[this.selectedHomeIdx],
      awayTeam: this.teams[this.selectedAwayIdx],
    });
    this.renderer.setMyTeam(0);
    this.renderer.setStadiumTime(document.getElementById('opt-stadium-time').value);
    this.latestSnapshot = this.localEngine.getSnapshot(false);
  }

  _showScreen(screenId) {
    for (const id of ['screen-menu', 'screen-lobby', 'hud-root']) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', id !== screenId);
    }
    document.getElementById('modal-pause').classList.add('hidden');
    document.getElementById('modal-fulltime').classList.add('hidden');
  }

  _showToast(msg, isError = false) {
    const el = document.getElementById('toast-msg');
    el.textContent = msg;
    el.classList.toggle('is-error', isError);
    el.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove('visible'), 3600);
  }

  _updateGamepadBadge(name) {
    const el = document.getElementById('gamepad-badge');
    if (!el) return;
    if (name) {
      el.textContent = `🎮 Controller Connected`;
      el.classList.add('connected');
    } else {
      el.textContent = `⌨ Keyboard + Gamepad Ready`;
      el.classList.remove('connected');
    }
  }

  _bindUI() {
    // Unlock stadium audio on first interaction anywhere (including iOS/Android mobile touch!)
    const unlockOnce = () => {
      this.audio.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('touchend', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('touchend', unlockOnce);
    window.addEventListener('keydown', unlockOnce);

    // Cleanly reset frame delta & held keys when tabbing away or locking phone!
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.input.keys.clear();
        this.mobileTouch._resetState();
      } else {
        this._lastFrameTime = performance.now();
      }
    });

    // Sync eFootball Mobile Touch toggle badges
    const syncTouchBtns = () => {
      const on = this.mobileTouch.isEnabled();
      const b1 = document.getElementById('btn-toggle-touch-menu');
      const b2 = document.getElementById('btn-hud-touch');
      if (b1) b1.textContent = on ? '📱 Touch Controls: ON' : '📱 Touch Controls: OFF';
      if (b2) b2.textContent = on ? '📱 Touch ON' : '📱 Touch';
    };
    syncTouchBtns();
    document.getElementById('btn-toggle-touch-menu')?.addEventListener('click', () => {
      this.mobileTouch.toggle();
      syncTouchBtns();
    });
    document.getElementById('btn-hud-touch')?.addEventListener('click', () => {
      this.mobileTouch.toggle();
      syncTouchBtns();
    });
    document.getElementById('btn-hud-fs')?.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    // Menu team selectors
    document.getElementById('sel-home-team').addEventListener('change', (e) => {
      this.selectedHomeIdx = Number(e.target.value);
      this._updateMenuKitSwatches();
      if (this.mode === 'MENU') this._startMenuBackgroundDemo();
    });
    document.getElementById('sel-away-team').addEventListener('change', (e) => {
      this.selectedAwayIdx = Number(e.target.value);
      this._updateMenuKitSwatches();
      if (this.mode === 'MENU') this._startMenuBackgroundDemo();
    });
    document.getElementById('opt-stadium-time').addEventListener('change', (e) => {
      this.renderer.setStadiumTime(e.target.value);
    });

    // Primary Menu Actions
    document.getElementById('btn-play-solo').addEventListener('click', () => this.startSoloMatch());
    document.getElementById('btn-play-penalty-solo').addEventListener('click', () => this.startSoloPenalty());
    document.getElementById('btn-host-room').addEventListener('click', () => this.hostMultiplayerRoom('match'));
    document.getElementById('btn-host-penalty').addEventListener('click', () => this.hostMultiplayerRoom('penalty'));
    document.getElementById('btn-join-room').addEventListener('click', () => {
      const code = document.getElementById('join-room-code').value.trim().toUpperCase();
      if (code.length < 3) {
        this._showToast('Enter the 4-letter Room Code shared by your colleague.', true);
        return;
      }
      this.joinMultiplayerRoom(code);
    });
    document.getElementById('join-room-code')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') document.getElementById('btn-join-room').click();
    });

    // Team Editor open/close
    document.getElementById('btn-edit-home').addEventListener('click', () => this.openTeamEditor(this.selectedHomeIdx));
    document.getElementById('btn-edit-away').addEventListener('click', () => this.openTeamEditor(this.selectedAwayIdx));
    document.getElementById('btn-open-editor').addEventListener('click', () => this.openTeamEditor(this.selectedHomeIdx));
    document.getElementById('btn-close-editor').addEventListener('click', () => this.closeTeamEditor());
    document.getElementById('btn-save-team').addEventListener('click', () => this.saveTeamFromEditor());
    document.getElementById('btn-quick-fill').addEventListener('click', () => this.quickFillColleagues());
    document.getElementById('btn-add-team').addEventListener('click', () => this.addNewCustomTeam());
    document.getElementById('editor-team-select').addEventListener('change', (e) => {
      this.editingTeamIdx = Number(e.target.value);
      this._populateTeamEditor(this.editingTeamIdx);
    });
    for (const cid of ['ed-primary', 'ed-secondary', 'ed-shorts', 'ed-gk', 'ed-short']) {
      document.getElementById(cid).addEventListener('input', () => this._updateEditorJerseyPreview());
    }

    // Lobby controls
    document.getElementById('btn-copy-link').addEventListener('click', () => this._copyInviteLink());
    document.getElementById('lobby-team-select').addEventListener('change', (e) => {
      const idx = Number(e.target.value);
      this.selectedHomeIdx = idx;
      this._sendWs({ type: 'update_slot', team: this.teams[idx], playerName: this._getMyPlayerName() });
    });
    document.getElementById('btn-lobby-edit-team').addEventListener('click', () => {
      const idx = Number(document.getElementById('lobby-team-select').value);
      this.openTeamEditor(idx);
    });
    document.getElementById('btn-lobby-ready').addEventListener('click', () => {
      const mySlotObj = this.roomState?.slots?.[this.mySlot];
      const nextReady = !(mySlotObj && mySlotObj.ready);
      this._sendWs({
        type: 'update_slot',
        ready: nextReady,
        team: this.teams[Number(document.getElementById('lobby-team-select').value)],
        playerName: this._getMyPlayerName(),
      });
    });
    document.getElementById('btn-lobby-start').addEventListener('click', () => {
      this._sendWs({ type: 'start_match' });
    });
    document.getElementById('btn-lobby-leave').addEventListener('click', () => this.leaveToMenu());

    // Host settings sync inside lobby
    for (const sid of ['lobby-game-mode', 'lobby-format', 'lobby-half-len', 'lobby-stadium-time']) {
      document.getElementById(sid).addEventListener('change', () => {
        if (this.mySlot !== 0) return;
        const stadiumTime = document.getElementById('lobby-stadium-time').value;
        this.renderer.setStadiumTime(stadiumTime);
        this._sendWs({
          type: 'update_settings',
          gameMode: document.getElementById('lobby-game-mode').value,
          format: document.getElementById('lobby-format').value,
          halfDurationSec: Number(document.getElementById('lobby-half-len').value),
          stadiumTime,
        });
      });
    }

    // HUD Quick Buttons & Modals
    document.getElementById('btn-hud-cam').addEventListener('click', () => this._onCycleCamera());
    document.getElementById('btn-hud-mute').addEventListener('click', () => this._onToggleMute());
    document.getElementById('btn-hud-pause').addEventListener('click', () => this.togglePause());
    document.getElementById('btn-resume').addEventListener('click', () => this.togglePause());
    document.getElementById('btn-quit-match').addEventListener('click', () => this.leaveToMenu());
    document.getElementById('btn-rematch').addEventListener('click', () => this.triggerRematch());
    document.getElementById('btn-ft-menu').addEventListener('click', () => this.leaveToMenu());
  }

  _getMyPlayerName() {
    const val = document.getElementById('my-player-name')?.value?.trim();
    return val || 'Colleague';
  }

  _renderMenuTeamSelectors() {
    const selHome = document.getElementById('sel-home-team');
    const selAway = document.getElementById('sel-away-team');
    const selLobby = document.getElementById('lobby-team-select');
    const selEditor = document.getElementById('editor-team-select');

    for (const sel of [selHome, selAway, selLobby, selEditor]) {
      if (!sel) continue;
      sel.innerHTML = '';
      this.teams.forEach((t, idx) => {
        const opt = document.createElement('option');
        opt.value = idx;
        opt.textContent = `${t.name} (${t.shortName})`;
        sel.appendChild(opt);
      });
    }

    selHome.value = Math.min(this.selectedHomeIdx, this.teams.length - 1);
    selAway.value = Math.min(this.selectedAwayIdx, this.teams.length - 1);
    selLobby.value = selHome.value;
    this._updateMenuKitSwatches();
  }

  _updateMenuKitSwatches() {
    const h = this.teams[this.selectedHomeIdx];
    const a = this.teams[this.selectedAwayIdx];
    document.getElementById('swatch-home').style.background = `linear-gradient(135deg, ${h.primaryColor} 60%, ${h.secondaryColor} 60%)`;
    document.getElementById('swatch-away').style.background = `linear-gradient(135deg, ${a.primaryColor} 60%, ${a.secondaryColor} 60%)`;
  }

  // === CUSTOM OFFICE TEAM EDITOR ===
  openTeamEditor(teamIdx) {
    this.editingTeamIdx = teamIdx;
    this._renderMenuTeamSelectors();
    document.getElementById('editor-team-select').value = teamIdx;
    this._populateTeamEditor(teamIdx);
    document.getElementById('modal-editor').classList.remove('hidden');
  }

  closeTeamEditor() {
    document.getElementById('modal-editor').classList.add('hidden');
  }

  _populateTeamEditor(idx) {
    const team = this.teams[idx];
    document.getElementById('ed-name').value = team.name;
    document.getElementById('ed-short').value = team.shortName;
    document.getElementById('ed-primary').value = team.primaryColor;
    document.getElementById('ed-secondary').value = team.secondaryColor;
    document.getElementById('ed-shorts').value = team.shortsColor;
    document.getElementById('ed-gk').value = team.gkColor;
    document.getElementById('ed-quick-names').value = '';
    this._updateEditorJerseyPreview();

    const tbody = document.getElementById('ed-roster-body');
    tbody.innerHTML = '';
    const celebOptsHtml = Object.entries(CELEBRATION_LABELS)
      .map(([k, lbl]) => `<option value="${k}">${lbl}</option>`)
      .join('');
    team.roster.forEach((p, i) => {
      const tr = document.createElement('tr');
      const roleTag = p.role || (i === 0 ? 'GK' : i <= 4 ? 'DEF' : i <= 7 ? 'MID' : 'FWD');
      tr.innerHTML = `
        <td><span class="role-badge role-${roleTag.toLowerCase()}">${roleTag}</span></td>
        <td><input type="text" class="ed-p-name" data-idx="${i}" value="${this._escapeAttr(p.name)}" maxlength="16"></td>
        <td><input type="number" class="ed-p-num" data-idx="${i}" value="${p.number}" min="1" max="99"></td>
        <td><input type="number" class="ed-p-pace" data-idx="${i}" value="${p.pace}" min="55" max="96"></td>
        <td><input type="number" class="ed-p-shoot" data-idx="${i}" value="${p.shoot}" min="55" max="96"></td>
        <td><input type="number" class="ed-p-pass" data-idx="${i}" value="${p.pass}" min="55" max="96"></td>
        <td><select class="ed-p-celeb" data-idx="${i}">${celebOptsHtml}</select></td>
      `;
      tr.querySelector('.ed-p-celeb').value = p.celebration || 'knee_slide';
      tbody.appendChild(tr);
    });
  }

  _escapeAttr(str) {
    return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  _updateEditorJerseyPreview() {
    const primary = document.getElementById('ed-primary').value;
    const secondary = document.getElementById('ed-secondary').value;
    const shorts = document.getElementById('ed-shorts').value;
    const shortName = (document.getElementById('ed-short').value || 'FC').toUpperCase().slice(0, 3);

    const kit = document.getElementById('ed-jersey-preview');
    kit.querySelector('.jp-torso').style.background = primary;
    kit.querySelector('.jp-stripe').style.background = secondary;
    kit.querySelector('.jp-sleeve-l').style.background = primary;
    kit.querySelector('.jp-sleeve-r').style.background = primary;
    kit.querySelector('.jp-shorts').style.background = shorts;
    kit.querySelector('.jp-code').textContent = shortName;
    kit.querySelector('.jp-code').style.color = secondary;
  }

  quickFillColleagues() {
    const raw = document.getElementById('ed-quick-names').value;
    const names = raw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) {
      this._showToast('Type colleague names separated by commas (e.g. Om, Priya, Rahul, Sam).', true);
      return;
    }
    const inputs = document.querySelectorAll('.ed-p-name');
    names.forEach((n, idx) => {
      if (inputs[idx]) inputs[idx].value = n.slice(0, 16);
    });
    this._showToast(`Applied ${Math.min(names.length, inputs.length)} colleague names! Click Save Team.`);
  }

  addNewCustomTeam() {
    const num = this.teams.length + 1;
    const clone = sanitizeTeam(
      {
        ...structuredClone(DEFAULT_TEAMS[0]),
        id: `custom-${Date.now()}`,
        name: `Office Squad ${num}`,
        shortName: `OF${num}`,
        primaryColor: '#8b5cf6',
        secondaryColor: '#fde047',
        shortsColor: '#1e1b4b',
      },
      num
    );
    this.teams.push(clone);
    this._saveTeams();
    this.editingTeamIdx = this.teams.length - 1;
    this._renderMenuTeamSelectors();
    document.getElementById('editor-team-select').value = this.editingTeamIdx;
    this._populateTeamEditor(this.editingTeamIdx);
    this._showToast('Created new Office Squad! Customize names & kits below.');
  }

  saveTeamFromEditor() {
    const idx = this.editingTeamIdx;
    const old = this.teams[idx];
    const roster = [];
    const nameEls = document.querySelectorAll('.ed-p-name');
    const numEls = document.querySelectorAll('.ed-p-num');
    const paceEls = document.querySelectorAll('.ed-p-pace');
    const shootEls = document.querySelectorAll('.ed-p-shoot');
    const passEls = document.querySelectorAll('.ed-p-pass');
    const celebEls = document.querySelectorAll('.ed-p-celeb');

    for (let i = 0; i < 11; i++) {
      roster.push({
        ...old.roster[i],
        name: nameEls[i]?.value || old.roster[i].name,
        number: Number(numEls[i]?.value) || old.roster[i].number,
        role: old.roster[i].role,
        pace: Number(paceEls[i]?.value) || 80,
        shoot: Number(shootEls[i]?.value) || 78,
        pass: Number(passEls[i]?.value) || 80,
        celebration: celebEls[i]?.value || old.roster[i].celebration,
      });
    }

    this.teams[idx] = sanitizeTeam(
      {
        id: old.id,
        name: document.getElementById('ed-name').value,
        shortName: document.getElementById('ed-short').value,
        primaryColor: document.getElementById('ed-primary').value,
        secondaryColor: document.getElementById('ed-secondary').value,
        shortsColor: document.getElementById('ed-shorts').value,
        gkColor: document.getElementById('ed-gk').value,
        roster,
      },
      idx
    );

    this._saveTeams();
    this._renderMenuTeamSelectors();
    this.closeTeamEditor();
    this._showToast(`Saved "${this.teams[idx].name}"!`);

    // If currently in multiplayer lobby, push updated squad to colleague live!
    if (this.mode === 'LOBBY') {
      document.getElementById('lobby-team-select').value = idx;
      this._sendWs({ type: 'update_slot', team: this.teams[idx], playerName: this._getMyPlayerName() });
    } else if (this.mode === 'MENU') {
      this._startMenuBackgroundDemo();
    }
  }

  // === SOLO MATCH VS AI ===
  startSoloMatch() {
    this.audio.unlock();
    this.mode = 'SOLO';
    this.soloGameMode = 'match';
    this.mySlot = 0;
    this.fulltimeShown = false;
    this.processedEventSeq = 0;

    const format = document.getElementById('opt-format').value;
    const halfDurationSec = Number(document.getElementById('opt-half-len').value);
    const difficulty = document.getElementById('opt-difficulty').value;
    const stadiumTime = document.getElementById('opt-stadium-time').value;

    this.localEngine = new FootballEngine({
      format,
      halfDurationSec,
      difficulty,
      humanTeams: [0],
      homeTeam: this.teams[this.selectedHomeIdx],
      awayTeam: this.teams[this.selectedAwayIdx],
    });

    this.renderer.setMyTeam(0);
    this.renderer.setStadiumTime(stadiumTime);
    this.latestSnapshot = this.localEngine.getSnapshot(true);
    this._handleEvents(this.latestSnapshot);
    this._showScreen('hud-root');
    this.input.setEnabled(true);
    this.mobileTouch.setMatchActive(true);
  }

  // === SOLO PENALTY SHOOTOUT VS AI ===
  startSoloPenalty() {
    this.audio.unlock();
    this.mode = 'SOLO';
    this.soloGameMode = 'penalty';
    this.mySlot = 0;
    this.fulltimeShown = false;
    this.processedEventSeq = 0;

    const difficulty = document.getElementById('opt-difficulty').value;
    const stadiumTime = document.getElementById('opt-stadium-time').value;

    this.localEngine = new PenaltyEngine({
      difficulty,
      humanTeams: [0],
      homeTeam: this.teams[this.selectedHomeIdx],
      awayTeam: this.teams[this.selectedAwayIdx],
    });

    this.renderer.setMyTeam(0);
    this.renderer.setStadiumTime(stadiumTime);
    this.latestSnapshot = this.localEngine.getSnapshot(true, 0);
    this._handleEvents(this.latestSnapshot);
    this._showScreen('hud-root');
    this.input.setEnabled(true);
    this.mobileTouch.setMatchActive(true);
  }

  // === OFFICE WI-FI MULTIPLAYER (WEBSOCKETS) ===
  _connectWs(onOpen) {
    this._closeWs();
    let wsUrl;
    if (this.isNativeApp) {
      // Android APK connects seamlessly to the live OfficeFC 26 Render multiplayer server!
      wsUrl = 'wss://office-fc.onrender.com';
    } else {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = `${proto}//${window.location.host}`;
    }
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      if (onOpen) onOpen();
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this._onWsMessage(msg);
    };
    ws.onerror = () => {
      this._showToast('Could not connect to OfficeFC server.', true);
    };
    ws.onclose = () => {
      if (this.mode === 'MULTIPLAYER' || this.mode === 'LOBBY') {
        this._stopInputStream();
        this._showToast('Disconnected from OfficeFC server. Returned to menu.', true);
        this.leaveToMenu();
      }
    };
  }

  _sendWs(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  _closeWs() {
    this._stopInputStream();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }

  hostMultiplayerRoom(gameMode = 'match') {
    this.audio.unlock();
    const format = document.getElementById('opt-format').value;
    const halfDurationSec = Number(document.getElementById('opt-half-len').value);
    const difficulty = document.getElementById('opt-difficulty').value;
    const stadiumTime = document.getElementById('opt-stadium-time').value;

    this._connectWs(() => {
      this._sendWs({
        type: 'create_room',
        gameMode,
        playerName: this._getMyPlayerName(),
        team: this.teams[this.selectedHomeIdx],
        format,
        halfDurationSec,
        difficulty,
        stadiumTime,
      });
    });
  }

  joinMultiplayerRoom(code) {
    this.audio.unlock();
    this._connectWs(() => {
      this._sendWs({
        type: 'join_room',
        code,
        playerName: this._getMyPlayerName(),
        team: this.teams[this.selectedAwayIdx],
      });
    });
  }

  _onWsMessage(msg) {
    if (msg.type === 'error') {
      this._showToast(msg.message, true);
      return;
    }

    if (msg.type === 'room_joined') {
      this.roomCode = msg.code;
      this.mySlot = msg.slotIndex;
      this.mode = 'LOBBY';
      this.renderer.setMyTeam(this.mySlot);
      this._showScreen('screen-lobby');
      this._renderLanShareBox();
      document.getElementById('lobby-room-code').textContent = this.roomCode;
      return;
    }

    if (msg.type === 'peer_left') {
      this._showToast(msg.message, true);
      this._stopInputStream();
      this.input.setEnabled(false);
      this.mobileTouch.setMatchActive(false);
      this.mode = 'LOBBY';
      this._showScreen('screen-lobby');
      return;
    }

    if (msg.type === 'room_state') {
      this.roomState = msg;
      this._renderLobby(msg);
      if (msg.status === 'LOBBY' && this.mode === 'MULTIPLAYER') {
        this._stopInputStream();
        this.input.setEnabled(false);
        this.mobileTouch.setMatchActive(false);
        this.mode = 'LOBBY';
        this._showScreen('screen-lobby');
      }
      return;
    }

    if (msg.type === 'match_started') {
      this.mode = 'MULTIPLAYER';
      this.fulltimeShown = false;
      this.processedEventSeq = 0;
      this.renderer.setMyTeam(this.mySlot);
      this.renderer.setStadiumTime(msg.settings?.stadiumTime || 'night');
      this.latestSnapshot = msg.snapshot;
      this._handleEvents(msg.snapshot);
      this._showScreen('hud-root');
      this.input.setEnabled(true);
      this.mobileTouch.setMatchActive(true);
      this._startInputStream();
      return;
    }

    if (msg.type === 'match_snapshot') {
      this.latestSnapshot = msg.snapshot;
      this._handleEvents(msg.snapshot);
      const isPaused = Boolean(msg.snapshot.paused);
      document.getElementById('modal-pause').classList.toggle('hidden', !isPaused);
      this.input.setEnabled(!isPaused && msg.snapshot.phase !== 'FULLTIME');
      this.mobileTouch.setMatchActive(!isPaused && msg.snapshot.phase !== 'FULLTIME');
      if (msg.snapshot.phase === 'FULLTIME' && !this.fulltimeShown) {
        this.fulltimeShown = true;
        this.input.setEnabled(false);
        this.mobileTouch.setMatchActive(false);
        this._showFulltimeModal(msg.snapshot);
      }
    }
  }

  _renderLobby(state) {
    const isHost = this.mySlot === 0;
    document.getElementById('lobby-room-code').textContent = state.code;
    this._renderLanShareBox();

    // Sync settings dropdowns
    const isPenMode = state.settings.gameMode === 'penalty';
    document.getElementById('lobby-game-mode').value = isPenMode ? 'penalty' : 'match';
    document.getElementById('lobby-format').value = state.settings.format;
    document.getElementById('lobby-half-len').value = String(state.settings.halfDurationSec);
    document.getElementById('lobby-stadium-time').value = state.settings.stadiumTime || 'night';
    document.getElementById('lobby-game-mode').disabled = !isHost;
    document.getElementById('lobby-format').disabled = !isHost;
    document.getElementById('lobby-half-len').disabled = !isHost;
    document.getElementById('lobby-stadium-time').disabled = !isHost;
    document.getElementById('lobby-format').classList.toggle('hidden', isPenMode);
    document.getElementById('lobby-half-len').classList.toggle('hidden', isPenMode);

    // Render Home & Away cards
    for (let i = 0; i < 2; i++) {
      const slot = state.slots[i];
      const card = document.getElementById(`lobby-slot-${i}`);
      if (slot) {
        card.classList.add('occupied');
        card.querySelector('.slot-status').textContent = slot.ready ? 'READY' : 'PICKING TEAM';
        card.querySelector('.slot-status').className = `slot-status ${slot.ready ? 'ready' : ''}`;
        card.querySelector('.slot-player').textContent = `${slot.playerName}${i === this.mySlot ? ' (You)' : ''}`;
        card.querySelector('.slot-team').textContent = `${slot.team.name} (${slot.team.shortName})`;
        card.querySelector('.slot-kit-bar').style.background = `linear-gradient(90deg, ${slot.team.primaryColor}, ${slot.team.secondaryColor})`;
        const starNames = slot.team.roster.filter((p) => p.role === 'FWD' || p.role === 'MID').slice(0, 5).map((p) => p.name).join(', ');
        card.querySelector('.slot-squad').textContent = `Star Players: ${starNames}...`;
      } else {
        card.classList.remove('occupied');
        card.querySelector('.slot-status').textContent = 'WAITING';
        card.querySelector('.slot-status').className = 'slot-status waiting';
        card.querySelector('.slot-player').textContent = 'Waiting for Office Colleague...';
        card.querySelector('.slot-team').textContent = 'Share Wi-Fi link & Room Code above';
        card.querySelector('.slot-kit-bar').style.background = '#334155';
        card.querySelector('.slot-squad').textContent = 'Or Host can Kick Off now vs AI';
      }
    }

    const mySlotObj = state.slots[this.mySlot];
    const readyBtn = document.getElementById('btn-lobby-ready');
    readyBtn.textContent = mySlotObj?.ready ? 'Cancel Ready' : 'I’m Ready!';
    readyBtn.classList.toggle('btn-secondary', Boolean(mySlotObj?.ready));
    readyBtn.classList.toggle('btn-primary', !mySlotObj?.ready);

    const startBtn = document.getElementById('btn-lobby-start');
    startBtn.classList.toggle('hidden', !isHost);
    const hasGuest = Boolean(state.slots[1]);
    if (isPenMode) {
      startBtn.textContent = hasGuest ? '🎯 Kick Off 1v1 Penalties!' : '🎯 Start Solo Penalties vs AI';
    } else {
      startBtn.textContent = hasGuest ? 'Kick Off 1v1 Match!' : 'Start Solo vs AI';
    }
  }

  _copyInviteLink() {
    const url = `${this._getPrimaryShareUrl()}/?room=${this.roomCode}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        () => this._showToast('Copied Invite Link! Paste it in Teams / Slack / WhatsApp.'),
        () => this._showToast(`Share: ${url}`)
      );
    } else {
      this._showToast(`Share: ${url}`);
    }
  }

  _startInputStream() {
    this._stopInputStream();
    this.inputSendInterval = setInterval(() => {
      if (this.mode !== 'MULTIPLAYER') return;
      const inp = this.input.poll();
      this._sendWs({ type: 'input', input: inp });
    }, 1000 / 30);
  }

  _stopInputStream() {
    if (this.inputSendInterval) {
      clearInterval(this.inputSendInterval);
      this.inputSendInterval = null;
    }
  }

  // === IN-GAME ACTIONS ===
  togglePause() {
    if (this.mode === 'SOLO' && this.localEngine && this.localEngine.phase !== 'FULLTIME') {
      this.localEngine.setPaused(!this.localEngine.paused);
      document.getElementById('modal-pause').classList.toggle('hidden', !this.localEngine.paused);
      this.input.setEnabled(!this.localEngine.paused);
      this.mobileTouch.setMatchActive(!this.localEngine.paused);
    } else if (this.mode === 'MULTIPLAYER') {
      this._sendWs({ type: 'toggle_pause' });
    }
  }

  _onCycleCamera() {
    const label = this.renderer.cycleCamera();
    document.getElementById('btn-hud-cam').textContent = `🎥 ${label}`;
    this.hud.showSetPiece(`Camera: ${label}`);
  }

  _onToggleMute() {
    const muted = this.audio.toggleMute();
    document.getElementById('btn-hud-mute').textContent = muted ? '🔇 Muted' : '🔊 Sound';
  }

  triggerRematch() {
    document.getElementById('modal-fulltime').classList.add('hidden');
    if (this.mode === 'SOLO') {
      if (this.soloGameMode === 'penalty') this.startSoloPenalty();
      else this.startSoloMatch();
    } else if (this.mode === 'MULTIPLAYER') {
      if (this.mySlot === 0) {
        this._sendWs({ type: 'rematch' });
      } else {
        this._showToast('Waiting for Host to start rematch...');
      }
    }
  }

  leaveToMenu() {
    this.input.setEnabled(false);
    this.mobileTouch.setMatchActive(false);
    this._closeWs();
    this.mode = 'MENU';
    this.roomCode = null;
    this.roomState = null;
    this._showScreen('screen-menu');
    this._startMenuBackgroundDemo();
  }

  _handleEvents(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.events)) return;
    for (const ev of snapshot.events) {
      if (ev.seq <= this.processedEventSeq) continue;
      this.processedEventSeq = ev.seq;

      if (ev.type === 'whistle') {
        this.audio.playWhistle(ev.kind);
      } else if (ev.type === 'kick') {
        this.audio.playKick(ev.power, ev.kind);
        if (typeof this.renderer.spawnTurfSpray === 'function' && ev.x !== undefined) {
          this.renderer.spawnTurfSpray(ev.x, ev.z, ev.kind === 'shoot' || ev.kind === 'finesse' ? 14 : 7, ev.power || 0.5);
        }
        if (ev.kind === 'shoot' && ev.power > 0.72) {
          this.renderer.triggerCameraShake(0.32);
        }
      } else if (ev.type === 'touch') {
        this.audio.playTouch();
      } else if (ev.type === 'bounce') {
        this.audio.playBounce(ev.impact);
        if (typeof this.renderer.spawnTurfSpray === 'function' && ev.x !== undefined && ev.impact > 3.5) {
          this.renderer.spawnTurfSpray(ev.x, ev.z, 6, 0.35);
        }
      } else if (ev.type === 'net') {
        this.audio.playNetSwish(ev.speed);
      } else if (ev.type === 'ooh') {
        this.audio.playCrowdOoh(ev.intensity);
      } else if (ev.type === 'tackle') {
        this.audio.playTackle(Boolean(ev.isSlide));
        if (typeof this.renderer.spawnTurfSpray === 'function' && ev.x !== undefined) {
          this.renderer.spawnTurfSpray(ev.x, ev.z, ev.isSlide ? 18 : 8, ev.isSlide ? 0.85 : 0.45);
        }
      } else if (ev.type === 'save') {
        this.audio.playSave();
        this.renderer.triggerCameraShake(0.28);
      } else if (ev.type === 'post') {
        this.audio.playPostClang();
        this.renderer.triggerCameraShake(0.5);
      } else if (ev.type === 'goal') {
        this.audio.playGoalRoar();
        const teamColor = snapshot.teams[ev.team]?.primaryColor || '#00f5a0';
        this.renderer.triggerGoalFlash(ev.teamName, teamColor);
        this.hud.showGoalBanner(ev, teamColor);
      } else if (ev.type === 'commentary') {
        this.hud.showCommentary(ev.text);
      } else if (ev.type === 'setpiece') {
        this.hud.showSetPiece(ev.label);
      }
    }
  }

  _showFulltimeModal(snap) {
    const eyebrow = document.querySelector('#modal-fulltime .ft-eyebrow');
    if (eyebrow) {
      eyebrow.textContent = snap.mode === 'penalty' ? 'PENALTY SHOOTOUT RESULT' : 'FULL TIME';
    }
    document.getElementById('ft-home-name').textContent = snap.teams[0].name;
    document.getElementById('ft-away-name').textContent = snap.teams[1].name;
    document.getElementById('ft-score').textContent = `${snap.score[0]} - ${snap.score[1]}`;

    const rows =
      snap.mode === 'penalty'
        ? [
            ['Penalties Scored', snap.score[0], snap.score[1]],
            ['Penalties Taken', snap.stats.shots[0], snap.stats.shots[1]],
            ['Shots on Target', snap.stats.shotsOnTarget[0], snap.stats.shotsOnTarget[1]],
            ['Goalkeeper Saves', snap.stats.passes[0], snap.stats.passes[1]],
            ['Wide / Woodwork', snap.stats.tackles[0], snap.stats.tackles[1]],
          ]
        : [
            ['Possession', `${snap.stats.possession[0]}%`, `${snap.stats.possession[1]}%`],
            ['Total Shots', snap.stats.shots[0], snap.stats.shots[1]],
            ['Shots on Target', snap.stats.shotsOnTarget[0], snap.stats.shotsOnTarget[1]],
            ['Passes Completed', snap.stats.passes[0], snap.stats.passes[1]],
            ['Tackles Won', snap.stats.tackles[0], snap.stats.tackles[1]],
          ];
    const container = document.getElementById('ft-stats-rows');
    container.innerHTML = rows
      .map(
        ([label, v0, v1]) =>
          `<div class="stat-row"><span class="stat-val">${v0}</span><span class="stat-lbl">${label}</span><span class="stat-val">${v1}</span></div>`
      )
      .join('');

    const rematchBtn = document.getElementById('btn-rematch');
    rematchBtn.textContent = this.mode === 'MULTIPLAYER' && this.mySlot !== 0 ? 'Waiting for Host...' : 'Play Rematch';
    rematchBtn.disabled = this.mode === 'MULTIPLAYER' && this.mySlot !== 0;

    document.getElementById('modal-fulltime').classList.remove('hidden');
  }

  _mainLoop(ts) {
    const dt = Math.min(0.05, (ts - this._lastFrameTime) / 1000);
    this._lastFrameTime = ts;

    if (this.mode === 'MENU' || this.mode === 'LOBBY') {
      if (this.localEngine) {
        this.localEngine.step(dt);
        if (this.localEngine.phase === 'FULLTIME') this._startMenuBackgroundDemo();
        this.latestSnapshot = this.localEngine.getSnapshot(false);
        this.renderer.renderSnapshot(this.latestSnapshot, dt, false);
      }
    } else if (this.mode === 'SOLO') {
      if (this.localEngine) {
        const inp = this.input.poll();
        this.localEngine.setTeamInput(0, inp);
        this.localEngine.step(dt);
        this.latestSnapshot =
          this.soloGameMode === 'penalty'
            ? this.localEngine.getSnapshot(true, 0)
            : this.localEngine.getSnapshot(true);
        this._handleEvents(this.latestSnapshot);

        if (this.latestSnapshot.phase === 'FULLTIME' && !this.fulltimeShown) {
          this.fulltimeShown = true;
          this.input.setEnabled(false);
          this.mobileTouch.setMatchActive(false);
          this._showFulltimeModal(this.latestSnapshot);
        }

        const boxExcite = Math.max(0, (Math.abs(this.latestSnapshot.ball.x) - this.latestSnapshot.pitch.length * 0.25) / (this.latestSnapshot.pitch.length * 0.25));
        this.audio.updateCrowdExcitement(boxExcite);
        this.hud.update(this.latestSnapshot, 0);
        this.mobileTouch.updateContext(this.latestSnapshot, 0);
        this.renderer.renderSnapshot(this.latestSnapshot, dt, false);
      }
    } else if (this.mode === 'MULTIPLAYER') {
      if (this.latestSnapshot) {
        const boxExcite = Math.max(0, (Math.abs(this.latestSnapshot.ball.x) - this.latestSnapshot.pitch.length * 0.25) / (this.latestSnapshot.pitch.length * 0.25));
        this.audio.updateCrowdExcitement(boxExcite);
        this.hud.update(this.latestSnapshot, this.mySlot);
        this.mobileTouch.updateContext(this.latestSnapshot, this.mySlot);
        this.renderer.renderSnapshot(this.latestSnapshot, dt, true);
      }
    }

    requestAnimationFrame((nextTs) => this._mainLoop(nextTs));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.officeFC = new OfficeFCApp();
});
