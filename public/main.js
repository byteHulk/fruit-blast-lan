const socket = io();

const state = {
  meId: null,
  room: null
};

const entry = document.getElementById('entry');
const game = document.getElementById('game');

const nameInput = document.getElementById('nameInput');
const codeInput = document.getElementById('codeInput');
const createBtn = document.getElementById('createBtn');
const joinBtn = document.getElementById('joinBtn');
const addAiBtn = document.getElementById('addAiBtn');
const startBtn = document.getElementById('startBtn');

const roomCodeEl = document.getElementById('roomCode');
const roomStateEl = document.getElementById('roomState');
const roundNoEl = document.getElementById('roundNo');
const nextTokenEl = document.getElementById('nextToken');
const deckLeftEl = document.getElementById('deckLeft');

const playerList = document.getElementById('playerList');
const turnText = document.getElementById('turnText');
const takeOrderBtn = document.getElementById('takeOrderBtn');
const ringBtn = document.getElementById('ringBtn');

const normalActions = document.getElementById('normalActions');
const pendingFruit = document.getElementById('pendingFruit');
const fruitChoices = document.getElementById('fruitChoices');
const pendingGorilla = document.getElementById('pendingGorilla');
const gorillaHint = document.getElementById('gorillaHint');

const orderRow = document.getElementById('orderRow');
const inventoryRow = document.getElementById('inventoryRow');

const logList = document.getElementById('logList');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');

const toast = document.getElementById('toast');
let toastTimer = null;
const NAME_STORAGE_KEY = 'fruit-blast-lan:name';

