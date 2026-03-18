const path = require('path');
const os = require('os');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 7;
const AI_THINKING_MS = 900;

const FRUITS = {
  strawberry: { key: 'strawberry', label: '草莓', color: '#ff5d8f' },
  banana: { key: 'banana', label: '香蕉', color: '#f8c341' },
  grape: { key: 'grape', label: '葡萄', color: '#805ad5' },
  durian: { key: 'durian', label: '榴莲', color: '#56b870' }
};

const GORILLA_TYPES = {
  banana: {
    key: 'banana',
    label: '蕉霸弟弟',
    orderHint: '翻一张能让“香蕉订单”增加的订单卡',
    inventoryHint: '结算时，所有香蕉订单视为 0'
  },
  triple: {
    key: 'triple',
    label: '三连弟弟',
    orderHint: '翻一张能让“3个水果订单”出现的订单卡',
    inventoryHint: '结算时，所有“数量为3”的订单不计入'
  },
  wild: {
    key: 'wild',
    label: '捣蛋弟弟',
    orderHint: '翻一张能加入“当前订单中不存在的水果类型”的订单卡',
    inventoryHint: '结算时无额外效果'
  }
};

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Map();
const AI_NAME_POOL = ['猩猩管家', '榴莲秘书', '香蕉会计', '葡萄主任', '草莓督导', '库存精灵'];

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function fruitSide(fruit, count) {
  return { fruit, count };
}

function makeFruitCard(id, sideA, sideB) {
  return { id, kind: 'fruit', sideA, sideB };
}

function makeGorillaCard(id, gorillaType) {
  return { id, kind: 'gorilla', gorillaType };
}

function buildFruitCards() {
  const cards = [];
  let id = 1;

  // Deck tuning for tabletop fidelity:
  // - Total fruit cards: 28
  // - One side is always "x1"
  // - The other side is mostly x2, with some x3 pressure cards
  const templates = [
    { fruits: ['strawberry', 'banana'], weights: [2, 2, 2, 2, 3, 3] },
    { fruits: ['strawberry', 'grape'], weights: [2, 2, 2, 2, 3, 3] },
    { fruits: ['strawberry', 'durian'], weights: [2, 2, 2, 3] },
    { fruits: ['banana', 'grape'], weights: [2, 2, 2, 2, 3, 3] },
    { fruits: ['banana', 'durian'], weights: [2, 2, 3] },
    { fruits: ['grape', 'durian'], weights: [2, 2, 3] }
  ];

  templates.forEach((tpl) => {
    tpl.weights.forEach((heavy, idx) => {
      const oneSideFruit = idx % 2 === 0 ? tpl.fruits[0] : tpl.fruits[1];
      const otherFruit = idx % 2 === 0 ? tpl.fruits[1] : tpl.fruits[0];
      cards.push(
        makeFruitCard(
          `F${id++}`,
          fruitSide(oneSideFruit, 1),
          fruitSide(otherFruit, heavy)
        )
      );
    });
  });

  return cards;
}

function buildFullDeck() {
  const cards = buildFruitCards();
  cards.push(makeGorillaCard('G1', 'banana'));
  cards.push(makeGorillaCard('G2', 'triple'));
  cards.push(makeGorillaCard('G3', 'wild'));
  return shuffle(cards);
}

function createEmptyTotals() {
  return { strawberry: 0, banana: 0, grape: 0, durian: 0 };
}

function addToTotals(totals, fruit, count) {
  totals[fruit] += count;
}

function getPlayer(room, playerId) {
  return room.players.find((p) => p.id === playerId);
}

function isAiPlayer(player) {
  return !!player?.isAi;
}

function nextSeatedPlayerId(room, playerId) {
  if (!room.players.length) return null;
  const idx = room.players.findIndex((p) => p.id === playerId);
  if (idx < 0) return room.players[0].id;
  return room.players[(idx + 1) % room.players.length].id;
}

function randomPlayerId(room) {
  if (!room.players.length) return null;
  const idx = Math.floor(Math.random() * room.players.length);
  return room.players[idx].id;
}

function logSystem(room, text) {
  room.logs.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: 'system',
    text,
    ts: Date.now()
  });
  room.logs = room.logs.slice(-120);
}

