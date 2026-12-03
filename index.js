require('dotenv').config();
const fs = require('fs');
const http = require('http');
const { Client, GatewayIntentBits } = require('discord.js');

// ─── Файлы ───────────────────────────────────────────────
const CONFIG_FILE = 'config.json';
const STATE_FILE = 'dashboard.json';
const PAGE_FILE = 'page.html';

// ─── Конфиг ──────────────────────────────────────────────
const DEFAULT_CONFIG = {
  discordToken: '',          // ← теперь хранится здесь
  telegramToken: '',         // ← и здесь
  telegramChatId: '',        // ← и здесь
  watchedUsers: [],
  hiddenUsers: [],
  ignoredActivities: ['Spotify', 'YouTube'],
  groupNotifyCount: 3,
  groupNotifyEnabled: true,
  sendEventMessages: false,
  deleteOldOnStart: true,
  webPort: 8080,
};

function loadConfig() {
  try {
    return Object.assign({}, DEFAULT_CONFIG, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
  } catch {
    return Object.assign({}, DEFAULT_CONFIG);
  }
}

let config = loadConfig();

function saveConfig() {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

// ─── Текущие токены: сначала config.json, потом .env ─────
function discordToken() {
  return config.discordToken || process.env.DISCORD_TOKEN || '';
}
function telegramToken() {
  return config.telegramToken || process.env.TELEGRAM_TOKEN || '';
}
function telegramChatId() {
  return config.telegramChatId || process.env.TELEGRAM_CHAT_ID || '';
}
function maskToken(t) {
  return t ? t.slice(0, 6) + '••••••' + t.slice(-4) : '(не задан)';
}

// ─── Логи ────────────────────────────────────────────────
const logs = [];
function log() {
  const line = Array.from(arguments).join(' ');
  logs.push(line);
  if (logs.length > 200) logs.shift();
  console.log(line);
}

// ─── Состояние ───────────────────────────────────────────
const usersState = new Map();
const notifiedGroups = new Set();
let dashboardMessageId = null;
let updateScheduled = false;
let updateOffset = 0;

// ─── Telegram ────────────────────────────────────────────
async function tgRequest(method, body) {
  const tt = telegramToken();
  if (!tt) return null;
  try {
    const res = await fetch('https://api.telegram.org/bot' + tt + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    return await res.json();
  } catch (err) {
    log('[TG] Сетевая ошибка:', err.message);
    return null;
  }
}

const REFRESH_KEYBOARD = {
  inline_keyboard: [[{ text: '🔄 Обновить', callback_data: 'refresh' }]],
};

function loadDashboardId() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).messageId ?? null;
  } catch {
    return null;
  }
}

function saveDashboardId(id) {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ messageId: id }));
}

// ─── Пользователи и группы ───────────────────────────────
function visibleUsers() {
  return [...usersState.values()].filter((u) => !config.hiddenUsers.includes(u.id));
}

function getGameGroups() {
  const byGame = new Map();
  for (const u of visibleUsers()) {
    if (!u.game) continue;
    if (!byGame.has(u.game)) byGame.set(u.game, []);
    byGame.get(u.game).push(u.username);
  }
  return [...byGame.entries()].map(([game, players]) => ({ game, players }));
}

function checkGameGroups() {
  if (!config.groupNotifyEnabled) return false;
  const groups = getGameGroups();
  let hit = false;

  for (const g of groups) {
    if (g.players.length >= config.groupNotifyCount && !notifiedGroups.has(g.game)) {
      notifiedGroups.add(g.game);
      hit = true;
      sendGroupNotification(g.game, g.players);
    }
  }

  for (const game of [...notifiedGroups]) {
    const g = groups.find((x) => x.game === game);
    if (!g || g.players.length < config.groupNotifyCount) notifiedGroups.delete(game);
  }

  return hit;
}