function loadSavedName() {
  try {
    return localStorage.getItem(NAME_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveName(name) {
  try {
    localStorage.setItem(NAME_STORAGE_KEY, name);
  } catch {}
}

function showToast(text) {
  toast.textContent = text;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 2000);
}

function stateText(v) {
  if (v === 'lobby') return '等待中';
  if (v === 'playing') return '进行中';
  return '已结束';
}

function fruitLabel(fruit) {
  if (!state.room || !state.room.fruitMeta) return fruit;
  return state.room.fruitMeta[fruit]?.label || fruit;
}

function requireName() {
  const name = nameInput.value.trim().slice(0, 16);
  if (!name) {
    showToast('请输入昵称');
    return null;
  }
  saveName(name);
  return name;
}

function renderPlayers(room) {
  playerList.innerHTML = '';

  const sorted = [...room.players].sort((a, b) => a.penalty - b.penalty);
  sorted.forEach((p) => {
    const li = document.createElement('li');
    li.className = 'player-item';
    if (p.id === room.activePlayerId) li.classList.add('active');
    if (p.id === room.meId) li.classList.add('me');

    let suffix = '';
    if (p.id === room.hostId) suffix += ' 房主';
    if (p.isAi) suffix += ' AI';
    if (p.id === room.activePlayerId) suffix += ' 行动中';
    if (room.winnerIds.includes(p.id)) suffix += ' 胜者';

    li.textContent = `${p.name} · 怒气 ${p.penalty}${suffix ? ` ·${suffix}` : ''}`;
    playerList.appendChild(li);
  });
}

function renderTurn(room) {
  const active = room.players.find((p) => p.id === room.activePlayerId);
  if (room.state === 'lobby') {
    turnText.textContent = `等待房主开始（${room.minPlayers}-${room.maxPlayers}人）`;
    return;
  }
  if (room.state === 'ended') {
    turnText.textContent = '本局结束';
    return;
  }

  const mine = room.activePlayerId === room.meId;
  turnText.textContent = mine
    ? '轮到你：接单或按铃'
    : `轮到 ${active ? active.name : '-'} 行动`;
}

function lineForSide(side) {
  return `${fruitLabel(side.fruit)} x${side.count}`;
}

function renderPending(room) {
  pendingFruit.classList.add('hidden');
  pendingGorilla.classList.add('hidden');
  normalActions.classList.remove('hidden');
  fruitChoices.innerHTML = '';

  if (!room.pending || !room.pending.type) return;

  normalActions.classList.add('hidden');

  if (room.pending.type === 'choose-fruit-side') {
    pendingFruit.classList.remove('hidden');
    const card = room.pending.drawCard;

    const btnA = document.createElement('button');
    btnA.className = 'side-btn';
    btnA.textContent = `接 A：${lineForSide(card.sideA)}`;
    btnA.addEventListener('click', () => socket.emit('choose-fruit-side', { side: 'a' }));

    const btnB = document.createElement('button');
    btnB.className = 'side-btn';
    btnB.textContent = `接 B：${lineForSide(card.sideB)}`;
    btnB.addEventListener('click', () => socket.emit('choose-fruit-side', { side: 'b' }));

    fruitChoices.appendChild(btnA);
    fruitChoices.appendChild(btnB);
    return;
  }

  if (room.pending.type === 'choose-gorilla-target') {
    pendingGorilla.classList.remove('hidden');
    const card = room.pending.drawCard;
    gorillaHint.textContent = `你抽到 ${card.gorillaLabel}：${card.orderHint}`;
  }
}

function renderOrders(room) {
  orderRow.innerHTML = '';

  const pendingTargetIds = new Set(
    room.pending?.type === 'choose-gorilla-target'
      ? room.pending.validTargets.map((o) => o.id)
      : []
  );

  if (!room.orderRow.length) {
    const empty = document.createElement('div');
    empty.className = 'order-card';
    empty.textContent = '暂无订单';
    orderRow.appendChild(empty);
    return;
  }

  room.orderRow.forEach((o, idx) => {
    const div = document.createElement('div');
    div.className = 'order-card';
    const chosenByName = o.chosenByName || room.players.find((p) => p.id === o.chosenById)?.name || '未知';
    const flippedByText = o.flippedBy ? ` · 被 ${o.flippedByLabel || o.flippedBy} 翻过` : '';

    const canPick = pendingTargetIds.has(o.id);
    if (canPick) {
      div.classList.add('valid-target');
      div.addEventListener('click', () => socket.emit('choose-gorilla-target', { orderId: o.id }));
    }

    div.innerHTML = `
      <div><strong>#${idx + 1}</strong></div>
      <div>出牌人：${chosenByName}${flippedByText}</div>
      <div>当前：${lineForSide(o.activeSide)}</div>
      <div>翻面后：${lineForSide(o.hiddenSide)}</div>
    `;
    orderRow.appendChild(div);
  });
}

function renderInventory(room) {
  inventoryRow.innerHTML = '';

  room.inventory.forEach((item) => {
    const player = room.players.find((p) => p.id === item.playerId);
    const holderName = player ? player.name : item.playerName || '玩家';
    const div = document.createElement('div');
    div.className = 'inv';

    if (!item.visible || !item.card) {
      div.innerHTML = `<div class="title">${holderName} 的库存</div><div>???（你自己看不到）</div>`;
      inventoryRow.appendChild(div);
      return;
    }

    if (item.card.kind === 'gorilla') {
      div.innerHTML = `
        <div class="title">${holderName} 的库存</div>
        <div>猩猩卡：${item.card.gorillaLabel}</div>
        <div>${item.card.inventoryHint}</div>
      `;
      inventoryRow.appendChild(div);
      return;
    }

    div.innerHTML = `
      <div class="title">${holderName} 的库存</div>
      <div>A 面：${lineForSide(item.card.sideA)}</div>
      <div>B 面：${lineForSide(item.card.sideB)}</div>
    `;
    inventoryRow.appendChild(div);
  });
}

function renderLogs(room) {
  const nearBottom = logList.scrollTop + logList.clientHeight >= logList.scrollHeight - 30;
  logList.innerHTML = '';

  room.logs.forEach((log) => {
    const div = document.createElement('div');
    div.className = `log ${log.type === 'system' ? 'system' : ''}`;
    if (log.type === 'system') {
      div.textContent = `【系统】${log.text}`;
    } else {
      div.textContent = `${log.senderName}: ${log.text}`;
    }
    logList.appendChild(div);
  });

  if (nearBottom) logList.scrollTop = logList.scrollHeight;
}

function renderActions(room) {
  const meIsHost = room.hostId === room.meId;
  const canStart = meIsHost && room.state !== 'playing' && room.players.length >= room.minPlayers;
  startBtn.disabled = !canStart;
  startBtn.classList.toggle('hidden', !meIsHost || room.state === 'playing');
  addAiBtn.disabled = !(meIsHost && room.state !== 'playing' && room.players.length < room.maxPlayers);
  addAiBtn.classList.toggle('hidden', !meIsHost || room.state === 'playing');

  const meActive = room.activePlayerId === room.meId;
  const blockedByPending = !!room.pending?.type;
  takeOrderBtn.disabled = !(room.state === 'playing' && meActive && !blockedByPending);
  ringBtn.disabled = !(room.state === 'playing' && meActive && !blockedByPending);
}

function render(room) {
  state.room = room;

  roomCodeEl.textContent = room.code;
  roomStateEl.textContent = stateText(room.state);
  roundNoEl.textContent = String(room.roundNo || 0);
  nextTokenEl.textContent = String(room.managerNextToken || 1);
  deckLeftEl.textContent = String(room.deckRemaining || 0);

  renderPlayers(room);
  renderTurn(room);
  renderPending(room);
  renderOrders(room);
  renderInventory(room);
  renderLogs(room);
  renderActions(room);
}

nameInput.value = loadSavedName();

createBtn.addEventListener('click', () => {
  const name = requireName();
  if (!name) return;
  socket.emit('create-room', { name });
});

joinBtn.addEventListener('click', () => {
  const name = requireName();
  if (!name) return;
  const code = codeInput.value.trim().toUpperCase();
  if (!code) {
    showToast('请输入房间码');
    return;
  }
  socket.emit('join-room', { code, name });
});

startBtn.addEventListener('click', () => socket.emit('start-game'));
addAiBtn.addEventListener('click', () => socket.emit('add-ai-player'));
takeOrderBtn.addEventListener('click', () => socket.emit('take-order'));
ringBtn.addEventListener('click', () => socket.emit('ring-bell'));

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  socket.emit('chat', { text });
  chatInput.value = '';
});

socket.on('connect', () => {
  state.meId = socket.id;
});

socket.on('error-tip', (text) => showToast(text));

socket.on('room-state', (room) => {
  entry.classList.add('hidden');
  game.classList.remove('hidden');
  render(room);

  if (room.state === 'ended') {
    const winners = room.players
      .filter((p) => room.winnerIds.includes(p.id))
      .map((p) => p.name)
      .join('、');
    if (winners) showToast(`本局胜者：${winners}`);
  }
});