function logChat(room, player, text) {
  room.logs.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: 'chat',
    senderId: player.id,
    senderName: player.name,
    text,
    ts: Date.now()
  });
  room.logs = room.logs.slice(-120);
}

function totalsToText(totals) {
  return Object.keys(totals)
    .map((fruit) => `${FRUITS[fruit].label}:${totals[fruit]}`)
    .join(' | ');
}

function buildCheckNarration(room, checkResult) {
  const caller = getPlayer(room, checkResult.callerId);
  const blamed = getPlayer(room, checkResult.blamedId);
  const inventoryDetail = (checkResult.inventoryBreakdown || [])
    .map((item) => {
      if (item.cardKind === 'gorilla') {
        return `${item.holderName}：${item.gorillaLabel}（${item.inventoryHint}）`;
      }
      return `${item.holderName}：${FRUITS[item.sides[0].fruit].label} x${item.sides[0].count} + ${FRUITS[item.sides[1].fruit].label} x${item.sides[1].count}`;
    })
    .join('\n');
  const orderDetail = (checkResult.orderBreakdown || [])
    .map((item) => {
      const who = item.chosenByName || '未知';
      const flipped = item.flippedByLabel ? `，已被${item.flippedByLabel}翻面` : '';
      return `#${item.index} ${who} 出牌：当前 ${FRUITS[item.activeSide.fruit].label} x${item.activeSide.count}，背面 ${FRUITS[item.hiddenSide.fruit].label} x${item.hiddenSide.count}${flipped}`;
    })
    .join('\n');
  const reason = checkResult.overloaded
    ? checkResult.overloadedReasons
        .map((item) => `${FRUITS[item.fruit].label} 订单 ${item.order}，库存 ${item.stock}，超出 ${item.diff}`)
        .join('；')
    : '所有水果的结算订单数都没有超过库存。';
  const effectText = (checkResult.inventoryEffects || []).join('；') || '无';
  const totalCount = Object.values(checkResult.inventoryTotals).reduce((sum, n) => sum + Number(n || 0), 0);
  const summary = checkResult.overloaded
    ? `爆单成立，${blamed ? blamed.name : '-'} 吃 ${checkResult.token} 点怒气。`
    : `没有爆单，按铃者 ${blamed ? blamed.name : '-'} 吃 ${checkResult.token} 点怒气。`;

  return [
    '查账结果：',
    summary,
    '',
    '查账详细数据：',
    `按铃者：${caller ? caller.name : '-'}`,
    `为什么：${reason}`,
    `受罚：${blamed ? blamed.name : '-'} (+${checkResult.token})`,
    `全场库存总数：${totalCount}`,
    `库存总量：${totalsToText(checkResult.inventoryTotals)}`,
    `订单原始：${totalsToText(checkResult.orderTotalsRaw)}`,
    `订单结算：${totalsToText(checkResult.orderTotalsFinal)}`,
    `库存效果：${effectText}`,
    '',
    '库存明细：',
    inventoryDetail || '无',
    '',
    '订单明细：',
    orderDetail || '无'
  ].join('\n');
}

function orderFruitTotals(room) {
  const totals = createEmptyTotals();
  room.orderRow.forEach((o) => {
    if (o.kind !== 'fruit') return;
    addToTotals(totals, o.activeSide.fruit, o.activeSide.count);
  });
  return totals;
}

function isOrderValidForGorilla(room, order, gorillaType) {
  if (!order || order.kind !== 'fruit') return false;
  const hiddenSide = order.hiddenSide;
  if (!hiddenSide) return false;

  if (gorillaType === 'banana') {
    return hiddenSide.fruit === 'banana';
  }

  if (gorillaType === 'triple') {
    return hiddenSide.count === 3;
  }

  if (gorillaType === 'wild') {
    const totals = orderFruitTotals(room);
    return totals[hiddenSide.fruit] === 0;
  }

  return false;
}

