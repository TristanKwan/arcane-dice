import { DiceEngine } from './engine.js?v=7';
import { soundEngine } from './sound.js?v=7';
import { RoomClient } from './network.js?v=7';

const SUPPORTED_DICE = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];

const state = {
  pool: { d4: 0, d6: 0, d8: 0, d10: 0, d12: 0, d20: 1, d100: 0 },
  modifier: 0,
  advMode: 'none', // 'none' | 'adv' | 'dis'
  secretMode: false,
  tableLocked: false,
  activePromptExpr: null,
  history: [],
  secretVault: new Map(), // rollId -> 本人真实暗骰记录（用于一键公开）
  customExprMode: false,
  activeRemoteRollId: null,
  rollingClientIds: new Set(),
  rollingSecretIds: new Set(),
  lastRollByClient: new Map(), // clientId -> { total, expr, isSecret }
};

const els = {
  canvas: document.getElementById('dice-canvas'),
  dragOverlay: document.getElementById('drag-overlay'),
  dragLine: document.getElementById('drag-line'),
  dragOrigin: document.getElementById('drag-origin'),
  dragTip: document.getElementById('drag-tip'),
  exprInput: document.getElementById('expr-input'),
  modMinus: document.getElementById('mod-minus'),
  modPlus: document.getElementById('mod-plus'),
  modValue: document.getElementById('mod-value'),
  btnAdv: document.getElementById('btn-adv'),
  btnDis: document.getElementById('btn-dis'),
  btnSecret: document.getElementById('btn-secret'),
  btnClear: document.getElementById('btn-clear'),
  btnRoll: document.getElementById('btn-roll'),
  btnSound: document.getElementById('btn-sound'),
  soundIcon: document.getElementById('sound-icon'),
  btnHistory: document.getElementById('btn-history'),
  historyCount: document.getElementById('history-count'),
  historyDrawer: document.getElementById('history-drawer'),
  historyList: document.getElementById('history-list'),
  btnClearHistory: document.getElementById('btn-clear-history'),
  btnCloseHistory: document.getElementById('btn-close-history'),
  resultBanner: document.getElementById('result-banner'),
  resultCard: document.querySelector('.result-card'),
  resultPlayer: document.getElementById('result-player'),
  resultTag: document.getElementById('result-tag'),
  resultExpr: document.getElementById('result-expr'),
  resultTotal: document.getElementById('result-total'),
  resultBreakdown: document.getElementById('result-breakdown'),
  playerStrip: document.getElementById('player-strip'),
  rollingBanner: document.getElementById('rolling-banner'),
  rollingDot: document.getElementById('rolling-dot'),
  rollingText: document.getElementById('rolling-text'),
  toast: document.getElementById('toast'),
  dieButtons: Array.from(document.querySelectorAll('.die-btn')),
  themeDots: Array.from(document.querySelectorAll('.theme-dot')),
  // 多人房间 UI
  btnRoom: document.getElementById('btn-room'),
  roomStatusDot: document.getElementById('room-status-dot'),
  roomLabel: document.getElementById('room-label'),
  roomOnlineCount: document.getElementById('room-online-count'),
  roomDrawer: document.getElementById('room-drawer'),
  btnCloseRoom: document.getElementById('btn-close-room'),
  playerNameInput: document.getElementById('player-name-input'),
  btnSaveProfile: document.getElementById('btn-save-profile'),
  playerColorPicker: document.getElementById('player-color-picker'),
  roomIdInput: document.getElementById('room-id-input'),
  btnJoinRoom: document.getElementById('btn-join-room'),
  btnReconnectRoom: document.getElementById('btn-reconnect-room'),
  btnNewRoom: document.getElementById('btn-new-room'),
  btnLeaveRoom: document.getElementById('btn-leave-room'),
  inviteUrlInput: document.getElementById('invite-url-input'),
  btnCopyInvite: document.getElementById('btn-copy-invite'),
  rosterCount: document.getElementById('roster-count'),
  rosterList: document.getElementById('roster-list'),
  // KP 控制台与检定横幅
  btnKpPanel: document.getElementById('btn-kp-panel'),
  kpDrawer: document.getElementById('kp-drawer'),
  btnCloseKp: document.getElementById('btn-close-kp'),
  kpPresetBtns: Array.from(document.querySelectorAll('.kp-preset-btn')),
  kpPromptTitle: document.getElementById('kp-prompt-title'),
  kpPromptExpr: document.getElementById('kp-prompt-expr'),
  btnSendPrompt: document.getElementById('btn-send-prompt'),
  btnKpLock: document.getElementById('btn-kp-lock'),
  btnKpClearTable: document.getElementById('btn-kp-clear-table'),
  btnKpClearHistory: document.getElementById('btn-kp-clear-history'),
  promptBanner: document.getElementById('prompt-banner'),
  promptTitle: document.getElementById('prompt-title'),
  promptExpr: document.getElementById('prompt-expr'),
  btnAcceptPrompt: document.getElementById('btn-accept-prompt'),
  btnDismissPrompt: document.getElementById('btn-dismiss-prompt'),
  lockBanner: document.getElementById('lock-banner'),
};