async function sendGroupNotification(game, players) {
  const list = players.map((p) => '• ' + p).join('\n');
  const text = '🎮 Сквад собран! ' + players.length + ' человека играют в ' + game + ':\n' + list;
  await tgRequest('sendMessage', { chat_id: telegramChatId(), text });
  log('🔥 Сквад:', players.length, 'чел. в', game);
}

// ─── Дашборд ─────────────────────────────────────────────
function statusDot(status) {
  switch (status) {
    case 'online': return '🟢';
    case 'idle': return '🟡';
    case 'dnd': return '🔴';
    default: return '⚪';
  }
}

function renderDashboard() {
  const users = visibleUsers();
  const order = { online: 0, idle: 1, dnd: 2, offline: 3 };
  users.sort(
    (a, b) =>
      (order[a.status] ?? 4) - (order[b.status] ?? 4) ||
      a.username.localeCompare(b.username)
  );

  const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const onlineCount = users.filter((u) => u.status !== 'offline').length;

  let text = '📊 Клиенты сети · 🕐 ' + time + '\n';
  text += 'В сети: ' + onlineCount + ' из ' + users.length + '\n\n';

  for (const u of users) {
    const game = u.game ? ' — 🎮 ' + u.game : '';
    text += statusDot(u.status) + ' ' + u.username + game + '\n';
  }

  const bigSquads = getGameGroups().filter((s) => s.players.length >= config.groupNotifyCount);
  if (bigSquads.length > 0) {
    text += '\n🔥 Сквады:\n';
    for (const s of bigSquads) text += '• ' + s.game + ' — ' + s.players.length + ' чел.\n';
  }

  return text;
}

async function updateDashboard() {
  if (!telegramToken() || !telegramChatId()) return;
  const text = renderDashboard();

  if (dashboardMessageId !== null) {
    const res = await tgRequest('editMessageText', {
      chat_id: telegramChatId(),
      message_id: dashboardMessageId,
      text,
      reply_markup: REFRESH_KEYBOARD,
    });

    if (res?.ok) return;
    if (res?.description?.includes('message is not modified')) return;
  }

  const res = await tgRequest('sendMessage', {
    chat_id: telegramChatId(),
    text,
    reply_markup: REFRESH_KEYBOARD,
  });

  if (res?.ok) {
    dashboardMessageId = res.result.message_id;
    saveDashboardId(dashboardMessageId);
  }
}

async function recreateDashboard() {
  if (dashboardMessageId !== null) {
    await tgRequest('deleteMessage', {
      chat_id: telegramChatId(),
      message_id: dashboardMessageId,
    });
  }
  dashboardMessageId = null;
  await updateDashboard();
}

function scheduleDashboardUpdate() {
  if (updateScheduled) return;
  updateScheduled = true;
  setTimeout(async () => {
    updateScheduled = false;
    const groupHit = checkGameGroups();
    if (groupHit) await recreateDashboard();
    else await updateDashboard();
  }, 1500);
}

// ─── Переподключение Discord при смене токена ────────────
async function restartDiscord() {
  log('🔄 Переподключение Discord с новым токеном...');
  botStarted = false;
  usersState.clear();
  notifiedGroups.clear();

  try {
    await client.destroy();
  } catch (e) { /* уже мёртв — не страшно */ }

  const t = discordToken();
  if (!t) {
    log('⚠ Discord-токен не задан');
    return;
  }
  client.login(t).catch((e) => log('⚠ Ошибка входа в Discord:', e.message));
}

// ─── ВЕБ-ПАНЕЛЬ ──────────────────────────────────────────
function applyPatch(p) {
  if (typeof p.sendEventMessages === 'boolean') config.sendEventMessages = p.sendEventMessages;
  if (typeof p.deleteOldOnStart === 'boolean') config.deleteOldOnStart = p.deleteOldOnStart;
  if (typeof p.groupNotifyEnabled === 'boolean') config.groupNotifyEnabled = p.groupNotifyEnabled;
  if (typeof p.groupNotifyCount === 'number' && p.groupNotifyCount >= 2) {
    config.groupNotifyCount = Math.floor(p.groupNotifyCount);
  }
  if (typeof p.addIgnored === 'string' && p.addIgnored.trim()) {
    const name = p.addIgnored.trim();
    if (!config.ignoredActivities.includes(name)) config.ignoredActivities.push(name);
  }
  if (typeof p.removeIgnored === 'string') {
    config.ignoredActivities = config.ignoredActivities.filter((x) => x !== p.removeIgnored);
  }
  if (typeof p.toggleUser === 'string') {
    const id = p.toggleUser;
    if (config.hiddenUsers.includes(id)) {
      config.hiddenUsers = config.hiddenUsers.filter((x) => x !== id);
    } else {
      config.hiddenUsers.push(id);
    }
  }
}

