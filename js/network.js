// 纯前端 WebRTC P2P 多人房间客户端（基于 PeerJS，可直接部署到 GitHub Pages 跨网联机）
import { Peer } from 'peerjs';

const RANDOM_NAMES = [
  '银月游侠', '赤焰法师', '铁须矮人', '暗影盗贼',
  '圣光牧师', '苍穹吟游', '翡翠德鲁伊', '星辰术士',
];

const PLAYER_COLORS = [
  '#e6c37a', '#6ec6ff', '#ff7b89', '#6ee7a8',
  '#c49bff', '#ffa85c', '#5ce1e6', '#f49ac2',
];

const PEER_PREFIX = 'arcane-dice-trpg-v1-';

const PEER_CONFIG = {
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  },
};

function sanitizeRoomId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
  return cleaned;
}

function getOrCreateProfile() {
  let tabProfile = null;
  try {
    tabProfile = JSON.parse(sessionStorage.getItem('arcane_dice_tab_profile') || 'null');
  } catch {}
  if (tabProfile && tabProfile.clientId && tabProfile.name) {
    return tabProfile;
  }

  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem('arcane_dice_profile') || 'null');
  } catch {}

  const profile = {
    clientId: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: saved?.name || RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)],
    color: saved?.color || PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)],
  };
  try {
    sessionStorage.setItem('arcane_dice_tab_profile', JSON.stringify(profile));
    localStorage.setItem('arcane_dice_profile', JSON.stringify({ name: profile.name, color: profile.color }));
  } catch {}
  return profile;
}