const engine = new DiceEngine(els.canvas);
let toastTimer = null;

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2400);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildExprFromState() {
  if (state.advMode !== 'none') {
    const base = state.advMode === 'adv' ? '2d20kh1' : '2d20kl1';
    if (state.modifier > 0) return `${base}+${state.modifier}`;
    if (state.modifier < 0) return `${base}${state.modifier}`;
    return base;
  }

  const parts = [];
  for (const key of SUPPORTED_DICE) {
    const count = state.pool[key];
    if (count > 0) parts.push(`${count}${key}`);
  }
  if (!parts.length) return '';
  let expr = parts.join('+');
  if (state.modifier > 0) expr += `+${state.modifier}`;
  if (state.modifier < 0) expr += `${state.modifier}`;
  return expr;
}

function syncUI() {
  for (const btn of els.dieButtons) {
    const key = btn.dataset.die;
    const count = state.pool[key] || 0;
    const badge = btn.querySelector('.die-badge');
    const showPoolBadge = count > 0 && state.advMode === 'none' && !state.customExprMode;
    btn.classList.toggle('selected', showPoolBadge);
    badge.textContent = String(count);
    badge.classList.toggle('hidden', !showPoolBadge);
  }

  els.modValue.textContent = state.modifier >= 0 ? `+${state.modifier}` : String(state.modifier);
  els.btnAdv.classList.toggle('active-adv', state.advMode === 'adv');
  els.btnDis.classList.toggle('active-dis', state.advMode === 'dis');
  els.btnSecret.classList.toggle('active-secret', state.secretMode);
  els.btnRoll.classList.toggle('secret-mode', state.secretMode);
  const rollLabel = els.btnRoll.querySelector('span');
  if (rollLabel) rollLabel.textContent = state.secretMode ? '🔒 暗骰' : '投掷';

  if (!state.customExprMode) {
    els.exprInput.value = buildExprFromState() || '1d20';
  }
}

/**
 * 解析跑团骰子表达式：支持 2d6+3、1d20+1d4-1、2d20kh1、4d6kl3、1d10、1d100
 */
function parseRollExpression(rawExpr) {
  const cleaned = rawExpr.replace(/\s+/g, '').toLowerCase();
  if (!cleaned) throw new Error('请输入骰子表达式');

  const tokenRegex = /([+-]?)(\d*d(?:100|20|12|10|8|6|4)(?:k[hl]\d+)?|\d+)/g;
  const groups = [];
  let modifier = 0;
  let consumed = '';
  let match;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    consumed += match[0];
    const sign = match[1] === '-' ? -1 : 1;
    const body = match[2];

    if (body.includes('d')) {
      const m = /^(\d*)d(100|20|12|10|8|6|4)(?:k([hl])(\d+))?$/.exec(body);
      if (!m) throw new Error(`不支持的骰子项：${body}`);
      const count = m[1] ? Number(m[1]) : 1;
      const sides = Number(m[2]);
      const keepMode = m[3] || null;
      const keepCount = m[4] ? Number(m[4]) : null;

      if (count < 1 || count > 20) {
        throw new Error('单组骰子数量需在 1 ~ 20 之间');
      }
      if (keepCount !== null && (keepCount < 1 || keepCount > count)) {
        throw new Error(`保留数量 ${keepCount} 超出骰子总数 ${count}`);
      }

      groups.push({
        id: groups.length,
        sign,
        count,
        sides,
        keepMode,
        keepCount,
      });
    } else {
      modifier += sign * Number(body);
    }
  }

  if (consumed !== cleaned || !groups.length) {
    throw new Error('表达式格式有误（仅支持 d4/d6/d8/d10/d12/d20/d100）');
  }

  const totalDiceCount = groups.reduce((acc, g) => acc + g.count, 0);
  if (totalDiceCount > 24) {
    throw new Error('同屏最多投掷 24 颗物理骰子');
  }

  return { expr: cleaned, groups, modifier };
}

function buildDiceRequests(parsed) {
  const diceRequests = [];
  for (const g of parsed.groups) {
    for (let i = 0; i < g.count; i++) {
      if (g.sides === 100) {
        // D100 为单枚十位十面骰 (00, 10, ..., 90)，可与 D10 (1-10) 搭配相加得 1-100
        diceRequests.push({ kind: 'd100_tens', groupId: g.id });
      } else {
        // d10 为单枚 1-10 十面骰
        diceRequests.push({ kind: `d${g.sides}`, groupId: g.id });
      }
    }
  }
  return diceRequests;
}

function showRollingIndicator(clientId, playerName, playerColor, expr, isSecret = false) {
  if (clientId) {
    state.rollingClientIds.add(clientId);
    if (isSecret) state.rollingSecretIds.add(clientId);
    else state.rollingSecretIds.delete(clientId);
    renderPlayerStrip(roomClient.roster);
  }
  const color = isSecret ? '#b78bfa' : (playerColor || '#e6c37a');
  els.rollingBanner.style.setProperty('--player-color', color);
  els.rollingDot.style.background = color;
  els.rollingText.textContent = isSecret
    ? `🔒 ${playerName || '冒险者'} 正在进行一次暗骰 ...`
    : `${playerName || '冒险者'} 正在投掷 ${expr} ...`;
  els.rollingBanner.classList.remove('hidden');
  els.resultBanner.classList.add('hidden');
}

function clearRollingIndicator(clientId) {
  if (clientId) {
    state.rollingClientIds.delete(clientId);
    state.rollingSecretIds.delete(clientId);
    renderPlayerStrip(roomClient.roster);
  }
  if (state.rollingClientIds.size === 0) {
    els.rollingBanner.classList.add('hidden');
  }
}

