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
    iceCandidatePoolSize: 4,
    iceServers: [
      // 国内可直连 STUN（无代理优先秒通）
      { urls: 'stun:stun.qq.com:3478' },
      { urls: 'stun:stun.miwifi.com:3478' },
      { urls: 'stun:stun.chat.bilibili.com:3478' },
      // 国际高可用 STUN
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
      // 公共 TURN 中继（兜底手机 4G/5G 与对称型 NAT）
      {
        urls: [
          'turn:openrelay.metered.ca:80',
          'turn:openrelay.metered.ca:443',
          'turn:openrelay.metered.ca:443?transport=tcp',
        ],
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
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
    this.role = 'connecting'; // 'host' | 'guest' | 'connecting' | 'offline' (网络层)
    this.kpClientId = this.profile.clientId; // 业务层 KP（房主）ID，可自由转让不断连
    this.tableLocked = false;
    this.connected = false;
    this.roster = [];
    this.roomHistory = [];
    // Host 端维护成员连接表：peerId -> { conn, clientId, name, color }
    this.guestConns = new Map();
    // Guest 端维护到房主的连接
    this.hostConn = null;
    this._connectSeq = 0;
    this._connectTimer = null;
    this._retryCount = 0;
  }

  get isKP() {
    return this.kpClientId === this.profile.clientId;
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
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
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
    this._retryCount = 0;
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
      this.kpClientId = this.profile.clientId;
      this.tableLocked = false;
      this.connected = true;
      this._rebuildHostRoster();
      this.handlers.onStatusChange?.(true, this.roomId, 'host');
      this.handlers.onWelcome?.({
        roomId: this.roomId,
        role: 'host',
        kpClientId: this.kpClientId,
        tableLocked: this.tableLocked,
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

    const scheduleRetry = (reason) => {
      if (seq !== this._connectSeq) return;
      if (this._connectTimer) {
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
      }
      if (this._retryCount < 2) {
        this._retryCount += 1;
        this.handlers.onStatusChange?.(false, this.roomId, 'connecting');
        this.handlers.onSystem?.({ text: `${reason}，正在自动重试 (${this._retryCount}/2)...` });
        try { peer.destroy(); } catch {}
        this._connectTimer = setTimeout(() => {
          if (seq === this._connectSeq) {
            this._joinAsGuest(roomId, hostPeerId, seq);
          }
        }, 1200);
      } else {
        this.connected = false;
        this.role = 'offline';
        this.handlers.onStatusChange?.(false, this.roomId, 'offline');
        this.handlers.onSystem?.({ text: '连接超时：可点房间面板「重连」或切换 Wi-Fi/流量再试' });
      }
    };

    // 9 秒握手超时自动重试，避免弱网/对称 NAT 无限卡死
    this._connectTimer = setTimeout(() => {
      if (seq === this._connectSeq && !this.connected) {
        scheduleRetry('P2P 握手超时');
      }
    }, 9000);

    peer.on('open', () => {
      if (seq !== this._connectSeq) return;
      const conn = peer.connect(hostPeerId, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        if (seq !== this._connectSeq) return;
        if (this._connectTimer) {
          clearTimeout(this._connectTimer);
          this._connectTimer = null;
        }
        this._retryCount = 0;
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
        this.handlers.onSystem?.({ text: '房主已离开或连接断开，可点击「重连」重试' });
      });

      conn.on('error', () => {
        if (seq !== this._connectSeq) return;
        if (!this.connected) {
          scheduleRetry('通道握手失败');
        } else {
          this.connected = false;
          this.role = 'offline';
          this.handlers.onStatusChange?.(false, this.roomId, 'offline');
        }
      });
    });

    peer.on('error', (err) => {
      if (seq !== this._connectSeq) return;
      if (!this.connected) {
        scheduleRetry(`信号异常(${err?.type || 'network'})`);
      } else {
        this.connected = false;
        this.role = 'offline';
        this.handlers.onStatusChange?.(false, this.roomId, 'offline');
      }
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
          kpClientId: this.kpClientId,
          tableLocked: this.tableLocked,
          roster: this.roster,
          history: this.roomHistory,
        });

        // 广播给其他成员并通知房主自己
        this._broadcastFromHost({ type: 'roster', roster: this.roster, kpClientId: this.kpClientId }, peerId);
        this._broadcastFromHost({ type: 'system', text: `${entry.name} 加入了房间` }, peerId);
        this.handlers.onRoster?.(this.roster, this.kpClientId);
        this.handlers.onSystem?.({ text: `${entry.name} 加入了房间` });
        return;
      }

      const sender = this.guestConns.get(peerId);
      if (!sender) return;

      if (msg.type === 'profile') {
        sender.name = String(msg.name || sender.name).trim().slice(0, 20) || sender.name;
        if (/^#[0-9a-fA-F]{6}$/.test(msg.color)) sender.color = msg.color;
        this._rebuildHostRoster();
        this._broadcastFromHost({ type: 'roster', roster: this.roster, kpClientId: this.kpClientId });
        this.handlers.onRoster?.(this.roster, this.kpClientId);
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
        const publicRecord = {
          ...msg.record,
          clientId: sender.clientId,
          playerName: sender.name,
          playerColor: sender.color,
        };
        const kpRecord = msg.kpRecord
          ? {
              ...msg.kpRecord,
              clientId: sender.clientId,
              playerName: sender.name,
              playerColor: sender.color,
              isSecret: true,
              kpSpyView: true,
            }
          : null;

        this.roomHistory.unshift(publicRecord);
        if (this.roomHistory.length > 30) this.roomHistory.pop();

        // 若为玩家暗骰，仅向当前 KP 发送真实点数，其他玩家只收脱敏暗骰包
        for (const [pid, target] of this.guestConns.entries()) {
          if (pid === peerId || !target.conn?.open) continue;
          const payloadRec = kpRecord && target.clientId === this.kpClientId ? kpRecord : publicRecord;
          try { target.conn.send({ type: 'roll_result', record: payloadRec }); } catch {}
        }

        const localRec = kpRecord && this.profile.clientId === this.kpClientId ? kpRecord : publicRecord;
        this.handlers.onRemoteRollResult?.(localRec);
        return;
      }

      if (msg.type === 'reveal_secret' && msg.record) {
        const record = {
          ...msg.record,
          isSecret: false,
          wasSecret: true,
          kpSpyView: false,
        };
        const idx = this.roomHistory.findIndex((h) => h.rollId && h.rollId === record.rollId);
        if (idx >= 0) this.roomHistory[idx] = record;
        else this.roomHistory.unshift(record);

        this._broadcastFromHost({ type: 'reveal_secret', record }, peerId);
        this.handlers.onSecretRevealed?.(record);
        return;
      }

      // KP 专属指令转发（校验发送者必须是当前 KP）
      if (sender.clientId === this.kpClientId) {
        if (msg.type === 'transfer_kp' && msg.targetClientId) {
          this._applyTransferKpOnHost(msg.targetClientId, sender.name);
        } else if (msg.type === 'kp_prompt') {
          const payload = {
            type: 'kp_prompt',
            title: String(msg.title || '检定').slice(0, 24),
            expr: String(msg.expr || '1d20').slice(0, 40),
            kpName: sender.name,
          };
          this._broadcastFromHost(payload, peerId);
          this.handlers.onKpPrompt?.(payload);
        } else if (msg.type === 'kp_lock') {
          this.tableLocked = Boolean(msg.locked);
          const payload = { type: 'kp_lock', locked: this.tableLocked, kpName: sender.name };
          this._broadcastFromHost(payload, peerId);
          this.handlers.onTableLockChange?.(payload);
        } else if (msg.type === 'kp_clear_table') {
          this._broadcastFromHost({ type: 'kp_clear_table', kpName: sender.name }, peerId);
          this.handlers.onKpClearTable?.(sender.name);
        } else if (msg.type === 'kp_clear_history') {
          this.roomHistory = [];
          this._broadcastFromHost({ type: 'kp_clear_history', kpName: sender.name }, peerId);
          this.handlers.onKpClearHistory?.(sender.name);
        }
      }
    });

    const handleLeave = () => {
      const leaving = this.guestConns.get(peerId);
      if (!leaving) return;
      this.guestConns.delete(peerId);
      // 若离开的是当前 KP，自动把 KP 移交回网络房主
      if (leaving.clientId === this.kpClientId) {
        this.kpClientId = this.profile.clientId;
        this._broadcastFromHost({ type: 'system', text: `KP ${leaving.name} 离开，KP 权限已交由 ${this.profile.name}` });
        this.handlers.onSystem?.({ text: `KP ${leaving.name} 离开，你已接任 KP` });
      }
      this._rebuildHostRoster();
      this._broadcastFromHost({ type: 'roster', roster: this.roster, kpClientId: this.kpClientId });
      this._broadcastFromHost({ type: 'system', text: `${leaving.name} 离开了房间` });
      this.handlers.onRoster?.(this.roster, this.kpClientId);
      this.handlers.onSystem?.({ text: `${leaving.name} 离开了房间` });
    };

    conn.on('close', handleLeave);
    conn.on('error', handleLeave);
  }

  _applyTransferKpOnHost(targetClientId, fromName) {
    const targetMember = this.roster.find((m) => m.clientId === targetClientId);
    if (!targetMember) return;
    this.kpClientId = targetClientId;
    this._rebuildHostRoster();
    const notice = `👑 ${fromName} 已将 KP（房主）转让给 ${targetMember.name}`;
    this._broadcastFromHost({ type: 'roster', roster: this.roster, kpClientId: this.kpClientId });
    this._broadcastFromHost({ type: 'system', text: notice });
    this.handlers.onRoster?.(this.roster, this.kpClientId);
    this.handlers.onSystem?.({ text: notice });
  }

  _handleGuestMessage(msg) {
    if (msg.type === 'welcome') {
      this.kpClientId = msg.kpClientId || this.kpClientId;
      this.tableLocked = Boolean(msg.tableLocked);
      this.roster = msg.roster || [];
      this.handlers.onWelcome?.({
        roomId: this.roomId,
        role: 'guest',
        kpClientId: this.kpClientId,
        tableLocked: this.tableLocked,
        roster: this.roster,
        history: msg.history || [],
      });
    } else if (msg.type === 'roster') {
      if (msg.kpClientId) this.kpClientId = msg.kpClientId;
      this.roster = msg.roster || [];
      this.handlers.onRoster?.(this.roster, this.kpClientId);
    } else if (msg.type === 'system') {
      this.handlers.onSystem?.({ text: msg.text });
    } else if (msg.type === 'roll_start') {
      this.handlers.onRemoteRollStart?.(msg);
    } else if (msg.type === 'roll_result') {
      this.handlers.onRemoteRollResult?.(msg.record);
    } else if (msg.type === 'reveal_secret') {
      this.handlers.onSecretRevealed?.(msg.record);
    } else if (msg.type === 'kp_prompt') {
      this.handlers.onKpPrompt?.(msg);
    } else if (msg.type === 'kp_lock') {
      this.tableLocked = Boolean(msg.locked);
      this.handlers.onTableLockChange?.(msg);
    } else if (msg.type === 'kp_clear_table') {
      this.handlers.onKpClearTable?.(msg.kpName);
    } else if (msg.type === 'kp_clear_history') {
      this.handlers.onKpClearHistory?.(msg.kpName);
    }
  }

  _rebuildHostRoster() {
    const list = [
      {
        clientId: this.profile.clientId,
        name: this.profile.name,
        color: this.profile.color,
        isKP: this.profile.clientId === this.kpClientId,
      },
    ];
    for (const g of this.guestConns.values()) {
      list.push({
        clientId: g.clientId,
        name: g.name,
        color: g.color,
        isKP: g.clientId === this.kpClientId,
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

  broadcastRollResult(record, kpRecord = null) {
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

      for (const entry of this.guestConns.values()) {
        if (!entry.conn?.open) continue;
        const payloadRec = kpRecord && entry.clientId === this.kpClientId
          ? { ...kpRecord, isSecret: true, kpSpyView: true }
          : fullRecord;
        try { entry.conn.send({ type: 'roll_result', record: payloadRec }); } catch {}
      }
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'roll_result', record: fullRecord, kpRecord });
    }
  }

  transferKP(targetClientId) {
    if (!this.connected || !this.isKP || targetClientId === this.profile.clientId) return;
    if (this.role === 'host') {
      this._applyTransferKpOnHost(targetClientId, this.profile.name);
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'transfer_kp', targetClientId });
    }
  }

  sendKpPrompt(title, expr) {
    if (!this.connected || !this.isKP) return;
    const payload = {
      type: 'kp_prompt',
      title: String(title || '检定').slice(0, 24),
      expr: String(expr || '1d20').slice(0, 40),
      kpName: this.profile.name,
    };
    if (this.role === 'host') {
      this._broadcastFromHost(payload);
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send(payload);
    }
  }

  setTableLocked(locked) {
    if (!this.connected || !this.isKP) return;
    this.tableLocked = Boolean(locked);
    const payload = { type: 'kp_lock', locked: this.tableLocked, kpName: this.profile.name };
    if (this.role === 'host') {
      this._broadcastFromHost(payload);
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send(payload);
    }
    this.handlers.onTableLockChange?.(payload);
  }

  kpClearTable() {
    if (!this.connected || !this.isKP) return;
    if (this.role === 'host') {
      this._broadcastFromHost({ type: 'kp_clear_table', kpName: this.profile.name });
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'kp_clear_table' });
    }
    this.handlers.onKpClearTable?.(this.profile.name);
  }

  kpClearHistory() {
    if (!this.connected || !this.isKP) return;
    if (this.role === 'host') {
      this.roomHistory = [];
      this._broadcastFromHost({ type: 'kp_clear_history', kpName: this.profile.name });
    } else if (this.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'kp_clear_history' });
    }
    this.handlers.onKpClearHistory?.(this.profile.name);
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

  leave() {
    this._connectSeq++;
    this._retryCount = 0;
    this._cleanupPeer();
    this.roomId = '';
    this.roster = [];
    this.roomHistory = [];
    this.tableLocked = false;
    this.kpClientId = this.profile.clientId;

    // 清除地址栏 ?room= 参数，避免刷新误重连
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());

    this.handlers.onStatusChange?.(false, '', 'offline');
    this.handlers.onRoster?.([], this.kpClientId);
  }

  getShareUrl() {
    const url = new URL(window.location.href);
    if (this.roomId) url.searchParams.set('room', this.roomId);
    else url.searchParams.delete('room');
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