function startWeb() {
  let pageHtml = '<h1>Не найден файл page.html</h1>';
  try {
    pageHtml = fs.readFileSync(PAGE_FILE, 'utf8');
  } catch {
    log('⚠ Файл page.html не найден! Бот смотрит в папке: ' + process.cwd());
  }

  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];

    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageHtml);
      return;
    }

    if (req.method === 'GET' && url === '/api/state') {
      const all = [...usersState.values()].map((u) => ({
        id: u.id,
        username: u.username,
        status: u.status,
        game: u.game,
        hidden: config.hiddenUsers.includes(u.id),
      }));
      const vis = visibleUsers();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        users: all,
        config,
        logs: logs.slice(-100),
        online: vis.filter((u) => u.status !== 'offline').length,
        total: vis.length,
        connected: !!client.user,
        botTag: client.user ? client.user.tag : null,
        creds: {
          discord: maskToken(discordToken()),
          telegram: maskToken(telegramToken()),
          chatId: telegramChatId() || '(не задан)',
        },
      }));
      return;
    }

    // ─── Сохранение токенов ──────────────────────────────
    if (req.method === 'POST' && url === '/api/credentials') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        let p = {};
        try {
          p = JSON.parse(body || '{}');
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"ok":false}');
          return;
        }

        let changedDiscord = false;
        let changedTg = false;

        if (typeof p.discordToken === 'string' && p.discordToken.trim()) {
          config.discordToken = p.discordToken.trim();
          changedDiscord = true;
        }
        if (typeof p.telegramToken === 'string' && p.telegramToken.trim()) {
          config.telegramToken = p.telegramToken.trim();
          changedTg = true;
        }
        if (typeof p.telegramChatId === 'string' && p.telegramChatId.trim()) {
          config.telegramChatId = p.telegramChatId.trim();
          changedTg = true;
        }

        saveConfig();
        log('🔑 Обновлены данные подключения (discord: ' + changedDiscord + ', tg: ' + changedTg + ')');

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');

        if (changedTg) {
          updateOffset = 0;          // новый бот = новые update_id
          dashboardMessageId = null; // старый дашборд в старом чате не трогаем
        }
        if (changedDiscord) {
          await restartDiscord();
        } else if (changedTg) {
          scheduleDashboardUpdate();
        }
      });
      return;
    }

    if (req.method === 'POST' && url === '/api/config') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', async () => {
        let p = {};
        try {
          p = JSON.parse(body || '{}');
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"ok":false}');
          return;
        }

        applyPatch(p);
        saveConfig();
        scheduleDashboardUpdate();

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');

        if (p.recreate) await recreateDashboard();
        if (p.stop) {
          log('⏹ Бот остановлен через панель');
          setTimeout(() => process.exit(0), 500);
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(config.webPort, '127.0.0.1', () => {
    log('🖥 Панель управления: http://localhost:' + config.webPort);
  });

  server.on('error', (e) => {
    log('⚠ Порт ' + config.webPort + ' уже занят. Панель не запущена.');
  });
}

// ─── Discord ─────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.GuildMembers,
  ],
});

function getGameName(presence) {
  if (!presence) return null;
  const game = presence.activities.find(
    (a) => a.type === 0 && !config.ignoredActivities.includes(a.name)
  );
  return game ? game.name : null;
}