export class RoomClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.profile = getOrCreateProfile();
    this.roomId = this._getInitialRoomId();
    this.peer = null;
    this.role = 'connecting'; // 'host' | 'guest' | 'connecting' | 'offline'
    this.connected = false;
    this.roster = [];
    this.roomHistory = [];
    // Host 端维护成员连接表：peerId -> { conn, clientId, name, color }
    this.guestConns = new Map();
    // Guest 端维护到房主的连接
    this.hostConn = null;
    this._connectSeq = 0;
  }

  _getInitialRoomId() {
    const urlParams = new URLSearchParams(window.location.search);
    const fromUrl = sanitizeRoomId(urlParams.get('room'));
    return fromUrl || RoomClient.generateRoomCode();
  }

  init() {
    this.connect(this.roomId);
  }

  _cleanupPeer() {
    for (const entry of this.guestConns.values()) {
      try { entry.conn.close(); } catch {}
    }
    this.guestConns.clear();
    if (this.hostConn) {
      try { this.hostConn.close(); } catch {}
      this.hostConn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.connected = false;
    this.role = 'offline';
  }

  connect(roomId) {
    const seq = ++this._connectSeq;
    this._cleanupPeer();

    this.roomId = sanitizeRoomId(roomId) || RoomClient.generateRoomCode();
    this.roomHistory = [];
    this.role = 'connecting';

    // 同步地址栏 ?room= 参数，方便直接复制分享
    const url = new URL(window.location.href);
    url.searchParams.set('room', this.roomId);
    window.history.replaceState({}, '', url.toString());

    this.handlers.onStatusChange?.(false, this.roomId, 'connecting');
    this._tryHostOrJoin(this.roomId, seq);
  }

  _tryHostOrJoin(roomId, seq) {
    const hostPeerId = `${PEER_PREFIX}${roomId}`;
    const peer = new Peer(hostPeerId, PEER_CONFIG);
    this.peer = peer;

    let switchedToGuest = false;

    peer.on('open', () => {
      if (seq !== this._connectSeq) return;
      this.role = 'host';
      this.connected = true;
      this._rebuildHostRoster();
      this.handlers.onStatusChange?.(true, this.roomId, 'host');
      this.handlers.onWelcome?.({
        roomId: this.roomId,
        role: 'host',
        roster: this.roster,
        history: this.roomHistory,
      });
    });

    peer.on('connection', (conn) => {
      if (seq !== this._connectSeq || this.role !== 'host') return;
      this._setupHostSideConnection(conn);
    });

    peer.on('error', (err) => {
      if (seq !== this._connectSeq) return;
      if (err?.type === 'unavailable-id' && !switchedToGuest) {
        // 房间已存在 -> 自动切换为成员模式连入房主
        switchedToGuest = true;
        try { peer.destroy(); } catch {}
        this._joinAsGuest(roomId, hostPeerId, seq);
        return;
      }
      this.connected = false;
      this.role = 'offline';
      this.handlers.onStatusChange?.(false, this.roomId, 'offline');
      this.handlers.onSystem?.({ text: `联机信号异常：${err?.type || '请稍后重试'}` });
    });

    peer.on('disconnected', () => {
      if (seq !== this._connectSeq || switchedToGuest) return;
      // 尝试重连信令服务器以继续接收新成员
      try { peer.reconnect(); } catch {}
    });
  }

  _joinAsGuest(roomId, hostPeerId, seq) {
    const peer = new Peer(undefined, PEER_CONFIG);
    this.peer = peer;

    peer.on('open', () => {
      if (seq !== this._connectSeq) return;
      const conn = peer.connect(hostPeerId, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        if (seq !== this._connectSeq) return;
        this.role = 'guest';
        this.connected = true;
        this.handlers.onStatusChange?.(true, this.roomId, 'guest');
        conn.send({
          type: 'hello',
          clientId: this.profile.clientId,
          name: this.profile.name,
          color: this.profile.color,
        });
      });

      conn.on('data', (msg) => {
        if (seq !== this._connectSeq || !msg || typeof msg !== 'object') return;
        this._handleGuestMessage(msg);
      });

      conn.on('close', () => {
        if (seq !== this._connectSeq) return;
        this.connected = false;
        this.role = 'offline';
        this.handlers.onStatusChange?.(false, this.roomId, 'offline');
        this.handlers.onSystem?.({ text: '房主已离开房间，可点击「加入」重新接管房间' });
      });

      conn.on('error', () => {
        if (seq !== this._connectSeq) return;
        this.connected = false;
        this.role = 'offline';
        this.handlers.onStatusChange?.(false, this.roomId, 'offline');
      });
    });

    peer.on('error', (err) => {
      if (seq !== this._connectSeq) return;
      this.connected = false;
      this.role = 'offline';
      this.handlers.onStatusChange?.(false, this.roomId, 'offline');
      this.handlers.onSystem?.({ text: `加入房间失败：${err?.type || '连接超时'}` });
    });
  }

  _setupHostSideConnection(conn) {
    const peerId = conn.peer;

    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'hello') {
        const entry = {
          conn,
          clientId: String(msg.clientId || peerId).slice(0, 40),
          name: String(msg.name || '冒险者').trim().slice(0, 20) || '冒险者',
          color: /^#[0-9a-fA-F]{6}$/.test(msg.color) ? msg.color : '#6ec6ff',
          role: 'guest',
        };
        this.guestConns.set(peerId, entry);
        this._rebuildHostRoster();

        // 给新成员发初始化快照
        conn.send({
          type: 'welcome',
          roomId: this.roomId,
          roster: this.roster,
          history: this.roomHistory,
        });

        // 广播给其他成员并通知房主自己
        this._broadcastFromHost({ type: 'roster', roster: this.roster }, peerId);
        this._broadcastFromHost({ type: 'system', text: `${entry.name} 加入了房间` }, peerId);
        this.handlers.onRoster?.(this.roster);
        this.handlers.onSystem?.({ text: `${entry.name} 加入了房间` });
        return;
      }

      const sender = this.guestConns.get(peerId);
      if (!sender) return;

      if (msg.type === 'profile') {
        sender.name = String(msg.name || sender.name).trim().slice(0, 20) || sender.name;
        if (/^#[0-9a-fA-F]{6}$/.test(msg.color)) sender.color = msg.color;
        this._rebuildHostRoster();
        this._broadcastFromHost({ type: 'roster', roster: this.roster });
        this.handlers.onRoster?.(this.roster);
        return;
      }

      if (msg.type === 'roll_start') {
        const isSecret = Boolean(msg.isSecret);
        const payload = {
          type: 'roll_start',
          rollId: String(msg.rollId || ''),
          clientId: sender.clientId,
          playerName: sender.name,
          playerColor: sender.color,
          isSecret,
          expr: isSecret ? '' : String(msg.expr || '').slice(0, 80),
          throwVector: isSecret ? null : (msg.throwVector || null),
          initialStates: isSecret ? null : (Array.isArray(msg.initialStates) ? msg.initialStates.slice(0, 24) : null),
        };
        this._broadcastFromHost(payload, peerId);
        this.handlers.onRemoteRollStart?.(payload);
        return;
      }

      if (msg.type === 'roll_result' && msg.record) {
        const record = {
          ...msg.record,
          clientId: sender.clientId,
          playerName: sender.name,
          playerColor: sender.color,
        };
        this.roomHistory.unshift(record);
        if (this.roomHistory.length > 30) this.roomHistory.pop();

        this._broadcastFromHost({ type: 'roll_result', record }, peerId);
        this.handlers.onRemoteRollResult?.(record);
        return;
      }

      if (msg.type === 'reveal_secret' && msg.record) {
        const record = {
          ...msg.record,
          clientId: sender.clientId,
          playerName: sender.name,
          playerColor: sender.color,
          isSecret: false,
          wasSecret: true,
        };
        const idx = this.roomHistory.findIndex((h) => h.rollId && h.rollId === record.rollId);
        if (idx >= 0) this.roomHistory[idx] = record;
        else this.roomHistory.unshift(record);

        this._broadcastFromHost({ type: 'reveal_secret', record }, peerId);
        this.handlers.onSecretRevealed?.(record);
      }
    });

    const handleLeave = () => {
      const leaving = this.guestConns.get(peerId);
      if (!leaving) return;
      this.guestConns.delete(peerId);
      this._rebuildHostRoster();
      this._broadcastFromHost({ type: 'roster', roster: this.roster });
      this._broadcastFromHost({ type: 'system', text: `${leaving.name} 离开了房间` });
      this.handlers.onRoster?.(this.roster);
      this.handlers.onSystem?.({ text: `${leaving.name} 离开了房间` });
    };

    conn.on('close', handleLeave);
    conn.on('error', handleLeave);
  }

  _handleGuestMessage(msg) {
    if (msg.type === 'welcome') {
      this.roster = msg.roster || [];
      this.handlers.onWelcome?.({
        roomId: this.roomId,
        role: 'guest',
        roster: this.roster,
        history: msg.history || [],
      });
    } else if (msg.type === 'roster') {
      this.roster = msg.roster || [];
      this.handlers.onRoster?.(this.roster);
    } else if (msg.type === 'system') {
      this.handlers.onSystem?.({ text: msg.text });
    } else if (msg.type === 'roll_start') {
      this.handlers.onRemoteRollStart?.(msg);
    } else if (msg.type === 'roll_result') {
      this.handlers.onRemoteRollResult?.(msg.record);
    } else if (msg.type === 'reveal_secret') {
      this.handlers.onSecretRevealed?.(msg.record);
    }
  }

  _rebuildHostRoster() {
    const list = [
      {
        clientId: this.profile.clientId,
        name: this.profile.name,
        color: this.profile.color,
        role: 'host',
      },
    ];
    for (const g of this.guestConns.values()) {
      list.push({
        clientId: g.clientId,
        name: g.name,
        color: g.color,
        role: 'guest',
      });
    }
    this.roster = list;
  }

  _broadcastFromHost(payload, excludePeerId = null) {
    for (const [pid, entry] of this.guestConns.entries()) {
      if (excludePeerId && pid === excludePeerId) continue;
      if (entry.conn?.open) {
        try { entry.conn.send(payload); } catch {}
      }
    }
  }

  async updateProfile(name, color) {
    const cleanName = String(name || '').trim().slice(0, 20) || this.profile.name;
    const cleanColor = color || this.profile.color;
    this.profile.name = cleanName;
    this.profile.color = cleanColor;
    try {
      sessionStorage.setItem('arcane_dice_tab_profile', JSON.stringify(this.profile));
      localStorage.setItem('arcane_dice_profile', JSON.stringify({ name: cleanName, color: cleanColor }));
    } catch {}

    if (this.role === 'host') {
      this._rebuildHostRoster();
      this._broadcastFromHost({ type: 'roster', roster: this.roster });
      this.handlers.onRoster?.(this.roster);
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({
        type: 'profile',
        name: this.profile.name,
        color: this.profile.color,
      });
    }
  }

  broadcastRollStart(rollId, expr, throwVector, initialStates = null, isSecret = false) {
    if (!this.connected) return;
    const payload = {
      type: 'roll_start',
      rollId,
      clientId: this.profile.clientId,
      playerName: this.profile.name,
      playerColor: this.profile.color,
      isSecret: Boolean(isSecret),
      expr: isSecret ? '' : expr,
      throwVector: isSecret ? null : throwVector,
      initialStates: isSecret ? null : initialStates,
    };
    if (this.role === 'host') {
      this._broadcastFromHost(payload);
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send(payload);
    }
  }

  broadcastRollResult(record) {
    if (!this.connected) return;
    const fullRecord = {
      ...record,
      clientId: this.profile.clientId,
      playerName: this.profile.name,
      playerColor: this.profile.color,
    };

    if (this.role === 'host') {
      this.roomHistory.unshift(fullRecord);
      if (this.roomHistory.length > 30) this.roomHistory.pop();
      this._broadcastFromHost({ type: 'roll_result', record: fullRecord });
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'roll_result', record: fullRecord });
    }
  }

  broadcastRevealSecret(record) {
    if (!this.connected) return;
    const revealed = {
      ...record,
      clientId: this.profile.clientId,
      playerName: this.profile.name,
      playerColor: this.profile.color,
      isSecret: false,
      wasSecret: true,
    };
    if (this.role === 'host') {
      const idx = this.roomHistory.findIndex((h) => h.rollId && h.rollId === revealed.rollId);
      if (idx >= 0) this.roomHistory[idx] = revealed;
      this._broadcastFromHost({ type: 'reveal_secret', record: revealed });
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'reveal_secret', record: revealed });
    }
  }

  getShareUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('room', this.roomId);
    return url.toString();
  }

  static generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  static get colors() {
    return PLAYER_COLORS;
  }
}