function serializeCard(card) {
  if (!card) return null;
  if (card.kind === 'gorilla') {
    return {
      id: card.id,
      kind: card.kind,
      gorillaType: card.gorillaType,
      gorillaLabel: GORILLA_TYPES[card.gorillaType].label,
      orderHint: GORILLA_TYPES[card.gorillaType].orderHint,
      inventoryHint: GORILLA_TYPES[card.gorillaType].inventoryHint
    };
  }

  return {
    id: card.id,
    kind: card.kind,
    sideA: { ...card.sideA, fruitLabel: FRUITS[card.sideA.fruit].label },
    sideB: { ...card.sideB, fruitLabel: FRUITS[card.sideB.fruit].label }
  };
}

function revealInventoryCard(inv) {
  if (!inv) return null;
  const card = inv.card || null;
  if (!card) return null;
  if (card.kind === 'gorilla') return serializeCard(card);
  return {
    id: card.id,
    kind: 'fruit',
    sideA: { ...card.sideA, fruitLabel: FRUITS[card.sideA.fruit].label },
    sideB: { ...card.sideB, fruitLabel: FRUITS[card.sideB.fruit].label }
  };
}

function drawInventoryCard(deck) {
  const card = deck.pop();
  if (!card) return null;
  return { card };
}

function serializeOrder(order) {
  const chosenByNameResolved = order.chosenByName || '';
  return {
    id: order.id,
    kind: order.kind,
    sourceCardId: order.sourceCardId,
    chosenById: order.chosenById || null,
    chosenByName: chosenByNameResolved,
    activeSide: {
      ...order.activeSide,
      fruitLabel: FRUITS[order.activeSide.fruit].label
    },
    hiddenSide: {
      ...order.hiddenSide,
      fruitLabel: FRUITS[order.hiddenSide.fruit].label
    },
    flippedBy: order.flippedBy || null,
    flippedByLabel: order.flippedBy ? GORILLA_TYPES[order.flippedBy]?.label || order.flippedBy : null
  };
}

function roomStateFor(room, viewerId) {
  const me = getPlayer(room, viewerId);
  const isActive = room.activePlayerId === viewerId;

  const inventory = room.players.map((p) => {
    const inv = room.inventoryByPlayer[p.id] || null;
    const reveal = room.revealAllInventory || p.id !== viewerId;
    return {
      playerId: p.id,
      playerName: p.name,
      visible: reveal,
      card: reveal ? revealInventoryCard(inv) : null
    };
  });

  if (room.dummyInventory) {
    inventory.push({
      playerId: '__dummy__',
      playerName: '假人库存',
      visible: true,
      card: revealInventoryCard(room.dummyInventory)
    });
  }

  const pending = {
    type: null,
    drawCard: null,
    validTargets: []
  };

  if (room.pendingAction && room.pendingAction.playerId === viewerId) {
    pending.type = room.pendingAction.type;
    pending.drawCard = serializeCard(room.pendingAction.drawCard);

    if (room.pendingAction.type === 'choose-gorilla-target') {
      pending.validTargets = room.pendingAction.validTargetOrderIds
        .map((id) => room.orderRow.find((o) => o.id === id))
        .filter(Boolean)
        .map(serializeOrder);
    }
  }

  return {
    code: room.code,
    state: room.state,
    hostId: room.hostId,
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    meId: viewerId,
    meName: me ? me.name : '',
    roundNo: room.roundNo,
    activePlayerId: room.activePlayerId,
    managerNextToken: room.nextManagerToken,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      penalty: p.penalty,
      isAi: !!p.isAi
    })),
    inventory,
    unknownCardCount: room.unknownCard ? 1 : 0,
    deckRemaining: room.deck.length,
    orderRow: room.orderRow.map((o) => {
      const serialized = serializeOrder(o);
      if (!serialized.chosenByName && serialized.chosenById) {
        serialized.chosenByName = getPlayer(room, serialized.chosenById)?.name || '';
      }
      return serialized;
    }),
    logs: room.logs,
    pending,
    isActive,
    winnerIds: room.winnerIds,
    lastCheck: room.lastCheck,
    fruitMeta: FRUITS,
    gorillaMeta: GORILLA_TYPES
  };
}

function broadcastState(room) {
  room.players.forEach((p) => {
    if (p.isAi) return;
    io.to(p.id).emit('room-state', roomStateFor(room, p.id));
  });
}

function clearAiTurnTimer(room) {
  if (!room.aiTurnTimer) return;
  clearTimeout(room.aiTurnTimer);
  room.aiTurnTimer = null;
}