function syncLockUI() {
  const blockedForMe = state.tableLocked && !roomClient.isKP;
  els.lockBanner.classList.toggle('hidden', !state.tableLocked);
  els.btnRoll.disabled = blockedForMe || engine.isRolling;
  els.btnKpLock.classList.toggle('locked-active', state.tableLocked);
  els.btnKpLock.textContent = state.tableLocked ? '🔓 解锁桌面' : '🔒 锁定桌面';
}

function executeRoll(exprOverride = null, throwVector = null, broadcast = true) {
  if (state.tableLocked && !roomClient.isKP) {
    showToast('🔒 KP 已锁定桌面，请等待解锁后再投掷');
    return;
  }
  const rawExpr = (exprOverride ?? els.exprInput.value).trim() || '1d20';
  let parsed;
  try {
    parsed = parseRollExpression(rawExpr);
  } catch (err) {
    showToast(err.message);
    return;
  }

  const diceRequests = buildDiceRequests(parsed);
  const rollId = `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const isSecret = state.secretMode;
  state.activeRemoteRollId = null;

  els.btnRoll.disabled = true;
  showRollingIndicator(
    roomClient.profile.clientId,
    roomClient.profile.name,
    roomClient.profile.color,
    parsed.expr,
    isSecret
  );

  const initialStates = engine.roll(diceRequests, throwVector, (rawResults) => {
    els.btnRoll.disabled = false;
    clearRollingIndicator(roomClient.profile.clientId);
    handleLocalRollResult(rollId, parsed, rawResults, broadcast, isSecret);
  });

  if (broadcast) {
    roomClient.broadcastRollStart(rollId, parsed.expr, throwVector, initialStates, isSecret);
  }
}

function handleLocalRollResult(rollId, parsed, rawResults, broadcast, isSecret = false) {
  let grandTotal = parsed.modifier;
  const breakdownItems = [];
  let critState = 'none';

  for (const g of parsed.groups) {
    const groupHits = rawResults.filter((r) => r.groupId === g.id);
    const values = [];

    if (g.sides === 100) {
      for (const hit of groupHits) {
        const tensNum = Number(hit.rawVal);
        values.push({
          val: tensNum,
          label: `d100:${String(tensNum).padStart(2, '0')}`,
          isMax: tensNum === 90,
          isMin: tensNum === 0,
          dropped: false,
        });
      }
    } else {
      for (const hit of groupHits) {
        const num = Number(hit.rawVal);
        values.push({
          val: num,
          label: `d${g.sides}:${num}`,
          isMax: num === g.sides,
          isMin: num === 1,
          dropped: false,
        });
      }
    }

    if (g.keepMode && g.keepCount) {
      const indexed = values.map((v, i) => ({ i, val: v.val }));
      indexed.sort((a, b) => (g.keepMode === 'h' ? b.val - a.val : a.val - b.val));
      const keptSet = new Set(indexed.slice(0, g.keepCount).map((x) => x.i));
      values.forEach((v, idx) => {
        if (!keptSet.has(idx)) v.dropped = true;
      });
    }

    for (const item of values) {
      if (!item.dropped) {
        grandTotal += g.sign * item.val;
        if (g.sides === 20) {
          if (item.val === 20) critState = 'success';
          else if (item.val === 1 && critState !== 'success') critState = 'fail';
        }
      }
      breakdownItems.push({ ...item, sign: g.sign });
    }
  }

  if (parsed.modifier !== 0) {
    breakdownItems.push({
      label: parsed.modifier > 0 ? `+${parsed.modifier}` : String(parsed.modifier),
      dropped: false,
      isMax: false,
      isMin: false,
      isMod: true,
    });
  }

  const timeStr = new Date().toTimeString().slice(0, 8);
  const finalTransforms = rawResults.map((r) => r.finalTransform).filter(Boolean);
  const fullRecord = {
    rollId,
    clientId: roomClient.profile.clientId,
    playerName: roomClient.profile.name,
    playerColor: roomClient.profile.color,
    expr: parsed.expr,
    total: grandTotal,
    items: breakdownItems,
    critState,
    timeStr,
    finalTransforms,
    isSecret,
    isSecretOwner: isSecret,
  };

  if (isSecret) {
    state.secretVault.set(rollId, fullRecord);
  }

  presentRollRecord(fullRecord);

  if (broadcast) {
    if (isSecret) {
      // 协议级保密：普通成员仅收暗骰脱敏包；如果投掷者不是 KP，则悄悄给 KP 发送透视版
      const publicSecret = {
        rollId,
        clientId: roomClient.profile.clientId,
        playerName: roomClient.profile.name,
        playerColor: roomClient.profile.color,
        expr: '暗骰',
        total: '?',
        items: [],
        critState: 'none',
        timeStr,
        isSecret: true,
      };
      const kpSpyRecord = roomClient.isKP ? null : { ...fullRecord, isSecretOwner: false, kpSpyView: true };
      roomClient.broadcastRollResult(publicSecret, kpSpyRecord);
    } else {
      roomClient.broadcastRollResult(fullRecord);
    }
  }
}

function presentRollRecord(record) {
  if (record.isSecret && record.kpSpyView && record.rollId) {
    // KP 收到玩家暗骰透视包，也存入本地仓库方便 KP 帮玩家揭晓
    state.secretVault.set(record.rollId, record);
  }

  if (record.clientId) {
    state.rollingClientIds.delete(record.clientId);
    state.rollingSecretIds.delete(record.clientId);
    state.lastRollByClient.set(record.clientId, {
      total: record.total,
      expr: record.expr,
      isSecret: Boolean(record.isSecret),
      canViewSecret: Boolean(record.isSecretOwner || record.kpSpyView),
    });
    renderPlayerStrip(roomClient.roster);
  }
  els.rollingBanner.classList.add('hidden');
  renderResultBanner(record);
  pushHistory(record);

  if (!record.isSecret || record.isSecretOwner || record.kpSpyView) {
    if (record.critState === 'success') soundEngine.playCritSuccess();
    else if (record.critState === 'fail') soundEngine.playCritFail();
  }
}

function renderResultBanner(record) {
  const canViewSecret = Boolean(record.isSecretOwner || record.kpSpyView);
  const pColor = record.isSecret ? '#b78bfa' : (record.playerColor || '#e6c37a');
  els.resultCard.style.setProperty('--player-color', pColor);
  els.resultCard.classList.remove('crit-success', 'crit-fail', 'secret-roll');
  els.resultTag.className = 'result-tag hidden';

  if (record.playerName) {
    const actionText = record.wasSecret
      ? '公开了暗骰'
      : record.isSecret
        ? '进行了暗骰'
        : '掷出了';
    els.resultPlayer.innerHTML = `<span class="player-dot" style="background:${escapeHtml(record.playerColor || '#e6c37a')}"></span><span>${escapeHtml(record.playerName)} ${actionText}</span>`;
    els.resultPlayer.classList.remove('hidden');
  } else {
    els.resultPlayer.classList.add('hidden');
  }

  if (record.isSecret) {
    els.resultCard.classList.add('secret-roll');
    els.resultTag.textContent = record.kpSpyView
      ? '👁️ KP 视角 · 玩家暗骰'
      : record.isSecretOwner
        ? '🔒 暗骰 · 仅自己可见'
        : '🔒 暗骰 · 结果已隐藏';
    els.resultTag.className = 'result-tag secret';
  } else if (record.wasSecret) {
    els.resultCard.classList.add('secret-roll');
    els.resultTag.textContent = '🔓 已揭晓暗骰结果';
    els.resultTag.className = 'result-tag secret';
  } else if (record.critState === 'success') {
    els.resultCard.classList.add('crit-success');
    els.resultTag.textContent = '★ 大成功 · NAT 20 ★';
    els.resultTag.className = 'result-tag success';
  } else if (record.critState === 'fail') {
    els.resultCard.classList.add('crit-fail');
    els.resultTag.textContent = '✦ 大失败 · NAT 1 ✦';
    els.resultTag.className = 'result-tag fail';
  }

  els.resultExpr.textContent = record.isSecret && !canViewSecret ? '暗骰' : record.expr;
  els.resultTotal.textContent = record.isSecret && !canViewSecret ? '???' : String(record.total);
  els.resultBreakdown.innerHTML = '';

  if (record.isSecret && !canViewSecret) {
    const chip = document.createElement('span');
    chip.className = 'die-chip';
    chip.textContent = '仅投掷者与 KP 可见';
    els.resultBreakdown.appendChild(chip);
  } else {
    for (const item of record.items || []) {
      const chip = document.createElement('span');
      chip.className = 'die-chip';
      if (item.dropped) chip.classList.add('dropped');
      else if (item.isMax) chip.classList.add('nat-max');
      else if (item.isMin) chip.classList.add('nat-min');
      chip.textContent = item.label;
      els.resultBreakdown.appendChild(chip);
    }
  }

  els.resultBanner.classList.remove('hidden');
}

function pushHistory(record) {
  const canViewSecret = Boolean(record.isSecretOwner || record.kpSpyView);
  const isHiddenRemote = Boolean(record.isSecret && !canViewSecret);
  const summary = isHiddenRemote
    ? '暗骰结果仅投掷者与 KP 可见'
    : (record.items || [])
        .map((i) => (i.dropped ? `(${i.label})` : i.label))
        .join(' · ');

  const entry = {
    rollId: record.rollId || '',
    expr: isHiddenRemote ? '暗骰' : record.expr,
    total: isHiddenRemote ? '???' : record.total,
    summary,
    timeStr: record.timeStr || new Date().toTimeString().slice(0, 8),
    playerName: record.playerName || '',
    playerColor: record.playerColor || '#e6c37a',
    isSecret: Boolean(record.isSecret),
    canViewSecret,
    kpSpyView: Boolean(record.kpSpyView),
    wasSecret: Boolean(record.wasSecret),
  };

  const existingIdx = entry.rollId ? state.history.findIndex((h) => h.rollId === entry.rollId) : -1;
  if (existingIdx >= 0) {
    state.history[existingIdx] = entry;
  } else {
    state.history.unshift(entry);
    if (state.history.length > 30) state.history.pop();
  }
  renderHistory();
}

function renderHistory() {
  els.historyCount.textContent = String(state.history.length);
  els.historyCount.classList.toggle('hidden', state.history.length === 0);

  if (!state.history.length) {
    els.historyList.innerHTML = '<li class="history-empty">还没有投掷记录，快掷一颗吧～</li>';
    return;
  }

  els.historyList.innerHTML = '';
  for (const rec of state.history) {
    const li = document.createElement('li');
    li.className = 'history-item';
    li.style.setProperty('--player-color', rec.isSecret ? '#b78bfa' : (rec.playerColor || '#e6c37a'));
    const canReroll = !(rec.isSecret && !rec.canViewSecret);
    li.title = canReroll ? '点击重新投掷该表达式' : '暗骰结果已隐藏';

    const secretBadge = rec.isSecret
      ? (rec.kpSpyView ? '<span class="history-secret-badge">👁️ KP视角</span>' : '<span class="history-secret-badge">🔒 暗骰</span>')
      : rec.wasSecret
        ? '<span class="history-secret-badge">🔓 已公开</span>'
        : '';

    li.innerHTML = `
      <div class="history-player">
        <span class="history-player-name">
          <span class="player-dot" style="background:${escapeHtml(rec.playerColor || '#e6c37a')}"></span>
          <span>${escapeHtml(rec.playerName || '冒险者')}</span>
          ${secretBadge}
        </span>
        <span class="history-time">${escapeHtml(rec.timeStr)}</span>
      </div>
      <div class="history-row">
        <span class="history-expr">${escapeHtml(rec.expr)}</span>
        <span class="history-total">${escapeHtml(rec.total)}</span>
      </div>
      <div class="history-meta">
        <span>${escapeHtml(rec.summary)}</span>
      </div>
    `;

    if (rec.isSecret && rec.canViewSecret && rec.rollId && state.secretVault.has(rec.rollId)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reveal-btn';
      btn.textContent = '🔓 公开给全房间';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const saved = state.secretVault.get(rec.rollId);
        if (!saved) return;
        const revealed = { ...saved, isSecret: false, isSecretOwner: false, kpSpyView: false, wasSecret: true };
        state.secretVault.delete(rec.rollId);
        roomClient.broadcastRevealSecret(revealed);
        presentRollRecord(revealed);
        showToast('已向全房间公开该次暗骰结果！');
      });
      li.appendChild(btn);
    }

    if (canReroll) {
      li.addEventListener('click', () => {
        els.exprInput.value = rec.expr;
        state.customExprMode = true;
        syncUI();
        executeRoll(rec.expr);
      });
    }
    els.historyList.appendChild(li);
  }
}

// ---------- 多人联机客户端与房间 UI ----------

function renderPlayerStrip(roster) {
  const list = roster && roster.length ? roster : [{ ...roomClient.profile, isKP: roomClient.isKP }];
  els.playerStrip.innerHTML = '';

  for (const member of list) {
    const isRolling = state.rollingClientIds.has(member.clientId);
    const last = state.lastRollByClient.get(member.clientId);
    const isMe = member.clientId === roomClient.profile.clientId;
    const isKpMember = Boolean(member.isKP || member.clientId === roomClient.kpClientId);
    const chip = document.createElement('div');
    chip.className = `player-chip${isRolling ? ' is-rolling' : ''}`;
    chip.style.setProperty('--player-color', member.color || '#e6c37a');

    let statusHtml = '';
    if (isRolling) {
      const isSecretRoll = state.rollingSecretIds.has(member.clientId);
      statusHtml = isSecretRoll
        ? '<span class="player-chip-status">🔒 暗骰中</span>'
        : '<span class="player-chip-status">🎲 投掷中</span>';
    } else if (last) {
      if (last.isSecret && !last.canViewSecret) {
        statusHtml = '<span class="player-chip-status">🔒 暗骰</span>';
      } else if (last.isSecret && last.canViewSecret) {
        statusHtml = `<span class="player-chip-status">🔒 ${escapeHtml(last.expr)}=${escapeHtml(last.total)}</span>`;
      } else {
        statusHtml = `<span class="player-chip-status">${escapeHtml(last.expr)}=${escapeHtml(last.total)}</span>`;
      }
    }

    chip.innerHTML = `
      <span class="player-dot" style="background:${escapeHtml(member.color || '#e6c37a')}"></span>
      <span>${isKpMember ? '👑 ' : ''}${escapeHtml(member.name)}${isMe ? ' (我)' : ''}</span>
      ${statusHtml}
    `;
    els.playerStrip.appendChild(chip);
  }
}

function syncKpPermissionsUI() {
  const amKp = roomClient.connected && roomClient.isKP;
  els.btnKpPanel.classList.toggle('hidden', !amKp);
  if (!amKp) {
    els.kpDrawer.classList.add('closed');
    els.btnKpPanel.setAttribute('aria-expanded', 'false');
  }
  els.btnLeaveRoom.disabled = !roomClient.roomId;
  refreshRoomMetaUI(roomClient.connected, roomClient.roomId, roomClient.role);
  syncLockUI();
}

function renderRoster(roster) {
  const list = roster && roster.length ? roster : [{ ...roomClient.profile, isKP: roomClient.isKP }];
  els.roomOnlineCount.textContent = `${list.length}人`;
  els.rosterCount.textContent = String(list.length);
  els.rosterList.innerHTML = '';

  for (const member of list) {
    const isMe = member.clientId === roomClient.profile.clientId;
    const isKpMember = Boolean(member.isKP || member.clientId === roomClient.kpClientId);
    const badges = [isKpMember ? '👑 KP' : '', isMe ? '我' : ''].filter(Boolean).join(' · ');
    const li = document.createElement('li');
    li.className = 'roster-item';

    const userSpan = document.createElement('span');
    userSpan.className = 'roster-user';
    userSpan.innerHTML = `
      <span class="player-dot" style="background:${escapeHtml(member.color)}"></span>
      <span>${escapeHtml(member.name)}</span>
    `;
    li.appendChild(userSpan);

    const actions = document.createElement('span');
    actions.className = 'roster-actions';
    if (badges) {
      const b = document.createElement('span');
      b.className = 'roster-self';
      b.textContent = badges;
      actions.appendChild(b);
    }
    if (roomClient.isKP && !isMe) {
      const transferBtn = document.createElement('button');
      transferBtn.type = 'button';
      transferBtn.className = 'transfer-kp-btn';
      transferBtn.textContent = '转让KP';
      transferBtn.addEventListener('click', () => {
        roomClient.transferKP(member.clientId);
      });
      actions.appendChild(transferBtn);
    }
    li.appendChild(actions);
    els.rosterList.appendChild(li);
  }

  renderPlayerStrip(list);
  syncKpPermissionsUI();
}

function refreshRoomMetaUI(connected, roomId, role = roomClient.role) {
  els.roomStatusDot.classList.toggle('offline', !connected);
  if (!roomId) {
    els.roomLabel.textContent = '未加入房间';
    els.roomOnlineCount.textContent = '单机';
    els.roomIdInput.value = '';
    els.inviteUrlInput.value = '请先加入或新建房间';
    return;
  }
  const roleLabel = role === 'connecting' ? '连接中' : !connected ? '离线' : roomClient.isKP ? 'KP' : '玩家';
  els.roomLabel.textContent = `房间 ${roomId} · ${roleLabel}`;
  els.roomIdInput.value = roomId;
  els.inviteUrlInput.value = roomClient.getShareUrl();
}

const roomClient = new RoomClient({
  onStatusChange(connected, roomId, role) {
    refreshRoomMetaUI(connected, roomId, role);
  },
  onWelcome(data) {
    state.tableLocked = Boolean(data.tableLocked);
    refreshRoomMetaUI(true, data.roomId);
    renderRoster(data.roster);
    // 载入房间已有历史
    if (Array.isArray(data.history) && data.history.length > 0) {
      state.history = data.history.map((r) => ({
        rollId: r.rollId || '',
        expr: r.isSecret ? '暗骰' : r.expr,
        total: r.isSecret ? '???' : r.total,
        summary: r.isSecret
          ? '暗骰结果仅投掷者与 KP 可见'
          : (r.items || []).map((i) => (i.dropped ? `(${i.label})` : i.label)).join(' · '),
        timeStr: r.timeStr || '',
        playerName: r.playerName || '',
        playerColor: r.playerColor || '#e6c37a',
        isSecret: Boolean(r.isSecret),
        canViewSecret: false,
        wasSecret: Boolean(r.wasSecret),
      }));
      renderHistory();
    }
  },
  onRoster(roster) {
    renderRoster(roster);
  },
  onSystem(data) {
    if (data?.text) showToast(data.text);
  },
  onKpPrompt(data) {
    if (!data?.expr) return;
    state.activePromptExpr = data.expr;
    els.promptTitle.textContent = data.title || '检定';
    els.promptExpr.textContent = data.expr;
    els.promptBanner.classList.remove('hidden');
    showToast(`📢 KP ${data.kpName || ''} 发起了：${data.title || '检定'}`);
  },
  onTableLockChange(data) {
    state.tableLocked = Boolean(data?.locked);
    syncLockUI();
    showToast(state.tableLocked ? '🔒 KP 已锁定桌面' : '🔓 KP 已解锁桌面');
  },
  onKpClearTable(kpName) {
    engine.clearDice();
    els.resultBanner.classList.add('hidden');
    showToast(`🧹 KP ${kpName || ''} 清空了全员桌面`);
  },
  onKpClearHistory(kpName) {
    state.history = [];
    renderHistory();
    showToast(`🗑 KP ${kpName || ''} 清空了房间历史`);
  },
  onRemoteRollStart(data) {
    if (!data) return;
    if (data.isSecret) {
      showRollingIndicator(data.clientId, data.playerName, data.playerColor, '', true);
      return;
    }
    if (!data.expr) return;
    let parsed;
    try {
      parsed = parseRollExpression(data.expr);
    } catch {
      return;
    }
    state.activeRemoteRollId = data.rollId || null;
    showRollingIndicator(data.clientId, data.playerName, data.playerColor, data.expr, false);
    const diceRequests = buildDiceRequests(parsed);
    // 用发起者相同的初始物理参数同步起抛
    engine.roll(diceRequests, data.throwVector || null, null, data.initialStates || null);
  },
  onRemoteRollResult(record) {
    if (!record) return;
    if (!record.isSecret && Array.isArray(record.finalTransforms) && record.finalTransforms.length) {
      let fallbackReqs = null;
      try {
        fallbackReqs = buildDiceRequests(parseRollExpression(record.expr));
      } catch {}
      engine.syncFinalTransforms(record.finalTransforms, fallbackReqs);
    }
    presentRollRecord(record);
  },
  onSecretRevealed(record) {
    if (!record) return;
    if (Array.isArray(record.finalTransforms) && record.finalTransforms.length) {
      let fallbackReqs = null;
      try {
        fallbackReqs = buildDiceRequests(parseRollExpression(record.expr));
      } catch {}
      engine.syncFinalTransforms(record.finalTransforms, fallbackReqs);
    }
    presentRollRecord(record);
    showToast(`🔓 ${record.playerName} 公开了暗骰结果：${record.total}`);
  },
});

// 初始化昵称与颜色选择器
els.playerNameInput.value = roomClient.profile.name;
function renderColorPicker() {
  els.playerColorPicker.innerHTML = '';
  for (const color of RoomClient.colors) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch';
    if (color.toLowerCase() === roomClient.profile.color.toLowerCase()) {
      btn.classList.add('active');
    }
    btn.style.background = color;
    btn.title = color;
    btn.addEventListener('click', () => {
      roomClient.updateProfile(els.playerNameInput.value, color);
      renderColorPicker();
      renderRoster(roomClient.roster);
    });
    els.playerColorPicker.appendChild(btn);
  }
}
renderColorPicker();

els.btnRoom.addEventListener('click', () => {
  const closed = els.roomDrawer.classList.toggle('closed');
  els.btnRoom.setAttribute('aria-expanded', String(!closed));
  els.inviteUrlInput.value = roomClient.getShareUrl();
});

els.btnCloseRoom.addEventListener('click', () => {
  els.roomDrawer.classList.add('closed');
  els.btnRoom.setAttribute('aria-expanded', 'false');
});

els.btnSaveProfile.addEventListener('click', async () => {
  await roomClient.updateProfile(els.playerNameInput.value, roomClient.profile.color);
  renderRoster(roomClient.roster);
  showToast(`昵称已更新为 ${roomClient.profile.name}`);
});

els.playerNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.btnSaveProfile.click();
  }
});

els.btnJoinRoom.addEventListener('click', () => {
  const target = els.roomIdInput.value.trim() || 'LOBBY';
  state.history = [];
  renderHistory();
  roomClient.connect(target);
  showToast(`已切换至房间 ${roomClient.roomId}`);
});

els.btnReconnectRoom.addEventListener('click', () => {
  roomClient.connect(roomClient.roomId);
  showToast(`正在重连房间 ${roomClient.roomId} ...`);
});

els.roomIdInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    els.btnJoinRoom.click();
  }
});

els.btnNewRoom.addEventListener('click', () => {
  const code = RoomClient.generateRoomCode();
  state.history = [];
  renderHistory();
  roomClient.connect(code);
  showToast(`已创建新房间 ${code}`);
});

els.btnLeaveRoom.addEventListener('click', () => {
  if (!roomClient.roomId) return;
  const oldRoom = roomClient.roomId;
  roomClient.leave();
  state.history = [];
  state.tableLocked = false;
  state.rollingClientIds.clear();
  state.rollingSecretIds.clear();
  state.lastRollByClient.clear();
  els.promptBanner.classList.add('hidden');
  els.rollingBanner.classList.add('hidden');
  els.resultBanner.classList.add('hidden');
  engine.clearDice();
  renderHistory();
  syncKpPermissionsUI();
  showToast(`已退出房间 ${oldRoom}`);
});

els.btnCopyInvite.addEventListener('click', async () => {
  const url = roomClient.getShareUrl();
  els.inviteUrlInput.value = url;
  try {
    await navigator.clipboard.writeText(url);
    showToast('邀请链接已复制，发给队友即可接入！');
  } catch {
    els.inviteUrlInput.select();
    document.execCommand('copy');
    showToast('邀请链接已复制');
  }
});

// KP 控制台交互
els.btnKpPanel.addEventListener('click', () => {
  const closed = els.kpDrawer.classList.toggle('closed');
  els.btnKpPanel.setAttribute('aria-expanded', String(!closed));
});

els.btnCloseKp.addEventListener('click', () => {
  els.kpDrawer.classList.add('closed');
  els.btnKpPanel.setAttribute('aria-expanded', 'false');
});

for (const btn of els.kpPresetBtns) {
  btn.addEventListener('click', () => {
    els.kpPromptTitle.value = btn.dataset.title || '';
    els.kpPromptExpr.value = btn.dataset.expr || '1d20';
  });
}

els.btnSendPrompt.addEventListener('click', () => {
  const title = els.kpPromptTitle.value.trim() || '全员检定';
  const expr = els.kpPromptExpr.value.trim() || '1d20';
  try {
    parseRollExpression(expr);
  } catch (err) {
    showToast(err.message);
    return;
  }
  roomClient.sendKpPrompt(title, expr);
  showToast(`📢 已向全员发送：${title} (${expr})`);
});

els.btnKpLock.addEventListener('click', () => {
  roomClient.setTableLocked(!state.tableLocked);
});

els.btnKpClearTable.addEventListener('click', () => {
  roomClient.kpClearTable();
});

els.btnKpClearHistory.addEventListener('click', () => {
  roomClient.kpClearHistory();
});

els.btnAcceptPrompt.addEventListener('click', () => {
  if (!state.activePromptExpr) return;
  els.exprInput.value = state.activePromptExpr;
  state.customExprMode = true;
  syncUI();
  els.promptBanner.classList.add('hidden');
  executeRoll(state.activePromptExpr);
});

els.btnDismissPrompt.addEventListener('click', () => {
  els.promptBanner.classList.add('hidden');
});

// ---------- 交互事件绑定 ----------

for (const btn of els.dieButtons) {
  const key = btn.dataset.die;

  btn.addEventListener('click', () => {
    state.customExprMode = false;
    state.advMode = 'none';
    state.pool[key] = Math.min(20, (state.pool[key] || 0) + 1);
    syncUI();
  });

  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    state.customExprMode = false;
    state.advMode = 'none';
    state.pool[key] = Math.max(0, (state.pool[key] || 0) - 1);
    syncUI();
  });

  btn.addEventListener('dblclick', () => {
    state.customExprMode = false;
    state.advMode = 'none';
    for (const k of SUPPORTED_DICE) state.pool[k] = 0;
    state.pool[key] = 1;
    syncUI();
    executeRoll();
  });
}

els.modMinus.addEventListener('click', () => {
  state.customExprMode = false;
  state.modifier = Math.max(-99, state.modifier - 1);
  syncUI();
});

els.modPlus.addEventListener('click', () => {
  state.customExprMode = false;
  state.modifier = Math.min(99, state.modifier + 1);
  syncUI();
});

els.btnAdv.addEventListener('click', () => {
  state.customExprMode = false;
  state.advMode = state.advMode === 'adv' ? 'none' : 'adv';
  syncUI();
});

els.btnDis.addEventListener('click', () => {
  state.customExprMode = false;
  state.advMode = state.advMode === 'dis' ? 'none' : 'dis';
  syncUI();
});

els.btnSecret.addEventListener('click', () => {
  state.secretMode = !state.secretMode;
  syncUI();
  showToast(state.secretMode ? '🔒 已开启暗骰模式（仅自己可见真实点数）' : '已切回明骰模式');
});

els.exprInput.addEventListener('input', () => {
  state.customExprMode = true;
  syncUI();
});

els.exprInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    executeRoll();
  }
});

els.btnRoll.addEventListener('click', () => executeRoll());

els.btnClear.addEventListener('click', () => {
  for (const k of SUPPORTED_DICE) state.pool[k] = 0;
  state.modifier = 0;
  state.advMode = 'none';
  state.customExprMode = false;
  engine.clearDice();
  els.resultBanner.classList.add('hidden');
  syncUI();
});

for (const dot of els.themeDots) {
  dot.addEventListener('click', () => {
    els.themeDots.forEach((d) => d.classList.remove('active'));
    dot.classList.add('active');
    engine.setTheme(dot.dataset.theme);
  });
}

els.btnSound.addEventListener('click', () => {
  const next = els.btnSound.getAttribute('aria-pressed') !== 'true';
  els.btnSound.setAttribute('aria-pressed', String(next));
  els.soundIcon.textContent = next ? '🔊' : '🔇';
  soundEngine.setEnabled(next);
});

els.btnHistory.addEventListener('click', () => {
  const open = els.historyDrawer.classList.toggle('closed');
  els.btnHistory.setAttribute('aria-expanded', String(!open));
});

els.btnCloseHistory.addEventListener('click', () => {
  els.historyDrawer.classList.add('closed');
  els.btnHistory.setAttribute('aria-expanded', 'false');
});

els.btnClearHistory.addEventListener('click', () => {
  state.history = [];
  renderHistory();
});

// 快捷键：Space 投掷，C 清空
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.code === 'Space') {
    e.preventDefault();
    executeRoll();
  } else if (e.key === 'c' || e.key === 'C') {
    els.btnClear.click();
  }
});

// 画布拖拽甩骰交互
let dragStart = null;

els.canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  dragStart = { x: e.clientX, y: e.clientY };
  els.dragOrigin.setAttribute('cx', dragStart.x);
  els.dragOrigin.setAttribute('cy', dragStart.y);
  els.dragLine.setAttribute('x1', dragStart.x);
  els.dragLine.setAttribute('y1', dragStart.y);
  els.dragLine.setAttribute('x2', dragStart.x);
  els.dragLine.setAttribute('y2', dragStart.y);
  els.dragTip.setAttribute('cx', dragStart.x);
  els.dragTip.setAttribute('cy', dragStart.y);
});

window.addEventListener('pointermove', (e) => {
  if (!dragStart) return;
  const dist = Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y);
  if (dist > 14) {
    els.dragOverlay.classList.add('visible');
    els.dragLine.setAttribute('x2', e.clientX);
    els.dragLine.setAttribute('y2', e.clientY);
    els.dragTip.setAttribute('cx', e.clientX);
    els.dragTip.setAttribute('cy', e.clientY);
  }
});

window.addEventListener('pointerup', (e) => {
  if (!dragStart) return;
  const dx = e.clientX - dragStart.x;
  const dy = e.clientY - dragStart.y;
  const dist = Math.hypot(dx, dy);
  dragStart = null;
  els.dragOverlay.classList.remove('visible');

  if (dist > 28) {
    const nx = dx / dist;
    const nz = dy / dist;
    const power = Math.min(1.65, Math.max(0.75, dist / 220));
    executeRoll(null, { dx: nx, dz: nz, power });
  }
});

// 初始化 UI 与联机房间
syncUI();
renderRoster();
roomClient.init();