function shouldWatch(userId) {
  if (config.watchedUsers.length === 0) return true;
  return config.watchedUsers.includes(userId);
}

async function sendEventMessage(text) {
  if (!config.sendEventMessages) return;
  await tgRequest('sendMessage', { chat_id: telegramChatId(), text });
}

// ─── События ─────────────────────────────────────────────

let botStarted = false;

async function onBotReady() {
  if (botStarted) return;
  botStarted = true;

  log('✅ Бот запущен как ' + client.user.tag);

  client.guilds.cache.forEach((guild) => {
    guild.members.cache.forEach((member) => {
      if (member.user.bot) return;
      if (!shouldWatch(member.user.id)) return;

      usersState.set(member.user.id, {
        id: member.user.id,
        username: member.user.username,
        status: member.presence?.status ?? 'offline',
        game: getGameName(member.presence),
      });
    });
  });

  log('📊 Отслеживается пользователей:', usersState.size);

  for (const g of getGameGroups()) {
    if (g.players.length >= config.groupNotifyCount) notifiedGroups.add(g.game);
  }

  const oldId = loadDashboardId();

  if (config.deleteOldOnStart && oldId !== null) {
    const res = await tgRequest('deleteMessage', {
      chat_id: telegramChatId(),
      message_id: oldId,
    });
    log(res?.ok ? '🗑 Старый дашборд удалён' : '⚠ Старый дашборд не найден');
    dashboardMessageId = null;
  } else {
    dashboardMessageId = oldId;
  }

  await updateDashboard();
  log('📊 Дашборд отправлен');
}

// on (не once!) — чтобы работало повторное подключение
client.on('ready', onBotReady);
client.on('clientReady', onBotReady);

client.on('presenceUpdate', async (oldPresence, newPresence) => {
  if (!newPresence) return;

  const user = newPresence.user;
  if (!user || user.bot) return;
  if (!shouldWatch(user.id)) return;

  const prev = usersState.get(user.id);
  const curr = {
    id: user.id,
    username: user.username,
    status: newPresence.status ?? 'offline',
    game: getGameName(newPresence),
  };

  usersState.set(user.id, curr);
  scheduleDashboardUpdate();

  if (!prev || prev.status !== curr.status) {
    if (curr.status === 'online' && prev?.status !== 'online') {
      log('🟢 ' + curr.username + ' зашёл в сеть');
      await sendEventMessage('🟢 *' + curr.username + '* зашёл в сеть');
    }
    if (curr.status === 'offline' && prev && prev.status !== 'offline') {
      log('⚫ ' + curr.username + ' вышел из сети');
      await sendEventMessage('⚫ *' + curr.username + '* вышел из сети');
    }
  }

  if (prev?.game !== curr.game && curr.game) {
    log('🎮 ' + curr.username + ' играет в ' + curr.game);
    await sendEventMessage('🎮 *' + curr.username + '* играет в *' + curr.game + '*');
  }
});

// ─── Кнопка «Обновить» в Telegram ────────────────────────
async function pollLoop() {
  while (true) {
    const tt = telegramToken();
    if (!tt) {
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    try {
      const res = await fetch(
        'https://api.telegram.org/bot' + tt + '/getUpdates?offset=' + updateOffset + '&timeout=15'
      );
      const data = await res.json();

      if (data.ok) {
        for (const upd of data.result) {
          updateOffset = upd.update_id + 1;

          if (upd.callback_query?.data === 'refresh') {
            tgRequest('answerCallbackQuery', { callback_query_id: upd.callback_query.id });
            await updateDashboard();
          }
        }
      }
    } catch {
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

// ─── Запуск ──────────────────────────────────────────────
startWeb();   // панель поднимается ВСЕГДА, даже без токенов
pollLoop();

const startToken = discordToken();
if (startToken) {
  client.login(startToken).catch((e) => log('⚠ Ошибка входа в Discord:', e.message));
} else {
  log('⚠ Discord-токен не задан. Открой панель http://localhost:' + config.webPort + ' и введи данные подключения.');
}