function generateAiName(room) {
  for (const base of AI_NAME_POOL) {
    const used = room.players.some((p) => p.name === base);
    if (!used) return base;
  }
  let idx = 1;
  while (room.players.some((p) => p.name === `AI ${idx}`)) idx += 1;
  return `AI ${idx}`;
}

function createAiPlayer(room) {
  const name = generateAiName(room);
  return {
    id: `AI-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    penalty: 0,
    isAi: true
  };
}

function chooseAiFruitSide(room, drawCard) {
  const totals = orderFruitTotals(room);
  const scoreSide = (side) => (totals[side.fruit] || 0) + side.count;
  return scoreSide(drawCard.sideA) <= scoreSide(drawCard.sideB) ? 'a' : 'b';
}

function chooseAiGorillaTarget(room, gorillaType, validOrderIds) {
  const validOrders = validOrderIds
    .map((id) => room.orderRow.find((o) => o.id === id))
    .filter(Boolean);
  if (!validOrders.length) return null;

  const scoreOrder = (order) => {
    if (gorillaType === 'wild') return order.hiddenSide.count;
    if (gorillaType === 'banana') return order.hiddenSide.fruit === 'banana' ? order.hiddenSide.count : -1;
    if (gorillaType === 'triple') return order.hiddenSide.count;
    return 0;
  };

  return validOrders.sort((a, b) => scoreOrder(b) - scoreOrder(a))[0]?.id || null;
}

function shouldAiRingBell(room) {
  if (!room.previousPlayerId) return false;
  const totals = orderFruitTotals(room);
  const currentMax = Math.max(...Object.values(totals));
  const orderCount = room.orderRow.filter((o) => o.kind === 'fruit').length;
  if (!room.deck.length) return true;
  if (currentMax >= 6) return true;
  if (orderCount >= Math.max(4, room.players.length + 1)) return Math.random() < 0.55;
  return Math.random() < 0.12;
}

function performTakeOrderAction(room, playerId) {
  if (!room || room.state !== 'playing') return false;
  if (room.activePlayerId !== playerId) return false;
  if (room.pendingAction) return false;
  if (!room.deck.length) return false;

  const draw = room.deck.pop();

  if (draw.kind === 'fruit') {
    room.pendingAction = {
      type: 'choose-fruit-side',
      playerId,
      drawCard: draw
    };
    logSystem(room, `${getPlayer(room, playerId).name} 抽到一张订单卡，正在决定接哪边。`);
    return true;
  }

  const validOrders = room.orderRow
    .filter((o) => isOrderValidForGorilla(room, o, draw.gorillaType))
    .map((o) => o.id);

  if (!validOrders.length) {
    logSystem(room, `${GORILLA_TYPES[draw.gorillaType].label} 被抽到，但暂无可翻转订单，本次无事发生。`);
    room.previousPlayerId = playerId;
    room.activePlayerId = nextSeatedPlayerId(room, playerId);
    return true;
  }

  room.pendingAction = {
    type: 'choose-gorilla-target',
    playerId,
    drawCard: draw,
    validTargetOrderIds: validOrders
  };
  logSystem(room, `${getPlayer(room, playerId).name} 抽到 ${GORILLA_TYPES[draw.gorillaType].label}，请选择一个订单翻面。`);
  return true;
}

function performChooseFruitSide(room, playerId, side) {
  if (!room || room.state !== 'playing') return false;
  if (!room.pendingAction || room.pendingAction.playerId !== playerId) return false;
  if (room.pendingAction.type !== 'choose-fruit-side') return false;

  const draw = room.pendingAction.drawCard;
  const pickA = side === 'a';
  const activeSide = pickA ? draw.sideA : draw.sideB;
  const hiddenSide = pickA ? draw.sideB : draw.sideA;

  const chooser = getPlayer(room, playerId);

  room.orderRow.push({
    id: `O${Date.now()}${Math.random().toString(36).slice(2, 5)}`,
    kind: 'fruit',
    sourceCardId: draw.id,
    chosenById: playerId,
    chosenByName: chooser ? chooser.name : '',
    activeSide,
    hiddenSide,
    flippedBy: null
  });

  room.pendingAction = null;
  room.previousPlayerId = playerId;
  room.activePlayerId = nextSeatedPlayerId(room, playerId);

  logSystem(room, `${getPlayer(room, playerId).name} 接了订单：${FRUITS[activeSide.fruit].label} x${activeSide.count}`);
  return true;
}

function performChooseGorillaTarget(room, playerId, orderId) {
  if (!room || room.state !== 'playing') return false;
  if (!room.pendingAction || room.pendingAction.playerId !== playerId) return false;
  if (room.pendingAction.type !== 'choose-gorilla-target') return false;
  if (!room.pendingAction.validTargetOrderIds.includes(orderId)) return false;

  const order = room.orderRow.find((o) => o.id === orderId);
  if (!order) return false;

  const oldActive = order.activeSide;
  order.activeSide = order.hiddenSide;
  order.hiddenSide = oldActive;
  order.flippedBy = room.pendingAction.drawCard.gorillaType;

  const gorilla = room.pendingAction.drawCard.gorillaType;

  room.pendingAction = null;
  room.previousPlayerId = playerId;
  room.activePlayerId = nextSeatedPlayerId(room, playerId);

  logSystem(
    room,
    `${getPlayer(room, playerId).name} 使用${GORILLA_TYPES[gorilla].label}翻单：现在该订单为 ${FRUITS[order.activeSide.fruit].label} x${order.activeSide.count}`
  );
  return true;
}

function performRingBellAction(room, playerId) {
  if (!room || room.state !== 'playing') return false;
  if (room.activePlayerId !== playerId) return false;
  if (room.pendingAction) return false;
  if (!room.previousPlayerId) return false;
  applyBellCheck(room, playerId);
  return true;
}

function runAiTurn(room, playerId) {
  if (!room || room.state !== 'playing') return;
  const player = getPlayer(room, playerId);
  if (!isAiPlayer(player)) return;

  let changed = false;
  if (room.pendingAction && room.pendingAction.playerId === playerId) {
    if (room.pendingAction.type === 'choose-fruit-side') {
      changed = performChooseFruitSide(room, playerId, chooseAiFruitSide(room, room.pendingAction.drawCard));
    } else if (room.pendingAction.type === 'choose-gorilla-target') {
      const orderId = chooseAiGorillaTarget(
        room,
        room.pendingAction.drawCard.gorillaType,
        room.pendingAction.validTargetOrderIds
      );
      if (orderId) changed = performChooseGorillaTarget(room, playerId, orderId);
    }
  } else if (shouldAiRingBell(room)) {
    changed = performRingBellAction(room, playerId);
  } else {
    changed = performTakeOrderAction(room, playerId);
  }

  if (changed) {
    broadcastState(room);
    maybeScheduleAiTurn(room);
  }
}

function maybeScheduleAiTurn(room) {
  clearAiTurnTimer(room);
  if (!room || room.state !== 'playing') return;

  const activePlayer = getPlayer(room, room.activePlayerId);
  if (!isAiPlayer(activePlayer)) return;

  room.aiTurnTimer = setTimeout(() => {
    room.aiTurnTimer = null;
    runAiTurn(room, activePlayer.id);
  }, AI_THINKING_MS);
}

function initializeRound(room, startPlayerId) {
  clearAiTurnTimer(room);
  room.roundNo += 1;
  room.pendingAction = null;
  room.revealAllInventory = false;
  room.orderRow = [];

  const deck = buildFullDeck();
  room.unknownCard = null;

  room.inventoryByPlayer = {};
  room.players.forEach((p) => {
    room.inventoryByPlayer[p.id] = drawInventoryCard(deck);
  });
  room.dummyInventory = room.players.length === 2 ? drawInventoryCard(deck) : null;

  room.deck = deck;
  room.activePlayerId = startPlayerId || room.players[0].id;

  logSystem(room, `第 ${room.roundNo} 轮开始。当前行动：${getPlayer(room, room.activePlayerId).name}`);
}

function applyBellCheck(room, callerId) {
  const inventoryTotals = createEmptyTotals();
  const orderTotalsRaw = createEmptyTotals();
  const orderTotalsFinal = createEmptyTotals();
  const inventoryBreakdown = [];

  room.orderRow.forEach((o) => {
    if (o.kind !== 'fruit') return;
    addToTotals(orderTotalsRaw, o.activeSide.fruit, o.activeSide.count);
    addToTotals(orderTotalsFinal, o.activeSide.fruit, o.activeSide.count);
  });

  const inventoryEffects = [];

  function applyInventoryCardEffect(holderName, inv) {
    const card = inv?.card;
    if (!card) return;

    if (card.kind === 'fruit') {
      addToTotals(inventoryTotals, card.sideA.fruit, card.sideA.count);
      addToTotals(inventoryTotals, card.sideB.fruit, card.sideB.count);
      inventoryBreakdown.push({
        holderName,
        cardKind: 'fruit',
        sides: [card.sideA, card.sideB]
      });
      return;
    }

    inventoryBreakdown.push({
      holderName,
      cardKind: 'gorilla',
      gorillaType: card.gorillaType,
      gorillaLabel: GORILLA_TYPES[card.gorillaType].label,
      inventoryHint: GORILLA_TYPES[card.gorillaType].inventoryHint
    });

    if (card.gorillaType === 'banana') {
      orderTotalsFinal.banana = 0;
      inventoryEffects.push(`${holderName} 持有【蕉霸弟弟】：香蕉订单清零`);
    }

    if (card.gorillaType === 'triple') {
      room.orderRow.forEach((o) => {
        if (o.kind !== 'fruit') return;
        if (o.activeSide.count === 3) {
          orderTotalsFinal[o.activeSide.fruit] -= o.activeSide.count;
        }
      });
      inventoryEffects.push(`${holderName} 持有【三连弟弟】：所有3连订单不计入`);
    }

    if (card.gorillaType === 'wild') {
      inventoryEffects.push(`${holderName} 持有【捣蛋弟弟】：本轮结算无额外效果`);
    }
  }

  room.players.forEach((p) => {
    applyInventoryCardEffect(p.name, room.inventoryByPlayer[p.id]);
  });

  if (room.dummyInventory) applyInventoryCardEffect('假人库存', room.dummyInventory);

  const overloadedFruits = Object.keys(orderTotalsFinal).filter(
    (fruit) => orderTotalsFinal[fruit] > inventoryTotals[fruit]
  );
  const overloaded = overloadedFruits.length > 0;
  const overloadedReasons = overloadedFruits.map((fruit) => ({
    fruit,
    order: orderTotalsFinal[fruit],
    stock: inventoryTotals[fruit],
    diff: orderTotalsFinal[fruit] - inventoryTotals[fruit]
  }));
  const orderBreakdown = room.orderRow
    .filter((o) => o.kind === 'fruit')
    .map((o, idx) => ({
      index: idx + 1,
      sourceCardId: o.sourceCardId,
      chosenById: o.chosenById || null,
      chosenByName: o.chosenByName || getPlayer(room, o.chosenById)?.name || '',
      activeSide: o.activeSide,
      hiddenSide: o.hiddenSide,
      flippedBy: o.flippedBy || null,
      flippedByLabel: o.flippedBy ? GORILLA_TYPES[o.flippedBy]?.label || o.flippedBy : null
    }));

  const prevPlayerId = room.previousPlayerId;
  const blamedId = overloaded ? prevPlayerId : callerId;
  const blamedPlayer = getPlayer(room, blamedId);

  const token = room.nextManagerToken;
  blamedPlayer.penalty += token;
  room.nextManagerToken = Math.min(7, room.nextManagerToken + 1);

  room.revealAllInventory = true;

  const checkResult = {
    callerId,
    blamedId,
    token,
    overloaded,
    overloadedFruits,
    overloadedReasons,
    inventoryTotals,
    inventoryBreakdown,
    orderTotalsRaw,
    orderTotalsFinal,
    orderBreakdown,
    inventoryEffects
  };
  room.lastCheck = checkResult;

  if (overloaded) {
    logSystem(room, `按铃成功！库存爆单，${blamedPlayer.name} 吃下怒气筹码 ${token} 分。`);
  } else {
    logSystem(room, `按铃失败！并未爆单，${blamedPlayer.name} 吃下怒气筹码 ${token} 分。`);
  }
  logSystem(room, buildCheckNarration(room, checkResult));

  if (inventoryEffects.length) {
    inventoryEffects.forEach((txt) => logSystem(room, txt));
  }

  const loser = room.players.find((p) => p.penalty >= 7);
  if (loser) {
    room.state = 'ended';
    const minPenalty = Math.min(...room.players.map((p) => p.penalty));
    room.winnerIds = room.players.filter((p) => p.penalty === minPenalty).map((p) => p.id);
    logSystem(room, `游戏结束：${loser.name} 的怒气值达到 7。最低怒气者获胜。`);
    return;
  }

  const nextStart = nextSeatedPlayerId(room, blamedId);
  initializeRound(room, nextStart);
}

function startGame(room) {
  clearAiTurnTimer(room);
  room.state = 'playing';
  room.roundNo = 0;
  room.logs = [];
  room.pendingAction = null;
  room.previousPlayerId = null;
  room.nextManagerToken = 1;
  room.winnerIds = [];
  room.lastCheck = null;

  room.players.forEach((p) => {
    p.penalty = 0;
  });

  initializeRound(room, randomPlayerId(room));
  logSystem(room, '游戏开始：轮到你时可“接单”或“按铃”。');
}

function createRoomHost(socket, name) {
  const code = createRoomCode();
  const room = {
    code,
    state: 'lobby',
    hostId: socket.id,
    players: [{ id: socket.id, name, penalty: 0 }],
    roundNo: 0,
    activePlayerId: null,
    previousPlayerId: null,
    pendingAction: null,
    unknownCard: null,
    inventoryByPlayer: {},
    dummyInventory: null,
    deck: [],
    orderRow: [],
    nextManagerToken: 1,
    logs: [],
    winnerIds: [],
    revealAllInventory: false,
    lastCheck: null,
    aiTurnTimer: null
  };

  rooms.set(code, room);
  return room;
}

function getLocalAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  Object.values(interfaces).forEach((list) => {
    (list || []).forEach((iface) => {
      if (iface.family === 'IPv4' && !iface.internal) ips.push(iface.address);
    });
  });
  return ips;
}

io.on('connection', (socket) => {
  socket.on('create-room', ({ name }) => {
    const playerName = String(name || '').trim().slice(0, 16);
    if (!playerName) {
      socket.emit('error-tip', '请输入昵称');
      return;
    }

    const room = createRoomHost(socket, playerName);
    socket.join(room.code);
    socket.data.roomCode = room.code;

    logSystem(room, `${playerName} 创建了房间。`);
    broadcastState(room);
  });

  socket.on('join-room', ({ code, name }) => {
    const roomCode = String(code || '').trim().toUpperCase();
    const playerName = String(name || '').trim().slice(0, 16);
    const room = rooms.get(roomCode);

    if (!room) {
      socket.emit('error-tip', '房间不存在');
      return;
    }
    if (room.players.length >= MAX_PLAYERS) {
      socket.emit('error-tip', '房间已满');
      return;
    }
    if (!playerName) {
      socket.emit('error-tip', '请输入昵称');
      return;
    }
    if (room.state === 'playing') {
      socket.emit('error-tip', '游戏进行中，暂不可加入');
      return;
    }

    room.players.push({ id: socket.id, name: playerName, penalty: 0 });
    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    logSystem(room, `${playerName} 加入了房间。`);
    broadcastState(room);
  });

  socket.on('add-ai-player', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (room.hostId !== socket.id) {
      socket.emit('error-tip', '只有房主能添加 AI');
      return;
    }
    if (room.state === 'playing') {
      socket.emit('error-tip', '游戏进行中，暂不可添加 AI');
      return;
    }
    if (room.players.length >= MAX_PLAYERS) {
      socket.emit('error-tip', '房间已满');
      return;
    }

    const aiPlayer = createAiPlayer(room);
    room.players.push(aiPlayer);
    logSystem(room, `${aiPlayer.name} 已加入房间（AI）。`);
    broadcastState(room);
  });

  socket.on('start-game', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;

    if (room.hostId !== socket.id) {
      socket.emit('error-tip', '只有房主能开局');
      return;
    }

    if (room.players.length < MIN_PLAYERS || room.players.length > MAX_PLAYERS) {
      socket.emit('error-tip', `需要 ${MIN_PLAYERS}-${MAX_PLAYERS} 人`);
      return;
    }

    startGame(room);
    broadcastState(room);
    maybeScheduleAiTurn(room);
  });

  socket.on('take-order', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'playing') return;
    if (room.activePlayerId !== socket.id) {
      socket.emit('error-tip', '还没轮到你行动');
      return;
    }
    if (room.pendingAction) {
      socket.emit('error-tip', '请先完成当前操作');
      return;
    }

    if (!room.deck.length) {
      socket.emit('error-tip', '订单牌堆已空，请按铃结算');
      return;
    }
    performTakeOrderAction(room, socket.id);
    broadcastState(room);
    maybeScheduleAiTurn(room);
  });

  socket.on('choose-fruit-side', ({ side }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'playing') return;
    if (!room.pendingAction || room.pendingAction.playerId !== socket.id) return;
    if (room.pendingAction.type !== 'choose-fruit-side') return;

    performChooseFruitSide(room, socket.id, side);
    broadcastState(room);
    maybeScheduleAiTurn(room);
  });

  socket.on('choose-gorilla-target', ({ orderId }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'playing') return;
    if (!room.pendingAction || room.pendingAction.playerId !== socket.id) return;
    if (room.pendingAction.type !== 'choose-gorilla-target') return;

    if (!room.pendingAction.validTargetOrderIds.includes(orderId)) {
      socket.emit('error-tip', '该订单不可翻转');
      return;
    }

    const order = room.orderRow.find((o) => o.id === orderId);
    if (!order) {
      socket.emit('error-tip', '目标订单不存在');
      return;
    }
    performChooseGorillaTarget(room, socket.id, orderId);
    broadcastState(room);
    maybeScheduleAiTurn(room);
  });

  socket.on('ring-bell', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'playing') return;

    if (room.activePlayerId !== socket.id) {
      socket.emit('error-tip', '只有当前行动玩家可按铃');
      return;
    }

    if (room.pendingAction) {
      socket.emit('error-tip', '请先完成抽到的卡牌操作');
      return;
    }

    if (!room.previousPlayerId) {
      socket.emit('error-tip', '至少先有一笔订单再按铃');
      return;
    }

    performRingBellAction(room, socket.id);
    broadcastState(room);
    maybeScheduleAiTurn(room);
  });

  socket.on('chat', ({ text }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const content = String(text || '').trim().slice(0, 120);
    if (!content) return;

    const player = getPlayer(room, socket.id);
    if (!player) return;

    logChat(room, player, content);
    broadcastState(room);
  });

  socket.on('disconnect', () => {
    const roomCode = socket.data.roomCode;
    if (!roomCode) return;

    const room = rooms.get(roomCode);
    if (!room) return;

    const leaving = getPlayer(room, socket.id);
    room.players = room.players.filter((p) => p.id !== socket.id);

    if (!room.players.length) {
      clearAiTurnTimer(room);
      rooms.delete(roomCode);
      return;
    }

    if (room.hostId === socket.id) {
      room.hostId = room.players[0].id;
      logSystem(room, `房主离开，${room.players[0].name} 成为新房主。`);
    }

    if (room.state === 'playing') {
      delete room.inventoryByPlayer[socket.id];

      if (room.pendingAction && room.pendingAction.playerId === socket.id) {
        room.pendingAction = null;
      }

      if (room.previousPlayerId === socket.id) {
        room.previousPlayerId = room.players[0].id;
      }

      if (room.activePlayerId === socket.id) {
        room.activePlayerId = room.players[0].id;
      }

      if (room.players.length < MIN_PLAYERS) {
        room.state = 'ended';
        room.winnerIds = room.players.map((p) => p.id);
        logSystem(room, '人数不足，游戏提前结束。');
      } else if (leaving) {
        logSystem(room, `${leaving.name} 离开了游戏。`);
      }
    } else {
      logSystem(room, '有玩家离开房间。');
    }

    broadcastState(room);
    maybeScheduleAiTurn(room);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalAddresses();
  console.log('Durian LAN 启动成功');
  console.log(`本机访问: http://localhost:${PORT}`);
  ips.forEach((ip) => console.log(`局域网访问: http://${ip}:${PORT}`));
});
